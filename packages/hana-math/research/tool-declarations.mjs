import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { actionFields, toolDeclaration } from '../tool-text.mjs';
import { objectiveTools, objectiveOperation } from '../objective-tools.mjs';
import { researchOperations } from '../research-bindings.mjs';
import { teamTools, names as privateNames, capacity } from '../team-tools.mjs';
import lines from '../lines.generated.mjs';
import { readCursorSchema } from '../read-pages.mjs';
import { MATERIAL_READ } from '../material-read.mjs';
import { MAX_TIMER_SECONDS } from '../worker-policy.mjs';
import { operatorFields } from '../operator-interview.mjs';
import { MAX_PROJECT_REFERENCES, REFERENCE_READ_TOOL } from '../project-references.mjs';
import { VERIFICATION_REASONS } from '../verification-report.mjs';
import { REFINER_TASK_STATUSES } from '../refinement/primitives.mjs';
import { defineActionTool } from '../action-registry.mjs';
import { ARTIFACT_ID_RE } from '../proof/records.mjs';
import { TEXT, ID, SMALL, ITEMS, FID } from './tool-values.mjs';

// The transport sees a union of several actions. Let empty scalar/list placeholders
// reach actionFields; validation of a parameter actually consumed by an action stays strict.
function allowEmptyTransportField(spec, key) {
  if (spec.anyOf) { for (const option of spec.anyOf) allowEmptyTransportField(option, key); return; }
  if (spec.type === 'string' && !spec.enum) {
    if (spec.minLength) delete spec.minLength;
    if (spec.pattern) spec.pattern = `(?:${spec.pattern})|^$`;
  } else if (spec.type === 'array' && spec.minItems) delete spec.minItems;
  else if (key === 'authorized' && spec.const === true) { delete spec.const; spec.type = 'boolean'; }
}

const str = (max = TEXT, nonempty = false) => ({ type: 'string', maxLength: max, ...(nonempty ? { minLength: 1 } : {}) });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const nil = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const list = (items) => ({ type: 'array', maxItems: ITEMS, items });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const fidSchema = { type: 'string', pattern: FID.source };
const idSchema = { type: 'string', pattern: ID.source };
const runProperties = { problem: str(128 * 1024, true), operatorProfile: str(128 * 1024, true), workerTask: str(128 * 1024, true), timeoutSeconds: int(60, 900) };
const pagingProperties = { cursor: { type: 'string', minLength: 1, maxLength: 1024, pattern: '^[A-Za-z0-9_-]+$' }, limit: int(1, 64) };
// A single nullable enum avoids the Host validator coercing '', 0 or false to null in anyOf.
const reportIssue = obj({ location: str(SMALL, true), issue: str(TEXT, true),
  reason: { type: ['string', 'null'], enum: [...VERIFICATION_REASONS, null] },
}, ['location', 'issue']);
const readAction = (required, optional) => ({ ...actionFields(required, optional), sideEffects: false });
const studyActions = {
  run: actionFields(['problem'], ['operatorProfile', 'workerTask', 'timeoutSeconds']),
  status: readAction(['runId']),
  result: readAction(['runId'], ['factId', 'cursor', 'limit']),
  stop: actionFields(['runId']),
  setup_status: readAction(['runId']),
  set_tool_mode: actionFields(['runId', 'role', 'toolMode']),
};
const goalActions = {
  start: actionFields(['projectId', 'authorized']),
  resume: actionFields(['projectId'], ['newMain']),
  status: readAction(['projectId']),
  pause: actionFields(['projectId']),
  stop: actionFields(['projectId'], ['force']),
};
const schemas = {
  math_research: obj({ ...runProperties, action: { type: 'string', enum: Object.keys(studyActions) }, runId: idSchema, factId: fidSchema, ...pagingProperties, role: { type: 'string', enum: ['main', 'worker', 'verifier'] }, toolMode: { type: 'string', enum: ['minimal', 'light', 'standard', 'full'] } }, ['action']),
  search_arxiv_theorems: obj({ cursor: readCursorSchema, query: str(16384, true), num_results: nil(int(1, 100)) }, ['query']),
  math_verification_report: obj({ verification_report: obj({ summary: str(), critical_errors: list(reportIssue), gaps: list(reportIssue) }), verdict: { type: 'string', enum: ['correct', 'wrong'] }, repair_hints: str() }),
};

