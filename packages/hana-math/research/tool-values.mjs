import { isProxy } from 'node:util/types';

export const TEXT = 256 * 1024, SMALL = 4096, TOTAL = 1024 * 1024, ITEMS = 128;
export const ID = /^[a-z0-9][a-z0-9-]{0,63}$/, FID = /^[a-f0-9]{16}$/;

export const plain = (v) => v !== null && typeof v === 'object' && !isProxy(v) && !Array.isArray(v) && [null, Object.prototype].includes(Object.getPrototypeOf(v));
export const error = (code) => Object.assign(new Error(code), { code });
const validationHints = new WeakMap();
export const validationHint = cause => validationHints.get(cause);
export function recordInputHint(cause) {
  if (cause.code === 'RESEARCH_TOOL_INVALID_INPUT') validationHints.set(cause, cause.message);
}
export function failInput(hint) { const err = error('RESEARCH_TOOL_INVALID_INPUT'); if (hint) validationHints.set(err, hint); throw err; }
export function check(ok, code = 'RESEARCH_TOOL_INVALID_INPUT', hint = null) {
  if (!ok) {
    if (code === 'RESEARCH_TOOL_INVALID_INPUT' && hint) failInput(hint);
    throw error(code);
  }
}

export const safeCode = (cause) => typeof cause?.code === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,63}$/.test(cause.code) ? cause.code : 'RESEARCH_TOOL_FAILED';

export function string(value, max = TEXT, nonempty = false, hint = null, limitCode = 'RESEARCH_TOOL_INVALID_INPUT', invalidCode = 'RESEARCH_TOOL_INVALID_INPUT') {
  check(typeof value === 'string' && value.isWellFormed() && !value.includes('\0') && (!nonempty || value.trim().length > 0), invalidCode, hint);
  check(Buffer.byteLength(value) <= max, limitCode, hint);
}

export function fid(value, hint = null) { check(typeof value === 'string' && FID.test(value), 'RESEARCH_TOOL_INVALID_INPUT', hint); }
export function id(value) { check(typeof value === 'string' && ID.test(value)); }
export function predecessors(value, hint = null) { check(Array.isArray(value) && value.length <= ITEMS && new Set(value).size === value.length, 'RESEARCH_TOOL_INVALID_INPUT', hint); value.forEach(item => fid(item, hint)); }
// Inspect descriptors before reading values: never execute getters/toJSON, drop
// undefined, collapse sparse arrays, or coerce non-JSON inputs into JSON.
export function jsonValue(value, { maxText = TEXT, maxTotal = TOTAL, maxItems = ITEMS, maxDepth = 6, limitCode = 'RESEARCH_TOOL_INPUT_LIMIT', invalidCode = 'RESEARCH_TOOL_INVALID_INPUT' } = {}) {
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

export const pageOptions = input => Object.fromEntries(['cursor', 'limit'].filter(key => Object.hasOwn(input, key)).map(key => [key, input[key]]));

export function failed(value) {
  return value.ok === false || value.success === false || value.failed === true || value.indeterminate === true
    || (Object.hasOwn(value, 'error') && value.error !== null && value.error !== false && value.error !== '')
    || (Object.hasOwn(value, 'write_error') && value.write_error !== null && value.write_error !== false && value.write_error !== '')
    || ['failed', 'error', 'invalid', 'incomplete', 'missing', 'interrupted', 'timed-out', 'indeterminate'].some((state) => value.state === state || value.status === state)
    || value.verdict === 'error';
}
