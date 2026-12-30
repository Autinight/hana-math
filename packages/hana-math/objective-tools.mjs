import { defineActionTool, nullableSchema, validateAgainstRawSchema } from './action-registry.mjs';
import { describeAction } from './tool-text.mjs';
import prompts from './objective-prompts.generated.mjs';

function checkRole(role) {
  if (!['main', 'worker', 'verifier'].includes(role)) {
    throw Object.assign(new Error('Unknown research role.'), { code: 'ROLE_INVALID' });
  }
}

export function objectiveRole(role) {
  checkRole(role);
  const { identity, duty } = prompts.role[role];
  return { identity, common: prompts.role.common, duty };
}
export const objectiveLeaderDuty = prompts.role.leader;
export const ghiScoring = prompts.ghi;

export function objectiveEvent(key, values = {}) {
  if (!Object.hasOwn(prompts.event, key)) throw new Error(`Unknown Objective event: ${key}`);
  // Omit empty standalone slots before substitution, without trimming user text.
  const template = prompts.event[key].split('\n').filter(line => {
    const slot = line.match(/^\{\{(\w+)\}\}$/);
    return !slot || values[slot[1]] !== '';
  }).join('\n');
  return template.replace(/\{\{(\w+)\}\}/g, (_, field) => {
    if (!Object.hasOwn(values, field) || values[field] == null) throw new Error(`Missing ${field} for ${key}`);
    return String(values[field]);
  });
}

const fields = (required = [], optional = []) => ({ required, optional });
const search = fields(['query'], ['limit', 'cursor']);
const get = fields(['factId'], ['section', 'proofId', 'cursor']);
const graphRead = (...required) => fields(required, ['mode', 'cursor']);
const neighbors = fields(['factId'], ['depth', 'mode', 'cursor']);
const graph = {
  map: graphRead(), dependencies: neighbors, dependents: neighbors, closure: graphRead('factIds'),
  frontier: graphRead(), diff: graphRead('left', 'right'),
};
const historical = ({ required, optional }) => fields(required, [...optional, 'asOf']);
const reference = ({ required, optional }) => fields(['reference', ...required], optional);

const readNotes = { read: fields([], ['cursor']) };
const writableNotes = { ...readNotes, write: fields(['content']) };
const readMemory = { read: fields([], ['id', 'cursor']), search: fields(['query'], ['cursor']) };

