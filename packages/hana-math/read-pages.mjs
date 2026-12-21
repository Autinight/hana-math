import { createHash } from 'node:crypto';
import { MODEL_TOOL_TEXT_BYTES } from './fact-page.mjs';

export const readCursorSchema = { type: ['string', 'null'], pattern: '^r1_[a-zA-Z0-9_-]+$', maxLength: 1024 };
const sha = value => createHash('sha256').update(JSON.stringify(value, (_, x) =>
  x && typeof x === 'object' && !Array.isArray(x)
    ? Object.fromEntries(Object.keys(x).sort().map(k => [k, x[k]])) : x)).digest('hex');
const fits = value => Buffer.byteLength(JSON.stringify(value)) <= MODEL_TOOL_TEXT_BYTES;
const natural = v => Number.isSafeInteger(v) && v >= 0;
const invalid = () => { throw Object.assign(new Error('Discard the earlier pages and start again with the current selection.'), { code: 'READ_POSITION_INVALID' }); };
const tooLarge = () => { throw Object.assign(new Error('Cannot deliver a complete reading envelope.'), { code: 'READ_ENVELOPE_LIMIT' }); };
const enc = parts => 'r1_' + Buffer.from(JSON.stringify(parts)).toString('base64url');
const headers = ['ok', 'action', 'artifactId', 'canonicalArtifactId', 'artifact', 'permissions', 'authority', 'projectId',
  'referenceProjectId', 'readOnlyReference', 'warning', 'section', 'version', 'nextCursor',
  'paperId', 'activeVersion', 'path', 'factId', 'mode', 'view', 'exploreId', 'status', 'planId', 'branchId', 'taskId', 'level', 'subgoalId', 'submissionId', 'partial', 'subgoalStatus', 'subgoalCounts'];

function position(scope, args, list) {
  const { cursor, ...selection } = args;
  const key = sha([scope, selection]);
  const token = (source, version, row, offset) => enc([source, version, row, offset, sha([key, source, version, row, offset])]);
  if (cursor == null) return { token, source: null, row: 0, offset: 0 };
  if (list && !cursor.startsWith('r1_')) return { token, source: cursor, row: 0, offset: 0 };
  try {
    if (typeof cursor !== 'string' || cursor.length > readCursorSchema.maxLength) invalid();
    const [source, version, row, offset] = JSON.parse(Buffer.from(cursor.slice(3), 'base64url'));
    if (!natural(row) || !natural(offset) || (source !== null && (typeof source !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(source)))
      || (version !== null && !/^[a-f0-9]{64}$/.test(version)) || cursor !== token(source, version, row, offset)) invalid();
    return { token, source, version, row, offset };
  } catch { invalid(); }
}

function chunk(text, offset, build) {
  if (typeof text !== 'string' || !text.isWellFormed()) invalid();
  const chars = [...text];
  if (offset >= chars.length) invalid();
  const make = end => build(chars.slice(offset, end).join(''), end, chars.length);
  let lo = offset, hi = Math.min(chars.length, offset + MODEL_TOOL_TEXT_BYTES);
  const last = make(hi);
  if (fits(last)) return last;
  while (lo + 1 < hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(make(mid))) lo = mid;
    else hi = mid;
  }
  if (lo === offset) tooLarge();
  return make(lo);
}

function projection(item, canInline) {
  const fields = ['markdown', 'proof', 'text', 'task', 'theorem', 'statement', 'evidence', 'claim', 'content', 'report'];
  if (typeof item === 'string') return { text: item, encoding: 'text' };
  if (item && typeof item === 'object' && !Array.isArray(item)) {
    for (const field of fields) {
      const { [field]: text, ...rest } = item;
      if (typeof text !== 'string' || !text) continue;
      const info = { field, fields: rest, encoding: 'text' };
      if (canInline(text, info)) return { text, ...info };
    }
  }
  return { text: JSON.stringify(item), encoding: 'json' };
}