const dispatchProperties = { model: obj({ provider: str(256, true), id: str(256, true) }), thinkingLevel: str(128, true) };
const operatorProfileSchema = str(128 * 1024, true);
const problemSchema = str(128 * 1024, true);

const languageSchema = { type: 'string', minLength: 1, maxLength: 64 };
const operatorAnswersSchema = { ...obj(Object.fromEntries(operatorFields.map(key => [key, nil(key === 'spendWarningUsd'
  ? { type: 'number', minimum: 0 }
  : str(1024, true))])), []), minProperties: 1 };
const referenceProjectItemSchema = obj({
  projectId: { ...idSchema, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' },
  label: str(128, true),
  note: str(2048, true),
}, ['projectId']);
const referenceProjectsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_PROJECT_REFERENCES,
  items: referenceProjectItemSchema,
};
const referenceProjectIdsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_PROJECT_REFERENCES,
  items: { ...idSchema, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' },
};
function scopedActionTool(name, definitions, actions, sharedRequired = []) {
  const used = new Set([...sharedRequired, ...Object.values(actions).flatMap(({ required = [], optional = [] }) => [...required, ...optional])]);
  const properties = Object.fromEntries(Object.entries(definitions).filter(([key]) => used.has(key)));
  return defineActionTool({ name, properties, actions, sharedRequired });
}