// Public names select a schema. The session binding and current lease grant authority.
function scoped(role, operation, actions, required = []) {
  return { [role + '_' + operation]: { role, operation, actions, required } };
}
const definitions = {
  ...scoped('main', 'objective', {
    create: fields(['title', 'statement']), update: fields(['objectiveId'], ['title', 'statement']),
    list: fields([], ['cursor']), get: fields(['objectiveId'], ['cursor']),
  }),
  ...scoped('worker', 'objective', { get: fields([], ['cursor']) }),
  team: { role: 'main', actions: {
    status: fields([], ['cursor']), assign: fields(['objectiveId', 'researchers'], ['leader', 'individualGuidance']),
    transfer: fields(['researcher', 'objectiveId'], ['guidance']), withdraw: fields(['researcher']),
    disband: fields(['objectiveId']), set_leader: fields(['objectiveId', 'leader']), guide: fields(['researcher', 'guidance']),
  } },
  goal: { role: 'main', actions: {
    status: fields(), complete: fields(['factIds'], ['narrative']),
  } },
  research_mode: { role: 'worker', actions: { standby: fields(['reason']), resume: fields() } },
  ...scoped('main', 'project_notes', writableNotes),
  ...scoped('worker', 'project_notes', readNotes),
  main_objective_notes: { role: 'main', operation: 'objective_notes', ...fields(['objectiveId'], ['cursor']) },
  ...scoped('worker', 'objective_notes', readNotes),
  ...scoped('leader', 'objective_notes', { ...writableNotes, edit: fields(['oldText', 'newText']) }),
  ...scoped('main', 'objective_memory', readMemory, ['objectiveId']),
  ...scoped('worker', 'objective_memory', { ...readMemory, write: fields(['content']) }),
  objective_report: { role: 'leader', ...fields(['text']) },
  fact_submit: { role: 'worker', ...fields(['proof'], ['factId', 'title', 'statement', 'predecessors', 'intuition', 'external_refs']) },
  fact_search: { role: 'shared', ...search },
  fact_get: { role: 'shared', ...get },
  verifier_fact_get: { role: 'verifier', ...fields(['factId'], ['cursor']) },
  math_evaluation: { role: 'director', required: ['projectId'], actions: {
    assess: fields(['startSeq'], ['endSeq']), status: fields(['reportId']),
    read: fields(['reportId'], ['cursor']), list: fields([], ['cursor']),
  } },
  evaluator_read: { role: 'evaluator', actions: {
    problem: fields([], ['cursor']), base: fields([], ['cursor']),
    range: fields([], ['startSeq', 'endSeq', 'cursor']), fact_get: historical(get),
  } },
  evaluator_search: { role: 'evaluator', ...historical(search) },
  evaluator_graph: { role: 'evaluator', actions: Object.fromEntries(
    Object.entries(graph).map(([action, spec]) => [action, historical(spec)])) },
  evaluator_submit: { role: 'evaluator', ...fields(
    ['baseline', 'mathematicalGain', 'rationale', 'limitations'], ['ghi', 'representativeFactIds']) },
  ...scoped('main', 'fact_graph', { ...graph, switch_proof: fields(['factId', 'proofId']) }),
  ...scoped('worker', 'fact_graph', graph),
  ...scoped('refiner', 'fact_graph', graph),
  fact_prune: { role: 'main', actions: {
    preview: fields(['factIds']), archive: fields(['factIds', 'reason']), restore: fields(['factIds']), search,
  } },
  fact_revoke: { role: 'main', required: ['factId'], actions: {
    preview: fields([], ['proofId']), revoke_proof: fields(['proofId', 'reason']), revoke_fact: fields(['reason']),
  } },
  math_material_read: { role: 'shared', ...fields(['path'], ['cursor']) },
  math_reference_read: { role: 'shared', actions: {
    list: fields([], ['cursor']), problem: fields(['reference'], ['cursor']), fact_search: reference(search), fact_get: reference(get),
  } },
};

export const objectiveOperation = name => definitions[name]?.operation ?? name;
export const objectiveScope = name => definitions[name].role;
export const evaluatorToolNames = Object.freeze(Object.keys(definitions).filter(name => objectiveScope(name) === 'evaluator'));

export function objectiveToolNames(role, { leader = false } = {}) {
  checkRole(role);
  const names = Object.keys(definitions).filter(name => {
    const scope = objectiveScope(name);
    if (scope === 'shared') return role !== 'verifier';
    if (role === 'worker' && leader) return scope === 'leader' || (scope === 'worker' && name !== 'worker_objective_notes');
    return scope === role;
  });
  names.push('search_arxiv_theorems');
  if (role === 'verifier') names.push('math_verification_report');
  return names;
}

// Membership in this set is not a Leader grant. Writes and reports require the live lease.
export const objectiveWorkerTools = Object.freeze([...new Set([
  ...objectiveToolNames('worker'), ...objectiveToolNames('worker', { leader: true }),
])]);
const mainOperations = new Set(objectiveToolNames('main').map(objectiveOperation));
export function validateMainTool(name) {
  if (!mainOperations.has(name)) throw Object.assign(new Error('ROLE_DENIED'), { code: 'ROLE_DENIED' });
}