export function readActionPages(scope, args, load) {
  const { cursor, ...request } = args;
  const list = ['branch_list', 'task_list', 'list', 'list_proposals'].includes(request.action);
  return readPages(scope, args, source => load(source ? { ...request, cursor: source } : request,
    { continuation: !!cursor }), undefined, list);
}

/**
 * Page the final object including its wrapper. An inner Core page keeps its
 * native version and query. It advances only after the last outer fragment.
 * load must use the supplied source position only for the authorized read.
 */
export async function readPages(scope, args, load, recheck = () => {}, list = false) {
  const { token, source, version, row, offset } = position(scope, args, list);
  const raw = await load(source);
  await recheck();
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalid();
  const nested = raw.complete === false && typeof raw.hasMore === 'boolean' && 'nextCursor' in raw;
  if (!nested && !version && fits(raw)) return raw;
  const identity = sha(raw);
  if (version != null && version !== identity) invalid();
  const data = { ...raw };
  const nextSource = nested && raw.hasMore ? raw.nextCursor : null;
  if (nested) {
    if (raw.hasMore && (!nextSource || nextSource === source)) invalid();
    delete data.complete;
    delete data.hasMore;
    delete data.nextCursor;
  }
  const after = nextSource ? token(nextSource, null, 0, 0) : list ? raw.nextCursor ?? null : null;
  const part = (value, more = after) => ({
    ...value, readVersion: raw.version ?? identity, complete: false, hasMore: !!more, nextCursor: more,
  });
  if (!row && !offset && fits(part(data))) return part(data);
  const resume = (index, start) => token(source, identity, index, start);
  if (nested && data.fragment) {
    const f = data.fragment;
    if (row || f.end - f.start !== [...f.text].length) invalid();
    return chunk(f.text, offset, (text, end, total) => {
      const fragment = { ...f, start: f.start + offset, end: f.start + end, text, hasMore: end < total || f.hasMore };
      if (offset) delete fragment.fields;
      return part({ ...data, fragment }, end < total ? resume(0, end) : after);
    });
  }
  const fixed = {}, groups = {}, rows = [], values = [];
  for (const [field, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      groups[field] = [];
      value.forEach((item, index) => rows.push({ field, index, item }));
    } else if (value == null || typeof value === 'number' || typeof value === 'boolean'
      || headers.includes(field) && Buffer.byteLength(JSON.stringify({ ...fixed, [field]: value })) <= MODEL_TOOL_TEXT_BYTES / 2) {
      fixed[field] = value;
    } else values.push({ field, index: null, item: value });
  }
  rows.push(...values);
  if (row >= rows.length) invalid();
  function build(end) {
    const out = { ...fixed, ...structuredClone(groups) };
    let count = 0;
    for (let i = row; i < end; i++) {
      const { field, index, item } = rows[i];
      if (index == null) out[field] = item;
      else { out[field].push(item); count++; }
    }
    if (typeof out.returned === 'number') out.returned = count;
    if (typeof out.count === 'number') { out.totalSelected = out.count; out.count = count; }
    return part(out, end < rows.length ? resume(end, 0) : after);
  }
  if (!offset && fits(build(row + 1))) {
    let lo = row + 1, hi = rows.length + 1;
    while (lo + 1 < hi) {
      const mid = Math.floor((lo + hi) / 2);
      if (fits(build(mid))) lo = mid;
      else hi = mid;
    }
    return build(lo);
  }
  const { field: group, index, item } = rows[row];
  function fragmentPage(info, start, text, end, total) {
    const fragment = { group, index, ...info, start, end, total, text, hasMore: end < total };
    if (start) delete fragment.fields;
    const next = end < total ? resume(row, end) : row + 1 < rows.length ? resume(row + 1, 0) : after;
    return part({ ...fixed, ...groups, fragment }, next);
  }
  const { text, ...info } = projection(item, (body, metadata) => {
    const chars = [...body];
    return fits(fragmentPage(metadata, 0, chars[0], 1, chars.length));
  });
  return chunk(text, offset, (slice, end, total) => fragmentPage(info, offset, slice, end, total));
}
