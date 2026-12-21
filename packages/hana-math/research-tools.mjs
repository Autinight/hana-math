import { MAX_TARGET_STATEMENT_BYTES } from './tool-contracts.mjs';
import { toolDeclaration } from './tool-text.mjs';
import { objectiveTools, objectiveInput, objectiveScope } from './objective-tools.mjs';
import { researchOperations } from './research-bindings.mjs';
import { teamTools, teamInput, names as privateNames, capacity } from './team-tools.mjs';
import lines from './lines.generated.mjs';
import { line } from './messages.mjs';
import { readActionPages, readPages, readCursorSchema } from './read-pages.mjs';
import { MATERIAL_READ } from './material-read.mjs';
import * as fs from 'node:fs/promises';
import { constants } from 'node:fs';
import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { createContextStore } from './context-service.mjs';
import { runtimeDiagnostics, runtimeRejectionInfo } from './runtime/research-runtime.mjs';
import { retireDeliveredRead } from './runtime/settled-read-delivery.mjs';
import { MAX_TIMER_SECONDS } from './worker-policy.mjs';
import { factPageOptions, validateFactPage, MODEL_TOOL_TEXT_BYTES } from './fact-page.mjs';
import { operatorFields, updateOperatorAnswers } from './operator-interview.mjs';
import {
  MAX_PROJECT_REFERENCES,
  REFERENCE_READ_TOOL,
  normalizeReferenceProjects,
  detachReferenceProjects,
} from './project-references.mjs';
import { normalizeToolInput, exampleForTool } from './tool-normalizer.mjs';
import { VERIFICATION_REASONS } from './verification-report.mjs';
import { REFINER_READ_TOOLS } from './refiner-session.mjs';
import { checkRefinerTransition, REFINER_TASK_STATUSES } from './refinement/primitives.mjs';
import { classifyToolError } from './error-catalog.mjs';
import { defineActionTool, validateAgainstRawSchema } from './action-registry.mjs';