const string = { type: 'string' };
const strings = { type: 'array', items: { type: 'string', pattern: '\\S' } };
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const types = {
  depth: positive, limit: positive, startSeq: positive, endSeq: positive, asOf: { ...positive, minimum: 0 },
  ghi: { type: 'integer', minimum: 0, maximum: 100 }, representativeFactIds: strings,
  researchers: strings, factIds: strings, left: strings, right: strings, predecessors: strings,
  individualGuidance: { type: 'object', additionalProperties: { type: 'string', pattern: '\\S' } },
  external_refs: { type: 'array', items: { type: 'object' } },
  mode: { type: 'string', enum: ['structure', 'full'] },
  section: { type: 'string', enum: ['statement', 'proof', 'intuition', 'proofs', 'full'] },
};
const errorCode = 'RESEARCH_TOOL_INVALID_INPUT';
const validators = new Map();
function declaration(name, { role, operation = name, actions, required = [], optional = [] }) {
  const copy = prompts.tool;
  const text = role === 'evaluator' ? {
    ...copy[{ evaluator_read: 'fact_get', evaluator_search: 'fact_search', evaluator_graph: 'fact_graph' }[name]],
    asOf: copy.evaluator_read.asOf, ...copy[operation],
  } : operation === 'math_reference_read' ? { ...copy.fact_search, ...copy.fact_get, ...copy[operation] }
    : { cursor: copy.objective_memory.cursor, ...copy[operation] };
  const audience = role === 'refiner' ? 'worker' : role;
  const description = text['description.' + audience] ?? text.description
    ?? `Main: ${text['description.main']}\nWorker: ${text['description.worker']}`;
  const keys = new Set([...required, ...optional]);
  for (const action of Object.values(actions ?? {})) {
    for (const key of [...action.required, ...action.optional]) keys.add(key);
  }
  const properties = {};
  for (const key of keys) {
    const type = types[key] ?? string;
    properties[key] = required.includes(key) ? { ...type } : nullableSchema(type);
  }
  let parameters, actionSpecs;
  if (actions) {
    const tool = defineActionTool({ name, description, properties, sharedRequired: required, actions });
    parameters = tool.rawSchema;
    actionSpecs = tool.actionSpecs;
    validators.set(name, args => tool.validateAndStrip(args, { errorCode, checkActionRequired: true }));
  } else {
    parameters = { type: 'object', properties, required, additionalProperties: false };
    validators.set(name, args => validateAgainstRawSchema(args, parameters, { errorCode }));
  }
  for (const [key, schema] of Object.entries(parameters.properties)) {
    const lines = text[key] ? [text[key]] : [];
    if (key === 'action' || key === 'section') {
      for (const value of schema.enum ?? types[key].enum) {
        const field = key + '.' + value;
        const meaning = text[field + '.' + audience] ?? text[field];
        lines.push(key === 'action' ? describeAction(value, meaning, actionSpecs[value]) : value + ' — ' + meaning);
      }
    }
    schema.description = lines.join('\n');
  }
  return { name, description, parameters: structuredClone(parameters) };
}

export const objectiveTools = Object.freeze(Object.fromEntries(
  Object.entries(definitions).map(([name, spec]) => [name, declaration(name, spec)])));

function invalid(message) { throw Object.assign(new Error(message), { code: errorCode }); }
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));

export function objectiveInput(name, args) {
  const validate = validators.get(name);
  if (!validate || !plain(args)) invalid('Expected a known Objective tool and a JSON object.');
  const input = { ...args };
  // Drop only declared transport placeholders. Unknown fields (even null) still fail.
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(objectiveTools[name].parameters.properties, key)) continue;
    const replacement = key === 'newText' && args.action === 'edit';
    if ((value === '' && !replacement) || (Array.isArray(value) && !value.length && types[key]?.type === 'array')
      || (key === 'individualGuidance' && plain(value) && !Object.keys(value).length)) delete input[key];
    else if (typeof value === 'string' && (!value.isWellFormed() || value.includes('\0') || (!replacement && key !== 'oldText' && !value.trim()))) {
      invalid(`Invalid text for ${key}.`);
    }
  }
  const clean = validate(input);
  if (name === 'main_objective' && clean.action === 'update' && !clean.title && !clean.statement) invalid('Provide title or statement.');
  if (name === 'team' && clean.action === 'assign') {
    const names = new Set(clean.researchers);
    if (names.size !== clean.researchers.length) invalid('Duplicate researcher.');
    if (Object.keys(clean.individualGuidance ?? {}).some(key => !names.has(key))) invalid('Guidance must address an assigned researcher.');
  }
  if (name === 'fact_submit') {
    if (clean.factId ? clean.title || clean.statement : !clean.title || !clean.statement) invalid('Provide either factId or both title and statement.');
    if (clean.external_refs?.some(ref => !plain(ref))) invalid('Expected bibliographic records.');
  }
  if ((name === 'fact_get' || clean.action === 'fact_get') && clean.proofId && !['proof', 'intuition', 'full'].includes(clean.section)) {
    invalid('Select proof, intuition or full to read a specific proof.');
  }
  return clean;
}
