import { MAX_TARGET_STATEMENT_BYTES } from '../tool-contracts.mjs';
import { readCursorSchema } from '../read-pages.mjs';
import { MAX_TIMER_SECONDS } from '../worker-policy.mjs';
import { factPageOptions } from '../fact-page.mjs';
import { updateOperatorAnswers } from '../operator-interview.mjs';
import { normalizeReferenceProjects, detachReferenceProjects } from '../project-references.mjs';
import { VERIFICATION_REASONS } from '../verification-report.mjs';
import { checkRefinerTransition, REFINER_TASK_STATUSES } from '../refinement/primitives.mjs';
import { TEXT, plain, error, failInput, check, string, fid, id, jsonValue, pageOptions, SMALL } from './tool-values.mjs';
import { actionSchemas, refinementTools, refinementProperties, RESEARCH_ACTION_REGISTRIES } from './tool-declarations.mjs';

const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;

const LANGUAGE_NAME = /^[^\x00-\x1f\x7f\x85\u2028\u2029]{1,64}$/;

function fields(value, names, required = names, hint = null) {
  if (!plain(value)) failInput(hint || 'Invalid input: expected a plain JSON object.');
  const unknown = Object.keys(value).filter((name) => !names.includes(name));
  if (unknown.length > 0) failInput(hint || `Invalid input: unknown field(s) [${unknown.join(', ')}]. Allowed fields: ${names.join(', ')}.`);
  const missing = required.filter((name) => !Object.hasOwn(value, name));
  if (missing.length > 0) failInput(hint || `Invalid input: missing required field(s) [${missing.join(', ')}]. Required: ${required.join(', ')}. Allowed: ${names.join(', ')}.`);
}
const readAction = (...fields) => ({ fields });

// Preserve explicit selectors and controls even on reads.
const explicitActionFields = new Set([
  'projectId', 'runId', 'runIds', 'researcher', 'researchers', 'capacity', 'factId', 'factIds',
  'submissionId', 'paperId', 'reportId', 'referenceProjects', 'referenceProjectIds',
  'cursor', 'limit', 'query', 'fields', 'status', 'role',
  'force', 'authorized', 'newMain', 'startGoal', 'researchMode', 'mode', 'toolMode', 'timeoutSeconds',
  'operatorProfile', 'answers',
]);
function neutralActionField(key, value, schema) {
  if (value === null) return true;
  if (value === false) return key === 'force' || key === 'authorized' || key === 'newMain';
  const hasType = type => schema.type === type
    || (Array.isArray(schema.type) && schema.type.includes(type))
    || schema.anyOf?.some(option => option.type === type || (Array.isArray(option.type) && option.type.includes(type)));
  if (value === '') return hasType('string');
  // An empty roster is explicit, even on another action.
  if (Array.isArray(value)) return key !== 'researchers' && value.length === 0 && hasType('array');
  return plain(value) && Object.keys(value).length === 0 && hasType('object');
}
function validateActionFields(toolName, input, allowed, required, schema) {
  // Input is the private JSON copy made by invocation(), never the caller's object.
  const properties = schema.properties;
  const readOnly = !Array.isArray(allowed);
  const names = ['action', ...(readOnly ? allowed.fields : allowed)];
  const action = typeof input.action === 'string' ? input.action : '?';
  const keys = Object.keys(input);
  const unknownKeys = keys.filter(key => !Object.hasOwn(properties, key));
  if (unknownKeys.length > 0) {
    failInput(`Invalid ${toolName}(${action}) input: unknown field(s) [${unknownKeys.join(', ')}]. Allowed fields for "${action}": ${names.join(', ')}.`);
  }
  const wrongActionKeys = [];
  for (const key of keys) {
    if (names.includes(key)) continue;
    if ((readOnly && !explicitActionFields.has(key)) || neutralActionField(key, input[key], properties[key])) {
      delete input[key];
    } else {
      wrongActionKeys.push(key);
    }
  }
  if (wrongActionKeys.length > 0) {
    failInput(`Invalid ${toolName}(${action}) input: field(s) [${wrongActionKeys.join(', ')}] are not used by action="${action}". Allowed fields for "${action}": ${names.join(', ')}.`);
  }
  const missingKeys = required.filter(name => !Object.hasOwn(input, name));
  if (missingKeys.length > 0) {
    failInput(`Invalid ${toolName}(${action}) input: missing required field(s) [${missingKeys.join(', ')}]. Required for "${action}": ${required.join(', ')}. Allowed: ${names.join(', ')}.`);
  }
}
function integer(value, min, max, hint = null) { check(Number.isInteger(value) && value >= min && value <= max, 'RESEARCH_TOOL_INVALID_INPUT', hint); }