const TEXT = 256 * 1024, SMALL = 4096, TOTAL = 1024 * 1024, ITEMS = 128;
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/, FID = /^[a-f0-9]{16}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$/;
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
function string(value, max = TEXT, nonempty = false, hint = null, limitCode = 'RESEARCH_TOOL_INVALID_INPUT', invalidCode = 'RESEARCH_TOOL_INVALID_INPUT') {
  check(typeof value === 'string' && value.isWellFormed() && !value.includes('\0') && (!nonempty || value.trim().length > 0), invalidCode, hint);
  check(Buffer.byteLength(value) <= max, limitCode, hint);
}
function fields(value, names, required = names, hint = null) {
  if (!plain(value)) failInput(hint || 'Invalid input: expected a plain JSON object.');
  const unknown = Object.keys(value).filter((name) => !names.includes(name));
  if (unknown.length > 0) failInput(hint || `Invalid input: unknown field(s) [${unknown.join(', ')}]. Allowed fields: ${names.join(', ')}.`);
  const missing = required.filter((name) => !Object.hasOwn(value, name));
  if (missing.length > 0) failInput(hint || `Invalid input: missing required field(s) [${missing.join(', ')}]. Required: ${required.join(', ')}. Allowed: ${names.join(', ')}.`);
}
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
// Preserve explicit selectors and controls even on reads.
const explicitActionFields = new Set([
  'projectId', 'runId', 'runIds', 'researcher', 'researchers', 'capacity', 'factId', 'factIds',
  'submissionId', 'paperId', 'reportId', 'referenceProjects', 'referenceProjectIds',
  'cursor', 'limit', 'query', 'fields', 'status', 'role',
  'force', 'authorized', 'newMain', 'startGoal', 'researchMode', 'restartAuthorization', 'mode', 'toolMode', 'timeoutSeconds',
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
  // Empty authorization/policy objects are still explicit configuration attempts.
  return key !== 'restartAuthorization' && plain(value)
    && Object.keys(value).length === 0 && hasType('object');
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
function fid(value, hint = null) { check(typeof value === 'string' && FID.test(value), 'RESEARCH_TOOL_INVALID_INPUT', hint); }
function id(value) { check(typeof value === 'string' && ID.test(value)); }
function predecessors(value, hint = null) { check(Array.isArray(value) && value.length <= ITEMS && new Set(value).size === value.length, 'RESEARCH_TOOL_INVALID_INPUT', hint); value.forEach(item => fid(item, hint)); }
// Inspect descriptors before reading values: never execute getters/toJSON, drop
// undefined, collapse sparse arrays, or coerce non-JSON inputs into JSON.
function jsonValue(value, { maxText = TEXT, maxTotal = TOTAL, maxItems = ITEMS, maxDepth = 6, limitCode = 'RESEARCH_TOOL_INPUT_LIMIT', invalidCode = 'RESEARCH_TOOL_INVALID_INPUT' } = {}) {
  let bytes = 0; const ancestors = new Set();
  function add(size) { bytes += size; check(bytes <= maxTotal, limitCode); }
  function visit(v, depth) {
    check(depth <= maxDepth, limitCode);
    if (typeof v === 'string') { string(v, maxText, false, null, limitCode, invalidCode); add(Buffer.byteLength(JSON.stringify(v))); return v; }
    if (v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))) { add(Buffer.byteLength(JSON.stringify(v))); return v; }
    check(!isProxy(v) && (plain(v) || Array.isArray(v)) && !ancestors.has(v), invalidCode);
    const array = Array.isArray(v); const keys = Reflect.ownKeys(v).filter((key) => !(array && key === 'length'));
    check(keys.length <= maxItems && (!array || v.length === keys.length), limitCode);
    ancestors.add(v); add(2 + Math.max(0, keys.length - 1));
    const entries = keys.map((key) => {
      check(typeof key === 'string', invalidCode); string(key, SMALL, false, null, limitCode, invalidCode);
      const descriptor = Object.getOwnPropertyDescriptor(v, key);
      check(descriptor.enumerable && Object.hasOwn(descriptor, 'value'), invalidCode);
      if (array) check(/^(0|[1-9][0-9]*)$/.test(key) && Number(key) < v.length, invalidCode);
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
const optional = (input, key, validate) => { if (Object.hasOwn(input, key)) validate(input[key]); };
const pageOptions = input => Object.fromEntries(['cursor', 'limit'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));
function validate(name, input, projects = false) {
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
    const actions = { start: ['authorized', 'restartAuthorization'], resume: ['newMain'], status: [], pause: [], stop: ['force'] };
    check(goalSchema.properties.action.enum.includes(input.action));
    const allowed = ['projectId', ...actions[input.action]];
    const required = ['action', 'projectId', ...(input.action === 'start' ? ['authorized'] : [])];
    actionFields(input.action === 'status' ? readAction(...allowed) : allowed, required);
    optional(input, 'projectId', value => { id(value); check(/^project-/.test(value)); });
    if (input.action === 'start') check(input.authorized === true);
    if (Object.hasOwn(input, 'restartAuthorization')) {
      const value = input.restartAuthorization;
      check(plain(value) && Reflect.ownKeys(value).length === 1 && Object.getOwnPropertyDescriptor(value, 'resume')?.enumerable === true
        && ['none', 'preserve-budget'].includes(Object.getOwnPropertyDescriptor(value, 'resume')?.value));
    }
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
  } else if (name === 'math_project') {
    check(projects, 'PROJECT_SERVICE_REQUIRED');
    check(typeof input.action === 'string' && Object.hasOwn(projectTool.actionSpecs, input.action));
    const spec = projectTool.actionSpecs[input.action];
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

const str = (max = TEXT, nonempty = false) => ({ type: 'string', maxLength: max, ...(nonempty ? { minLength: 1 } : {}) });
const obj = (properties, required = Object.keys(properties)) => ({ type: 'object', additionalProperties: false, properties, required });
const nil = (schema) => ({ anyOf: [schema, { type: 'null' }] });
const list = (items) => ({ type: 'array', maxItems: ITEMS, items });
const int = (minimum, maximum) => ({ type: 'integer', minimum, maximum });
const fidSchema = { type: 'string', pattern: FID.source };
const idSchema = { type: 'string', pattern: ID.source };
const runProperties = { action: { const: 'run' }, problem: str(128 * 1024, true), operatorProfile: str(128 * 1024, true), workerTask: str(128 * 1024, true), timeoutSeconds: int(60, 900) };
const pagingProperties = { cursor: { type: 'string', minLength: 1, maxLength: 1024, pattern: '^[A-Za-z0-9_-]+$' }, limit: int(1, 64) };
// A single nullable enum avoids the Host validator coercing '', 0 or false to null in anyOf.
const reportIssue = obj({ location: str(SMALL, true), issue: str(TEXT, true),
  reason: { type: ['string', 'null'], enum: [...VERIFICATION_REASONS, null] },
}, ['location', 'issue']);
const schemas = {
  math_research: obj({ ...runProperties, action: { type: 'string', enum: ['run', 'status', 'result', 'stop', 'setup_status', 'set_tool_mode'] }, runId: idSchema, factId: fidSchema, ...pagingProperties, role: { type: 'string', enum: ['main', 'worker', 'verifier'] }, toolMode: { type: 'string', enum: ['minimal', 'light', 'standard', 'full'] } }, ['action']),
  search_arxiv_theorems: obj({ cursor: readCursorSchema, query: str(16384, true), num_results: nil(int(1, 100)) }, ['query']),
  math_verification_report: obj({ verification_report: obj({ summary: str(), critical_errors: list(reportIssue), gaps: list(reportIssue) }), verdict: { type: 'string', enum: ['correct', 'wrong'] }, repair_hints: str() }),
};
const scopedSchemas = { math_coverage_report: schemas.math_verification_report };
const dispatchProperties = { model: obj({ provider: str(256, true), id: str(256, true) }), thinkingLevel: str(128, true) };
const operatorProfileSchema = str(128 * 1024, true);
const problemSchema = str(128 * 1024, true);
const LANGUAGE_NAME = /^[^\x00-\x1f\x7f\x85\u2028\u2029]{1,64}$/;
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
const goalProjectId = { ...idSchema, pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' };
const restartAuthorizationSchema = obj({ resume: { type: 'string', enum: ['none', 'preserve-budget'] } });
const goalSchema = obj({ action: { type: 'string', enum: ['start', 'resume', 'status', 'pause', 'stop'] },
  projectId: goalProjectId, authorized: { const: true },
  newMain: { type: 'boolean' }, restartAuthorization: restartAuthorizationSchema, force: { type: 'boolean' } }, ['action', 'projectId']);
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
    concludingFactId: fidSchema,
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
    if (external) actions[action] = spec;
    else {
      const { projectId, ...example } = spec.example;
      actions[action] = { ...spec, optional: [...(spec.optional ?? []), 'projectId'], example };
    }
  }
  return scopedActionTool(name, refinementDefinition.properties, actions, external ? ['projectId'] : []);
}
const refinementTools = Object.freeze({
  math_proof_refinement: refinementTool('math_proof_refinement', 'operator'),
  math_team_refinement: refinementTool('math_team_refinement', 'team'),
});
const refinementSchemas = Object.fromEntries(Object.entries(refinementTools).map(([name, tool]) => [name, tool.strictSchema]));
export const RESEARCH_ACTION_REGISTRIES = Object.freeze({ math_project: projectTool, ...refinementTools });
const projectSchemas = { math_project: projectTool.rawSchema, math_goal: goalSchema, ...refinementSchemas };
const actionSchemas = { math_research: schemas.math_research, ...projectSchemas };
const MAIN_GOAL_PERMISSION = { auto: 'allow',
  description: lines.goalPermission,
  sideEffect: { updatesGoalState: true, mayStopProjectWorkers: true, startsNewGoal: false } };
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
  FACT_NOT_FOUND: 'The requested Fact or proof was not found among active results in this project.',
  FACT_REVOKED: 'The requested Fact or proof was revoked and cannot be used as evidence.',
  READ_POSITION_INVALID: 'The version or reading position changed. Discard earlier parts and restart the read.',
  PROJECT_NOT_READY: 'The project or its materials are not ready. Check setup status before proceeding.',
  OBJECTIVE_NOT_FOUND: 'Check the objective ID against the current project.',
  OBJECTIVE_MEMBER_REQUIRED: 'Choose a current member of this objective.',
  OBJECTIVE_TRANSFER_INVALID: 'A transfer requires a different objective.',
  OBJECTIVE_MEMORY_NOT_FOUND: 'Check the message ID in this objective.',
  NOTES_MATCH_NOT_UNIQUE: 'Read the latest notes and choose a passage that occurs exactly once.',
  POOL_ASSIGNMENT_STALE: 'The assignment has changed. Do not retry the old assignment.',
  PROJECT_RECORD_INVALID: lines.invalidProject,
  PROJECT_OWNER_DENIED: 'This action requires an authorized external session.',
  PROJECT_MAIN_DENIED: 'This action requires the project’s bound Main session.',
  PROJECT_CONTROL_BUSY: 'Another project control operation is currently in progress for this project/worker; retry after it completes.',
  PROJECT_CORE_UNSETTLED: 'A prior Core operation is still pending. Check project status if the blocker persists.',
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
  const classified = classifyToolError(code, { cause, args: rawArgs, toolName, action });
  const error = {
    code,
    category: classified.category,
    retryable: classified.retryable,
    message: hint
      ? hint
      : code === 'SUBMISSION_CORE_BUSY'
      ? 'This preparation did not execute in Core and did not register a candidate. The same worker, if still active, may explicitly retry its submission. No automatic replay was performed.'
      : code === 'CALLER_UNBOUND' && !classified.message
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
function refinementReceipt(input, value) {
  if (Buffer.byteLength(JSON.stringify(value)) <= MODEL_TOOL_TEXT_BYTES) return value;
  const { projectId, branchId, taskId } = input;
  if (input.action === 'plan_save') {
    const { planId, contentHash, baseArtifactId } = value;
    return { projectId, planId, contentHash, baseArtifactId, read: { action: 'plan_get', projectId, planId } };
  }
  if (value.task?.taskId) {
    const { taskId, branchId, status } = value.task;
    return { projectId, branchId, taskId, status, read: { action: 'task_get', projectId, taskId } };
  }
  return { projectId, branchId, taskId, action: input.action, read: { action: 'branch_get', projectId, branchId } };
}

function failed(value) {
  return value.ok === false || value.success === false || value.failed === true || value.indeterminate === true
    || (Object.hasOwn(value, 'error') && value.error !== null && value.error !== false && value.error !== '')
    || (Object.hasOwn(value, 'write_error') && value.write_error !== null && value.write_error !== false && value.write_error !== '')
    || ['failed', 'error', 'invalid', 'incomplete', 'missing', 'interrupted', 'timed-out', 'indeterminate'].some((state) => value.state === state || value.status === state)
    || value.verdict === 'error';
}
const dispatchFailures = { refused: 'POOL_INSUFFICIENT_CAPACITY', 'not-started': 'POOL_NOT_STARTED', undelivered: 'POOL_STEER_UNDELIVERED' };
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
export async function registerMathResearch(sdk, researchService, projects, { papers } = {}) {
  check(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'invoke', 'recordSubmissionInputRejection'].every((name) => typeof researchService?.[name] === 'function'), 'RESEARCH_SERVICE_REQUIRED');
  check(projects === undefined || ['create', 'list', 'status', 'stop', 'result', 'invoke', 'handles', 'goal'].every((name) => typeof projects?.[name] === 'function'), 'PROJECT_SERVICE_REQUIRED');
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
  const team = projects ? teamTools(dispatchProperties) : {};
  async function execute(original, raw, properties) {
    const scoped = Object.hasOwn(scopedSchemas, original);
    const name = scoped ? researchOperations[original] : original;
    const privateTool = Object.hasOwn(team, name);
    let validatedAction = null;
    let safeValidatedArgs = null;
    try {
      check(!disposed, 'RESEARCH_TOOLS_DISPOSED');
      const { input: rawInput, context } = invocation(raw);
      const boundRun = researchService.handlesSession?.(context.sessionPath);
      if (Object.hasOwn(objectiveTools, name)) {
        let args;
        try { args = objectiveInput(name, rawInput, { boundRun }); }
        catch (error) {
          if (error.code === 'RESEARCH_TOOL_INVALID_INPUT') validationHints.set(error, error.message);
          if (name === 'fact_submit') await researchService.recordSubmissionInputRejection(context, safeCode(error));
          throw error;
        }
        validatedAction = args.action;
        safeValidatedArgs = args;
        if (boundRun || !projects || objectiveScope(name) === 'worker') {
          return reply(await researchService.invoke(name, args, context));
        }
        if (REFINER_READ_TOOLS.includes(name) && await projects.handlesRefiner(context)) {
          return reply(await projects.invokeRefiner(name, args, context));
        }
        return reply(await projects.invokeObjective(name, args, context));
      }
      const normalized = normalizeToolInput(Object.hasOwn(refinementTools, name) ? 'math_proof_refinement' : original, rawInput, { properties });
      let input = privateTool ? teamInput(normalized, team[name]) : normalized;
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
      if (scoped) input = validateAgainstRawSchema(input, scopedSchemas[original], { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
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
      value = jsonValue(value, { maxText: TOTAL, maxTotal: 2 * TOTAL, maxItems: 16384, maxDepth: 16,
        limitCode: 'RESEARCH_TOOL_RESULT_LIMIT', invalidCode: 'RESEARCH_RESULT_INVALID' });
      check(plain(value), 'RESEARCH_RESULT_INVALID');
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
          try {
            const delivery = structuredClone(await exportFact(value, context, projectScoped));
            const fact = { ...value.fact };
            if (Buffer.byteLength(fact.markdown) > 16384) delete fact.markdown;
            return reply({ ...value, fact, fact_id: fact.fact_id, predecessors: fact.predecessors, ...delivery, fullTextInFile: true });
          } catch (cause) {
            const capabilityDenied = stageFileDenials.has(cause);
            return failedReceipt({ ...(!projectScoped ? { runId: value.runId } : {}), projectId: value.projectId, fact_id: value.fact.fact_id,
              predecessors: value.fact.predecessors, delivery: 'failed', factUnchanged: true }, 'FACT_EXPORT_FAILED', {
              cause: safeCode(cause), ...(capabilityDenied && { requiredCapability: STAGE_FILE_CAPABILITY }),
            });
          }
        }
      }
      const response = reply(value);
      if (indexRequest) check(Buffer.byteLength(response.content[0].text) <= MODEL_TOOL_TEXT_BYTES, 'READ_ENVELOPE_LIMIT');
      if (name === 'math_project' && ['dashboard_snapshot', 'dashboard_overview'].includes(input.action))
        await retireDeliveredRead(deliverySource, context, input.action, value, deliveryLive);
      return response;
    } catch (cause) {
      const err = toolError(cause, original, validatedAction, safeValidatedArgs);
      if (err.code === 'APP_HOST_ERROR' || err.hostOperation || err.code === 'RESEARCH_RUNTIME_REJECTED') {
        const rawMsg = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'message')?.value : null;
        const innerCause = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause, 'cause')?.value : null;
        const coreErr = cause && typeof cause === 'object' && !isProxy(cause)
          ? (Object.getOwnPropertyDescriptor(cause, 'coreError')?.value
            || (innerCause && typeof innerCause === 'object' && !isProxy(innerCause) ? Object.getOwnPropertyDescriptor(innerCause, 'coreError')?.value : null)
            || null)
          : null;
        const rawCoreMsg = err.code === 'app_resource_call_token_invalid' ? null
          : coreErr && typeof coreErr === 'object' ? coreErr.message : rawMsg;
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
    const registeredSchemas = projects ? { ...schemas, ...projectSchemas } : schemas;
    for (const [name, declaration] of Object.entries(objectiveTools)) {
      if (!projects && !['fact_get', 'fact_submit', 'fact_search', MATERIAL_READ].includes(name)) continue;
      const registration = await sdk.tools.register({ ...structuredClone(declaration),
        ...(['fact_get', 'fact_search', REFERENCE_READ_TOOL, MATERIAL_READ].includes(name) && { sessionPermission: { readOnly: true } }),
        ...(name === 'goal' && { sessionPermission: structuredClone(MAIN_GOAL_PERMISSION) }),
        async execute(args) { return execute(name, args); } });
      check(typeof registration === 'function', 'TOOL_REGISTRATION_INVALID'); registrations.push(registration);
    }
    for (const [name, declaration] of Object.entries(team)) {
      const registration = await sdk.tools.register({ ...toolDeclaration(name, declaration),
        async execute(args) { return execute(name, args, declaration.properties); } });
      check(typeof registration === 'function', 'TOOL_REGISTRATION_INVALID'); registrations.push(registration);
    }
    for (const [name, parameters] of Object.entries({ ...registeredSchemas, ...scopedSchemas })) {
      const declaration = toolDeclaration(name, parameters);
      const published = declaration.parameters;
      if (Object.hasOwn(actionSchemas, name)) {
        for (const [key, spec] of Object.entries(published.properties)) {
          if (!published.required.includes(key)) allowEmptyTransportField(spec, key);
        }
      }
      const registration = await sdk.tools.register({ ...declaration,
        ...(name === 'search_arxiv_theorems' && { sessionPermission: { readOnly: true } }),
        async execute(args) { return execute(name, args, parameters.properties); } });
      check(typeof registration === 'function', 'TOOL_REGISTRATION_INVALID'); registrations.push(registration);
    }
  } catch (cause) { try { await dispose(); } catch {} throw cause; }
  return { registrations, dispose };
}
