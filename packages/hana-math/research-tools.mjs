import { teamTools, teamInput, teamBase, teamReceipt, teamError, names as privateNames, capacity } from './team-tools.mjs';
import lines from './lines.generated.mjs';
import { readPages, readCursorSchema } from './read-pages.mjs';
import { MATERIAL_READ } from './material-read.mjs';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { createContextStore } from './context-service.mjs';
import { runtimeDiagnostics, runtimeRejectionInfo } from './runtime/research-runtime.mjs';
import { retireDeliveredRead } from './runtime/settled-read-delivery.mjs';
import { normalizeResearchWorkerPolicy, MAX_TIMER_SECONDS } from './worker-policy.mjs';
import { DEFAULT_PROJECT_WORKERS, MIN_PROJECT_WORKERS, MAX_PROJECT_WORKERS, MAX_WORKER_LABEL_CHARS, PROJECT_WORKER_IDS, isProjectWorkerCount, isProjectWorkerId, isWorkerRoster, normalizeWorkerLabelsInput } from './project-workers.mjs';
import { factPageOptions, validateFactPage, MODEL_TOOL_TEXT_BYTES, FACT_GET_CURSOR } from './fact-page.mjs';
import { normalizeWorkerDispatch, WORKER_DISPLAY_TITLE_GUIDANCE } from './worker-selection.mjs';
import { operatorFields, updateOperatorAnswers } from './operator-interview.mjs';
import { WORKER_CONTEXT_TOOL, WORKER_CONTEXT_SECTIONS, WORKER_CONTEXT_SYMBOL_LIMIT, validWorkerContextInput } from './worker-context.mjs';
import {
  MAX_PROJECT_REFERENCES,
  REFERENCE_READ_TOOL,
  REFERENCE_READ_ACTIONS,
  normalizeReferenceProjects,
  detachReferenceProjects,
  validateReferenceReadInput,
} from './project-references.mjs';
import {
  EXPLORE_TOOL,
  EXPLORE_ACTIONS,
  EXPLORE_APP_READ_TOOLS,
  MIN_EXPLORE_TIMEOUT_SECONDS,
  MAX_EXPLORE_TIMEOUT_SECONDS,
  validateExploreInput,
} from './explorer-service.mjs';
import { normalizeToolInput, exampleForTool, MAIN_TOOLS } from './tool-normalizer.mjs';
import { VERIFICATION_REASONS } from './verification-report.mjs';
import { REFINER_READ_TOOLS } from './refiner-session.mjs';
import { classifyToolError } from './error-catalog.mjs';
import { defineActionTool } from './action-registry.mjs';

const TEXT = 256 * 1024, SMALL = 4096, TOTAL = 1024 * 1024, ITEMS = 128;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/, FID = /^[a-f0-9]{16}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
const SUBGOAL_ID = /^sg-[a-z0-9][a-z0-9-]{0,60}$/, ANCHOR_ID = /^(?:sg-[a-z0-9][a-z0-9-]{0,60}|[a-f0-9]{16})$/;
const SUBGOAL_STATUSES = ['active', 'solved', 'abandoned', 'delegated'];
const HANDOFF_STATUSES = ['completed', 'blocked', 'needs_split'];
const SUBGOAL_ACTIONS = ['create', 'update', 'solve', 'abandon', 'reopen', 'list', 'get',
  'delegate', 'subproject_status', 'subproject_message', 'subproject_extend', 'subproject_resume', 'subproject_merge', 'subproject_abort'];
