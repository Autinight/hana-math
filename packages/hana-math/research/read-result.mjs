import { MODEL_TOOL_TEXT_BYTES } from '../fact-page.mjs';
import { isObjectiveWorkerRead } from '../runtime/research-runtime.mjs';

const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const keys = (v, names) => record(v) && Object.keys(v).length === names.length && names.every(k => Object.hasOwn(v, k));
const natural = v => Number.isSafeInteger(v) && v >= 0;
const id = v => typeof v === 'string' && /^[0-9a-f]{16}$/.test(v);
const ids = v => Array.isArray(v) && v.every(id) && v.length === new Set(v).size;
const sha = v => typeof v === 'string' && /^[0-9a-f]{64}$/.test(v);
const corePosition = v => typeof v === 'string' && /^p[0-9]{1,10}_[0-9]{1,10}_[0-9a-f]{64}$/.test(v);
function validFragment(op, args, f) {
  if (!record(f) || !keys(f, ['group', 'index', 'field', 'encoding', 'start', 'end', 'total', 'text', 'hasMore',
    ...('id' in f ? ['id'] : []), ...('fields' in f ? ['fields'] : [])])) return false;
  if (!natural(f.index) || !natural(f.start) || !natural(f.end) || !natural(f.total)
      || f.start >= f.end || f.end > f.total || f.hasMore !== (f.end < f.total)
      || typeof f.text !== 'string' || !f.text.isWellFormed() || [...f.text].length !== f.end - f.start
      || ('fields' in f && (f.start !== 0 || !record(f.fields)))
      || (f.field === null ? f.encoding !== 'json' : f.encoding !== 'text' || typeof f.field !== 'string')) return false;
  if (isObjectiveWorkerRead(op, args)) return id(f.id) && (f.field === null ? !f.fields : f.start > 0 || f.fields?.factId === f.id);
  if (op !== 'fact_search' || f.group !== 'results') return false;
  if (f.field === null) return true;
  return f.field === 'statement' && id(f.id) && (f.start > 0 || keys(f.fields, ['fact_id', 'score'])
    && f.fields.fact_id === f.id && Number.isFinite(f.fields.score) && f.fields.score > 0);
}

export function readPage(op, args, value) {
  if (!record(value) || Buffer.byteLength(JSON.stringify(value)) > MODEL_TOOL_TEXT_BYTES) return null;
  if (!Object.hasOwn(value, 'complete')) {
    if (args.cursor != null) return null;
    return { data: value, paged: false };
  }
  const { complete, hasMore, nextCursor, version, fragment, ...data } = value;
  const valid = corePosition;
  if (complete !== false || !sha(version) || typeof hasMore !== 'boolean'
    || (hasMore ? !valid(nextCursor) || nextCursor === args.cursor : nextCursor !== null || !args.cursor)
    || args.cursor != null && !valid(args.cursor)) return null;
  if (fragment !== undefined && (!validFragment(op, args, fragment)
    || fragment.hasMore && !hasMore || (args.cursor ? Number(args.cursor.split('_')[1]) : 0) !== fragment.start)) return null;
  if (fragment === undefined && Number(args.cursor?.split('_')[1] ?? 0)) return null;
  return { data, paged: true, fragment };
}

const factKeys = (row, fields) => keys(row, ['factId', 'factSeq', ...fields])
  && (row.factSeq === null || Number.isSafeInteger(row.factSeq) && row.factSeq > 0);
const attribution = ['author', 'workerId', 'objectiveId'];
const attributed = row => attribution.every(k => typeof row[k] === 'string' && row[k]);
const proof = row => record(row) && id(row.proofId) && ids(row.predecessors);
function objectiveFact(args, row) {
  const section = args.section ?? 'statement';
  if (section === 'proofs') return keys(row, ['proofId', 'predecessors', 'active', ...attribution])
    && proof(row) && attributed(row) && typeof row.active === 'boolean';
  if (!record(row) || row.factId !== args.factId) return false;
  const statement = typeof row.title === 'string' && typeof row.statement === 'string';
  if (section === 'statement') return factKeys(row, ['title', 'statement']) && statement;
  if (!id(row.proofId) || args.proofId && args.proofId !== row.proofId) return false;
  if (section === 'intuition') return factKeys(row, ['proofId', 'intuition']) && typeof row.intuition === 'string';
  const fields = ['proofId', 'proof', 'predecessors'];
  if (typeof row.proof !== 'string' || !ids(row.predecessors)) return false;
  if (section === 'proof') return factKeys(row, fields);
  return section === 'full' && factKeys(row, [...fields, 'title', 'statement', 'intuition', 'externalRefs', ...attribution])
    && statement && attributed(row) && typeof row.intuition === 'string' && Array.isArray(row.externalRefs) && row.externalRefs.every(record);
}

export function objectiveReadMatches(op, args, raw) {
  if (!isObjectiveWorkerRead(op, args)) return false;
  const page = readPage(op, args, raw);
  if (!page) return false;
  const { data, fragment } = page;
  const get = op === 'objective_fact_get', search = op === 'objective_fact_search';
  if (get && (!id(data.factId) || data.factId !== args.factId)) return false;
  const full = args.mode === 'full';
  function matches(row) {
    if (get) return objectiveFact(args, row);
    if (search) return factKeys(row, ['statement']) && id(row.factId) && typeof row.statement === 'string';
    return factKeys(row, ['title', 'activeProofId', 'proofs', ...(full ? ['statement'] : [])])
      && id(row.factId) && typeof row.title === 'string' && (!full || typeof row.statement === 'string')
      && Array.isArray(row.proofs) && row.proofs.every(p => keys(p, ['proofId', 'predecessors']) && proof(p))
      && row.proofs.some(p => p.proofId === row.activeProofId);
  }
  if (get && args.section !== 'proofs') {
    if (!fragment) return !page.paged && matches(data);
    if (!factKeys(data, []) || fragment.group !== 'fact' || fragment.index !== 0 || fragment.id !== args.factId) return false;
  } else {
    const groups = get ? ['proofs'] : search ? ['results'] : args.action === 'diff' ? ['common', 'leftOnly', 'rightOnly'] : ['nodes'];
    if (!(get ? factKeys(data, groups) : keys(data, groups)) || !groups.every(k => Array.isArray(data[k]))) return false;
    const rows = groups.flatMap(k => data[k]);
    if (fragment) {
      if (!groups.includes(fragment.group) || rows.length) return false;
    } else {
      if (get && !page.paged && rows.filter(row => row?.active).length !== 1) return false;
      return (!search || rows.length <= (args.limit ?? 10)) && rows.every(matches);
    }
  }
  // Composite records can be split as JSON. Only the first text fragment
  // carries the other fields; subsequent parts are bound by Core's cursor.
  if (fragment.field === null) return true;
  if (get ? args.section === 'proofs' : !search && !full) return false;
  const field = get && ['proof', 'intuition'].includes(args.section) ? args.section : 'statement';
  return fragment.field === field && (fragment.start > 0 || matches({ ...fragment.fields, [field]: fragment.text }));
}