const projectFields = {
  answers: operatorAnswersSchema,
  problem: problemSchema,
  title: str(160, true),
  operatorProfile: operatorProfileSchema,
  researchers: privateNames, capacity, researcher: str(64, true),
  researchMode: { type: 'string', enum: ['default', 'focused'] },
  startGoal: { type: 'boolean' },
  referenceProjects: referenceProjectsSchema,
  referenceProjectIds: referenceProjectIdsSchema,
  projectId: idSchema,
  runId: idSchema,
  runIds: { type: 'array', minItems: 1, maxItems: 64, items: { ...idSchema, pattern: '^run-[a-z0-9][a-z0-9-]{0,59}$' } },
  submissionId: idSchema,
  force: { type: 'boolean' },
  factId: fidSchema,
  cursor: pagingProperties.cursor,
  limit: pagingProperties.limit,
  query: str(256, false),
  fields: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' } },
  paperId: idSchema,
  factIds: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema },
  language: languageSchema,
  reportId: idSchema,
  mode: { type: 'string', enum: ['inspect', 'apply'] },
};
const projectActions = {
  operator_read: { optional: [], sideEffects: false, example: { action: 'operator_read' } },
  operator_save: { required: ['answers'], sideEffects: true, example: { action: 'operator_save', answers: { language: 'English' } } },
  ipc_usage: { required: ['projectId'], sideEffects: false, example: { action: 'ipc_usage', projectId: 'project-1' } },
  set_research_mode: { required: ['projectId', 'researchMode'], sideEffects: true, example: { action: 'set_research_mode', projectId: 'project-1', researchMode: 'focused' } },
  attach_reference: { required: ['projectId', 'referenceProjects'], sideEffects: true, example: { action: 'attach_reference', projectId: 'project-1', referenceProjects: [{ projectId: 'project-ref' }] } },
  detach_reference: { required: ['projectId', 'referenceProjectIds'], sideEffects: true, example: { action: 'detach_reference', projectId: 'project-1', referenceProjectIds: ['project-ref'] } },
  create: { required: ['problem'], optional: ['title', 'operatorProfile', 'researchers', 'capacity', 'researchMode', 'startGoal', 'referenceProjects'], sideEffects: true, example: { action: 'create', problem: 'Prove theorem statement.', startGoal: false } },
  resume_setup: { required: ['projectId'], sideEffects: true, example: { action: 'resume_setup', projectId: 'project-1' } },
  list: { optional: ['query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'list' } },
  status: { required: ['projectId'], optional: ['cursor'], sideEffects: false, example: { action: 'status', projectId: 'project-1' } },
  stop: { required: ['projectId'], optional: ['researcher', 'force'], sideEffects: true, example: { action: 'stop', projectId: 'project-1' } },
  result: { required: ['projectId'], optional: ['factId', 'cursor', 'limit'], sideEffects: false, example: { action: 'result', projectId: 'project-1', limit: 20 } },
  graph: { required: ['projectId'], sideEffects: false, example: { action: 'graph', projectId: 'project-1' } },
  dashboard_snapshot: { required: ['projectId'], sideEffects: false, example: { action: 'dashboard_snapshot', projectId: 'project-1' } },
  dashboard_overview: { required: ['projectId'], sideEffects: false, example: { action: 'dashboard_overview', projectId: 'project-1' } },
  dashboard_follow: { required: ['projectId'], sideEffects: true, example: { action: 'dashboard_follow', projectId: 'project-1' } },
  dashboard_unfollow: { required: ['projectId'], sideEffects: true, example: { action: 'dashboard_unfollow', projectId: 'project-1' } },
  doctor: { required: ['projectId'], optional: ['cursor'], sideEffects: false, example: { action: 'doctor', projectId: 'project-1' } },
  recheck: { required: ['projectId', 'researcher', 'runId'], sideEffects: true, example: { action: 'recheck', projectId: 'project-1', researcher: 'Iris', runId: 'run-1' } },
  reconcile_runs: { required: ['projectId', 'mode'], optional: ['runIds'], sideEffects: true, example: { action: 'reconcile_runs', projectId: 'project-1', mode: 'inspect' } },
  verification_reads: { required: ['projectId', 'runId', 'submissionId'], sideEffects: false, example: { action: 'verification_reads', projectId: 'project-1', runId: 'run-1', submissionId: 'sub-1' } },
  finalize: { required: ['projectId'], optional: ['paperId', 'factIds'], sideEffects: true, example: { action: 'finalize', projectId: 'project-1' } },
  summary: { required: ['projectId'], optional: ['language'], sideEffects: true, example: { action: 'summary', projectId: 'project-1', language: 'English' } },
  summary_status: { required: ['projectId', 'reportId'], sideEffects: false, example: { action: 'summary_status', projectId: 'project-1', reportId: 'report-00000000-0000-0000-0000-000000000000' } },
  summary_result: { required: ['projectId', 'reportId'], sideEffects: false, example: { action: 'summary_result', projectId: 'project-1', reportId: 'report-00000000-0000-0000-0000-000000000000' } },
  summary_stop: { required: ['projectId', 'reportId'], sideEffects: true, example: { action: 'summary_stop', projectId: 'project-1', reportId: 'report-00000000-0000-0000-0000-000000000000' } },
};
const projectTool = defineActionTool({ name: 'math_project', properties: projectFields, actions: projectActions });
export const libraryTool = defineActionTool({
  name: 'math_library',
  properties: {
    projectId: idSchema, artifactId: { type: 'string', pattern: ARTIFACT_ID_RE.source },
    archived: { type: 'boolean' }, query: str(512), cursor: readCursorSchema,
    title: str(256), description: str(128 * 1024), dossier: str(128 * 1024),
  },
  actions: {
    list: { optional: ['query', 'archived', 'cursor'], sideEffects: false, example: { action: 'list' } },
    read: { required: ['projectId'], optional: ['artifactId', 'archived', 'cursor'], sideEffects: false,
      example: { action: 'read', projectId: 'project-1' } },
    update: { required: ['projectId'], optional: ['artifactId', 'archived', 'title', 'description', 'dossier'],
      example: { action: 'update', projectId: 'project-1', title: 'Boundary estimates' } },
  },
});
const goalProjectId = { ...idSchema, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' };
const goalSchema = obj({ action: { type: 'string', enum: Object.keys(goalActions) },
  projectId: goalProjectId, authorized: { const: true },
  newMain: { type: 'boolean' }, force: { type: 'boolean' } }, ['action', 'projectId']);
const refinementFidList = { type: 'array', maxItems: 128, items: fidSchema };
const refinementMethodList = { type: 'array', maxItems: 16, items: str(128, true) };
const refinementReplacementItemSchema = obj({
  oldFactId: fidSchema,
  newFactId: fidSchema,
  relation: nil({ type: 'string', enum: ['exact', 'stronger', 'contextual', 'incompatible'] }),
  newAssumptions: nil({ type: 'array', maxItems: 32, items: str(1024, true) }),
  assumptionsConfirmed: { type: ['boolean', 'null'] },
  downstreamRebuiltFactIds: nil({ type: 'array', maxItems: 64, items: fidSchema }),
  note: nil(str(2048, false)),
});
const refinementConstraintsSchema = obj({
  startFactIds: nil(refinementFidList),
  targetFactIds: nil(refinementFidList),
  preserveFactIds: nil(refinementFidList),
  allowFactIds: nil(refinementFidList),
  forbidFactIds: nil(refinementFidList),
  preferredMethods: nil(refinementMethodList),
  excludedMethods: nil(refinementMethodList),
});
const refinementBudgetSchema = obj({
  maxRounds: nil(int(1, 64)),
  maxWorkers: nil(int(1, 4)),
  maxFacts: nil(int(1, 512)),
  timeoutSeconds: nil(int(60, 7200)),
});
const refinementDefinition = {
  properties: {
    projectId: idSchema,
    baseArtifactId: idSchema,
    contentHash: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    planId: { type: 'string', pattern: '^rp-[a-f0-9]{64}$' },
    branchId: idSchema,
    taskId: idSchema,
    name: str(160, true),
    objective: str(4096, true),
    type: { type: 'string', enum: ['replace', 'bypass', 'consolidate', 'rebuild'] },
    constraints: refinementConstraintsSchema,
    taskBudget: refinementBudgetSchema,
    factIds: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema },
    toStatus: { type: 'string', enum: REFINER_TASK_STATUSES },
    status: str(32, true),
    reason: str(2048, false),
    handoff: str(32768, false),
    layer: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
    query: str(SMALL, false),
    fields: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' } },
    cursor: pagingProperties.cursor,
    limit: int(1, 100),
    kind: { type: 'string', enum: ['insight', 'dead_end', 'obstacle', 'handoff', 'note'] },
    claim: str(4096, true),
    detail: str(16384, false),
    researcher: str(64, true),
    workerTask: str(64 * 1024, true),
    runId: idSchema,
    timeoutSeconds: int(60, MAX_TIMER_SECONDS),
    force: { type: 'boolean' },
    targetStatement: str(MAX_TARGET_STATEMENT_BYTES, true),
    replacementMap: { type: 'array', maxItems: 128, items: refinementReplacementItemSchema },
    commentary: str(16384, false),
    outcome: { type: 'string', enum: ['no_error', 'confirmed_error'] },
    confirmRevoke: { type: 'boolean' },
    idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$' },
  },
  actions: {
    plan_save: { required: ['baseArtifactId', 'name', 'objective', 'type'], optional: ['contentHash', 'workerTask', 'constraints', 'taskBudget'], sideEffects: true, example: { action: 'plan_save', projectId: 'project-1', baseArtifactId: 'pa-0123456789ab', name: 'Direct proof', objective: 'Eliminate intermediate lemma', type: 'bypass' } },
    plan_get: { required: ['planId'], optional: ['cursor'], sideEffects: false, example: { action: 'plan_get', projectId: 'project-1', planId: `rp-${'a'.repeat(64)}` } },
    plan_start: { required: ['planId'], sideEffects: true, example: { action: 'plan_start', projectId: 'project-1', planId: `rp-${'a'.repeat(64)}` } },
    branch_list: { optional: ['query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'branch_list', projectId: 'project-1' } },
    branch_get: { required: ['branchId'], optional: ['cursor'], sideEffects: false, example: { action: 'branch_get', projectId: 'project-1', branchId: 'rb-1' } },
    import_facts: { required: ['branchId', 'factIds'], optional: ['taskId', 'reason'], sideEffects: true, example: { action: 'import_facts', projectId: 'project-1', branchId: 'rb-1', factIds: ['0123456789abcdef'] } },
    task_create: { required: ['branchId', 'type', 'objective'], optional: ['constraints', 'taskBudget', 'idempotencyKey'], sideEffects: true, example: { action: 'task_create', projectId: 'project-1', branchId: 'rb-1', type: 'bypass', objective: 'Bypass lemma B' } },
    task_list: { optional: ['branchId', 'status', 'query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'task_list', projectId: 'project-1' } },
    task_get: { required: ['taskId'], optional: ['cursor'], sideEffects: false, example: { action: 'task_get', projectId: 'project-1', taskId: 'rt-1' } },
    task_transition: { required: ['taskId', 'toStatus'], optional: ['reason', 'handoff'], sideEffects: true, example: { action: 'task_transition', projectId: 'project-1', taskId: 'rt-1', toStatus: 'paused' } },
    context_layer: { required: ['branchId', 'layer'], optional: ['cursor', 'taskId', 'query', 'limit'], sideEffects: false, example: { action: 'context_layer', projectId: 'project-1', branchId: 'rb-1', layer: 'L1' } },
    branch_memory_add: { required: ['branchId', 'kind', 'claim'], optional: ['taskId', 'detail'], sideEffects: true, example: { action: 'branch_memory_add', projectId: 'project-1', branchId: 'rb-1', kind: 'insight', claim: 'Direct bound avoids spectral lemma.' } },
    run_worker: { required: ['branchId', 'taskId', 'workerTask', 'researcher'], optional: ['timeoutSeconds', 'idempotencyKey'], sideEffects: true, example: { action: 'run_worker', projectId: 'project-1', branchId: 'rb-1', taskId: 'rt-1', workerTask: 'Prove direct lemma.', researcher: 'Iris' } },
    stop_worker: { required: ['taskId'], optional: ['researcher', 'runId', 'force'], sideEffects: true, example: { action: 'stop_worker', projectId: 'project-1', taskId: 'rt-1' } },
    prepare_review: { required: ['branchId', 'taskId', 'factIds'], optional: ['targetStatement', 'replacementMap', 'commentary', 'name', 'reason'], sideEffects: true, example: { action: 'prepare_review', projectId: 'project-1', branchId: 'rb-1', taskId: 'rt-1', factIds: ['0123456789abcdef'] } },
    report_error: { required: ['branchId', 'factIds', 'reason'], optional: ['detail'], sideEffects: true, example: { action: 'report_error', projectId: 'project-1', branchId: 'rb-1', factIds: ['0123456789abcdef'], reason: 'Gap in step 3' } },
    resolve_error: { required: ['branchId', 'outcome'], optional: ['reason', 'confirmRevoke'], sideEffects: true, example: { action: 'resolve_error', projectId: 'project-1', branchId: 'rb-1', outcome: 'no_error' } },
  },
};

export const refinementProperties = refinementDefinition.properties;

function refinementTool(name, role) {
  const external = role === 'operator';
  const shared = ['branch_list', 'branch_get', 'task_list', 'task_get', 'context_layer', 'stop_worker'];
  const actions = {};
  for (const [action, spec] of Object.entries(refinementDefinition.actions)) {
    const management = action.startsWith('plan_') || action === 'resolve_error';
    if (!shared.includes(action) && management !== external) continue;
    if (external) actions[action] = spec;
    else {
      const { projectId, ...example } = spec.example;
      actions[action] = { ...spec, optional: [...(spec.optional ?? []), 'projectId'], example };
    }
  }
  return scopedActionTool(name, refinementDefinition.properties, actions, external ? ['projectId'] : []);
}
export const refinementTools = Object.freeze({
  math_proof_refinement: refinementTool('math_proof_refinement', 'operator'),
  math_team_refinement: refinementTool('math_team_refinement', 'team'),
});
const refinementSchemas = Object.fromEntries(Object.entries(refinementTools).map(([name, tool]) => [name, tool.strictSchema]));
export const RESEARCH_ACTION_REGISTRIES = Object.freeze({ math_project: projectTool, math_library: libraryTool, ...refinementTools });
const projectSchemas = { math_project: projectTool.rawSchema, math_library: libraryTool.rawSchema, math_goal: goalSchema, ...refinementSchemas };
export const actionSpecs = { math_research: studyActions, math_goal: goalActions,
  ...Object.fromEntries(Object.entries(RESEARCH_ACTION_REGISTRIES).map(([name, tool]) => [name, tool.actionSpecs])) };
export const actionSchemas = { math_research: schemas.math_research, ...projectSchemas };
const MAIN_GOAL_PERMISSION = { auto: 'allow',
  description: lines.goalPermission,
  sideEffect: { updatesGoalState: true, mayStopProjectWorkers: true, startsNewGoal: false } };

// Only the published copy accepts transport placeholders. Validation keeps
// the original schema and applies the selected action's required fields.
export function* researchDeclarations(hasProjects) {
  for (const [name, tool] of Object.entries(objectiveTools)) {
    if (!hasProjects && !['fact_get', 'verifier_fact_get', 'fact_submit', 'fact_search', MATERIAL_READ].includes(name)) continue;
    const declaration = structuredClone(tool);
    if (['fact_get', 'verifier_fact_get', 'fact_search', 'evaluator_read', 'evaluator_search', 'evaluator_graph',
      REFERENCE_READ_TOOL, MATERIAL_READ].includes(name))
      declaration.sessionPermission = { readOnly: true };
    if (name === 'goal') declaration.sessionPermission = structuredClone(MAIN_GOAL_PERMISSION);
    yield { declaration };
  }
  if (hasProjects) {
    for (const [name, { schema, actions }] of Object.entries(teamTools(dispatchProperties))) {
      yield { declaration: toolDeclaration(name, schema, actions), schema, team: true };
    }
  }
  const tools = { ...schemas, ...(hasProjects && projectSchemas) };
  for (const [name, operation] of Object.entries(researchOperations)) tools[name] = schemas[operation];
  for (const [name, schema] of Object.entries(tools)) {
    const declaration = toolDeclaration(name, schema, actionSpecs[name]);
    if (Object.hasOwn(actionSchemas, name)) {
      const { properties, required } = declaration.parameters;
      for (const [key, spec] of Object.entries(properties)) if (!required.includes(key)) allowEmptyTransportField(spec, key);
    }
    if (name === 'search_arxiv_theorems') declaration.sessionPermission = { readOnly: true };
    yield { declaration, schema };
  }
}

const TOOL_EXAMPLES = Object.freeze({
  fact_get: { factId: '0123456789abcdef' },
  verifier_fact_get: { factId: '0123456789abcdef' },
  fact_search: { query: 'compactness lemma', limit: 10 },
  fact_submit: { title: 'Lemma', statement: '...', proof: '...', predecessors: ['0123456789abcdef'] },
  fact_revoke: { action: 'preview', factId: '0123456789abcdef' },
  fact_graph: { action: 'map' },
  math_reference_read: { action: 'list' },
  math_material_read: { path: 'PROBLEM.md' },
  math_verification_report: {
    verification_report: { summary: 'Valid.', critical_errors: [], gaps: [] },
    verdict: 'correct',
    repair_hints: '',
  },
  search_arxiv_theorems: { query: 'Green-Griffiths jet differentials', num_results: 10 },
  math_goal: { action: 'status', projectId: 'project-1' },
});

export function exampleForTool(name, action = null) {
  const registry = RESEARCH_ACTION_REGISTRIES[name];
  if (registry) {
    // An unknown action should only suggest a read.
    const fallback = name === 'math_project' ? 'status' : 'branch_list';
    const key = typeof action === 'string' && Object.hasOwn(registry.actionSpecs, action) ? action : fallback;
    return structuredClone(registry.exampleFor(key));
  }
  if (name === 'math_goal' && actionSchemas.math_goal.properties.action.enum.includes(action)) {
    return { action, projectId: 'project-1', ...(action === 'start' && { authorized: true }) };
  }
  const operation = researchOperations[name] ?? objectiveOperation(name);
  return structuredClone(TOOL_EXAMPLES[operation] ?? null);
}