const KINDS = ['conclusion', 'example', 'counterexample', 'proof_attempt', 'dead_end', 'direction', 'obstacle', 'master_guidance', 'elaboration'];
const VERIFIED_DEFAULTS = new Set(KINDS.slice(0, 4));
const plain = (v) => v !== null && typeof v === 'object' && !isProxy(v) && !Array.isArray(v) && [null, Object.prototype].includes(Object.getPrototypeOf(v));
const error = (code) => Object.assign(new Error(code), { code });
const validationHints = new WeakMap();
function failInput(hint) { const err = error('RESEARCH_TOOL_INVALID_INPUT'); if (hint) validationHints.set(err, hint); throw err; }
function check(ok, code = 'RESEARCH_TOOL_INVALID_INPUT', hint = null) {
  if (!ok) {
    if (code === 'RESEARCH_TOOL_INVALID_INPUT' && hint) failInput(hint);
    throw error(code);
  }
}
const digest = (bytes) => createHash('sha256').update(bytes).digest('hex');
const safeCode = (cause) => typeof cause?.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(cause.code) ? cause.code : 'RESEARCH_TOOL_FAILED';
const STAGE_FILE_CAPABILITY = 'app/session.stage-file';
function isStageFileDenial(cause) {
  if (['EACCES', 'EPERM', 'ERR_ACCESS_DENIED'].includes(cause?.code)) return false;
  const permission = cause?.kind === 'permission' || ['APP_CAPABILITY_DENIED', 'CAPABILITY_DENIED', 'FORBIDDEN', 'PERMISSION_DENIED'].includes(cause?.code);
  const legacy = (cause?.code === undefined || cause.code === 'APP_HOST_ERROR') && (cause?.kind === undefined || cause.kind === 'host');
  if (!permission && !legacy) return false;
  if (cause?.capability != null) return cause.capability === STAGE_FILE_CAPABILITY;
  const message = typeof cause?.message === 'string' ? cause.message : '';
  const named = /(?:^|[^A-Za-z0-9_./-])app\/session\.stage-file(?:$|[^A-Za-z0-9_./-])/.test(message);
  return named && (permission || /denied|unauthori[sz]ed|not (?:allowed|authori[sz]ed|granted|enabled)|requires?|required|missing|未授权|未获|未开启|未允许|拒绝|需要|缺少/i.test(message));
}
function string(value, max = TEXT, nonempty = false, hint = null) {
  check(typeof value === 'string' && value.isWellFormed() && !value.includes('\0') && Buffer.byteLength(value) <= max && (!nonempty || value.trim().length > 0), 'RESEARCH_TOOL_INVALID_INPUT', hint);
}
function fields(value, names, required = names, hint = null) {
  if (!plain(value)) failInput(hint || 'Invalid input: expected a plain JSON object.');
  const unknown = Object.keys(value).filter((name) => !names.includes(name));
  if (unknown.length > 0) failInput(hint || `Invalid input: unknown field(s) [${unknown.join(', ')}]. Allowed fields: ${names.join(', ')}.`);
  const missing = required.filter((name) => !Object.hasOwn(value, name));
  if (missing.length > 0) failInput(hint || `Invalid input: missing required field(s) [${missing.join(', ')}]. Required: ${required.join(', ')}. Allowed: ${names.join(', ')}.`);
}
const ACTION_ARGUMENTS = 'Pass only the parameters for the selected action. Omit unused fields; do not fill in examples or placeholders from other actions.';
const readAction = (...fields) => ({ fields });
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
// Preserve explicit selectors and controls even on reads. Dropping e.g. workerId
// from project.status would turn a scoped request into an all-worker observation.
const explicitActionFields = new Set([
  'projectId', 'runId', 'runIds', 'workerId', 'goalId', 'generation', 'subgoalId', 'factId', 'factIds',
  'submissionId', 'paperId', 'reportId', 'referenceProjects', 'referenceProjectIds', 'dependsOnFactIds',
  'dependsOnSubgoalIds', 'extraSeedFactIds', 'cursor', 'offset', 'limit', 'query', 'fields', 'status', 'role', 'model',
  'force', 'authorized', 'newMain', 'startGoal', 'researchMode', 'restartAuthorization', 'mode', 'toolMode', 'timeoutSeconds',
  'maxAutomaticContinues', 'controlAt', 'auditAt', 'operatorProfile', 'answers', 'workerPolicy', 'workerLabels', 'enabledWorkerIds',
]);
function neutralActionField(key, value, schema) {
  if (value === null) return true;
  if (value === false) return key === 'force' || key === 'authorized' || key === 'newMain';
  const hasType = type => schema.type === type
    || (Array.isArray(schema.type) && schema.type.includes(type))
    || schema.anyOf?.some(option => option.type === type || (Array.isArray(option.type) && option.type.includes(type)));
  if (value === '') return hasType('string');
  // An empty dispatch roster explicitly pauses all slots; never ignore it on another action.
  if (Array.isArray(value)) return !['enabledWorkerIds', 'researchers', 'suspended'].includes(key) && value.length === 0 && hasType('array');
  // Empty authorization/policy objects are still explicit configuration attempts.
  return key !== 'restartAuthorization' && key !== 'workerPolicy' && plain(value)
    && Object.keys(value).length === 0 && hasType('object');
}
function actionFields(toolName, input, allowed, required, hint = null, schema = actionSchemas[toolName]) {
  // Input is the private JSON copy made by invocation(), never the caller's object.
  const properties = schema.properties;
  const readOnly = !Array.isArray(allowed);
  const names = ['action', ...(readOnly ? allowed.fields : allowed)];
  const action = typeof input.action === 'string' ? input.action : '?';
  const keys = Object.keys(input);
  const unknownKeys = keys.filter(key => !Object.hasOwn(properties, key));
  if (unknownKeys.length > 0) {
    failInput(hint || `Invalid ${toolName}(${action}) input: unknown field(s) [${unknownKeys.join(', ')}]. Allowed fields for "${action}": ${names.join(', ')}.`);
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
    failInput(hint || `Invalid ${toolName}(${action}) input: field(s) [${wrongActionKeys.join(', ')}] are not used by action="${action}". Allowed fields for "${action}": ${names.join(', ')}.`);
  }
  const missingKeys = required.filter(name => !Object.hasOwn(input, name));
  if (missingKeys.length > 0) {
    failInput(hint || `Invalid ${toolName}(${action}) input: missing required field(s) [${missingKeys.join(', ')}]. Required for "${action}": ${required.join(', ')}. Allowed: ${names.join(', ')}.`);
  }
  fields(input, names, required, hint || `Invalid ${toolName}(${action}) input: allowed fields are ${names.join(', ')}.`);
}
function integer(value, min, max, hint = null) { check(Number.isInteger(value) && value >= min && value <= max, 'RESEARCH_TOOL_INVALID_INPUT', hint); }
function fid(value, hint = null) { check(typeof value === 'string' && FID.test(value), 'RESEARCH_TOOL_INVALID_INPUT', hint); }
function id(value) { check(typeof value === 'string' && ID.test(value)); }
function predecessors(value, hint = null) { check(Array.isArray(value) && value.length <= ITEMS && new Set(value).size === value.length, 'RESEARCH_TOOL_INVALID_INPUT', hint); value.forEach(item => fid(item, hint)); }
// Inspect descriptors before reading values: never execute getters/toJSON, drop
// undefined, collapse sparse arrays, or coerce non-JSON inputs into JSON.
function jsonValue(value, { maxText = TEXT, maxTotal = TOTAL, maxItems = ITEMS, maxDepth = 6 } = {}) {
  let bytes = 0; const ancestors = new Set();
  function add(size) { bytes += size; check(bytes <= maxTotal, 'RESEARCH_TOOL_INPUT_LIMIT'); }
  function visit(v, depth) {
    check(depth <= maxDepth, 'RESEARCH_TOOL_INPUT_LIMIT');
    if (typeof v === 'string') { string(v, maxText); add(Buffer.byteLength(JSON.stringify(v))); return v; }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) { add(Buffer.byteLength(JSON.stringify(v))); return v; }
    check(!isProxy(v) && (plain(v) || Array.isArray(v)) && !ancestors.has(v));
    const array = Array.isArray(v); const keys = Reflect.ownKeys(v).filter((key) => !(array && key === 'length'));
    check(keys.length <= maxItems && (!array || v.length === keys.length), 'RESEARCH_TOOL_INPUT_LIMIT');
    ancestors.add(v); add(2 + Math.max(0, keys.length - 1));
    const entries = keys.map((key) => {
      check(typeof key === 'string'); string(key, SMALL);
      const descriptor = Object.getOwnPropertyDescriptor(v, key);
      check(descriptor.enumerable && Object.hasOwn(descriptor, 'value'));
      if (array) check(/^(0|[1-9][0-9]*)$/.test(key) && Number(key) < v.length);
      else add(Buffer.byteLength(JSON.stringify(key)) + 1);
      return [key, visit(descriptor.value, depth + 1)];
    });
    ancestors.delete(v);
    return array ? entries.map((entry) => entry[1]) : Object.fromEntries(entries);
  }
  return visit(value, 0);
}
function invocation(value) {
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
function glossary(value, fieldName = 'glossary') {
  if (value === null) return;
  const objHint = `Invalid ${fieldName}: must be null or a plain JSON object mapping symbol keys to single-line definitions.`;
  const keyHint = `Invalid ${fieldName} key: keys must be 1..128 chars without colons or control/newline characters.`;
  const valHint = `Invalid ${fieldName} value: must be a non-empty single-line string (<=4096 bytes) without control/newline characters.`;
  check(plain(value), 'RESEARCH_TOOL_INVALID_INPUT', objHint);
  for (const [key, val] of Object.entries(value)) {
    string(key, 128, true, keyHint); string(val, SMALL, true, valHint);
    check(key === key.trim() && !key.includes(':') && !/[\x00-\x1f\x7f\x85\u2028\u2029]/.test(key), 'RESEARCH_TOOL_INVALID_INPUT', keyHint);
    check(!/[\x00-\x1f\x7f\x85\u2028\u2029]/.test(val) && !val.trim().startsWith('#'), 'RESEARCH_TOOL_INVALID_INPUT', valHint);
    if (val !== val.trim()) value[key] = val.trim();
  }
}
const optional = (input, key, validate) => { if (Object.hasOwn(input, key)) validate(input[key]); };
const nullable = (validate) => (value) => { if (value !== null) validate(value); };
const pageOptions = input => Object.fromEntries(['cursor', 'limit'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
const corePagedReads = new Set(['gm_search', 'gm_get', 'fact_search', 'fact_graph_map', 'graph_neighbors',
  'fact_closure', 'fact_frontier', 'fact_pruned_search']);
const graphViews = ['all', 'dependencies', 'dependents', 'notes'];
const graphModes = ['structure', 'full'];
function validate(name, input, projects = false, declaration) {
  if (corePagedReads.has(name)) {
    if (input.cursor === null) delete input.cursor;
    optional(input, 'cursor', value => check(typeof value === 'string' && /^p[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$/.test(value),
      'RESEARCH_TOOL_INVALID_INPUT', 'Use the returned cursor with the same query or omit it to start again.'));
  }
  if (name === 'fact_graph_map' || name === 'fact_closure') {
    if (input.mode === null) delete input.mode;
    optional(input, 'mode', v => check(graphModes.includes(v), 'RESEARCH_TOOL_INVALID_INPUT', 'Choose structure or full.'));
  }
  if (name === 'math_research') {
    const actions = { run: ['problem', 'operatorProfile', 'workerTask', 'timeoutSeconds'], status: readAction('runId'), result: readAction('runId', 'factId', 'cursor', 'limit'), stop: ['runId'], setup_status: readAction('runId'), set_tool_mode: ['runId', 'role', 'toolMode'] };
    check(typeof input.action === 'string' && Object.hasOwn(actions, input.action));
    actionFields(name, input, actions[input.action], ['action', input.action === 'run' ? 'problem' : 'runId']);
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
  } else if (name === 'math_goal' || name === 'math_goal_main') {
    check(projects, 'PROJECT_SERVICE_REQUIRED');
    const actions = { start: ['authorized', 'maxAutomaticContinues', 'restartAuthorization'], resume: name === 'math_goal_main' ? [] : ['maxAutomaticContinues', 'newMain'], status: [], pause: [], stop: ['force'],
      acknowledge: ['goalId', 'generation', 'controlAt', 'auditAt'], wait: ['goalId', 'generation'],
      continue_work: ['goalId', 'generation'], complete: ['goalId', 'generation', 'factIds', 'narrative'] };
    check(typeof input.action === 'string' && Object.hasOwn(actions, input.action));
    if (name === 'math_goal_main') check(MAIN_GOAL_ACTIONS.includes(input.action));
    const exact = ['acknowledge', 'wait', 'continue_work', 'complete'].includes(input.action);
    const boundStatus = name === 'math_goal_main' && input.action === 'status';
    if (name === 'math_goal_main') {
      // A provider can populate every declared field. Only the selected action consumes it.
      for (const key of ['goalId', 'generation', 'controlAt', 'auditAt', 'force', 'factIds', 'narrative']) {
        if (!actions[input.action].includes(key)) delete input[key];
      }
      for (const key of ['controlAt', 'auditAt', 'force', 'narrative']) if (input[key] === null) delete input[key];
    }
    const allowed = ['projectId', ...actions[input.action]];
    const required = ['action', ...(boundStatus ? [] : ['projectId']),
      ...(exact ? ['goalId', 'generation'] : []), ...(input.action === 'start' ? ['authorized'] : []), ...(input.action === 'complete' ? ['factIds'] : [])];
    if (name === 'math_goal_main') fields(input, ['action', ...allowed], required);
    else actionFields(name, input, input.action === 'status' ? readAction(...allowed) : allowed, required);
    optional(input, 'projectId', value => { id(value); check(/^project-/.test(value)); });
    if (exact) { id(input.goalId); check(/^goal-/.test(input.goalId)); integer(input.generation, 1, Number.MAX_SAFE_INTEGER); }
    if (input.action === 'start') check(input.authorized === true);
    if (Object.hasOwn(input, 'restartAuthorization')) {
      const value = input.restartAuthorization;
      check(plain(value) && Reflect.ownKeys(value).length === 1 && Object.getOwnPropertyDescriptor(value, 'resume')?.enumerable === true
        && ['none', 'preserve-budget'].includes(Object.getOwnPropertyDescriptor(value, 'resume')?.value));
    }
    optional(input, 'maxAutomaticContinues', value => integer(value, 0, Number.MAX_SAFE_INTEGER));
    optional(input, 'newMain', value => check(typeof value === 'boolean'));
    optional(input, 'force', value => check(typeof value === 'boolean'));
    for (const key of ['controlAt', 'auditAt']) optional(input, key, value => integer(value, 0, Number.MAX_SAFE_INTEGER));
    if (input.action === 'acknowledge') check(Object.hasOwn(input, 'controlAt') || Object.hasOwn(input, 'auditAt'));
    if (input.action === 'complete') {
      check(Array.isArray(input.factIds) && input.factIds.length > 0 && input.factIds.length <= 64 && new Set(input.factIds).size === input.factIds.length);
      input.factIds.forEach(fid);
      optional(input, 'narrative', value => string(value, 64 * 1024, true));
    }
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
    optional(input, 'workerId', v => check(isProjectWorkerId(v)));
    optional(input, 'runId', id);
    optional(input, 'idempotencyKey', v => check(typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(v), 'RESEARCH_TOOL_INVALID_INPUT'));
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
    optional(input, 'cursor', v => string(v, 128, false));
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
        const allowedConstraintKeys = Object.keys(refinementConstraintsSchema.properties);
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
        const allowedBudgetKeys = Object.keys(refinementBudgetSchema.properties);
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
      check(input.toStatus !== 'merged' && input.toStatus !== 'saved_alternative', 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL',
        'Use decide_refinement_review with the exact reviewId and confirm:true after a separate decision by the user or Director.');
      check(['draft', 'ready', 'running', 'paused', 'validating', 'review_ready', 'abandoned', 'blocked', 'failed'].includes(input.toStatus),
        'RESEARCH_TOOL_INVALID_INPUT');
    }
    if (input.action === 'context_layer') {
      check(['L0', 'L1', 'L2', 'L3', 'L4'].includes(String(input.layer).toUpperCase()), 'RESEARCH_TOOL_INVALID_INPUT');
      optional(input, 'searchKind', v => check(['facts', 'memory'].includes(v), 'RESEARCH_TOOL_INVALID_INPUT'));
    }
    if (input.action === 'branch_memory_add') {
      check(['insight', 'dead_end', 'obstacle', 'handoff', 'note'].includes(input.kind), 'RESEARCH_TOOL_INVALID_INPUT');
    }
    if (input.action === 'run_worker') {
      normalizeWorkerDispatch(Object.fromEntries(['model', 'thinkingLevel'].filter(k => Object.hasOwn(input, k)).map(k => [k, input[k]])));
    }
    if (input.action === 'prepare_review') {
      optional(input, 'concludingFactId', fid);
      optional(input, 'targetStatement', v => string(v, 32768, true));
      optional(input, 'commentary', v => string(v, 16384, false));
      optional(input, 'replacementMap', v => {
        check(Array.isArray(v) && v.length <= 128, 'RESEARCH_TOOL_INVALID_INPUT');
        for (const item of v) {
          check(plain(item), 'RESEARCH_TOOL_INVALID_INPUT');
          for (const k of Object.keys(item)) {
            check(Object.keys(refinementReplacementItemSchema.properties).includes(k), 'RESEARCH_TOOL_INVALID_INPUT');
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
  } else if (name === 'math_project' || name === 'math_project_main') {
    check(projects, 'PROJECT_SERVICE_REQUIRED');
    const horizon = name === 'math_project_main' && Object.hasOwn(MAIN_HORIZONS, input.action);
    const spec = horizon ? MAIN_HORIZONS[input.action] : PROJECT_ACTION_REGISTRY.actionSpecs[input.action];
    check(typeof input.action === 'string' && Boolean(spec) && (name !== 'math_project_main' || MAIN_PROJECT_ACTIONS.includes(input.action)),
      'RESEARCH_TOOL_INVALID_INPUT',
      name === 'math_project_main' ? `Invalid math_project_main input: action must be one of ${MAIN_PROJECT_ACTIONS.join(', ')}.` : null);
    const allowedSpec = spec.sideEffects ? [...spec.fields] : readAction(...spec.fields);
    if (name === 'math_project_main') {
      // Providers using strict tool schemas (e.g. GPT) populate every declared field.
      // Mirror math_goal_main: discard declared fields not used by the selected action and null optionals.
      const allowedKeys = spec.fields;
      for (const key of Object.keys(mainProjectSchema.properties)) {
        if (key === 'action') continue;
        if (!allowedKeys.includes(key)) delete input[key];
      }
      for (const key of allowedKeys) {
        if (input[key] === null) delete input[key];
      }
    }
    const required = spec.required;
    actionFields(name, input, allowedSpec, required);
    optional(input, 'researchMode', v => check(v === 'default' || v === 'focused'));
    if (input.action === 'resume_setup') check(typeof input.projectId === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(input.projectId));
    if (input.action === 'operator_save') {
      try { updateOperatorAnswers({}, input.answers); } catch { throw error('RESEARCH_TOOL_INVALID_INPUT'); }
      check(Object.keys(input.answers).length > 0);
    } else if (input.action === 'create') {
      string(input.problem, 128 * 1024, true); optional(input, 'title', (v) => string(v, 160, true)); optional(input, 'operatorProfile', (v) => string(v, 128 * 1024, true));
      optional(input, 'researchers', v => check(Array.isArray(v) && v.every(n => typeof n === 'string' && n.trim()) && new Set(v).size === v.length));
      optional(input, 'capacity', v => check(Number.isSafeInteger(v) && v > 0, 'POOL_INVALID_CAPACITY'));
      optional(input, 'workerPolicy', normalizeResearchWorkerPolicy); optional(input, 'workers', v => check(isProjectWorkerCount(v)));
      if (input.workerLabels === null) delete input.workerLabels;
      if (Object.hasOwn(input, 'workerLabels')) {
        const targetCount = Object.hasOwn(input, 'workers') ? input.workers : (Array.isArray(input.workerLabels) && input.workerLabels.length > 0 ? input.workerLabels.length : DEFAULT_PROJECT_WORKERS);
        try { normalizeWorkerLabelsInput(input.workerLabels, targetCount); }
        catch (cause) { failInput(cause?.message || 'Invalid workerLabels.'); }
      }
      optional(input, 'startGoal', v => check(typeof v === 'boolean'));
      optional(input, 'referenceProjects', v => normalizeReferenceProjects(v, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' }));
    } else if (input.action === 'configure_workers') {
      id(input.projectId);
      if (input.workers === null) delete input.workers;
      if (input.workerLabels === null) delete input.workerLabels;
      if (input.enabledWorkerIds === null) delete input.enabledWorkerIds;
      check(Object.hasOwn(input, 'workers') || Object.hasOwn(input, 'workerLabels') || Object.hasOwn(input, 'enabledWorkerIds'),
        'RESEARCH_TOOL_INVALID_INPUT', 'configure_workers requires workers (1..7, append-only), workerLabels or enabledWorkerIds.');
      optional(input, 'workers', v => check(isProjectWorkerCount(v)));
      optional(input, 'enabledWorkerIds', ids => check(isWorkerRoster(ids, input.workers),
        'RESEARCH_TOOL_INVALID_INPUT', 'enabledWorkerIds must list distinct slot IDs (worker-1..N); [] pauses new dispatch.'));
      if (Object.hasOwn(input, 'workerLabels')) {
        try { normalizeWorkerLabelsInput(input.workerLabels, input.workers ?? MAX_PROJECT_WORKERS); }
        catch (cause) { failInput(cause?.message || 'Invalid workerLabels.'); }
      }
    } else {
      optional(input, 'projectId', id); optional(input, 'workerId', v => check(isProjectWorkerId(v))); optional(input, 'factId', fid);
      if (horizon) {
        optional(input, 'kind', v => check(['inspiration', 'aspiration'].includes(v)));
        optional(input, 'query', v => string(v, 512, true));
        optional(input, 'body', v => string(v, 65536, true));
        optional(input, 'source', v => string(v, 4096, true));
        optional(input, 'reviewId', v => check(typeof v === 'string' && /^dr-[a-f0-9]{12}$/.test(v)));
        optional(input, 'correctsNominationId', v => check(typeof v === 'string' && /^nomination-[a-f0-9]{32}$/.test(v)));
        optional(input, 'factIds', v => { check(Array.isArray(v) && v.length <= 32); Array.from(v).forEach(fid); });
        optional(input, 'offset', v => integer(v, 0, 1000000));
        optional(input, 'limit', v => integer(v, 1, 64));
        optional(input, 'idempotencyKey', v => check(typeof v === 'string' && !Object.hasOwn(Object.prototype, v)));
        optional(input, 'requestId', v => check(typeof v === 'string' && /^hd-[a-f0-9]{64}$/.test(v)));
      }
      if (input.action === 'set_max_rounds') integer(input.maxRounds, 0, Number.MAX_SAFE_INTEGER);
      if (input.action === 'attach_reference') normalizeReferenceProjects(input.referenceProjects, { selfProjectId: input.projectId, errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      if (input.action === 'detach_reference') detachReferenceProjects([], input.referenceProjectIds, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      if (input.action === 'reconcile_runs') {
        check(input.mode === 'inspect' || input.mode === 'apply');
        optional(input, 'runIds', v => {
          check(Array.isArray(v) && v.length > 0 && v.length <= 64 && new Set(v).size === v.length);
          Array.from(v).forEach(item => check(typeof item === 'string' && /^run-[a-z0-9][a-z0-9-]{0,59}$/.test(item)));
        });
      }
      if (input.action === 'start') normalizeWorkerDispatch(Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]])));
      if (input.action === 'worker_models') {
        optional(input, 'offset', v => integer(v, 0, Number.MAX_SAFE_INTEGER));
        optional(input, 'limit', v => integer(v, 1, 64));
      }
      if (input.action === 'list') {
        optional(input, 'query', v => string(v, 256, false));
        optional(input, 'fields', v => {
          check(Array.isArray(v) && v.length <= 32 && v.every(f => typeof f === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(f)), 'RESEARCH_TOOL_INVALID_INPUT');
        });
        optional(input, 'limit', v => integer(v, 1, 100));
        optional(input, 'cursor', v => string(v, 128, false));
      }
      if (input.action === 'result') factPageOptions(pageOptions(input), { factId: input.factId, projectId: input.projectId, code: 'RESEARCH_TOOL_INVALID_INPUT' });
      optional(input, 'runId', id);
    optional(input, 'idempotencyKey', v => check(typeof v === 'string' && IDEMPOTENCY_KEY_RE.test(v), 'RESEARCH_TOOL_INVALID_INPUT')); optional(input, 'submissionId', id);
      optional(input, 'reportId', v => check(typeof v === 'string' && /^report-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(v)));
      optional(input, 'timeoutSeconds', (v) => integer(v, 60, MAX_TIMER_SECONDS)); optional(input, 'force', v => check(typeof v === 'boolean'));
      optional(input, 'paperId', id);
      optional(input, 'factIds', v => { check(Array.isArray(v) && v.length > 0 && v.length <= 64 && new Set(v).size === v.length); Array.from(v).forEach(fid); });
      optional(input, 'language', v => check(typeof v === 'string' && v.trim().length > 0 && v.length <= 64 && LANGUAGE_NAME.test(v)));
    }
  } else if (name === 'gm_add') {
    fields(input, ['kind', 'claim', 'evidence', 'verifiable', 'glossary', 'links'], ['kind', 'claim'],
      'Invalid gm_add input: allowed fields are kind (required), claim (required), evidence (string or null), verifiable (boolean or null), glossary (object or null), links (object or null).');
    check(KINDS.includes(input.kind), 'RESEARCH_TOOL_INVALID_INPUT',
      input.kind === 'plan'
        ? `Invalid gm_add input: "plan" channel is retired; use kind="direction" for route or decomposition proposals, or math_subgoal (main only) to manage formal subgoals. Allowed kinds: ${KINDS.join(', ')}.`
        : `Invalid gm_add input: kind must be one of ${KINDS.join(', ')}.`);
    string(input.claim, TEXT, true, 'Invalid gm_add input: claim must be a non-empty string.');
    if (input.evidence === null) input.evidence = '';
    optional(input, 'evidence', (v) => string(v, TEXT, false, 'Invalid gm_add input: evidence must be a string or null.'));
    optional(input, 'verifiable', nullable((v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', 'Invalid gm_add input: verifiable must be a boolean or null.')));
    optional(input, 'glossary', (v) => glossary(v, 'glossary'));
    optional(input, 'links', nullable((v) => {
      check(plain(v), 'RESEARCH_TOOL_INVALID_INPUT', 'Invalid gm_add input: links must be null or a plain JSON object.');
      if (Object.hasOwn(v, 'subgoal') && v.subgoal !== null) {
        check(typeof v.subgoal === 'string' && SUBGOAL_ID.test(v.subgoal), 'RESEARCH_TOOL_INVALID_INPUT',
          'Invalid gm_add input: links.subgoal must be a valid sg-* subgoalId or null (never free-text).');
      }
    }));
    if (input.verifiable ?? VERIFIED_DEFAULTS.has(input.kind)) {
      string(input.evidence, TEXT, true,
        'Invalid gm_add input: verifiable kinds (conclusion, example, counterexample, proof_attempt, or verifiable:true) require non-empty string evidence; pass verifiable:false only for non-verifiable judgments.');
    }
  } else if (name === MATERIAL_READ) {
    fields(input, ['path', 'cursor'], ['path']);
    string(input.path, 128, true);
    optional(input, 'cursor', nullable(value => check(typeof value === 'string' && value.length <= readCursorSchema.maxLength
      && new RegExp(readCursorSchema.pattern).test(value), 'RESEARCH_TOOL_INVALID_INPUT')));
  } else if (name === WORKER_CONTEXT_TOOL) {
    if (input.cursor === null) delete input.cursor;
    if (input.submissionId === null) delete input.submissionId;
    if (input.section !== 'glossary' && (input.symbol == null || input.symbol === '')) delete input.symbol;
    check(validWorkerContextInput(input), 'RESEARCH_TOOL_INVALID_INPUT',
      'Invalid math_worker_context input: use {section:"assignment"}, {section:"guidance"}, {section:"review", submissionId:"..."}, or {section:"glossary", symbol:"..."}.');
  } else if (name === 'gm_search' || name === 'fact_search') {
    const limit = name === 'gm_search' ? 'limit_per_kind' : 'limit';
    const searchHint = name === 'gm_search'
      ? `Invalid gm_search input: allowed fields are query (required string <=4096 bytes), kinds (optional array of ${KINDS.join(', ')} or null; verification is audit-only and excluded), limit_per_kind (optional integer 1..128 or null), include_verified (optional boolean or null), include_folded (optional boolean or null).`
      : 'Invalid fact_search input: allowed fields are query (required string <=4096 bytes), limit (optional integer 1..128 or null).';
    fields(input, name === 'gm_search' ? ['query', limit, 'kinds', 'include_verified', 'include_folded', 'cursor'] : ['query', limit, 'cursor'], ['query'], searchHint);
    string(input.query, SMALL, false, searchHint);
    if (input[limit] === null) delete input[limit];
    optional(input, limit, (v) => integer(v, 1, ITEMS, searchHint));
    optional(input, 'kinds', nullable((v) => check(Array.isArray(v) && v.every((kind) => KINDS.includes(kind)), 'RESEARCH_TOOL_INVALID_INPUT', searchHint)));
    if (name === 'gm_search') {
      if (input.include_verified === null) delete input.include_verified;
      optional(input, 'include_verified', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', searchHint));
      if (input.include_folded === null) delete input.include_folded;
      optional(input, 'include_folded', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', searchHint));
    }
  } else if (name === 'gm_recent') {
    const recentHint = `Invalid gm_recent input: allowed optional fields are limit (integer 1..50 or null), kinds (array of ${KINDS.join(', ')} or null), author (non-empty string <=128 bytes or null), subgoal (non-empty string <=128 bytes or null), before_id (16-hex ID or null), include_verified (boolean or null), include_folded (boolean or null).`;
    fields(input, ['limit', 'kinds', 'author', 'subgoal', 'before_id', 'include_verified', 'include_folded'], [], recentHint);
    if (input.limit === null) delete input.limit;
    optional(input, 'limit', (v) => integer(v, 1, 50, recentHint));
    optional(input, 'kinds', nullable((v) => check(Array.isArray(v) && v.every((kind) => KINDS.includes(kind)), 'RESEARCH_TOOL_INVALID_INPUT', recentHint)));
    if (input.author === null) delete input.author;
    optional(input, 'author', (v) => string(v, 128, true, recentHint));
    if (input.subgoal === null) delete input.subgoal;
    optional(input, 'subgoal', (v) => string(v, 128, true, recentHint));
    if (input.before_id === null) delete input.before_id;
    optional(input, 'before_id', (v) => fid(v, recentHint));
    if (input.include_verified === null) delete input.include_verified;
    optional(input, 'include_verified', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', recentHint));
    if (input.include_folded === null) delete input.include_folded;
    optional(input, 'include_folded', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', recentHint));
  } else if (name === 'gm_get') {
    const gmGetHint = 'Invalid gm_get input: provide a 16-character lowercase hex id and optionally its continuation cursor.';
    fields(input, ['id', 'cursor'], ['id'], gmGetHint); fid(input.id, gmGetHint);
  } else if (name === 'fact_graph_map') {
    const mapHint = 'Invalid fact_graph_map input: choose structure or full, an optional cursor and a boolean include_solved_subgoals.';
    fields(input, ['include_solved_subgoals', 'mode', 'cursor'], [], mapHint);
    if (input.include_solved_subgoals === null) delete input.include_solved_subgoals;
    optional(input, 'include_solved_subgoals', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', mapHint));
  } else if (name === 'graph_neighbors') {
    const navHint = 'Invalid graph_neighbors input: anchorId (required sg-* subgoalId or 16-hex fact_id), optional view, cursor, depth (positive integer), include_folded (boolean), include_verified (boolean).';
    fields(input, ['anchorId', 'depth', 'include_folded', 'include_verified', 'view', 'cursor'], ['anchorId'], navHint);
    if (input.view === null) delete input.view;
    optional(input, 'view', v => check(graphViews.includes(v), 'RESEARCH_TOOL_INVALID_INPUT',
      'Choose all, dependencies, dependents or notes.'));
    check(typeof input.anchorId === 'string' && ANCHOR_ID.test(input.anchorId), 'RESEARCH_TOOL_INVALID_INPUT', navHint);
    if (input.depth === null) delete input.depth;
    optional(input, 'depth', (v) => check(Number.isSafeInteger(v) && v > 0, 'RESEARCH_TOOL_INVALID_INPUT', navHint));
    if (input.include_folded === null) delete input.include_folded;
    optional(input, 'include_folded', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', navHint));
    if (input.include_verified === null) delete input.include_verified;
    optional(input, 'include_verified', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', navHint));
  } else if (name === REFERENCE_READ_TOOL) {
    try {
      const normalized = validateReferenceReadInput(input, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      for (const key of Object.keys(input)) delete input[key];
      Object.assign(input, normalized);
    } catch (cause) {
      failInput(typeof cause?.message === 'string' && cause.message !== 'RESEARCH_TOOL_INVALID_INPUT'
        ? cause.message
        : `Invalid ${REFERENCE_READ_TOOL} input: action must be one of ${REFERENCE_READ_ACTIONS.join(', ')}.`);
    }
  } else if (name === EXPLORE_TOOL) {
    try {
      const normalized = validateExploreInput(input, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
      for (const key of Object.keys(input)) delete input[key];
      Object.assign(input, normalized);
    } catch (cause) {
      failInput(typeof cause?.message === 'string' && cause.message !== 'RESEARCH_TOOL_INVALID_INPUT'
        ? cause.message
        : `Invalid ${EXPLORE_TOOL} input: action must be one of ${EXPLORE_ACTIONS.join(', ')}.`);
    }
  } else if (name === 'math_subgoal_read') {
    const sgReadHint = 'Invalid math_subgoal_read input: use {action:"list", status?} or {action:"get", subgoalId:"sg-..."}.';
    check(typeof input.action === 'string' && ['list', 'get'].includes(input.action), 'RESEARCH_TOOL_INVALID_INPUT', sgReadHint);
    const subgoalIdCheck = (v) => check(typeof v === 'string' && SUBGOAL_ID.test(v), 'RESEARCH_TOOL_INVALID_INPUT', sgReadHint);
    if (input.action === 'list') {
      if (input.status === null) delete input.status;
      if (input.subgoalId === null || input.subgoalId === '') delete input.subgoalId;
      fields(input, ['action', 'status'], ['action'], sgReadHint);
      optional(input, 'status', (v) => check(typeof v === 'string' && SUBGOAL_STATUSES.includes(v), 'RESEARCH_TOOL_INVALID_INPUT', sgReadHint));
    } else {
      if (input.status === null || input.status === '') delete input.status;
      fields(input, ['action', 'subgoalId'], ['action', 'subgoalId'], sgReadHint);
      subgoalIdCheck(input.subgoalId);
    }
  } else if (name === 'math_subgoal') {
    const sgHint = 'Invalid math_subgoal input: flat subgoals only (no parentSubgoalId). Actions: create, update, solve, abandon, reopen, list, get. Persistent projects only: delegate, subproject_status, subproject_message, subproject_extend, subproject_resume, subproject_merge, subproject_abort.';
    check(typeof input.action === 'string' && SUBGOAL_ACTIONS.includes(input.action), 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
    const subgoalIdCheck = (v) => check(typeof v === 'string' && SUBGOAL_ID.test(v), 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
    const uniqueSubgoalIds = (v) => check(Array.isArray(v) && v.length <= ITEMS && v.every(item => typeof item === 'string' && SUBGOAL_ID.test(item)) && new Set(v).size === v.length, 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
    if (input.action === 'list') {
      if (input.status === null) delete input.status;
      actionFields(name, input, readAction('status'), ['action']);
      optional(input, 'status', (v) => check(typeof v === 'string' && SUBGOAL_STATUSES.includes(v), 'RESEARCH_TOOL_INVALID_INPUT', sgHint));
    } else if (input.action === 'get') {
      actionFields(name, input, readAction('subgoalId'), ['action', 'subgoalId']);
      subgoalIdCheck(input.subgoalId);
    } else if (input.action === 'create') {
      actionFields(name, input, ['subgoalId', 'title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds'], ['action', 'title']);
      string(input.title, 256, true, sgHint);
      if (input.subgoalId === null) delete input.subgoalId;
      optional(input, 'subgoalId', subgoalIdCheck);
      if (input.description === null) delete input.description;
      optional(input, 'description', (v) => string(v, 16384, false, sgHint));
      if (input.dependsOnFactIds === null) delete input.dependsOnFactIds;
      optional(input, 'dependsOnFactIds', (v) => predecessors(v, sgHint));
      if (input.dependsOnSubgoalIds === null) delete input.dependsOnSubgoalIds;
      optional(input, 'dependsOnSubgoalIds', uniqueSubgoalIds);
    } else if (input.action === 'update') {
      actionFields(name, input, ['subgoalId', 'title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds'], ['action', 'subgoalId']);
      subgoalIdCheck(input.subgoalId);
      for (const key of ['title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds']) if (input[key] === null) delete input[key];
      check(['title', 'description', 'dependsOnFactIds', 'dependsOnSubgoalIds'].some(k => Object.hasOwn(input, k)), 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
      optional(input, 'title', (v) => string(v, 256, true, sgHint));
      optional(input, 'description', (v) => string(v, 16384, false, sgHint));
      optional(input, 'dependsOnFactIds', (v) => predecessors(v, sgHint));
      optional(input, 'dependsOnSubgoalIds', uniqueSubgoalIds);
    } else if (input.action === 'solve') {
      actionFields(name, input, ['subgoalId', 'factIds'], ['action', 'subgoalId', 'factIds']);
      subgoalIdCheck(input.subgoalId);
      check(Array.isArray(input.factIds) && input.factIds.length >= 1 && input.factIds.length <= 64
        && input.factIds.every(item => typeof item === 'string' && FID.test(item))
        && new Set(input.factIds).size === input.factIds.length, 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
    } else if (input.action === 'delegate') {
      actionFields(name, input, ['subgoalId', 'extraSeedFactIds', declaration ? 'researchers' : 'workers', 'maxRounds', 'maxAutomaticContinues', 'brief'], ['action', 'subgoalId'], null, declaration);
      subgoalIdCheck(input.subgoalId);
      if (declaration) check(Array.isArray(input.researchers), 'POOL_ROSTER_REQUIRED');
      if (input.extraSeedFactIds === null) delete input.extraSeedFactIds;
      optional(input, 'extraSeedFactIds', (v) => predecessors(v, sgHint));
      if (input.workers === null) delete input.workers;
      optional(input, 'workers', (v) => integer(v, 1, 4, sgHint));
      if (input.maxRounds === null) delete input.maxRounds;
      optional(input, 'maxRounds', (v) => integer(v, 1, 32, sgHint));
      if (input.maxAutomaticContinues === null) delete input.maxAutomaticContinues;
      optional(input, 'maxAutomaticContinues', (v) => integer(v, 1, 64, sgHint));
      if (input.brief === null) delete input.brief;
      optional(input, 'brief', (v) => string(v, 16384, false, sgHint));
    } else if (input.action === 'subproject_status') {
      if (input.subgoalId === null) delete input.subgoalId;
      actionFields(name, input, readAction('subgoalId'), ['action']);
      optional(input, 'subgoalId', subgoalIdCheck);
    } else if (input.action === 'subproject_message') {
      actionFields(name, input, ['subgoalId', 'message'], ['action', 'subgoalId', 'message']);
      subgoalIdCheck(input.subgoalId);
      string(input.message, 16384, true, sgHint);
    } else if (input.action === 'subproject_extend') {
      actionFields(name, input, ['subgoalId', 'addAutomaticContinues', 'maxRounds'], ['action', 'subgoalId']);
      subgoalIdCheck(input.subgoalId);
      if (input.addAutomaticContinues === null) delete input.addAutomaticContinues;
      if (input.maxRounds === null) delete input.maxRounds;
      check(Object.hasOwn(input, 'addAutomaticContinues') || Object.hasOwn(input, 'maxRounds'), 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
      optional(input, 'addAutomaticContinues', (v) => integer(v, 1, 24, sgHint));
      optional(input, 'maxRounds', (v) => integer(v, 1, 32, sgHint));
    } else if (input.action === 'subproject_resume') {
      actionFields(name, input, ['subgoalId', 'maxAutomaticContinues'], ['action', 'subgoalId']);
      subgoalIdCheck(input.subgoalId);
      if (input.maxAutomaticContinues === null) delete input.maxAutomaticContinues;
      optional(input, 'maxAutomaticContinues', (v) => integer(v, 1, 64, sgHint));
    } else if (input.action === 'subproject_merge') {
      actionFields(name, input, ['subgoalId', 'factIds', 'mode'], ['action', 'subgoalId', 'factIds']);
      subgoalIdCheck(input.subgoalId);
      check(Array.isArray(input.factIds) && input.factIds.length >= 1 && input.factIds.length <= 64
        && input.factIds.every(item => typeof item === 'string' && FID.test(item))
        && new Set(input.factIds).size === input.factIds.length, 'RESEARCH_TOOL_INVALID_INPUT', sgHint);
      if (input.mode === null) delete input.mode;
      optional(input, 'mode', (v) => check(v === 'encapsulated' || v === 'closure', 'RESEARCH_TOOL_INVALID_INPUT', sgHint));
    } else if (input.action === 'subproject_abort') {
      actionFields(name, input, ['subgoalId', 'outcome', 'reason', 'force'], ['action', 'subgoalId', 'reason']);
      subgoalIdCheck(input.subgoalId);
      string(input.reason, 2048, true, sgHint);
      if (input.outcome === null) delete input.outcome;
      optional(input, 'outcome', (v) => check(v === 'reclaim' || v === 'abandon', 'RESEARCH_TOOL_INVALID_INPUT', sgHint));
      if (input.force === null) delete input.force;
      optional(input, 'force', (v) => check(typeof v === 'boolean', 'RESEARCH_TOOL_INVALID_INPUT', sgHint));
    } else {
      actionFields(name, input, ['subgoalId', 'reason'], ['action', 'subgoalId', 'reason']);
      subgoalIdCheck(input.subgoalId);
      string(input.reason, 2048, true, sgHint);
    }
  } else if (name === 'fact_submit') {
    fields(input, ['statement', 'proof', 'predecessors', 'glossary_introduces', 'intuition', 'source_id', 'external_refs'], ['statement', 'proof'],
      'Invalid fact_submit input: allowed fields are statement (required), proof (required), predecessors (array of 16-hex IDs or null), glossary_introduces (object or null), intuition (string or null), source_id (string or null), external_refs (array of plain objects or null).');
    string(input.statement, TEXT, true, 'Invalid fact_submit input: statement must be a non-empty string.');
    string(input.proof, TEXT, true, 'Invalid fact_submit input: proof must be a non-empty string.');
    if (Array.isArray(input.predecessors)) input.predecessors = [...new Set(input.predecessors)];
    optional(input, 'predecessors', nullable((v) => predecessors(v, 'Invalid fact_submit input: predecessors must be null or an array of 16-character lowercase hex fact IDs.')));
    optional(input, 'glossary_introduces', (v) => glossary(v, 'glossary_introduces'));
    if (input.intuition === null) input.intuition = '';
    optional(input, 'intuition', (v) => string(v, TEXT, false, 'Invalid fact_submit input: intuition must be a string or null.'));
    optional(input, 'source_id', nullable((v) => string(v, SMALL, false, 'Invalid fact_submit input: source_id must be null or a string (<=4096 bytes) referencing a global-memory finding ID.')));
    optional(input, 'external_refs', nullable((v) => check(Array.isArray(v) && v.every(plain), 'RESEARCH_TOOL_INVALID_INPUT', 'Invalid fact_submit input: external_refs must be null or an array of plain JSON objects (not bare strings).')));
  } else if (name === 'fact_get') {
    const getHint = 'Invalid fact_get input: use a 16-character lowercase hex fact_id and optional cursor (null, "start" or nextCursor).';
    fields(input, ['fact_id', 'cursor'], ['fact_id'], getHint); fid(input.fact_id, getHint);
    if (input.cursor === null) delete input.cursor;
    optional(input, 'cursor', v => check(typeof v === 'string' && FACT_GET_CURSOR.test(v), 'RESEARCH_TOOL_INVALID_INPUT', getHint));
  } else if (name === 'fact_revoke') {
    fields(input, ['fact_id', 'reason']); fid(input.fact_id); string(input.reason, SMALL, true);
  } else if (name === 'fact_prune') {
    fields(input, ['fact_ids', 'reason', 'replaced_by'], ['fact_ids', 'reason']);
    check(Array.isArray(input.fact_ids) && input.fact_ids.length >= 1 && input.fact_ids.length <= 64, 'RESEARCH_TOOL_INVALID_INPUT');
    input.fact_ids.forEach((id) => fid(id));
    string(input.reason, SMALL, true);
    if (input.replaced_by === null) delete input.replaced_by;
    else if (input.replaced_by !== undefined) {
      check(Array.isArray(input.replaced_by) && input.replaced_by.length <= 32, 'RESEARCH_TOOL_INVALID_INPUT');
      input.replaced_by.forEach((id) => fid(id));
    }
  } else if (name === 'fact_unprune') {
    fields(input, ['fact_ids', 'reason'], ['fact_ids', 'reason']);
    check(Array.isArray(input.fact_ids) && input.fact_ids.length >= 1 && input.fact_ids.length <= 64, 'RESEARCH_TOOL_INVALID_INPUT');
    input.fact_ids.forEach((id) => fid(id));
    string(input.reason, SMALL, true);
  } else if (name === 'fact_closure' || name === 'fact_prune_preview') {
    fields(input, name === 'fact_closure' ? ['fact_ids', 'mode', 'cursor'] : ['fact_ids'], ['fact_ids']);
    check(Array.isArray(input.fact_ids) && input.fact_ids.length >= 1 && input.fact_ids.length <= 64, 'RESEARCH_TOOL_INVALID_INPUT');
    input.fact_ids.forEach((id) => fid(id));
    check(new Set(input.fact_ids).size === input.fact_ids.length, 'RESEARCH_TOOL_INVALID_INPUT');
  } else if (name === 'fact_diff') {
    fields(input, ['left', 'right'], ['left', 'right']);
    for (const side of ['left', 'right']) {
      check(Array.isArray(input[side]) && input[side].length >= 1 && input[side].length <= 64, 'RESEARCH_TOOL_INVALID_INPUT');
      input[side].forEach((id) => fid(id));
      check(new Set(input[side]).size === input[side].length, 'RESEARCH_TOOL_INVALID_INPUT');
    }
  } else if (name === 'fact_frontier') {
    fields(input, ['limit', 'cursor'], []);
    if (input.limit === null) delete input.limit;
    optional(input, 'limit', (v) => integer(v, 1, 128));
  } else if (name === 'fact_pruned_search') {
    fields(input, ['query', 'limit', 'fact_id', 'cursor'], []);
    if (input.fact_id === null) delete input.fact_id;
    if (input.fact_id !== undefined) {
      fid(input.fact_id);
      check(input.query == null && input.limit == null, 'RESEARCH_TOOL_INVALID_INPUT', 'Use the full archived fact_id alone.');
    }
    if (input.query === null) delete input.query;
    if (input.limit === null) delete input.limit;
    optional(input, 'query', (v) => string(v, SMALL, false));
    optional(input, 'limit', (v) => integer(v, 1, 50));
  } else if (name === 'search_arxiv_theorems') {
    const arxivHint = 'Invalid search_arxiv_theorems input: allowed fields are query (required non-empty string <=16384 bytes) and optional num_results (integer 1..100 or null) and cursor.';
    if (input.cursor === null) delete input.cursor;
    optional(input, 'cursor', v => check(typeof v === 'string' && v.length <= readCursorSchema.maxLength
      && new RegExp(readCursorSchema.pattern).test(v), 'RESEARCH_TOOL_INVALID_INPUT', arxivHint));
    fields(input, ['query', 'num_results', 'cursor'], ['query'], arxivHint); string(input.query, 16384, true, arxivHint);
    if (input.num_results === null) delete input.num_results;
    optional(input, 'num_results', (v) => integer(v, 1, 100, arxivHint));
  } else if (name === 'math_assign') {
    fields(input, projects ? ['task', 'workerId', 'model', 'thinkingLevel', 'displayTitle', 'subgoalId', 'idempotencyKey'] : ['task', 'subgoalId'], ['task']); string(input.task, 128 * 1024, true);
    if (projects) {
      for (const key of ['workerId', 'model', 'thinkingLevel', 'displayTitle', 'idempotencyKey']) {
        if (input[key] === null) delete input[key];
      }
      optional(input, 'workerId', v => check(isProjectWorkerId(v)));
      optional(input, 'displayTitle', value => check(typeof value === 'string'));
      optional(input, 'subgoalId', value => check(value === null || (typeof value === 'string' && /^sg-[a-z0-9][a-z0-9-]{0,60}$/.test(value))));
      optional(input, 'idempotencyKey', v => check(typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/.test(v), 'RESEARCH_TOOL_INVALID_INPUT'));
      normalizeWorkerDispatch(Object.fromEntries(['model', 'thinkingLevel'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]])));
    } else if (Object.hasOwn(input, 'subgoalId')) {
      check(input.subgoalId === null, 'RESEARCH_TOOL_INVALID_INPUT');
      delete input.subgoalId;
    }
  } else if (name === 'math_local_memory') {
    const memHint = 'Use read with a limit of 1–100 and an offset, or a cursor alone. Use search with a query and a limit of 1–50. Use append with text.';
    check(['read', 'append', 'search'].includes(input.action), 'RESEARCH_TOOL_INVALID_INPUT', memHint);
    for (const key of ['offset', 'text', 'query', 'cursor', 'limit']) if (input[key] === null) delete input[key];
    if (input.action === 'read') {
      if (input.cursor !== undefined) {
        fields(input, ['action', 'cursor'], ['action', 'cursor'], memHint);
        check(typeof input.cursor === 'string' && /^n[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$/.test(input.cursor),
          'RESEARCH_TOOL_INVALID_INPUT', memHint);
      } else {
        fields(input, ['action', 'limit', 'offset'], ['action'], memHint);
        optional(input, 'limit', (v) => integer(v, 1, 100, memHint));
        optional(input, 'offset', (v) => integer(v, 0, Number.MAX_SAFE_INTEGER, memHint));
      }
    } else if (input.action === 'search') {
      fields(input, ['action', 'query', 'limit'], ['action', 'query'], memHint);
      string(input.query, SMALL, true, memHint);
      optional(input, 'limit', (v) => integer(v, 1, 50, memHint));
    } else {
      fields(input, ['action', 'text'], ['action', 'text'], memHint);
      string(input.text, TEXT, true, memHint);
    }
  } else if (name === 'math_worker_handoff') {
    const handoffHint = 'Invalid math_worker_handoff input: provide {status:"completed"|"blocked"|"needs_split", summary:"...", fact_ids?:["<16-hex>"]}. status="completed" requires non-empty fact_ids of verified facts.';
    fields(input, ['status', 'summary', 'fact_ids'], ['status', 'summary'], handoffHint);
    check(typeof input.status === 'string' && HANDOFF_STATUSES.includes(input.status), 'RESEARCH_TOOL_INVALID_INPUT', handoffHint);
    string(input.summary, TEXT, true, handoffHint);
    if (input.fact_ids === null || input.fact_ids === undefined) {
      delete input.fact_ids;
    } else {
      check(Array.isArray(input.fact_ids) && input.fact_ids.length <= 32 && new Set(input.fact_ids).size === input.fact_ids.length,
        'RESEARCH_TOOL_INVALID_INPUT', handoffHint);
      input.fact_ids.forEach(item => fid(item, handoffHint));
    }
    if (input.status === 'completed') {
      check(Array.isArray(input.fact_ids) && input.fact_ids.length > 0, 'RESEARCH_TOOL_INVALID_INPUT',
        'Invalid math_worker_handoff input: status="completed" requires non-empty fact_ids citing verified project facts; submit proofs via fact_submit first or use status="blocked"/"needs_split".');
    }
  } else if (name === 'math_verification_report') {
    const reportHint = 'Invalid math_verification_report input: provide {verification_report:{summary, critical_errors?, gaps?}, verdict:"correct"|"wrong", repair_hints?}. Each issue: {location, issue, reason?:"incorrect"|"incomplete"|"unresolved"|null}.';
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

const str = (max = TEXT, nonempty = false) => ({ type: 'string', maxLength: max, ...(nonempty ? { minLength: 1 } : {}) });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const nil = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const list = (items) => ({ type: 'array', maxItems: ITEMS, items });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const fidSchema = { type: 'string', pattern: FID.source };
const idSchema = { type: 'string', pattern: ID.source };
const dictionary = { type: 'object', maxProperties: ITEMS, additionalProperties: true, description: 'Preserve the JSON dictionary verbatim; execution checks UTF-8, item count, depth and total size.' };
const glossarySchema = {
  ...nil({ type: 'object', maxProperties: ITEMS, propertyNames: { type: 'string', maxLength: 128, pattern: '^[^:\\x00-\\x1f\\x7f\\x85\\u2028\\u2029]+$' }, additionalProperties: str(SMALL, true) }),
  description: 'Optional symbol-to-definition map (or null). Keys are trimmed non-empty strings without colons or control characters; values are single-line strings without newlines or control characters.',
};
const runProperties = { action: { const: 'run' }, problem: str(128 * 1024, true), operatorProfile: str(128 * 1024, true), workerTask: str(128 * 1024, true), timeoutSeconds: int(60, 900) };
const pagingProperties = { cursor: { type: 'string', minLength: 1, maxLength: 1024, pattern: '^[A-Za-z0-9_-]+$', description: 'Opaque continuation from the same project/asOf observation; not an authority token.' }, limit: int(1, 64) };
// A single nullable enum avoids the Host validator coercing '', 0 or false to null in anyOf.
const reportIssue = obj({ location: str(SMALL, true), issue: str(TEXT, true),
  reason: { type: ['string', 'null'], enum: [...VERIFICATION_REASONS, null],
    description: 'incorrect: identified error; incomplete: missing step or premise; unresolved: insufficient review evidence, not a refutation. Null if unclassified.' },
}, ['location', 'issue']);
const contextSymbol = { type: ['string', 'null'], maxLength: WORKER_CONTEXT_SYMBOL_LIMIT, description: 'Only for glossary. Omit for assignment and guidance.' };
const sgIdSchema = { type: 'string', pattern: SUBGOAL_ID.source };
const anchorIdSchema = { type: 'string', pattern: ANCHOR_ID.source, description: 'Target subgoalId (sg-*) or 16-character lowercase hex fact_id.' };
const subgoalStatusSchema = { type: 'string', enum: SUBGOAL_STATUSES };
const factIdListSchema = list(fidSchema);
const subgoalIdListSchema = list(sgIdSchema);
const coreCursor = { type: ['string', 'null'], pattern: '^p[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$' };
const graphMode = { type: ['string', 'null'], enum: [...graphModes, null] };
const schemas = {
  math_research: obj({ ...runProperties, action: { type: 'string', enum: ['run', 'status', 'result', 'stop', 'setup_status', 'set_tool_mode'] }, runId: idSchema, factId: fidSchema, ...pagingProperties, role: { type: 'string', enum: ['main', 'worker', 'verifier'] }, toolMode: { type: 'string', enum: ['minimal', 'light', 'standard', 'full'] } }, ['action']),
  gm_add: obj({ kind: { type: 'string', enum: KINDS }, claim: str(TEXT, true), evidence: { ...nil(str()), description: 'Proof or construction text (string or null). Required non-empty for conclusion, example, counterexample, proof_attempt, or verifiable:true.' }, verifiable: { type: ['boolean', 'null'] }, glossary: glossarySchema, links: nil(dictionary) }, ['kind', 'claim']),
  [WORKER_CONTEXT_TOOL]: obj({ cursor: readCursorSchema, submissionId: nil({ type: 'string', pattern: '^submission-[0-9a-f-]{36}$' }), section: { type: 'string', enum: WORKER_CONTEXT_SECTIONS }, symbol: contextSymbol }, ['section']),
  gm_search: obj({ cursor: coreCursor, query: str(SMALL), kinds: nil(list({ type: 'string', enum: KINDS })), limit_per_kind: nil(int(1, ITEMS)), include_verified: { type: ['boolean', 'null'], description: 'Include entries already promoted and marked verified (default false).' }, include_folded: { type: ['boolean', 'null'], description: 'Include entries attached to solved or abandoned subgoals (default false).' } }, ['query']),
  gm_recent: obj({ limit: nil(int(1, 50)), kinds: nil(list({ type: 'string', enum: KINDS })), author: nil(str(128, true)), subgoal: nil(str(128, true)), before_id: nil({ ...fidSchema, minLength: 16, maxLength: 16 }), include_verified: { type: ['boolean', 'null'], description: 'Include entries already marked verified (default false).' }, include_folded: { type: ['boolean', 'null'], description: 'Include entries attached to solved or abandoned subgoals (default false).' } }, []),
  gm_get: obj({ cursor: coreCursor, id: { ...fidSchema, minLength: 16, maxLength: 16 } }, ['id']),
  fact_graph_map: obj({ cursor: coreCursor, mode: graphMode, include_solved_subgoals: { type: ['boolean', 'null'], description: 'Also include compact solved-subgoal summaries (default false).' } }, []),
  graph_neighbors: obj({ cursor: coreCursor, anchorId: anchorIdSchema, view: { type: ['string', 'null'], enum: [...graphViews, null] }, depth: { type: ['integer', 'null'], minimum: 1, description: 'Maximum number of hops from the starting point. Defaults to 1.' }, include_folded: { type: ['boolean', 'null'], description: 'Include solved/abandoned subgoals and their folded local memories (default false).' }, include_verified: { type: ['boolean', 'null'], description: 'Include global-memory entries already marked verified (default false).' } }, ['anchorId']),
  math_subgoal_read: obj({
    action: { type: 'string', enum: ['list', 'get'], description: 'Read-only subgoal action: list or get.' },
    subgoalId: nil(sgIdSchema),
    status: nil(subgoalStatusSchema),
  }, ['action']),
  math_subgoal: obj({ action: { type: 'string', enum: SUBGOAL_ACTIONS }, subgoalId: nil(sgIdSchema), title: nil(str(256, true)), description: nil(str(16384)), dependsOnFactIds: nil(factIdListSchema), dependsOnSubgoalIds: nil(subgoalIdListSchema), factIds: nil({ type: 'array', minItems: 1, maxItems: 64, items: fidSchema }), reason: nil(str(2048, true)), status: nil(subgoalStatusSchema), extraSeedFactIds: nil(factIdListSchema), workers: nil(int(1, 4)), maxRounds: nil(int(1, 32)), maxAutomaticContinues: nil(int(1, 64)), brief: nil(str(16384)), message: nil(str(16384, true)), addAutomaticContinues: nil(int(1, 24)), mode: nil({ type: 'string', enum: ['encapsulated', 'closure'] }), outcome: nil({ type: 'string', enum: ['reclaim', 'abandon'] }), force: { type: ['boolean', 'null'] } }, ['action']),
  [REFERENCE_READ_TOOL]: obj({
    cursor: readCursorSchema,
    action: { type: 'string', enum: REFERENCE_READ_ACTIONS, description: 'Read-only action.' },
    projectId: nil({ ...str(128, true), description: 'Mounted project-... ID or mounted label (omit if only 1 mounted).' }),
    query: nil(str(SMALL, true)),
    factId: nil({ ...fidSchema, minLength: 16, maxLength: 16 }),
    anchorId: nil(anchorIdSchema),
    id: nil({ ...fidSchema, minLength: 16, maxLength: 16 }),
    depth: nil({ type: 'integer', enum: [1, 2] }),
    limit: nil(int(1, 50)),
    limitPerKind: nil(int(1, 25)),
    kinds: nil(list({ type: 'string', enum: ['finding', ...KINDS, 'idea'] })),
    author: nil(str(128, true)),
    subgoal: nil(sgIdSchema),
    beforeId: nil({ ...fidSchema, minLength: 16, maxLength: 16 }),
    includeSolvedSubgoals: nil({ type: 'boolean' }),
    includeVerified: nil({ type: 'boolean' }),
    includeFolded: nil({ type: 'boolean' }),
  }, ['action']),
  [EXPLORE_TOOL]: obj({
    action: { type: 'string', enum: EXPLORE_ACTIONS },
    exploreId: nil({ ...idSchema, pattern: '^exp-[a-z0-9][a-z0-9-]{0,60}$' }),
    task: nil(str(128 * 1024, true)),
    label: nil(str(128, true)),
    subgoalId: nil({ type: 'string', pattern: '^sg-[a-z0-9][a-z0-9-]{0,60}$' }),
    model: nil(obj({ provider: str(256, true), id: str(256, true) })),
    thinkingLevel: nil(str(128, true)),
    timeoutSeconds: nil(int(MIN_EXPLORE_TIMEOUT_SECONDS, MAX_EXPLORE_TIMEOUT_SECONDS)),
  }, ['action']),
  fact_submit: obj({ statement: str(TEXT, true), proof: { ...str(TEXT, true), description: 'Complete proof text. Include every external citation needed by the verifier with precise theorem, hypotheses and source locator.' }, predecessors: nil(list(fidSchema)), glossary_introduces: glossarySchema, intuition: nil(str()),
    source_id: { ...nil(str(SMALL)), description: 'Optional global memory finding ID being promoted (not an arXiv ID).' },
    external_refs: { ...nil(list(dictionary)), description: 'Optional mutable bibliography metadata (excluded from fact_id). Illustrative entry only: {"key":"HL26","authors":["Han","Liu"],"title":"...","arxiv":"2603.03817","year":2026,"cited_for":"Theorem 1.2"}. Also cite in proof text; metadata is not supplied to the verifier.' } }, ['statement', 'proof']),
  fact_search: obj({ cursor: coreCursor, query: str(SMALL), limit: nil(int(1, ITEMS)) }, ['query']),
  fact_get: obj({
    fact_id: { ...fidSchema, minLength: 16, maxLength: 16 },
    cursor: { ...nil({ type: 'string', pattern: FACT_GET_CURSOR.source }),
      description: 'Null/omit for full fact. Use "start" to join markdownFragment in byte order, following nextCursor to null. Never mix versions (Markdown SHA-256). complete means this page alone is the whole fact.' },
  }, ['fact_id']),
  fact_revoke: obj({ fact_id: fidSchema, reason: str(SMALL, true) }),
  fact_prune: obj({ fact_ids: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema }, reason: str(SMALL, true), replaced_by: nil({ type: 'array', maxItems: 32, items: fidSchema }) }, ['fact_ids', 'reason']),
  fact_unprune: obj({ fact_ids: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema }, reason: str(SMALL, true) }, ['fact_ids', 'reason']),
  fact_closure: obj({ cursor: coreCursor, mode: graphMode, fact_ids: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema } }, ['fact_ids']),
  fact_diff: obj({ left: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema }, right: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema } }, ['left', 'right']),
  fact_prune_preview: obj({ fact_ids: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema } }, ['fact_ids']),
  fact_frontier: obj({ cursor: coreCursor, limit: nil(int(1, 128)) }, []),
  fact_pruned_search: obj({ cursor: coreCursor, fact_id: nil(fidSchema), query: nil(str(SMALL)), limit: nil(int(1, 50)) }, []),
  search_arxiv_theorems: obj({ cursor: readCursorSchema, query: str(16384, true), num_results: nil(int(1, 100)) }, ['query']),
  math_assign: obj({ task: str(128 * 1024, true) }),
  math_local_memory: obj({ action: { type: 'string', enum: ['read', 'append', 'search'], description: 'Use only the fields for the selected action.' },
    text: { type: ['string', 'null'], maxLength: TEXT }, query: { type: ['string', 'null'], maxLength: SMALL },
    cursor: { type: ['string', 'null'], pattern: '^n[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$' },
    limit: { ...int(1, 100), type: ['integer', 'null'], description: 'Number of notes requested. For read use 1–100, default 20. For search use 1–50, default 10.' }, offset: { ...int(0, Number.MAX_SAFE_INTEGER), type: ['integer', 'null'] } }, ['action']),
  math_worker_handoff: obj({
    status: { type: 'string', enum: HANDOFF_STATUSES, description: 'completed (subgoal proved with verified fact_ids), blocked (dead end / obstruction), or needs_split (subgoal oversized).' },
    summary: { ...str(TEXT, true), description: 'Give the mathematical result and its scope, or describe what prevented completion. Preserve the conditions that matter to the next researcher.' },
    fact_ids: { ...nil({ type: 'array', maxItems: 32, items: fidSchema }), description: 'Verified 16-hex fact_ids proving the subgoal (required non-empty for status="completed"; optional for blocked/needs_split).' },
  }, ['status', 'summary']),
  math_verification_report: obj({ verification_report: obj({ summary: str(), critical_errors: list(reportIssue), gaps: list(reportIssue) }), verdict: { type: 'string', enum: ['correct', 'wrong'] }, repair_hints: str() }),
  [MATERIAL_READ]: obj({ path: str(128, true), cursor: readCursorSchema }, ['path']),
};
const workerPolicySchema = { ...obj({ maxRounds: int(0, Number.MAX_SAFE_INTEGER), roundTimeoutSeconds: int(1, MAX_TIMER_SECONDS),
  roundDelaySeconds: { type: 'number', minimum: 0, maximum: MAX_TIMER_SECONDS }, maxConsecutiveFailures: int(0, Number.MAX_SAFE_INTEGER) }, []),
  description: 'Round policy: maxRounds (0=unlimited), roundTimeoutSeconds (default 14400), roundDelaySeconds (default 5), maxConsecutiveFailures (default 5). Round timeout is not a total-run cap.' };
const dispatchProperties = { model: obj({ provider: str(256, true), id: str(256, true) }), thinkingLevel: str(128, true) };
const workersSchema = { ...int(MIN_PROJECT_WORKERS, MAX_PROJECT_WORKERS), description: `Logical worker count (1..7, default ${DEFAULT_PROJECT_WORKERS}): worker-1..worker-N (append-only expandable via configure_workers).` };
const workerLabelValueSchema = { type: ['string', 'null'], maxLength: MAX_WORKER_LABEL_CHARS * 4 };
const workerLabelsSchema = {
  anyOf: [
    { type: 'object', additionalProperties: false, properties: Object.fromEntries(PROJECT_WORKER_IDS.map(k => [k, workerLabelValueSchema])) },
    { type: 'array', maxItems: MAX_PROJECT_WORKERS, items: workerLabelValueSchema },
    { type: 'null' },
  ],
  description: 'create/configure_workers only. Optional human-readable names per slot (object {"worker-1":"Main Prover"} or array ["Main Prover","Scout"]; null/"" clears).',
};
const operatorProfileSchema = { ...str(128 * 1024, true), description: 'Optional plain-text OPERATOR.md snapshot (write per-worker model/thinkingLevel preferences, worker roster, or constraints as prose/markdown here; do not pass workerRoster/model to create). Omit to inherit saved operator preferences.' };
const problemSchema = { ...str(128 * 1024, true), description: 'Original mathematical problem statement.' };
const workerIdSchema = { type: 'string', enum: PROJECT_WORKER_IDS };
const LANGUAGE_NAME = /^[^\x00-\x1f\x7f\x85\u2028\u2029]{1,64}$/;
const languageSchema = { type: 'string', minLength: 1, maxLength: 64, description: 'Narrative language (default English).' };
const operatorAnswersSchema = { ...obj(Object.fromEntries(operatorFields.map(key => [key, nil(key === 'spendWarningUsd'
  ? { type: 'number', minimum: 0, description: 'USD warning only.' }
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
  description: `1..${MAX_PROJECT_REFERENCES} existing Hana Math projects mounted read-only (visible to Main/Workers/Explorer; invisible to Verifier).`,
};
const referenceProjectIdsSchema = {
  type: 'array',
  minItems: 1,
  maxItems: MAX_PROJECT_REFERENCES,
  items: { ...idSchema, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' },
};
const PROJECT_ACTION_REGISTRY = defineActionTool({
  name: 'math_project',
  description: 'Manage Hana Math projects',
  properties: {
    answers: { ...operatorAnswersSchema, description: 'operator_save only.' },
    problem: problemSchema,
    title: { ...str(160, true), description: 'create only. Optional short project title for session naming and dashboard display; omitted auto-extracts from problem.' },
    operatorProfile: operatorProfileSchema,
    workerPolicy: workerPolicySchema,
    maxRounds: int(0, Number.MAX_SAFE_INTEGER),
    researchers: privateNames, capacity,
    workers: workersSchema,
    workerLabels: workerLabelsSchema,
    enabledWorkerIds: { type: ['array', 'null'], maxItems: MAX_PROJECT_WORKERS, items: workerIdSchema,
      description: 'configure_workers only. Replace the list for new assignments and starts with distinct slot IDs. [] pauses dispatch without stopping runs. Omit to preserve choices and enable added slots.' },
    researchMode: { type: 'string', enum: ['default', 'focused'], description: 'Optional on create; required for set_research_mode from any external assistant session. default: explore routes; focused: concentrate on the best route.' },
    startGoal: { type: 'boolean', description: 'create only (default true).' },
    referenceProjects: referenceProjectsSchema,
    referenceProjectIds: { ...referenceProjectIdsSchema, description: 'detach_reference only.' },
    model: { ...dispatchProperties.model, description: 'start only.' },
    thinkingLevel: { ...dispatchProperties.thinkingLevel, description: 'start only.' },
    projectId: idSchema,
    workerId: workerIdSchema,
    runId: { ...idSchema, description: 'recheck, verification_reads only.' },
    runIds: { type: 'array', minItems: 1, maxItems: 64, items: { ...idSchema, pattern: '^run-[a-z0-9][a-z0-9-]{0,59}$' }, description: 'reconcile_runs only.' },
    submissionId: { ...idSchema, description: 'verification_reads only.' },
    timeoutSeconds: { ...int(60, 900), description: 'start only.' },
    force: { type: 'boolean', description: 'stop only.' },
    factId: { ...fidSchema, description: 'result only (returns one complete fact).' },
    cursor: { ...pagingProperties.cursor, description: 'result and list only. Opaque continuation cursor.' },
    limit: { ...pagingProperties.limit, description: 'result, list, and worker_models only (1..64); omit on status/doctor/graph.' },
    query: { ...str(256, false), description: 'list only. Case-insensitive substring filter.' },
    fields: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' }, description: 'list only. Field projection.' },
    offset: { ...int(0, Number.MAX_SAFE_INTEGER), description: 'worker_models only; omit on status/result.' },
    paperId: { ...idSchema, description: 'finalize only.' },
    factIds: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema, description: 'finalize only.' },
    language: { ...languageSchema, description: 'summary only. Narrative language (default English).' },
    reportId: { ...idSchema, description: 'summary_status, summary_result, summary_stop only.' },
    idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$' },
    mode: { type: 'string', enum: ['inspect', 'apply'] },
  },
  actions: {
    operator_read: { optional: [], sideEffects: false, example: { action: 'operator_read' } },
    operator_save: { required: ['answers'], sideEffects: true, example: { action: 'operator_save', answers: { language: 'English' } } },
    ipc_usage: { required: ['projectId'], sideEffects: false, example: { action: 'ipc_usage', projectId: 'project-1' } },
    set_max_rounds: { required: ['projectId', 'maxRounds'], sideEffects: true, example: { action: 'set_max_rounds', projectId: 'project-1', maxRounds: 8 } },
    set_research_mode: { required: ['projectId', 'researchMode'], sideEffects: true, example: { action: 'set_research_mode', projectId: 'project-1', researchMode: 'focused' } },
    configure_workers: { required: ['projectId'], optional: ['workers', 'workerLabels', 'enabledWorkerIds'], sideEffects: true, example: { action: 'configure_workers', projectId: 'project-1', workers: 2, enabledWorkerIds: ['worker-1'] } },
    attach_reference: { required: ['projectId', 'referenceProjects'], sideEffects: true, example: { action: 'attach_reference', projectId: 'project-1', referenceProjects: [{ projectId: 'project-ref' }] } },
    detach_reference: { required: ['projectId', 'referenceProjectIds'], sideEffects: true, example: { action: 'detach_reference', projectId: 'project-1', referenceProjectIds: ['project-ref'] } },
    create: { required: ['problem'], optional: ['title', 'operatorProfile', 'workerPolicy', 'researchers', 'capacity', 'workers', 'workerLabels', 'researchMode', 'startGoal', 'referenceProjects'], sideEffects: true, example: { action: 'create', problem: 'Prove theorem statement.' } },
    resume_setup: { required: ['projectId'], sideEffects: true, example: { action: 'resume_setup', projectId: 'project-1' } },
    list: { optional: ['query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'list' } },
    status: { optional: ['projectId'], sideEffects: false, example: { action: 'status', projectId: 'project-1' } },
    start: { required: ['projectId'], optional: ['workerId', 'timeoutSeconds', 'model', 'thinkingLevel', 'idempotencyKey'], sideEffects: true, example: { action: 'start', projectId: 'project-1', workerId: 'worker-1' } },
    stop: { required: ['projectId'], optional: ['workerId', 'force'], sideEffects: true, example: { action: 'stop', projectId: 'project-1' } },
    result: { required: ['projectId'], optional: ['factId', 'cursor', 'limit'], sideEffects: false, example: { action: 'result', projectId: 'project-1', limit: 20 } },
    graph: { required: ['projectId'], sideEffects: false, example: { action: 'graph', projectId: 'project-1' } },
    dashboard_snapshot: { required: ['projectId'], sideEffects: false, example: { action: 'dashboard_snapshot', projectId: 'project-1' } },
    dashboard_overview: { required: ['projectId'], sideEffects: false, example: { action: 'dashboard_overview', projectId: 'project-1' } },
    dashboard_follow: { required: ['projectId'], sideEffects: true, example: { action: 'dashboard_follow', projectId: 'project-1' } },
    dashboard_unfollow: { required: ['projectId'], sideEffects: true, example: { action: 'dashboard_unfollow', projectId: 'project-1' } },
    worker_models: { required: ['projectId'], optional: ['offset', 'limit'], sideEffects: false, example: { action: 'worker_models', projectId: 'project-1' } },
    doctor: { required: ['projectId'], sideEffects: false, example: { action: 'doctor', projectId: 'project-1' } },
    recheck: { required: ['projectId', 'workerId', 'runId'], sideEffects: true, example: { action: 'recheck', projectId: 'project-1', workerId: 'worker-1', runId: 'run-1' } },
    reconcile_runs: { required: ['projectId', 'mode'], optional: ['runIds'], sideEffects: true, example: { action: 'reconcile_runs', projectId: 'project-1', mode: 'inspect' } },
    verification_reads: { required: ['projectId', 'runId', 'submissionId'], sideEffects: false, example: { action: 'verification_reads', projectId: 'project-1', runId: 'run-1', submissionId: 'sub-1' } },
    finalize: { required: ['projectId'], optional: ['paperId', 'factIds'], sideEffects: true, example: { action: 'finalize', projectId: 'project-1' } },
    summary: { required: ['projectId'], optional: ['language'], sideEffects: true, example: { action: 'summary', projectId: 'project-1', language: 'English' } },
    summary_status: { required: ['projectId', 'reportId'], sideEffects: false, example: { action: 'summary_status', projectId: 'project-1', reportId: 'report-00000000-0000-0000-0000-000000000000' } },
    summary_result: { required: ['projectId', 'reportId'], sideEffects: false, example: { action: 'summary_result', projectId: 'project-1', reportId: 'report-00000000-0000-0000-0000-000000000000' } },
    summary_stop: { required: ['projectId', 'reportId'], sideEffects: true, example: { action: 'summary_stop', projectId: 'project-1', reportId: 'report-00000000-0000-0000-0000-000000000000' } },
  },
});
const projectSchema = PROJECT_ACTION_REGISTRY.rawSchema;
const goalIdentity = { projectId: { ...idSchema, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' },
  goalId: { ...idSchema, pattern: '^goal-[a-z0-9][a-z0-9-]{0,59}$' }, generation: int(1, Number.MAX_SAFE_INTEGER) };
const restartAuthorizationSchema = obj({ resume: { type: 'string', enum: ['none', 'preserve-budget'] } });
const completionNarrativeSchema = { ...str(64 * 1024, true), description: 'Optional concise RESEARCH_NARRATIVE.md handoff summary written on completion for downstream paper editing.' };
const goalSchema = obj({ action: { type: 'string', enum: ['start', 'resume', 'status', 'pause', 'stop', 'acknowledge', 'wait', 'continue_work', 'complete'] },
  ...goalIdentity, authorized: { const: true }, maxAutomaticContinues: int(0, Number.MAX_SAFE_INTEGER), newMain: { type: 'boolean' }, restartAuthorization: restartAuthorizationSchema, force: { type: 'boolean' }, controlAt: int(0, Number.MAX_SAFE_INTEGER), auditAt: int(0, Number.MAX_SAFE_INTEGER),
  factIds: { type: 'array', minItems: 1, maxItems: 64, items: fidSchema }, narrative: completionNarrativeSchema }, ['action', 'projectId']);
const MAIN_HORIZONS = {
  horizons_search: { action: 'search', required: ['query'], fields: ['projectId', 'query', 'kind'] },
  horizons_nominate: { action: 'nominate', required: ['body', 'idempotencyKey'], fields: ['projectId', 'body', 'source', 'idempotencyKey', 'correctsNominationId', 'reviewId', 'factIds'], sideEffects: true },
  horizons_reviews: { action: 'reviews', required: [], fields: ['projectId', 'reviewId', 'offset', 'limit'] },
  horizons_reply: { action: 'reply', required: ['requestId', 'body'], fields: ['projectId', 'requestId', 'body', 'idempotencyKey'], sideEffects: true },
};
const MAIN_PROJECT_ACTIONS = ['status', 'start', 'stop', 'worker_models', 'doctor', 'result', ...Object.keys(MAIN_HORIZONS)];
const mainProjectSchema = obj({
  action: { type: 'string', enum: MAIN_PROJECT_ACTIONS },
  projectId: nil(idSchema),
  query: nil(str(512, true)),
  kind: nil({ type: 'string', enum: ['inspiration', 'aspiration'] }),
  body: nil(str(65536, true)),
  source: nil(str(4096, true)),
  requestId: { ...nil({ type: 'string', pattern: '^hd-[a-f0-9]{64}$' }), description: 'horizons_reply to the original requester only.' },
  correctsNominationId: nil({ type: 'string', pattern: '^nomination-[a-f0-9]{32}$' }),
  reviewId: { ...nil({ type: 'string', pattern: '^dr-[a-f0-9]{12}$' }), description: 'Read one project snapshot instead of a list, or cite it in a nomination.' },
  factIds: nil({ type: 'array', maxItems: 32, items: fidSchema }),
  workerId: nil(workerIdSchema),
  model: { ...nil(dispatchProperties.model), description: 'start only; null for other actions.' },
  thinkingLevel: { ...nil(dispatchProperties.thinkingLevel), description: 'start only; null for other actions.' },
  timeoutSeconds: { ...nil(int(60, 900)), description: 'start only; null for other actions.' },
  force: { type: ['boolean', 'null'], description: 'stop only; null for other actions.' },
  factId: { ...nil(fidSchema), description: 'result only (returns one complete fact); null for other actions.' },
  cursor: { ...nil(pagingProperties.cursor), description: 'result only; null for other actions.' },
  limit: { ...nil(pagingProperties.limit), description: 'result, worker_models and horizons_reviews lists (1..64); null otherwise.' },
  offset: { ...nil(int(0, Number.MAX_SAFE_INTEGER)), description: 'worker_models and horizons_reviews lists (0..1000000 for reviews); null otherwise.' },
  idempotencyKey: { ...nil({ type: 'string', pattern: IDEMPOTENCY_KEY_RE.source }), description: 'Reuse the same key only when retrying the same request.' },
}, ['action']);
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
  maxWorkers: { ...nil(int(1, 4)), description: 'Concurrent workers per refinement task. Default: 2.' },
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
    toStatus: { type: 'string', enum: ['draft', 'ready', 'running', 'paused', 'validating', 'review_ready', 'abandoned', 'blocked', 'failed'] },
    status: str(32, true),
    reason: str(2048, false),
    handoff: str(32768, false),
    layer: { type: 'string', enum: ['L0', 'L1', 'L2', 'L3', 'L4'] },
    query: str(SMALL, false),
    fields: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' } },
    cursor: str(128, false),
    limit: int(1, 100),
    searchKind: { type: 'string', enum: ['facts', 'memory'] },
    kind: { type: 'string', enum: ['insight', 'dead_end', 'obstacle', 'handoff', 'note'] },
    claim: str(4096, true),
    detail: str(16384, false),
    workerId: workerIdSchema,
    workerTask: str(64 * 1024, true),
    runId: { ...idSchema, description: 'stop_worker: use a runId from task_get (task.activeWorkerRuns).' },
    timeoutSeconds: int(60, MAX_TIMER_SECONDS),
    model: dispatchProperties.model,
    thinkingLevel: dispatchProperties.thinkingLevel,
    force: { type: 'boolean' },
    targetStatement: str(32768, true),
    concludingFactId: fidSchema,
    replacementMap: { type: 'array', maxItems: 128, items: refinementReplacementItemSchema },
    commentary: str(16384, false),
    outcome: { type: 'string', enum: ['no_error', 'confirmed_error'] },
    confirmRevoke: { type: 'boolean' },
    idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$' },
  },
  actions: {
    plan_save: { required: ['baseArtifactId', 'name', 'objective', 'type'], optional: ['contentHash', 'workerTask', 'constraints', 'taskBudget'], sideEffects: true, example: { action: 'plan_save', projectId: 'project-1', baseArtifactId: 'pa-0123456789ab', name: 'Direct proof', objective: 'Eliminate intermediate lemma', type: 'bypass' } },
    plan_get: { required: ['planId'], sideEffects: false, example: { action: 'plan_get', projectId: 'project-1', planId: `rp-${'a'.repeat(64)}` } },
    plan_start: { required: ['planId'], sideEffects: true, example: { action: 'plan_start', projectId: 'project-1', planId: `rp-${'a'.repeat(64)}` } },
    branch_list: { optional: ['query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'branch_list', projectId: 'project-1' } },
    branch_get: { required: ['branchId'], sideEffects: false, example: { action: 'branch_get', projectId: 'project-1', branchId: 'rb-1' } },
    import_facts: { required: ['branchId', 'factIds'], optional: ['taskId', 'reason'], sideEffects: true, example: { action: 'import_facts', projectId: 'project-1', branchId: 'rb-1', factIds: ['0123456789abcdef'] } },
    task_create: { required: ['branchId', 'type', 'objective'], optional: ['constraints', 'taskBudget', 'idempotencyKey'], sideEffects: true, example: { action: 'task_create', projectId: 'project-1', branchId: 'rb-1', type: 'bypass', objective: 'Bypass lemma B' } },
    task_list: { optional: ['branchId', 'status', 'query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'task_list', projectId: 'project-1' } },
    task_get: { required: ['taskId'], sideEffects: false, example: { action: 'task_get', projectId: 'project-1', taskId: 'rt-1' } },
    task_transition: { required: ['taskId', 'toStatus'], optional: ['reason', 'handoff'], sideEffects: true, example: { action: 'task_transition', projectId: 'project-1', taskId: 'rt-1', toStatus: 'paused' } },
    context_layer: { required: ['branchId', 'layer'], optional: ['taskId', 'query', 'limit', 'searchKind'], sideEffects: false, example: { action: 'context_layer', projectId: 'project-1', branchId: 'rb-1', layer: 'L1' } },
    branch_memory_add: { required: ['branchId', 'kind', 'claim'], optional: ['taskId', 'detail'], sideEffects: true, example: { action: 'branch_memory_add', projectId: 'project-1', branchId: 'rb-1', kind: 'insight', claim: 'Direct bound avoids spectral lemma.' } },
    run_worker: { required: ['branchId', 'taskId', 'workerTask'], optional: ['workerId', 'timeoutSeconds', 'model', 'thinkingLevel', 'idempotencyKey'], sideEffects: true, example: { action: 'run_worker', projectId: 'project-1', branchId: 'rb-1', taskId: 'rt-1', workerTask: 'Prove direct lemma.' } },
    stop_worker: { required: ['taskId'], optional: ['workerId', 'runId', 'force'], sideEffects: true, example: { action: 'stop_worker', projectId: 'project-1', taskId: 'rt-1' } },
    prepare_review: { required: ['branchId', 'taskId', 'factIds'], optional: ['concludingFactId', 'targetStatement', 'replacementMap', 'commentary', 'name', 'reason'], sideEffects: true, example: { action: 'prepare_review', projectId: 'project-1', branchId: 'rb-1', taskId: 'rt-1', factIds: ['0123456789abcdef'] } },
    report_error: { required: ['branchId', 'factIds', 'reason'], optional: ['detail'], sideEffects: true, example: { action: 'report_error', projectId: 'project-1', branchId: 'rb-1', factIds: ['0123456789abcdef'], reason: 'Gap in step 3' } },
    resolve_error: { required: ['branchId', 'outcome'], optional: ['reason', 'confirmRevoke'], sideEffects: true, example: { action: 'resolve_error', projectId: 'project-1', branchId: 'rb-1', outcome: 'no_error' } },
  },
};

function refinementTool(name, role) {
  const external = role === 'operator';
  const shared = ['branch_list', 'branch_get', 'task_list', 'task_get', 'context_layer', 'stop_worker'];
  const actions = {};
  for (const [action, spec] of Object.entries(refinementDefinition.actions)) {
    const management = action.startsWith('plan_') || action === 'resolve_error';
    if (!shared.includes(action) && management !== external) continue;
    const required = [...(spec.required ?? [])];
    let optional = [...(spec.optional ?? [])];
    if (!external) optional.push('projectId');
    if (role === 'team' && (action === 'run_worker' || action === 'stop_worker')) {
      optional = optional.filter(key => !['workerId', 'model', 'thinkingLevel'].includes(key));
      (action === 'run_worker' ? required : optional).push('researcher');
    }
    const example = { ...spec.example };
    if (role === 'team' && action === 'run_worker') {
      delete example.workerId;
      example.researcher = 'Iris';
    }
    actions[action] = { ...spec, required, optional, example };
  }
  const used = new Set(['projectId', ...Object.values(actions).flatMap(spec => [...spec.required, ...spec.optional])]);
  const properties = Object.fromEntries(Object.entries(refinementDefinition.properties).filter(([key]) => used.has(key)));
  if (role === 'team') properties.researcher = { ...str(64, true), description: lines.branchResearcher };
  return defineActionTool({ name, description: external ? lines.refinementExternal : lines.refinementBranch,
    sharedRequired: external ? ['projectId'] : [], properties, actions });
}
const refinementTools = Object.freeze({
  math_proof_refinement: refinementTool('math_proof_refinement', 'operator'),
  math_refiner: refinementTool('math_refiner', 'legacy'),
  math_team_refinement: refinementTool('math_team_refinement', 'team'),
});
const refinementSchemas = Object.fromEntries(Object.entries(refinementTools).map(([name, tool]) => [name, tool.strictSchema]));
export const RESEARCH_ACTION_REGISTRIES = Object.freeze({ math_project: PROJECT_ACTION_REGISTRY, ...refinementTools });
const actionSchemas = { math_research: schemas.math_research, math_project: projectSchema, math_project_main: mainProjectSchema,
  math_subgoal: schemas.math_subgoal, math_goal: goalSchema, ...refinementSchemas };
const MAIN_GOAL_ACTIONS = ['status', 'resume', 'acknowledge', 'wait', 'continue_work', 'pause', 'stop', 'complete'];
// Optional columns on the flat transport may contain empty placeholders. The action
// validator above enforces the exact ID, generation, timestamps and facts when consumed.
const mainGoalSchema = obj({ action: { type: 'string', enum: MAIN_GOAL_ACTIONS, description: 'Send only the selected action’s fields. Status, pause and resume use projectId only.' },
  projectId: goalIdentity.projectId,
  goalId: { type: ['string', 'null'], maxLength: 64, description: 'Exact goal-* ID for acknowledge, wait, continue_work and complete.' },
  generation: { type: ['integer', 'null'], minimum: 0, maximum: Number.MAX_SAFE_INTEGER, description: 'Positive current generation, with goalId.' },
  controlAt: { ...int(0, Number.MAX_SAFE_INTEGER), type: ['integer', 'null'], description: 'Acknowledge only.' },
  auditAt: { ...int(0, Number.MAX_SAFE_INTEGER), type: ['integer', 'null'], description: 'Acknowledge only.' },
  force: { type: ['boolean', 'null'], description: 'Stop only. Omit unless immediate worker termination is intended.' },
  factIds: { type: ['array', 'null'], maxItems: 64, items: fidSchema, description: 'Complete only: one or more verified IDs.' },
  narrative: { ...str(64 * 1024), type: ['string', 'null'], description: completionNarrativeSchema.description } }, ['action']);
const MAIN_GOAL_PERMISSION = { auto: 'allow',
  description: 'Bound project main only: inspect, resume, and update an already authorized Goal, including requesting its workers to stop. Does not start new Goals or replenish continuation allowances. Ask mode may still require human confirmation.',
  sideEffect: { updatesGoalState: true, mayStopProjectWorkers: true, startsNewGoal: false, replenishesContinuationAllowance: false } };
const PROJECT_MAIN_TOOLS = new Set(['math_assign', ...MAIN_TOOLS]);
const descriptions = {
  [MATERIAL_READ]: 'Read an assigned file by relative path. Main and Worker can use "skills" to list methods. While hasMore, repeat the path with nextCursor as cursor.',
  math_goal_main: 'Bound project main only. Control an already authorized Goal: status, resume, acknowledge, wait, continue_work, pause, stop, complete. Supply projectId (plus exact goalId/generation for acknowledge/wait/continue_work/complete). Resume reactivates a paused/stopped/blocked/parked Goal without refilling a capped budget. For persistent worker blockers, use math_project_main status or doctor. Acknowledge only completed substantive reviews; wait requires no pending reviews (event wakeups need no acknowledge). Pause halts main beats while workers continue; stop/complete stop workers (stop.force terminates immediately). Complete checks fact existence only.',
  ...Object.fromEntries(Object.entries(refinementTools).map(([name, tool]) => [name, tool.description])),
  math_project_main: 'Bound Main: status (see enabledWorkerIds), worker_models, start(workerId), stop, doctor, result. Horizons: horizons_search(query,kind?) shared summaries; horizons_reviews(offset?,limit? or reviewId); horizons_nominate(body,idempotencyKey,source?,reviewId?,factIds?,correctsNominationId?); horizons_reply(requestId,body).',
  math_goal: 'Goal start: external assistant with authorized:true; resume/status/pause/stop: external assistant or bound main. newMain:true replaces Main. To finish a committed handoff use plain resume. math_project create auto-starts Goal unless startGoal:false; start requires setup state="ready". maxAutomaticContinues (0=unlimited) counts reservations; deadline reviews do not. Acknowledge due reviews with exact goalId/generation/controlAt/auditAt; wait only with no pending review. Pause keeps workers running; stop/complete stop workers. complete checks fact existence only, not operator finalize.',
  math_research: 'Run bounded research with saved roles (user authorization, <=900s, <=3 worker turns). status/result inspect without restarting; pending/finished does not prove the problem. stop terminates; setup_status/set_tool_mode read or save role mode.',
  math_project: 'Manage projects from any external Hana assistant session. Main: math_project_main + math_goal_main. Check role_status & operator_read. create(operatorProfile) starts unless startGoal:false. Only Main may call math_assign, math_project worker_models, or math_project start. No timeoutSeconds: no total timeout; multi-worker start requires workerId. Stop at round boundary unless force:true. External assistants: set_max_rounds, set_research_mode(projectId,researchMode), configure_workers (expand 1..7, workerLabels, enabledWorkerIds), attach/detach_reference, dashboard_follow/dashboard_unfollow (local Σ across restarts, not Preview), dashboard_snapshot/overview, ipc_usage, verification_reads and finalize. summary is for external assistants, as are summary_status, summary_result, and summary_stop. result: preview pages (same asOf; never mix observations) or factId for full proof. Short IDs: list(query,limit:5). Stopped workers: check math_goal status workerStopReconciliation.targets first. doctor reads loaded project/Goal/run/Core diagnostics. External operators: explicit repair only. recheck may remove schedules, abort sessions, fail tasks or clear recovery fences. reconcile_runs: inspect or apply to stopped-generation runIds only. Do not abort active work or overwrite unresolved outcomes.',
  gm_add: 'Bound main and worker only. Publish a finding to shared global memory (claim + evidence). Verifiable kinds require non-empty evidence; define new symbols in glossary.',
  [WORKER_CONTEXT_TOOL]: 'Bound worker only. Read {section:"assignment"}, {section:"guidance"}, {section:"review", submissionId:"..."}, or {section:"glossary", symbol:"..."}.',
  gm_search: "Find shared notes by subject. Matches are grouped by kind and include previews and note IDs. Read the evidence with gm_get.",
  gm_recent: 'Bound main, refiner (read-only), and research worker only. List recent global-memory summaries newest-first (limit default 20 max 50; filters: kinds, author, subgoal, before_id, include_verified, include_folded). Call gm_get({id}) for full text.',
  gm_get: "Read a shared note by ID, including its claim, evidence, links and status. A long entry starts on the first response.",
  fact_graph_map: "Map visible Facts and subgoals, including isolated nodes. The default map shows structure only. Request full for the same graph with complete Fact statements.",
  graph_neighbors: "Explore the neighborhood of a Fact or subgoal. Select a direction or follow linked notes. Fact entries include their statements, direct premises, depth and distance from the starting point.",
  math_subgoal_read: 'Read-only subgoal inspection: list ({action:"list", status?}) or get ({action:"get", subgoalId:"sg-..."}).',
  math_subgoal: 'Bound main only. Track mathematical objectives in a flat DAG (dependsOnFactIds/dependsOnSubgoalIds; no parentSubgoalId): create, update, solve (1..64 verified factIds), abandon, reopen, list, get. Solve and abandon fold linked memories; reopen restores them. Persistent projects only (not available in bounded timed math_research runs; depth 0 parent, max 3 active including preparing and paused; one-time notice above 24 total): delegate, subproject_status, subproject_message, subproject_extend, subproject_resume, subproject_merge (encapsulated|closure), subproject_abort (reclaim|abandon).',
  [REFERENCE_READ_TOOL]: 'Read-only inspection of mounted reference Hana Math projects (invisible to verifier). Actions: list, docs, fact_graph_map, fact_search, fact_get, graph_neighbors, gm_recent, gm_search, gm_get. Accepts projectId or mounted label (omit when only 1 is mounted). Never cite reference fact_ids as predecessors in fact_submit.',
  [EXPLORE_TOOL]: 'Bound main only. Background dispatcher for the full-vision read-only explorer role (zero write authority). Actions: spawn ({task, label?, subgoalId?, model?, thinkingLevel?, timeoutSeconds?}), reply ({exploreId, task}), status, result, stop, list. Delivers asynchronously on next turn; speculative advice only.',
  fact_submit: 'Bound worker only. The only way to write a fact: runs verifier and inserts IFF accepted. Metadata (glossary_introduces, external_refs) is NOT sent to verifier—define new symbols and citations inside statement/proof. Cite the returned fact_id downstream; on reject, feedback saves to math_local_memory (not global memory). After `pending`, end this turn and wait for verifier feedback.',
  fact_search: "Search verified Facts by mathematical terms. Results rank matching IDs and statements. Use fact_get to inspect a proof.",
  fact_get: 'Read a verified current project fact including the proof. Use cursor for >32 KiB.',
  fact_revoke: 'Bound main only. Cascade-revoke a wrong fact and all dependents. Destructive.',
  fact_prune: 'Main only. Archive explicit fact_ids. Include all active dependents. Use <=64 per batch, downstream first. replaced_by migrates subgoals.',
  fact_unprune: 'Main only. Check restore_requires via fact_pruned_search. Restore explicit IDs (<=64), predecessors first.',
  fact_closure: "Trace one or more conclusions through all recorded premises. Each Fact appears once, premises first. The default is structure; full adds complete statements.",
  fact_diff: "Compare the recorded dependencies of two proof routes. Returns shared and route-specific Fact IDs, including indirect premises, and counts for each set.",
  fact_prune_preview: 'Main only. Preview one or more non-seed tips. Select IDs from prunable for fact_prune; keep shared_boundary. affected_subgoals is advisory. Assess downstream candidates in review_tips.',
  fact_frontier: "Find active Facts that no other active Fact uses directly. Returns statements, dependency depth, closure size, seed status and related subgoals.",
  fact_pruned_search: "Find archived Facts by ID or topic. Inspect the original statements, pruning reasons, replacements and prerequisites for restoration without changing the active graph.",
  search_arxiv_theorems: 'Semantic search over arXiv theorem statements (Matlas). Returns verbatim statements with arxiv_id and theorem_id. Literature leads only, not full-source verification.',
  math_assign: 'Bound main only. Assign a task to a worker (multi-worker projects require workerId, else PROJECT_WORKER_REQUIRED). Optional subgoalId binds/unbinds worker; optional model/thinkingLevel/displayTitle configure pending dispatch. Does not start research.',
  math_local_memory: "Keep private working notes or find an earlier argument. In a persistent project your notes stay with you across runs.",
  math_worker_handoff: 'Bound worker only. Cleanly finish this worker run and notify coordinator (Main or Refiner) immediately once your assigned target is proved (status:"completed", required verified fact_ids), blocked (status:"blocked"), or oversized (status:"needs_split"). End your turn right after; do not call while fact_submit is pending.',
  math_verification_report: 'Bound verifier only. correct: empty issues and repair_hints; wrong: both nonempty. Per-issue reason: incorrect, incomplete, unresolved (not refuted) or null. No path or id.',
};
const resumeSetupMessages = Object.freeze({
  PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED: 'Setup recovery or kickoff was already attempted. No kickoff will be sent again.',
  PROJECT_RESUME_SETUP_NOT_ELIGIBLE: 'The recorded setup failure is not an isolated, pre-kickoff Main tool-selection failure.',
  PROJECT_RESUME_SETUP_TASK_UNCONFIRMED: 'Could not verify that the original setup task failed and its cleanup settled for this project.',
  PROJECT_RESUME_SETUP_MAIN_MISMATCH: 'The original Main session, workspace, saved role or model could not be verified.',
  PROJECT_RESUME_SETUP_MAIN_HISTORY_UNCONFIRMED: 'The Host did not confirm that the original Main has no prior messages.',
  PROJECT_RESUME_SETUP_MAIN_NOT_IDLE: 'The Host did not confirm that the original Main is idle.',
  PROJECT_RESUME_SETUP_WORK_UNCONFIRMED: 'The original project could not be proven free of prior work or worker start attempts.',
  PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED: 'The original project workspace or material could not be verified without rebuilding it.',
  PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED: 'The Host did not confirm current tools on the original Main; no kickoff was sent.',
  PROJECT_RESUME_SETUP_DELIVERY_UNKNOWN: 'Kickoff may have been delivered, but its acceptance or settlement could not be confirmed. It will not be retried.',
  PROJECT_RESUME_SETUP_CHANGED: 'The project changed during recovery; no further recovery operation was made.',
});
const refusalMessages = {
  'restart-enumeration': 'The fact-index observation changed. Discard all accumulated pages and restart from the first page; never mix snapshots. This diagnostic does not establish write settlement or cleanup.',
  'fix-request': 'The fact-page cursor is invalid. Correct the request or restart from the first page using the returned cursor unchanged. This is not an empty graph or a successful request.',
  'reduce-response-scope': 'The facade response exceeded its limit. Use bounded listing pages or reduce a search limit where appropriate; fact_search is not complete enumeration. Do not truncate complete proofs or omit mathematically required data. Report the failure if a full fact cannot be delivered; no automatic retry or cleanup was performed.',
  'report-capacity': 'The indicated file or storage resource exceeded a capacity check. Report the affected category; the request did not complete and this is not an empty graph. Measurements describe the refusal, not current free space or write/cleanup certainty. Do not automatically retry, revoke facts, delete history or unknown records, reset the project, or omit mathematically required data.',
};
const factGetMessages = Object.freeze({
  FACT_NOT_FOUND: 'No active fact with that ID was found in this project. It may have been revoked.',
  FACT_REVOKED: 'This fact is revoked; its proof was not delivered.',
  FACT_GET_TEXT_LIMIT: 'The fact exceeds 32 KiB. No proof was delivered. Retry fact_get with the same fact_id and cursor:"start", then follow nextCursor until null and concatenate markdownFragment in order.',
  FACT_GET_CURSOR_INVALID: 'Invalid cursor or changed fact. Discard all fragments and restart fact_get with cursor:"start". Never mix versions.',
  GM_NOT_FOUND: 'No global-memory entry with that ID was found in this project.',
  READ_POSITION_INVALID: 'The version or reading position changed. Discard earlier parts and restart the read.',
  GM_GET_TEXT_LIMIT: 'The complete global-memory entry exceeds the 32 KiB model tool text limit. No part of the entry was delivered.',
  SUBGOAL_NOT_FOUND: 'No subgoal with that subgoalId was found in this project.',
  SUBGOAL_NOT_ACTIVE: 'Workers can only be bound to an active subgoal (or null to unbind).',
  SUBGOAL_CONFLICT: 'A subgoal with that subgoalId already exists in this project.',
  SUBGOAL_CYCLE_DETECTED: 'Subgoal dependencies must form a strict acyclic DAG (no self-loop or cycle).',
  SUBGOAL_INVALID_STATE: 'That subgoal action is not permitted in the subgoal’s current status.',
  SUBGOAL_TEXT_LIMIT: 'The subgoal record exceeds the 32 KiB model tool text limit.',
  SUBGOAL_NOT_DELEGATED: 'This action requires a subgoal in delegated status bound to a subproject.',
  SUBPROJECT_REQUIRES_PERSISTENT_PROJECT: 'Subproject actions (delegate, subproject_status, subproject_message, subproject_extend, subproject_resume, subproject_merge, subproject_abort) are only available in persistent projects. In bounded timed runs, use math_subgoal with create, update, solve, abandon, reopen, list, or get.',
  SUBPROJECT_DEPTH_EXCEEDED: 'Subprojects cannot delegate grandchild subprojects (MAX_SUBPROJECT_DEPTH = 1).',
  SUBPROJECT_PARENT_GOAL_INACTIVE: 'Delegating or extending a subproject requires the parent project Goal to be active.',
  SUBPROJECT_ACTIVE_LIMIT: 'This parent already has 3 active or delegated subprojects. Preparing and paused children count. Finish or reclaim a delegation before starting another.',
  SUBPROJECT_SEED_READONLY: 'Mounted parent seed facts are read-only inside a subproject and cannot be revoked.',
  SUBPROJECT_SEED_REVOKED: 'Merge rejected: one or more mounted parent seed facts have been revoked in the parent project.',
  SUBPROJECT_SEED_NOT_FOUND: 'Merge rejected: one or more mounted parent seed facts are missing in the parent project.',
  SUBPROJECT_SEED_DRIFT: 'Merge rejected: one or more mounted parent seed facts changed since delegation.',
  SUBPROJECT_SEED_TAMPERED: 'Merge rejected: a mounted seed file in the subproject failed integrity verification.',
  SUBPROJECT_GLOSSARY_CONFLICT: 'Merge rejected: subproject glossary symbols conflict with existing parent glossary definitions.',
  SUBPROJECT_FACT_INTEGRITY_FAILED: 'Merge rejected: one or more subproject facts failed canonical content-hash integrity checks.',
  SUBPROJECT_BUNDLE_MISMATCH: 'Merge rejected: subproject bundle digest verification failed.',
  SUBPROJECT_INCOMPLETE_CLOSURE: 'Merge rejected: subproject fact predecessor closure is incomplete.',
  SUBPROJECT_CORE_INVALID_REQUEST: 'Subproject Core rejected the request payload; check seed/glossary formatting or size limits.',
  SUBPROJECT_INVALID_FACT: 'One or more referenced facts failed canonical markdown parsing or ownership checks.',
  SUBPROJECT_INVALID_GLOSSARY: 'Parent or subproject glossary.json contains malformed entries.',
  SUBPROJECT_INVALID_SEEDS: 'Subproject seeds.json metadata is malformed.',
  SUBPROJECT_DIGEST_MISMATCH: 'Mounted seed markdown digest did not match the frozen parent fact SHA-256.',
  SUBPROJECT_SIZE_LIMIT: 'A Core storage or payload limit was reached. Check project files, seed or closure size, and the import ledger. This is not an active subproject limit.',
  GRAPH_ANCHOR_NOT_FOUND: 'No active fact or subgoal with that anchorId was found in this project.',
  PROJECT_REFERENCE_NOT_FOUND: 'One or more specified referenceProjects do not exist in this Hana Math App.',
  PROJECT_REFERENCE_NONE: 'No reference projects are mounted on this project. Mount one at create or via math_project({action:"attach_reference", projectId, referenceProjects}).',
  PROJECT_REFERENCE_NOT_MOUNTED: 'The requested projectId is not mounted as a reference on this project.',
  PROJECT_REFERENCE_AMBIGUOUS: 'Multiple reference projects are mounted; specify projectId explicitly.',
  PROJECT_REFERENCE_LIMIT_EXCEEDED: `At most ${MAX_PROJECT_REFERENCES} reference projects can be mounted on one project.`,
  EXPLORER_UNAVAILABLE: 'The App explorer role is not configured or unavailable; continue through worker then verifier without falling back to a global/default agent.',
  EXPLORE_NOT_FOUND: 'No explorer run with that exploreId was found in this project.',
  EXPLORE_BUSY: 'That explorer is still running; wait for its background delivery before sending a follow-up.',
  EXPLORE_SESSION_CLOSED: 'That explorer session is already closed or terminated; call math_explore({action:"spawn", task}) to start a new one.',
  EXPLORE_CONCURRENCY_LIMIT: 'Maximum concurrent explorer runs reached for this project; wait for an active run to finish or stop one first.',
  MAIN_CONTROL_WORK_DENIED: 'Worker assignment/start is blocked because this project Goal is not in a workable state (e.g. blocked after an interruption/restart, stopping, or completed). Call math_goal_main({action:"status", projectId}) to inspect the Goal state; if blocked or parked after restart, call math_goal_main({action:"resume", projectId}) first (do not call continue_work on an inactive Goal).',
  MAIN_CONTROL_INACTIVE: 'This project Goal is not currently active (it may be blocked, paused, stopped, or parked after restart). Call math_goal_main({action:"status", projectId}) to inspect its state, and use math_goal_main({action:"resume", projectId}) to reactivate it (continue_work only applies to an already active Goal).',
  PROJECT_NOT_READY: 'The project or its workspace material is not ready (setup may still be running, or this is a pre-v1.0 legacy workspace incompatible with native v1.0+ execution — create a new project and optionally mount the old project read-only via referenceProjects).',
  PROJECT_OWNER_DENIED: 'Any external Hana assistant session can use this action. The original chat is not required. Bound project Main should use math_project_main, math_goal_main, math_subgoal, fact_graph_map, and gm_recent instead.',
  HANDOFF_UNVERIFIED_FACTS: 'Handoff rejected: one or more cited fact_ids do not exist as active verified facts in this project. Submit proofs via fact_submit and wait for verifier acceptance first, or use status="blocked"/"needs_split".',
  HANDOFF_SUBMISSION_PENDING: 'Handoff rejected: a fact_submit candidate is still pending verification in this round. End your turn to receive verifier feedback before handing off.',
  PROJECT_MAIN_DENIED: 'This action requires the project’s bound Main session and its own matching projectId (omit projectId or pass the exact bound projectId).',
  HORIZONS_NOMINATION_UNCONFIRMED: 'Nomination not confirmed. Continue research without waiting for review. Retry only with the same key and content.',
  HORIZONS_DIALOGUE_DENIED: 'Request unavailable to this Main. Do not forward the reply to another project or session.',
  PROJECT_WORKER_DENIED: 'That workerId does not exist in this project. See status for slots and enabledWorkerIds.',
  PROJECT_CONTROL_BUSY: 'Another project control operation is currently in progress for this project/worker; retry after it completes.',
  PROJECT_CORE_UNSETTLED: 'A prior Core operation is still pending. Check project status or run doctor if the blocker persists.',
  PROJECT_DOCTOR_CHANGED: 'Project state changed concurrently while doctor was reading; retry doctor alone after in-flight calls settle.',
  RECHECK_NOT_NEEDED: 'No active recovery fence exists for this worker run. No action is needed.',
});
const HOST_ERROR_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const HOST_ERROR_OP_RE = /^(?:session|sessions|agent|agents|role|roles|model|models|tool|tools|task|tasks|bus|runtime|resources|storage|documents)[:.][A-Za-z][A-Za-z0-9_.-]{0,48}$/;
function hostErrorDiagnostics(cause) {
  if (cause === null || typeof cause !== 'object' || isProxy(cause)) return null;
  const op = Object.getOwnPropertyDescriptor(cause, 'operation')?.value;
  const kind = Object.getOwnPropertyDescriptor(cause, 'kind')?.value;
  const hostOperation = typeof op === 'string' && HOST_ERROR_OP_RE.test(op) ? op : null;
  const hostKind = typeof kind === 'string' && HOST_ERROR_KINDS.has(kind) ? kind : null;
  if (!hostOperation && !hostKind) return null;
  return { ...(hostOperation ? { hostOperation } : {}), ...(hostKind ? { hostKind } : {}) };
}
function toolError(cause, toolName = null, action = null, rawArgs = null) {
  const runtime = runtimeDiagnostics(cause), code = safeCode(cause);
  const host = runtime ? null : hostErrorDiagnostics(cause);
  const hint = code === 'RESEARCH_TOOL_INVALID_INPUT' && cause && typeof cause === 'object' ? validationHints.get(cause) : null;
  const example = code === 'RESEARCH_TOOL_INVALID_INPUT' && toolName
    ? (RESEARCH_ACTION_REGISTRIES[toolName]?.exampleFor(action) || exampleForTool(toolName, action))
    : null;
  const classified = classifyToolError(code, { cause, args: rawArgs, toolName });
  const error = {
    code,
    category: classified.category,
    retryable: classified.retryable,
    message: hint
      ? hint
      : code === 'SUBMISSION_CORE_BUSY'
      ? 'This preparation did not execute in Core and did not register a candidate. The same worker, if still active, may explicitly retry its submission. No automatic replay was performed.'
      : code === 'CALLER_UNBOUND'
      ? 'This tool requires an authorized bound session (e.g. a bound project Main, Worker, or Verifier session).'
      : Object.hasOwn(factGetMessages, code) ? factGetMessages[code]
      : Object.hasOwn(resumeSetupMessages, code) ? resumeSetupMessages[code]
      : classified.message
      ? classified.message
      : host?.hostOperation
        ? `The research tool request failed during Host operation ${host.hostOperation}; no identity, model or permission fallback was used.`
        : 'The research tool request did not complete; no identity, model or permission fallback was used.',
    ...(classified.recovery ? { recovery: classified.recovery } : {}),
    ...(classified.details ? { details: classified.details } : {}),
    ...(runtime ? { runtime } : {}),
    ...(host || {}),
    ...(example ? { example } : {}),
  };
  // Project wrappers carry the original in-memory runtime DTO, not a branded
  // replacement Error. Never promote a nested/late rejection over another code.
  const primaryCode = cause && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : null;
  const rejection = primaryCode === 'RESEARCH_RUNTIME_REJECTED' && error.code === primaryCode ? runtimeRejectionInfo(runtime) : null;
  if (rejection) {
    error.rejection = rejection;
    error.message = refusalMessages[rejection.suggestedAction] + (runtime?.indeterminate === true
      ? ' runtime.indeterminate is true: a mutation may already have taken effect; reconcile state before any retry.' : '');
  }
  if (cause?.resultCleanup) {
    const cleanup = cause.resultCleanup, secondary = cleanup.error;
    const diagnostic = secondary ? runtimeDiagnostics(secondary) : null;
    error.resultCleanup = { confirmed: typeof cleanup.confirmed === 'boolean' ? cleanup.confirmed : null,
      error: secondary ? { code: safeCode(secondary), ...(diagnostic ? { runtime: diagnostic } : {}) } : null };
  }
  return error;
}
function pendingReviewError(cause, args, toolName = 'math_goal') {
  if (cause === null || typeof cause !== 'object' || isProxy(cause)
    || Object.getOwnPropertyDescriptor(cause, 'code')?.value !== 'MAIN_CONTROL_DUE_UNACKNOWLEDGED') return null;
  // Only this named wait error may expose a narrow same-call DTO. Never spread
  // Error/ctx, execute payload getters, or forward a service-provided message.
  const error = { code: 'MAIN_CONTROL_DUE_UNACKNOWLEDGED',
    message: `Wait requires all pending reviews to be acknowledged. Read ${toolName} status, perform the substantive reviews, then acknowledge the exact current due points before retrying wait.` };
  const pending = Object.getOwnPropertyDescriptor(cause, 'pendingReview')?.value;
  const keys = ['projectId', 'goalId', 'generation', 'controlAt', 'auditAt'];
  if (!plain(pending) || Reflect.ownKeys(pending).length !== keys.length) return error;
  const values = {};
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(pending, key);
    if (!field || !Object.hasOwn(field, 'value')) return error;
    values[key] = field.value;
  }
  const point = value => value === null || Number.isSafeInteger(value) && value >= 0;
  if (typeof values.projectId !== 'string' || !/^project-[a-z0-9][a-z0-9-]{0,59}$/.test(values.projectId)
    || typeof values.goalId !== 'string' || !/^goal-[a-z0-9][a-z0-9-]{0,59}$/.test(values.goalId)
    || !Number.isSafeInteger(values.generation) || values.generation < 1
    || values.projectId !== args.projectId || values.goalId !== args.goalId || values.generation !== args.generation
    || !point(values.controlAt) || !point(values.auditAt) || values.controlAt === null && values.auditAt === null) return error;
  error.message = `Perform the substantive pending reviews, then call ${toolName} acknowledge with the exact goalId, generation and non-null controlAt/auditAt below before retrying wait; do not acknowledge work not performed.`;
  error.pendingReview = values;
  return error;
}
function failed(value) {
  return value.ok === false || value.success === false || value.failed === true || value.indeterminate === true
    || (Object.hasOwn(value, 'error') && value.error !== null && value.error !== false && value.error !== '')
    || (Object.hasOwn(value, 'write_error') && value.write_error !== null && value.write_error !== false && value.write_error !== '')
    || ['failed', 'error', 'invalid', 'incomplete', 'missing', 'interrupted', 'timed-out', 'indeterminate'].some((state) => value.state === state || value.status === state)
    || value.verdict === 'error';
}
function reply(value, isError = false) { return { content: [{ type: 'text', text: JSON.stringify(value) }], details: value, isError }; }
const reportReads = new Map([
  ['summary_status', ['summary', false]], ['summary_result', ['summary', true]],
]);
function reportReadReply(input, value) {
  const read = reportReads.get(input.action);
  if (!read) return null;
  const [kind, isResult] = read;
  const matchingIdentity = value.projectId === input.projectId && value.reportId === input.reportId
    && (value.kind === kind || kind === 'summary' && !Object.hasOwn(value, 'kind'));
  if (Object.hasOwn(value, 'readError') || isResult && value.status === 'delivery-failed') {
    check(matchingIdentity, 'RESEARCH_RESULT_INVALID');
    return reply(value, true);
  }
  if (!['failed', 'stopped', 'interrupted'].includes(value.state)) return null;
  const { state, error, status, ...operation } = value;
  const matchingReport = matchingIdentity && (value.taskId === null || typeof value.taskId === 'string' && value.taskId.length > 0)
    && typeof value.cleanupPending === 'boolean' && ['pending', 'unknown', 'confirmed'].includes(value.taskSettlement)
    && (error === null || typeof error === 'string' && /^[A-Z0-9_]{1,96}$/.test(error));
  const historicalRead = isResult
    ? kind !== 'summary' && ['failed', 'flagged'].includes(status) && value.saved === true && Array.isArray(value.files) && value.files.length === 0
      && plain(value.diagnosis) && typeof value.diagnosis.responseSaved === 'boolean' && value.diagnosis.error === error
    : status === undefined && value.saved !== false;
  // Only the report's historical state/error/status are exempt; any other
  // current-operation error signal retains the generic failure behavior.
  if (matchingReport && historicalRead && !failed(operation)) return reply(value);
  if (failed(value)) return reply(value, true);
  check(false, 'RESEARCH_RESULT_INVALID');
}
function factResult(value, input, projectScoped = false) {
  check(plain(value) && (projectScoped ? value.projectId === input.projectId && !Object.hasOwn(value, 'runId') : value.runId === input.runId), 'FACT_RESULT_INVALID');
  if (projectScoped) id(value.projectId);
  if (!input.factId) {
    if (value.projectId === null) {
      check(!projectScoped && Array.isArray(value.facts) && value.facts.length === 0 && value.page === null && !Object.hasOwn(input, 'cursor'), 'FACT_RESULT_INVALID');
    } else {
      id(value.projectId);
      validateFactPage({ facts: value.facts, page: value.page }, value.projectId, pageOptions(input));
    }
    return;
  }
  id(value.projectId);
  const fact = value.fact;
  check(plain(fact) && fact.fact_id === input.factId, 'FACT_RESULT_INVALID'); predecessors(fact.predecessors);
  string(fact.markdown, TOTAL, true);
  check(fact.markdown.startsWith(`---\nfact_id: ${fact.fact_id}\n`), 'FACT_HEADER_MISMATCH');
  const lines = fact.markdown.split('\n'); const end = lines.findIndex((line, index) => index > 0 && line.trim() === '---');
  check(end > 1 && lines[end] === '---', 'FACT_HEADER_MISMATCH'); const header = lines.slice(1, end);
  check(header.filter((line) => line.startsWith('fact_id:')).length === 1
    && header.filter((line) => line.startsWith('predecessors:')).length === 1
    && header.filter((line) => /^predecessors:\s*\[.*\]\s*$/.test(line.trim())).length === 1
    && header.includes(`predecessors: [${fact.predecessors.join(', ')}]`), 'FACT_HEADER_MISMATCH');
}
function inFlight(map, key, fn) {
  if (map.has(key)) return map.get(key);
  const job = Promise.resolve().then(fn); map.set(key, job);
  job.finally(() => { if (map.get(key) === job) map.delete(key); }).catch(() => {});
  return job;
}

/** Register only: the parent owns service creation, grants, registry and lifetime. */
export async function registerMathResearch(sdk, researchService, projects, { papers, horizons } = {}) {
  check(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection'].every((name) => typeof researchService?.[name] === 'function'), 'RESEARCH_SERVICE_REQUIRED');
  check(projects === undefined || ['create', 'list', 'status', 'assign', 'start', 'stop', 'result', 'invoke', 'handles', 'goal', 'mainGoal'].every((name) => typeof projects?.[name] === 'function'), 'PROJECT_SERVICE_REQUIRED');
  const store = createContextStore(sdk.dataDir);
  const files = new Map(), deliveries = new Map(), delivered = new Map();
  const stageFileDenials = new WeakSet();
  const registrations = []; let disposed = false;
  async function fileFor(value, projectScoped) {
    const bytes = Buffer.from(value.fact.markdown, 'utf8'); const sha256 = digest(bytes);
    const directory = projectScoped ? `research/project-exports/${value.projectId}` : `research/exports/${value.projectId}/${value.runId}`;
    const name = `${value.fact.fact_id}-${sha256}.md`;
    return exportFile(directory, name, bytes, sha256);
  }
  async function exportFile(directory, name, bytes, sha256) {
    const relative = `${directory}/${name}`;
    await inFlight(files, relative, async () => {
      await store.mkdir(directory);
      try { await store.write(relative, bytes); } catch (cause) { if (cause.code !== 'EEXIST') throw cause; }
    });
    await store.mkdir(directory); // Recheck every ancestor before opening a reused export.
    const handle = await fs.open(store.absolute(relative), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await handle.stat(), size = bytes.length;
      check(stat.isFile() && stat.nlink === 1 && (process.platform === 'win32' || (stat.mode & 0o777) === 0o600) && stat.size === size, 'FACT_EXPORT_CONFLICT');
      const buffer = Buffer.alloc(size + 1); // One extra byte detects growth without reading the whole file.
      let offset = 0;
      while (offset < buffer.length) {
        const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, offset);
        if (!bytesRead) break;
        offset += bytesRead;
      }
      check(offset === size && digest(buffer.subarray(0, size)) === sha256, 'FACT_EXPORT_CONFLICT');
    } finally { await handle.close(); }
    return { path: store.absolute(relative), name, sha256, bytes: bytes.length };
  }
  async function exportFact(value, context, projectScoped) {
    string(context.callToken, SMALL, true); string(context.sessionPath, SMALL, true);
    const sha256 = digest(Buffer.from(value.fact.markdown, 'utf8'));
    // The service reauthorizes every request before this cache. The key uses only
    // the exact host-stamped origin, never an argument or a stored callToken.
    const key = JSON.stringify([context.sessionPath, value.projectId, projectScoped ? null : value.runId, value.fact.fact_id, sha256]);
    if (delivered.has(key)) return delivered.get(key);
    return inFlight(deliveries, key, async () => {
      const file = await fileFor(value, projectScoped);
      let receipt;
      try { receipt = await sdk.resources.stage({ path: file.path, name: file.name, mime: 'text/markdown', deliverAs: 'attachment' }); }
      catch (cause) {
        // Only this SDK call can diagnose the delivery capability; local export
        // writes and malformed receipts must never suggest granting it.
        if (isStageFileDenial(cause)) stageFileDenials.add(cause);
        throw cause;
      }
      const resource = receipt?.resource;
      check(plain(receipt) && !failed(receipt) && plain(resource) && resource.kind === 'session-file', 'FACT_STAGE_RECEIPT_INVALID');
      string(resource.fileId, SMALL, true); string(resource.sessionId, SMALL, true);
      const delivery = { fileId: resource.fileId, resource: { kind: 'session-file', fileId: resource.fileId, sessionId: resource.sessionId }, sha256: file.sha256, bytes: file.bytes };
      if (delivered.size >= 256) delivered.delete(delivered.keys().next().value);
      delivered.set(key, delivery); return delivery;
    });
  }
  async function exportDashboardSnapshot(snapshot) {
    const { bytes, summary, sessionId, checkDelivery } = snapshot;
    const { projectId, asOf, capturedAt, nodeCount, edgeCount } = summary;
    id(projectId); if (sessionId !== null) string(sessionId, SMALL, true);
    check(Buffer.isBuffer(bytes) && bytes.length <= (1 << 20), 'PROJECT_DASHBOARD_SNAPSHOT_TOO_LARGE');
    const sha256 = digest(bytes), name = 'factgraph.hanamathgraph';
    let file, receipt;
    try { file = await exportFile(`research/project-exports/${projectId}/dashboard-snapshot/${sha256}`, name, bytes, sha256); }
    catch { check(false, 'PROJECT_DASHBOARD_SNAPSHOT_EXPORT_FAILED'); }
    // Same caller reauthorized after disk I/O, immediately before Host staging.
    await checkDelivery();
    try { receipt = await sdk.resources.stage({ path: file.path, name, mime: 'application/vnd.hana-math.factgraph+json', deliverAs: 'attachment' }); }
    catch { check(false, 'PROJECT_DASHBOARD_SNAPSHOT_STAGE_FAILED'); }
    const resource = receipt?.resource;
    check(plain(receipt) && !failed(receipt) && plain(resource) && resource.kind === 'session-file'
      && typeof resource.sessionId === 'string' && !!resource.sessionId && resource.sessionId.length <= SMALL
      && (sessionId === null || resource.sessionId === sessionId)
      && typeof resource.fileId === 'string' && !!resource.fileId && resource.fileId.length <= SMALL, 'PROJECT_DASHBOARD_SNAPSHOT_STAGE_INVALID');
    return { projectId, asOf, capturedAt, nodeCount, edgeCount, sha256, bytes: file.bytes,
      resource: { kind: 'session-file', sessionId: resource.sessionId, fileId: resource.fileId } };
  }
  async function exportGraph(snapshot, context) {
    string(context.callToken, SMALL, true); string(context.sessionPath, SMALL, true); id(snapshot.projectId);
    const { renderProjectGraph } = await import('./project-graph-renderer.mjs');
    const bytes = Buffer.from(renderProjectGraph(snapshot), 'utf8');
    check(bytes.length <= 2 * TOTAL, 'PROJECT_GRAPH_SIZE_LIMIT');
    const sha256 = digest(bytes), name = `fact-graph-${sha256}.html`;
    const file = await exportFile(`research/project-exports/${snapshot.projectId}`, name, bytes, sha256);
    const receipt = await sdk.resources.stage({ path: file.path, name, mime: 'text/html', deliverAs: 'attachment' });
    const resource = receipt?.resource;
    check(plain(receipt) && !failed(receipt) && plain(resource) && resource.kind === 'session-file', 'PROJECT_GRAPH_STAGE_UNCONFIRMED');
    string(resource.fileId, SMALL, true); string(resource.sessionId, SMALL, true);
    return { projectId: snapshot.projectId, asOf: snapshot.asOf, capturedAt: snapshot.capturedAt, previewOnly: true,
      facts: snapshot.facts.length, edges: snapshot.facts.reduce((n, f) => n + f.predecessors.length, 0),
      fileId: resource.fileId, resource: { kind: 'session-file', fileId: resource.fileId, sessionId: resource.sessionId }, sha256, bytes: bytes.length };
  }
  const team = projects ? teamTools(mainProjectSchema, mainGoalSchema, schemas.math_subgoal, schemas[EXPLORE_TOOL]) : {};
  async function execute(name, raw) {
    const original = name;
    const privateTool = Object.hasOwn(team, name);
    let validatedAction = null;
    let safeValidatedArgs = null;
    try {
      check(!disposed, 'RESEARCH_TOOLS_DISPOSED');
      const { input: rawInput, context } = invocation(raw);
      const normalized = normalizeToolInput(Object.hasOwn(refinementTools, name) ? 'math_proof_refinement' : name, rawInput, { allowNativeProjectFields: projects !== undefined });
      const input = privateTool ? teamInput(normalized, team[name]) : normalized;
      if (privateTool) {
        if (name === 'math_staffing') {
          const { action, ...args } = input;
          check(typeof projects.staffing === 'function', 'POOL_ACCESS_DENIED');
          return reply(await projects.staffing(action, args, context));
        }
        check(typeof projects.checkMainMode === 'function', 'PROJECT_MAIN_DENIED');
        await projects.checkMainMode(context, true, input.projectId, name);
        if (name === 'math_team_main' && input.action === 'status') {
          fields(input, ['action', 'projectId', 'cursor'], ['action']);
          const pid = input.projectId ?? projects.boundProjectId(context);
          check(pid, 'PROJECT_MAIN_DENIED');
          const value = await projects.status(pid, context);
          return reply(await readPages([name, context.sessionPath, pid], { ...input, projectId: pid }, () => value, async () => {
            await projects.checkMainMode(context, true, pid);
            check(!disposed, 'RESEARCH_TOOLS_DISPOSED');
          }));
        }
        if (name === 'math_team_main' && ['spawn', 'stop', 'steer'].includes(input.action)) {
          validatedAction = input.action;
          const response = teamReceipt(await projects.teamCommand(input, context));
          return reply(response, ['refused', 'not-started', 'undelivered'].includes(response.state));
        }
        name = teamBase[name];
      }
      if (typeof input.action === 'string') validatedAction = input.action;
      // For a bound Main session, auto-fill its own Host-authenticated projectId when omitted on scoped actions.
      if (projects && typeof projects.boundProjectId === 'function'
        && (input.projectId === undefined || input.projectId === null || input.projectId === '')) {
        const autoProjectAction = name === 'math_goal_main' || name === 'math_project_main'
          || (name === 'math_project' && typeof validatedAction === 'string' && !['create', 'list', 'operator_read', 'operator_save'].includes(validatedAction));
        if (autoProjectAction) {
          const ownProjectId = projects.boundProjectId(context);
          if (ownProjectId) input.projectId = ownProjectId;
        }
      }
      try {
        validate(name, input, projects !== undefined, team[original]?.parameters);
        if (!privateTool && (name === 'math_project_main' || name === 'math_goal_main')
          && typeof projects?.checkMainMode === 'function') await projects.checkMainMode(context, false, input.projectId);
        safeValidatedArgs = input;
      }
      catch (cause) {
        // Only this post-invocation validation boundary is observable here. The
        // service must authorize the current worker entry before recording a code.
        // Host rejections are unobservable; failed invocation cannot be attributed.
        // A zero recorded count is not evidence of no submission attempt.
        if (name === 'fact_submit') {
          try { await researchService.recordSubmissionInputRejection(context, safeCode(cause)); }
          catch { /* The service owns persistence-failure latches; preserve the original input error. */ }
        }
        throw cause;
      }
      let value, deliverySource;
      // Every role follows its normal authenticated search route on every page.
      // The index may change between requests, so compare its complete response.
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
          const bindDelivery = typeof projects?.projectWorkerResultGuard === 'function'
            ? (identity, caller) => projects.projectWorkerResultGuard(identity, caller) : undefined;
          value = deliverySource = await researchService.result(args.runId, args.factId, context, pageOptions(args), bindDelivery);
        }
      } else if (name === 'math_goal' || name === 'math_goal_main') {
        const { action, ...args } = input;
        try { value = await (name === 'math_goal_main' ? projects.mainGoal(action, args, context) : projects.goal(action, args, context)); }
        catch (cause) {
          const pending = action === 'wait' ? pendingReviewError(cause, args, name) : null;
          if (pending) return reply({ error: pending }, true);
          throw cause;
        }
      } else if (Object.hasOwn(refinementTools, name)) {
        check(typeof projects.refinement === 'function', 'PROJECT_REFINEMENT_UNAVAILABLE');
        value = await projects.refinement(input, context, name);
        if (['refused', 'not-started'].includes(value.state)) return reply(value, true);
      } else if (name === 'math_project' || name === 'math_project_main') {
        const { action, ...args } = input;
        if (name === 'math_project_main' && Object.hasOwn(MAIN_HORIZONS, action)) {
          check(typeof horizons?.main === 'function', 'HORIZONS_UNAVAILABLE');
          value = await horizons.main({ action: MAIN_HORIZONS[action].action, ...args }, context);
          check(!disposed, 'RESEARCH_TOOLS_DISPOSED');
        } else if (action === 'create') value = await projects.create(args, context);
        else if (action === 'resume_setup') { check(typeof projects.resumeSetup === 'function', 'PROJECT_RESUME_SETUP_UNAVAILABLE'); value = await projects.resumeSetup(args, context); }
        else if (action === 'operator_read') value = await projects.operatorRead(context);
        else if (action === 'operator_save') value = await projects.operatorSave(args, context);
        else if (action === 'list') {
          const listOpts = Object.fromEntries(['query', 'fields', 'limit', 'cursor'].filter(k => Object.hasOwn(args, k)).map(k => [k, args[k]]));
          value = Object.keys(listOpts).length > 0 ? await projects.list(context, listOpts) : await projects.list(context);
        }
        else if (action === 'status') value = await projects.status(args.projectId, context);
        else if (action === 'ipc_usage') { check(typeof projects.ipcUsage === 'function', 'PROJECT_IPC_USAGE_UNAVAILABLE'); value = await projects.ipcUsage(args, context); }
        else if (action === 'set_max_rounds') { check(typeof projects.setMaxRounds === 'function', 'PROJECT_SET_MAX_ROUNDS_UNAVAILABLE'); value = await projects.setMaxRounds(args, context); }
        else if (action === 'set_research_mode') { check(typeof projects.setResearchMode === 'function', 'PROJECT_SET_RESEARCH_MODE_UNAVAILABLE'); value = await projects.setResearchMode(args, context); }
        else if (action === 'configure_workers') { check(typeof projects.configureWorkers === 'function', 'PROJECT_CONFIGURE_WORKERS_UNAVAILABLE'); value = await projects.configureWorkers(args, context); }
        else if (action === 'attach_reference') { check(typeof projects.attachReference === 'function', 'PROJECT_REFERENCE_UNAVAILABLE'); value = await projects.attachReference(args, context); }
        else if (action === 'detach_reference') { check(typeof projects.detachReference === 'function', 'PROJECT_REFERENCE_UNAVAILABLE'); value = await projects.detachReference(args, context); }
        else if (action === 'doctor') { check(typeof projects.doctor === 'function', 'PROJECT_DOCTOR_UNAVAILABLE'); value = await projects.doctor(args, context); }
        else if (action === 'start') value = await projects.start(args, context);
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
        } else if (action === 'worker_models') {
          check(typeof projects.workerModels === 'function', 'PROJECT_WORKER_MODELS_UNAVAILABLE');
          value = await projects.workerModels(args, context);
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
        // handles is routing only, never authorization. A denial or unknown route
        // result cannot fall back to the legacy authority path.
        const paperSession = name === 'search_arxiv_theorems' && papers && typeof papers.handlesSession === 'function'
          ? await papers.handlesSession(context) : false;
        check(typeof paperSession === 'boolean', 'PAPER_ROUTE_INVALID');
        if (paperSession) {
          check(typeof papers.searchArxivTheorems === 'function', 'PAPER_LITERATURE_UNAVAILABLE');
          value = await papers.searchArxivTheorems(input, context);
        } else {
          const explorerSession = projects && typeof projects.handlesExplorer === 'function'
            ? await projects.handlesExplorer(context) : false;
          check(typeof explorerSession === 'boolean', 'EXPLORER_ROUTE_INVALID');
          if (explorerSession) {
            check(EXPLORE_APP_READ_TOOLS.includes(name) && typeof projects.invokeExplorer === 'function', 'EXPLORER_TOOL_DENIED');
            value = await projects.invokeExplorer(name, input, context);
          } else {
            const refinerSession = projects && typeof projects.handlesRefiner === 'function'
              ? await projects.handlesRefiner(context) : false;
            check(typeof refinerSession === 'boolean', 'REFINER_ROUTE_INVALID');
            if (refinerSession) {
              check(REFINER_READ_TOOLS.includes(name) && typeof projects.invokeRefiner === 'function', 'REFINER_TOOL_DENIED');
              value = await projects.invokeRefiner(name, input, context);
            } else {
              const handled = projects && PROJECT_MAIN_TOOLS.has(name) && !researchService.handlesSession?.(context.sessionPath)
                ? await projects.handles(context) : false;
              check(typeof handled === 'boolean', 'PROJECT_ROUTE_INVALID');
              if (handled) value = name === 'math_assign' ? await projects.assign(input, context) : await projects.invoke(name, input, context);
              else { if (name === 'math_assign') validate(name, input); value = await researchService.invoke(name, input, context); }
            }
          }
        }
      }
      value = jsonValue(value, { maxText: TOTAL, maxTotal: 2 * TOTAL, maxItems: 16384, maxDepth: 16 });
      check(plain(value), 'RESEARCH_RESULT_INVALID');
      // A failed historical run or explicit stop acknowledgement is still a successful query/control reply, not an RPC failure.
      if (['math_research', 'math_project', 'math_project_main', 'math_goal', 'math_goal_main'].includes(name) && ['status', 'stop'].includes(input.action)
        || (name === 'math_project' || name === 'math_project_main') && input.action === 'doctor'
        || name === 'math_project' && ['recheck', 'reconcile_runs'].includes(input.action)
        || name === EXPLORE_TOOL && ['status', 'stop', 'list', 'result'].includes(input.action)) return reply(value);
      if (name === 'math_research' && input.action === 'set_tool_mode' && value.saved === false) return reply(value, true);
      if (name === 'math_project') {
        const reportRead = reportReadReply(input, value);
        if (reportRead) return reportRead;
      }
      if (failed(value)) return reply(value, true);
      if (name === 'fact_submit' && value.accepted === true
        && (typeof value.fact_id !== 'string' || !FID.test(value.fact_id) || value.pending === true)) return reply(value, true);
      if (indexRequest) value = await readPages([name, context.sessionPath], indexRequest, () => value);
      if (['math_research', 'math_project', 'math_project_main'].includes(name) && input.action === 'result') {
        const projectScoped = name === 'math_project' || name === 'math_project_main';
        factResult(value, input, projectScoped);
        if (input.factId) {
          try {
            const delivery = structuredClone(await exportFact(value, context, projectScoped));
            const fact = { ...value.fact };
            if (Buffer.byteLength(fact.markdown) > 16384) delete fact.markdown;
            const delivered = reply({ ...value, fact, fact_id: fact.fact_id, predecessors: fact.predecessors, ...delivery, fullTextInFile: true });
            if (!projectScoped) await retireDeliveredRead(deliverySource, context, 'worker_result', {
              value, attachment: { sessionId: delivery.resource.sessionId, sha256: delivery.sha256, bytes: delivery.bytes },
            }, deliveryLive);
            return delivered;
          } catch (cause) {
            const capabilityDenied = stageFileDenials.has(cause);
            return reply({ ...(!projectScoped ? { runId: value.runId } : {}), projectId: value.projectId, fact_id: value.fact.fact_id, predecessors: value.fact.predecessors,
              error: { code: 'FACT_EXPORT_FAILED', cause: safeCode(cause), ...(capabilityDenied ? {
                requiredCapability: STAGE_FILE_CAPABILITY,
                message: 'The complete fact was not modified. Attachment delivery failed because permission was denied. Ask the user to authorize app/session.stage-file for Hana Math on the App Capabilities page in Hana settings, then retry result.',
              } : { message: 'The complete fact was not modified. Attachment delivery is unconfirmed; retry result.' }) }, delivery: 'failed', factUnchanged: true }, true);
          }
        }
      }
      // Do not turn queued/pending, a wrong verdict or finished into accepted:true.
      const response = reply(value);
      if (corePagedReads.has(name) || name === MATERIAL_READ || name === REFERENCE_READ_TOOL || indexRequest || name === 'math_local_memory' || name === 'fact_get' || name === WORKER_CONTEXT_TOOL
        || name === 'fact_diff' || name === 'fact_prune_preview'
        || name === 'math_subgoal_read'
        || (name === 'math_subgoal' && (input.action === 'get' || input.action === 'list'))) {
        check(Buffer.byteLength(response.content[0].text) <= MODEL_TOOL_TEXT_BYTES,
          name === 'fact_get' ? 'FACT_GET_TEXT_LIMIT'
            : name === 'gm_get' ? 'GM_GET_TEXT_LIMIT'
            : (name === 'math_subgoal' || name === 'math_subgoal_read') ? 'SUBGOAL_TEXT_LIMIT'
            : 'WORKER_CONTEXT_TEXT_LIMIT');
      }
      if (name === 'math_research' && input.action === 'result')
        await retireDeliveredRead(deliverySource, context, 'worker_result', { value }, deliveryLive);
      else if (name === 'math_project' && ['dashboard_snapshot', 'dashboard_overview'].includes(input.action))
        await retireDeliveredRead(deliverySource, context, input.action, value, deliveryLive);
      return response;
    } catch (cause) {
      const err = toolError(cause, original, validatedAction, safeValidatedArgs);
      const override = teamError(err.code, validatedAction);
      if (override) return reply({ error: { code: err.code, message: override, retryable: false,
        category: err.code === 'POOL_ACCESS_DENIED' ? 'permission' : 'input' } }, true);
      if (err.code === 'APP_HOST_ERROR' || err.hostOperation || err.code === 'RESEARCH_RUNTIME_REJECTED') {
        const rawMsg = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'message')?.value : null;
        const innerCause = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'cause')?.value : null;
        const coreErr = cause && typeof cause === 'object' && !isProxy(cause)
          ? (Object.getOwnPropertyDescriptor(cause, 'coreError')?.value
            || (innerCause && typeof innerCause === 'object' && !isProxy(innerCause) ? Object.getOwnPropertyDescriptor(innerCause, 'coreError')?.value : null)
            || null)
          : null;
        const rawCoreMsg = coreErr && typeof coreErr === 'object' ? coreErr.message : rawMsg;
        const summary = typeof rawCoreMsg === 'string' ? rawCoreMsg.replace(/\/[^\s"'`]+/g, '<path>').slice(0, 160) : null;
        console.warn('[hana-math] tool error:', JSON.stringify({
          tool: name, action: validatedAction, code: err.code,
          operation: err.hostOperation ?? err.runtime?.operation ?? null,
          kind: err.hostKind ?? null,
          coreCode: typeof coreErr?.code === 'string' ? coreErr.code : null,
          summary,
        }));
      }
      return reply({ error: err }, true);
    }
  }
  async function dispose() {
    if (disposed) return; disposed = true; delivered.clear();
    const results = await Promise.allSettled(registrations.map((registration) => Promise.resolve().then(registration)));
    const rejected = results.find((result) => result.status === 'rejected'); if (rejected) throw rejected.reason;
  }
  try {
    const subgoalIdSchema = { ...nil({ type: 'string', pattern: '^sg-[a-z0-9][a-z0-9-]{0,60}$' }),
      description: 'Optional active subgoalId (sg-*) to bind this worker to, or null to unbind. Multiple workers may bind to the same subgoalId. When bound, worker gm_add automatically stamps links.subgoal unless explicitly overridden.' };
    const registeredSchemas = projects ? { ...schemas, math_assign: obj({ task: str(128 * 1024, true), workerId: nil(workerIdSchema), model: nil(dispatchProperties.model), thinkingLevel: nil(dispatchProperties.thinkingLevel),
      displayTitle: { ...nil({ type: 'string' }), description: WORKER_DISPLAY_TITLE_GUIDANCE }, subgoalId: subgoalIdSchema, idempotencyKey: nil({ type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$' }) }, ['task']), math_project: projectSchema, math_project_main: mainProjectSchema, math_goal: goalSchema, math_goal_main: mainGoalSchema, ...refinementSchemas } : schemas;
    for (const [name, declaration] of Object.entries(team)) {
      const registration = await sdk.tools.register({ name, ...structuredClone(declaration),
        ...(name === 'math_team_goal' ? { sessionPermission: structuredClone(MAIN_GOAL_PERMISSION) } : {}),
        async execute(args) { return execute(name, args); } });
      check(typeof registration === 'function', 'TOOL_REGISTRATION_INVALID'); registrations.push(registration);
    }
    for (const [name, parameters] of Object.entries(registeredSchemas)) {
      const description = projects && name === 'math_assign'
        ? descriptions.math_assign + ' ' + WORKER_DISPLAY_TITLE_GUIDANCE
        : descriptions[name] + (name === 'math_research' ? ' Without factId, result returns preview-only pages (never mix different asOf); use factId for a complete proof.'
          : name === 'math_project' ? ' resume_setup: retry pre-kickoff setup once against the original setup task. operator_read/operator_save: shared local preferences, no secrets.' : '');
      const published = structuredClone(parameters);
      if (Object.hasOwn(actionSchemas, name)) {
        published.properties.action.description = ACTION_ARGUMENTS;
        for (const [key, spec] of Object.entries(published.properties)) {
          if (!published.required.includes(key)) allowEmptyTransportField(spec, key);
        }
      }
      const registration = await sdk.tools.register({ name, description, parameters: published,
        ...(name === 'math_goal_main' ? { sessionPermission: structuredClone(MAIN_GOAL_PERMISSION) }
          : name === 'fact_get' || name === 'fact_search' || name === 'gm_recent' || name === 'gm_get' || name === 'gm_search' || name === 'search_arxiv_theorems' || name === 'fact_graph_map' || name === 'graph_neighbors' || name === 'fact_closure' || name === 'fact_diff' || name === 'fact_prune_preview' || name === 'fact_frontier' || name === 'fact_pruned_search' || name === 'math_subgoal_read' || name === WORKER_CONTEXT_TOOL || name === REFERENCE_READ_TOOL || name === MATERIAL_READ ? { sessionPermission: { readOnly: true } } : {}),
        async execute(args) { return execute(name, args); } });
      check(typeof registration === 'function', 'TOOL_REGISTRATION_INVALID'); registrations.push(registration);
    }
  } catch (cause) { try { await dispose(); } catch {} throw cause; }
  return { registrations, dispose };
}
