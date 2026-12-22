import { defineActionTool, nullableSchema, validateAgainstRawSchema } from './action-registry.mjs';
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
const editNotes = { write: fields(['content']), edit: fields(['oldText', 'newText']) };
const search = fields(['query'], ['limit', 'cursor']);
const get = fields(['factId'], ['section', 'proofId', 'cursor']);
const graphRead = (...required) => fields(required, ['mode', 'cursor']);
const neighbors = fields(['factId'], ['depth', 'mode', 'cursor']);
const graph = {
  map: graphRead(), dependencies: neighbors, dependents: neighbors, closure: graphRead('factIds'),
  frontier: graphRead(), diff: graphRead('left', 'right'),
};
const reference = ({ required, optional }) => fields(['reference', ...required], optional);

// One public schema per tool. The service checks role and duty after binding the caller.
const definitions = {
  objective: { role: 'shared', actions: {
    create: fields(['title', 'statement']), update: fields(['objectiveId'], ['title', 'statement']),
    list: fields([], ['cursor']), get: fields([], ['objectiveId', 'cursor']),
  } },
  team: { role: 'main', actions: {
    status: fields([], ['cursor']), assign: fields(['objectiveId', 'researchers'], ['leader', 'individualGuidance']),
    transfer: fields(['researcher', 'objectiveId'], ['guidance']), withdraw: fields(['researcher']),
    disband: fields(['objectiveId']), set_leader: fields(['objectiveId', 'researcher']), guide: fields(['researcher', 'guidance']),
  } },
  goal: { role: 'main', actions: {
    status: fields(), stop: fields([], ['force']), resume: fields(), complete: fields(['factIds'], ['narrative']),
  } },
  research_mode: { role: 'worker', actions: { standby: fields(['reason']), resume: fields() } },
  project_notes: { role: 'shared', actions: { read: fields([], ['cursor']), ...editNotes } },
  objective_notes: { role: 'shared', actions: { read: fields([], ['objectiveId', 'cursor']), ...editNotes } },
  objective_memory: { role: 'shared', actions: {
    read: fields([], ['objectiveId', 'id', 'cursor']), search: fields(['query'], ['objectiveId', 'cursor']), write: fields(['content']),
  } },
  objective_report: { role: 'worker', leader: true, ...fields(['text']) },
  fact_submit: { role: 'worker', ...fields(['proof'], ['factId', 'title', 'statement', 'predecessors', 'intuition', 'external_refs']) },
  fact_search: { role: 'shared', ...search },
  fact_get: { role: 'shared', ...get },
  fact_graph: { role: 'shared', actions: { ...graph, switch_proof: fields(['factId', 'proofId']) } },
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

export function objectiveToolNames(role, { leader = false } = {}) {
  checkRole(role);
  const names = Object.keys(definitions).filter(name => {
    const spec = definitions[name];
    if (spec.role === 'shared') return role !== 'verifier' || name === 'fact_get';
    return spec.role === role && (spec.leader === undefined || spec.leader === leader);
  });
  names.push('search_arxiv_theorems');
  if (role === 'verifier') names.push('math_verification_report');
  return names;
}

export const objectiveScope = name => definitions[name].role;

// These selectors belong to Main. A Worker already has a single objective.
const scopedRecords = ['objective', 'objective_notes', 'objective_memory'];

export function validateMainTool(name, args) {
  if (!objectiveToolNames('main').includes(name)) throw Object.assign(new Error('ROLE_DENIED'), { code: 'ROLE_DENIED' });
  if ((name === 'objective' && args.action === 'get' || name === 'objective_notes' || name === 'objective_memory') && !args.objectiveId) {
    invalid('Provide objectiveId.');
  }
}

const string = { type: 'string' };
const strings = { type: 'array', items: { type: 'string', pattern: '\\S' } };
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const types = {
  force: { type: 'boolean' }, depth: positive, limit: positive,
  researchers: strings, factIds: strings, left: strings, right: strings, predecessors: strings,
  individualGuidance: { type: 'object', additionalProperties: { type: 'string', pattern: '\\S' } },
  external_refs: { type: 'array', items: { type: 'object' } },
  mode: { type: 'string', enum: ['structure', 'full'] },
  section: { type: 'string', enum: ['statement', 'proof', 'intuition', 'proofs', 'full'] },
};
const errorCode = 'RESEARCH_TOOL_INVALID_INPUT';
const validators = new Map();
function declaration(name, { actions, required = [], optional = [] }) {
  const copy = prompts.tool;
  const text = name === 'math_reference_read' ? { ...copy.fact_search, ...copy.fact_get, ...copy[name] }
    : { cursor: copy.objective_memory.cursor, ...copy[name] };
  const description = text['description.leader']
    ? `Leader: ${text['description.leader']}\nMain / Worker: ${text.description}`
    : text.description ?? `Main: ${text['description.main']}\nWorker: ${text['description.worker']}`;
  const keys = new Set([...required, ...optional]);
  for (const action of Object.values(actions ?? {})) {
    for (const key of [...action.required, ...action.optional]) keys.add(key);
  }
  const properties = {};
  for (const key of keys) {
    const type = types[key] ?? string;
    properties[key] = required.includes(key) ? { ...type } : nullableSchema(type);
  }
  let parameters;
  if (actions) {
    const tool = defineActionTool({ name, description, properties, sharedRequired: required, actions });
    parameters = tool.rawSchema;
    validators.set(name, args => tool.validateAndStrip(args, { errorCode, checkActionRequired: true }));
  } else {
    parameters = { type: 'object', properties, required, additionalProperties: false };
    validators.set(name, args => validateAgainstRawSchema(args, parameters, { errorCode }));
  }
  for (const [key, schema] of Object.entries(parameters.properties)) {
    const lines = text[key] ? [text[key]] : [];
    if (key === 'action' || key === 'section') {
      for (const value of schema.enum ?? types[key].enum) {
        const meaning = text[`${key}.${value}`];
        const worker = text[`${key}.${value}.worker`];
        lines.push(`${value} — ${worker ? `Main: ${meaning}\nWorker: ${worker}` : meaning}`);
      }
    }
    schema.description = lines.join('\n');
  }
  return { name, description, parameters: structuredClone(parameters) };
}

export const objectiveTools = Object.freeze(Object.fromEntries(
  Object.entries(definitions).map(([name, spec]) => [name, declaration(name, spec)])));

// Project the provider's schema, preserving its strictness and transport format.
// Match the registered fields, not the spelling or order of Host-minted names.
function workerRecord(tool, selection) {
  const key = ['parameters', 'input_schema', 'parametersJsonSchema'].find(k => tool?.[k]?.properties?.objectiveId);
  if (!key || !(selection.pendingToolNames ?? selection.resolved).includes(tool.name)) return tool;
  const schema = tool[key];
  const keys = Object.keys(schema.properties);
  const name = scopedRecords.find(n => {
    const fields = objectiveTools[n].parameters.properties;
    return keys.length === Object.keys(fields).length && keys.every(k => Object.hasOwn(fields, k));
  });
  if (!name) return tool;
  const text = prompts.tool[name];
  const leader = selection.requested.includes('objective_report');
  const actions = definitions[name].actions;
  const visible = name === 'objective' ? ['get']
    : name === 'objective_notes' && !leader ? ['read'] : Object.keys(actions);
  const allowed = new Set(['action']);
  for (const action of visible) {
    for (const field of [...actions[action].required, ...actions[action].optional]) allowed.add(field);
  }
  allowed.delete('objectiveId');
  const properties = Object.fromEntries(Object.entries(schema.properties).filter(([k]) => allowed.has(k)));
  const descriptions = visible.map(action => `${action} — ${text[`action.${action}.worker`] ?? text[`action.${action}`]}`);
  properties.action = { ...properties.action, enum: visible, description: [text.action, ...descriptions].filter(Boolean).join('\n') };
  const description = (leader && text['description.leader']) || text['description.worker'] || text.description;
  const parameters = { ...schema, properties };
  if (schema.required) parameters.required = schema.required.filter(k => allowed.has(k));
  return { ...tool, description, [key]: parameters };
}

const factGetFields = objectiveTools.fact_get.parameters.properties;
const factGetFieldCount = Object.keys(factGetFields).length;

function verifierFactGet(tool, selection) {
  const key = ['parameters', 'input_schema', 'parametersJsonSchema'].find(k => tool?.[k]?.properties?.factId);
  if (!key || !(selection.pendingToolNames ?? selection.resolved).includes(tool.name)) return tool;
  const schema = tool[key];
  const keys = Object.keys(schema.properties);
  if (keys.length !== factGetFieldCount || !keys.every(k => Object.hasOwn(factGetFields, k))) return tool;
  const allowed = new Set(['factId', 'cursor']);
  const properties = Object.fromEntries(Object.entries(schema.properties).filter(([k]) => allowed.has(k)));
  const description = prompts.tool.fact_get['description.verifier'] || tool.description;
  const parameters = { ...schema, properties };
  if (Array.isArray(schema.required)) parameters.required = schema.required.filter(k => allowed.has(k));
  return { ...tool, description, [key]: parameters };
}

function mapField(owner, key, project) {
  if (!Array.isArray(owner?.[key])) return owner;
  const items = owner[key].map(project);
  return items.some((item, i) => item !== owner[key][i]) ? { ...owner, [key]: items } : owner;
}

function projectToolDeclarations(payload, project) {
  const declarations = container => mapField(container, 'tools', tool => {
    if (tool?.functionDeclarations) return mapField(tool, 'functionDeclarations', project);
    if (!tool?.function) return project(tool);
    const fn = project(tool.function);
    return fn === tool.function ? tool : { ...tool, function: fn };
  });
  // Responses can put even the first tool batch in input. Only visit tool
  // declarations, never message contents, past calls or their results.
  let next = mapField(declarations(payload), 'input', item =>
    ['additional_tools', 'tool_search_output'].includes(item?.type) ? declarations(item) : item);
  const config = declarations(payload?.config);
  if (config !== payload?.config) next = { ...next, config };
  if (next !== payload) return { payload: next };
}

export function workerToolRequest(payload, selection) {
  return projectToolDeclarations(payload, fn => workerRecord(fn, selection));
}

export function verifierToolRequest(payload, selection) {
  return projectToolDeclarations(payload, fn => verifierFactGet(fn, selection));
}

function invalid(message) { throw Object.assign(new Error(message), { code: errorCode }); }
const plain = value => value !== null && typeof value === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(value));

export function objectiveInput(name, args, { boundRun = false } = {}) {
  const validate = validators.get(name);
  if (!validate || !plain(args)) invalid('Expected a known Objective tool and a JSON object.');
  const input = { ...args };
  if (boundRun && scopedRecords.includes(name)) delete input.objectiveId;
  // Drop only declared transport placeholders. Unknown fields (even null) still fail.
  for (const [key, value] of Object.entries(args)) {
    if (!Object.hasOwn(objectiveTools[name].parameters.properties, key)) continue;
    const replacement = key === 'newText' && args.action === 'edit';
    if ((value === '' && !replacement) || (Array.isArray(value) && !value.length && types[key]?.type === 'array')
      || (key === 'individualGuidance' && plain(value) && !Object.keys(value).length)
      || (key === 'force' && value === false && args.action !== 'stop')) delete input[key];
    else if (typeof value === 'string' && (!value.isWellFormed() || value.includes('\0') || (!replacement && key !== 'oldText' && !value.trim()))) {
      invalid(`Invalid text for ${key}.`);
    }
  }
  const clean = validate(input);
  if (name === 'objective' && clean.action === 'update' && !clean.title && !clean.statement) invalid('Provide title or statement.');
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