export function invocation(value) {
  check(plain(value));
  const entries = []; let context;
  for (const key of Reflect.ownKeys(value)) {
    check(typeof key === 'string');
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    check(descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
    if (key === 'context') context = descriptor.value;
    else entries.push([key, descriptor.value]);
  }
  check(plain(context), 'HOST_CONTEXT_REQUIRED');
  // Host stamps context last. Ordinary arguments never supply identity, paths,
  // authority or a replacement context; the service still authorizes every call.
  return { input: jsonValue(Object.fromEntries(entries)), context };
}
const optional = (input, key, validate) => { if (Object.hasOwn(input, key)) validate(input[key]); };

export function validate(name, input, projects = false) {
  const actionFields = (allowed, required) => validateActionFields(name, input, allowed, required, actionSchemas[name]);
  if (name === 'math_research') {
    const actions = { run: ['problem', 'operatorProfile', 'workerTask', 'timeoutSeconds'], status: readAction('runId'), result: readAction('runId', 'factId', 'cursor', 'limit'), stop: ['runId'], setup_status: readAction('runId'), set_tool_mode: ['runId', 'role', 'toolMode'] };
    check(typeof input.action === 'string' && Object.hasOwn(actions, input.action));
    actionFields(actions[input.action], ['action', input.action === 'run' ? 'problem' : 'runId']);
    if (input.action === 'run') {
      string(input.problem, 128 * 1024, true);
      for (const key of ['operatorProfile', 'workerTask']) optional(input, key, (v) => string(v, 128 * 1024, true));
      optional(input, 'timeoutSeconds', (v) => integer(v, 60, 900));
    } else {
      id(input.runId); optional(input, 'factId', fid);
      if (input.action === 'result') factPageOptions(pageOptions(input), { factId: input.factId, code: 'RESEARCH_TOOL_INVALID_INPUT' });
      if (input.action === 'set_tool_mode') {
        check(['main', 'worker', 'verifier'].includes(input.role));
        check(['minimal', 'light', 'standard', 'full'].includes(input.toolMode));
      }
    }
  } else if (name === 'math_goal') {
    check(projects, 'PROJECT_SERVICE_REQUIRED');
    const actions = { start: ['authorized'], resume: ['newMain'], status: [], pause: [], stop: ['force'] };
    check(actionSchemas.math_goal.properties.action.enum.includes(input.action));
    const allowed = ['projectId', ...actions[input.action]];
    const required = ['action', 'projectId', ...(input.action === 'start' ? ['authorized'] : [])];
    actionFields(input.action === 'status' ? readAction(...allowed) : allowed, required);
    id(input.projectId); check(/^project-[a-z0-9]/.test(input.projectId));
    if (input.action === 'start') check(input.authorized === true);
    optional(input, 'newMain', value => check(typeof value === 'boolean'));
    optional(input, 'force', value => check(typeof value === 'boolean'));
  } else if (Object.hasOwn(refinementTools, name)) {
    check(projects, 'PROJECT_SERVICE_REQUIRED');
    const registry = refinementTools[name];
    const spec = registry.actionSpecs[input.action];
    check(typeof input.action === 'string' && Boolean(spec),
      'RESEARCH_TOOL_INVALID_INPUT',
      `Choose an action supported by ${name}.`);
    const allowedKeys = spec.fields;
    for (const key of Object.keys(registry.strictSchema.properties)) {
      if (key === 'action') continue;
      if (input[key] === null) delete input[key];
    }
    fields(input, ['action', ...allowedKeys], spec.required);
    optional(input, 'projectId', id);
    optional(input, 'researcher', value => string(value, 64, true));
    optional(input, 'baseArtifactId', id);
    optional(input, 'contentHash', v => check(typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)));
    optional(input, 'planId', v => check(typeof v === 'string' && /^rp-[a-f0-9]{64}$/.test(v)));
    optional(input, 'branchId', id);
    optional(input, 'taskId', id);
    optional(input, 'runId', id);
    optional(input, 'idempotencyKey', v => check(typeof v === 'string' && IDEMPOTENCY_KEY_RE.test(v), 'RESEARCH_TOOL_INVALID_INPUT'));
    optional(input, 'name', v => string(v, 160, true));
    optional(input, 'objective', v => string(v, 4096, true));
    optional(input, 'reason', v => string(v, 2048, false));
    optional(input, 'handoff', v => string(v, 32768, false));
    optional(input, 'workerTask', v => string(v, 64 * 1024, true));
    optional(input, 'claim', v => string(v, 4096, true));
    optional(input, 'detail', v => string(v, 16384, false));
    optional(input, 'query', v => string(v, SMALL, false));
    optional(input, 'fields', v => {
      check(Array.isArray(v) && v.length <= 32 && v.every(f => typeof f === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(f)), 'RESEARCH_TOOL_INVALID_INPUT');
    });
    optional(input, 'cursor', v => string(v, readCursorSchema.maxLength, false));
    optional(input, 'limit', v => integer(v, 1, 100));
    optional(input, 'timeoutSeconds', v => integer(v, 60, MAX_TIMER_SECONDS));
    optional(input, 'force', v => check(typeof v === 'boolean'));
    optional(input, 'factIds', v => {
      check(Array.isArray(v) && v.length > 0 && v.length <= 64 && new Set(v).size === v.length);
      v.forEach(fid);
    });
    if (input.action === 'task_create' || input.action === 'plan_save') {
      check(['replace', 'bypass', 'consolidate', 'rebuild'].includes(input.type), 'RESEARCH_TOOL_INVALID_INPUT');
      optional(input, 'constraints', v => {
        check(plain(v), 'RESEARCH_TOOL_INVALID_INPUT');
        // Normalize short method aliases cleanly before strict key check
        if (Object.hasOwn(v, 'preferMethods') && !Object.hasOwn(v, 'preferredMethods')) {
          v.preferredMethods = v.preferMethods;
          delete v.preferMethods;
        }
        if (Object.hasOwn(v, 'avoidMethods') && !Object.hasOwn(v, 'excludedMethods')) {
          v.excludedMethods = v.avoidMethods;
          delete v.avoidMethods;
        }
        const allowedConstraintKeys = Object.keys(refinementProperties.constraints.properties);
        for (const k of Object.keys(v)) {
          check(allowedConstraintKeys.includes(k), 'RESEARCH_TOOL_INVALID_INPUT');
          if (v[k] === null) delete v[k];
        }
        for (const k of ['startFactIds', 'targetFactIds', 'preserveFactIds', 'allowFactIds', 'forbidFactIds']) {
          if (Object.hasOwn(v, k)) {
            check(Array.isArray(v[k]) && v[k].length <= 128 && new Set(v[k]).size === v[k].length, 'RESEARCH_TOOL_INVALID_INPUT');
            v[k].forEach(fid);
          }
        }
        for (const k of ['preferredMethods', 'excludedMethods']) {
          if (Object.hasOwn(v, k)) {
            check(Array.isArray(v[k]) && v[k].length <= 16, 'RESEARCH_TOOL_INVALID_INPUT');
            v[k].forEach(item => string(item, 128, true));
          }
        }
      });
      optional(input, 'taskBudget', v => {
        check(plain(v), 'RESEARCH_TOOL_INVALID_INPUT');
        if (Object.hasOwn(v, 'maxWallTimeMs') && !Object.hasOwn(v, 'timeoutSeconds')) {
          if (v.maxWallTimeMs !== null) {
            integer(v.maxWallTimeMs, 60000, 7200000);
            v.timeoutSeconds = Math.round(v.maxWallTimeMs / 1000);
          }
          delete v.maxWallTimeMs;
        }
        const allowedBudgetKeys = Object.keys(refinementProperties.taskBudget.properties);
        for (const k of Object.keys(v)) {
          check(allowedBudgetKeys.includes(k), 'RESEARCH_TOOL_INVALID_INPUT');
          if (v[k] === null) delete v[k];
        }
        if (Object.hasOwn(v, 'maxRounds')) integer(v.maxRounds, 1, 64);
        if (Object.hasOwn(v, 'maxWorkers')) integer(v.maxWorkers, 1, 4);
        if (Object.hasOwn(v, 'maxFacts')) integer(v.maxFacts, 1, 512);
        if (Object.hasOwn(v, 'timeoutSeconds')) integer(v.timeoutSeconds, 60, 7200);
      });
    }
    if (input.action === 'task_transition') {
      checkRefinerTransition(input.toStatus);
      check(REFINER_TASK_STATUSES.includes(input.toStatus));
    }
    if (input.action === 'context_layer') {
      check(['L0', 'L1', 'L2', 'L3', 'L4'].includes(String(input.layer).toUpperCase()), 'RESEARCH_TOOL_INVALID_INPUT');
      if (input.layer.toUpperCase() === 'L4') {
        string(input.query, 512, true);
        optional(input, 'limit', v => integer(v, 1, 50));
      }
    }
    if (input.action === 'branch_memory_add') {
      check(['insight', 'dead_end', 'obstacle', 'handoff', 'note'].includes(input.kind), 'RESEARCH_TOOL_INVALID_INPUT');
    }
    if (input.action === 'prepare_review') {
      optional(input, 'concludingFactId', fid);
      optional(input, 'targetStatement', v => string(v, MAX_TARGET_STATEMENT_BYTES, true));
      optional(input, 'commentary', v => string(v, 16384, false));
      optional(input, 'replacementMap', v => {
        check(Array.isArray(v) && v.length <= 128, 'RESEARCH_TOOL_INVALID_INPUT');
        for (const item of v) {
          check(plain(item), 'RESEARCH_TOOL_INVALID_INPUT');
          for (const k of Object.keys(item)) {
            check(Object.keys(refinementProperties.replacementMap.items.properties).includes(k), 'RESEARCH_TOOL_INVALID_INPUT');
            if (item[k] === null) delete item[k];
          }
          fid(item.oldFactId);
          fid(item.newFactId);
          optional(item, 'relation', r => check(['exact', 'stronger', 'contextual', 'incompatible'].includes(r), 'RESEARCH_TOOL_INVALID_INPUT'));
          optional(item, 'assumptionsConfirmed', b => check(typeof b === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT'));
          optional(item, 'note', s => string(s, 2048, false));
          optional(item, 'newAssumptions', arr => { check(Array.isArray(arr) && arr.length <= 32, 'RESEARCH_TOOL_INVALID_INPUT'); arr.forEach(a => string(a, 1024, true)); });
          optional(item, 'downstreamRebuiltFactIds', arr => { check(Array.isArray(arr) && arr.length <= 64, 'RESEARCH_TOOL_INVALID_INPUT'); arr.forEach(fid); });
        }
      });
    }
    if (input.action === 'resolve_error') {
      check(['no_error', 'confirmed_error'].includes(input.outcome), 'RESEARCH_TOOL_INVALID_INPUT');
      optional(input, 'confirmRevoke', v => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT'));
    }
  } else if (name === 'math_project') {
    check(projects, 'PROJECT_SERVICE_REQUIRED');
    check(typeof input.action === 'string' && Object.hasOwn(RESEARCH_ACTION_REGISTRIES.math_project.actionSpecs, input.action));
    const spec = RESEARCH_ACTION_REGISTRIES.math_project.actionSpecs[input.action];
    const allowedSpec = spec.sideEffects ? [...spec.fields] : readAction(...spec.fields);
    actionFields(allowedSpec, spec.required);
    optional(input, 'researchMode', v => check(v === 'default' || v === 'focused'));
    if (input.action === 'resume_setup') check(typeof input.projectId === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(input.projectId));
    if (input.action === 'operator_save') {
      try { updateOperatorAnswers({}, input.answers); } catch { throw error('RESEARCH_TOOL_INVALID_INPUT'); }
      check(Object.keys(input.answers).length > 0);
    } else if (input.action === 'create') {
      string(input.problem, 128 * 1024, true); optional(input, 'title', (v) => string(v, 160, true)); optional(input, 'operatorProfile', (v) => string(v, 128 * 1024, true));
      optional(input, 'researchers', v => check(Array.isArray(v) && v.every(n => typeof n === 'string' && n.trim()) && new Set(v).size === v.length));
      optional(input, 'capacity', v => check(Number.isSafeInteger(v) && v > 0, 'POOL_INVALID_CAPACITY'));
      optional(input, 'startGoal', v => check(typeof v === 'boolean'));
      optional(input, 'referenceProjects', v => normalizeReferenceProjects(v, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' }));
    } else {
      optional(input, 'projectId', id);
      optional(input, 'researcher', v => string(v, 64, true));
      optional(input, 'factId', fid);
      if (input.action === 'attach_reference') normalizeReferenceProjects(input.referenceProjects, { selfProjectId: input.projectId, errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      if (input.action === 'detach_reference') detachReferenceProjects([], input.referenceProjectIds, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      if (input.action === 'reconcile_runs') {
        check(input.mode === 'inspect' || input.mode === 'apply');
        optional(input, 'runIds', v => {
          check(Array.isArray(v) && v.length > 0 && v.length <= 64 && new Set(v).size === v.length);
          Array.from(v).forEach(item => check(typeof item === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(item)));
        });
      }
      if (input.action === 'list') {
        optional(input, 'query', v => string(v, 256, false));
        optional(input, 'fields', v => {
          check(Array.isArray(v) && v.length <= 32 && v.every(f => typeof f === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(f)), 'RESEARCH_TOOL_INVALID_INPUT');
        });
        optional(input, 'limit', v => integer(v, 1, 64));
        optional(input, 'cursor', v => string(v, readCursorSchema.maxLength, false));
      }
      if (input.action === 'result') factPageOptions(pageOptions(input), { factId: input.factId, projectId: input.projectId, code: 'RESEARCH_TOOL_INVALID_INPUT' });
      optional(input, 'runId', id);
      optional(input, 'submissionId', id);
      optional(input, 'reportId', v => check(typeof v === 'string' && /^report-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)));
      optional(input, 'force', v => check(typeof v === 'boolean'));
      optional(input, 'paperId', id);
      optional(input, 'factIds', v => {
        check(Array.isArray(v) && v.length > 0 && v.length <= 64 && new Set(v).size === v.length);
        v.forEach(fid);
      });
      optional(input, 'language', v => check(typeof v === 'string' && v.trim().length > 0 && v.length <= 64 && LANGUAGE_NAME.test(v)));
    }
  } else if (name === 'search_arxiv_theorems') {
    const arxivHint = 'Invalid search_arxiv_theorems input: allowed fields are query (required non-empty string <=16384 bytes) and optional num_results (integer 1..100 or null) and cursor.';
    if (input.cursor === null) delete input.cursor;
    optional(input, 'cursor', v => check(typeof v === 'string' && v.length <= readCursorSchema.maxLength
      && new RegExp(readCursorSchema.pattern).test(v), 'RESEARCH_TOOL_INVALID_INPUT', arxivHint));
    fields(input, ['query', 'num_results', 'cursor'], ['query'], arxivHint); string(input.query, 16384, true, arxivHint);
    if (input.num_results === null) delete input.num_results;
    optional(input, 'num_results', (v) => integer(v, 1, 100, arxivHint));
  } else if (name === 'math_verification_report') {
    const reportHint = 'Provide {verification_report:{summary, critical_errors?, gaps?}, verdict:"correct"|"wrong", repair_hints?}. Each issue: {location, issue, reason?:"incorrect"|"incomplete"|"unresolved"|null}.';
    fields(input, ['verification_report', 'verdict', 'repair_hints'], ['verification_report', 'verdict'], reportHint);
    if (input.repair_hints === undefined || input.repair_hints === null) input.repair_hints = '';
    const report = input.verification_report;
    fields(report, ['summary', 'critical_errors', 'gaps'], ['summary'], reportHint);
    if (report.critical_errors === undefined || report.critical_errors === null) report.critical_errors = [];
    if (report.gaps === undefined || report.gaps === null) report.gaps = [];
    string(report.summary, TEXT, false, reportHint); string(input.repair_hints, TEXT, false, reportHint);
    for (const key of ['critical_errors', 'gaps']) {
      check(Array.isArray(report[key]), 'RESEARCH_TOOL_INVALID_INPUT', reportHint);
      for (const issue of report[key]) {
        fields(issue, ['location', 'issue', 'reason'], ['location', 'issue'], reportHint);
        string(issue.location, SMALL, true, reportHint); string(issue.issue, TEXT, true, reportHint);
        optional(issue, 'reason', reason => check(VERIFICATION_REASONS.includes(reason), 'RESEARCH_TOOL_INVALID_INPUT', reportHint));
      }
    }
    const issues = report.critical_errors.length + report.gaps.length;
    if (input.verdict === 'correct' && issues === 0 && input.repair_hints.trim() === '') input.repair_hints = '';
    check(input.verdict === 'correct' && issues === 0 && input.repair_hints === ''
      || input.verdict === 'wrong' && issues > 0 && input.repair_hints.trim().length > 0, 'REPORT_CONTRADICTION',
      'Report contradiction: verdict="correct" requires empty critical_errors/gaps and empty repair_hints; verdict="wrong" requires at least one issue and non-empty repair_hints.');
  }
}
