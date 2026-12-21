// Pure validation for per-worker dispatch metadata. No storage, Agent, Host or session writes.
import { isProxy } from 'node:util/types';

// A public display label, never a title inferred from TASK.md or proof text.
export const DEFAULT_WORKER_DISPLAY_TITLE = '证明任务';

export function workerDisplayTitle(value) {
  if (typeof value !== 'string' || value.length > 48 || [...value].length > 24
    || !/[\p{L}\p{N}]/u.test(value) || /[^\p{L}\p{N}\p{M} -]|\p{Default_Ignorable_Code_Point}/u.test(value)) return undefined;
  return value.replace(/ +/g, ' ').trim();
}

const fail = code => { throw Object.assign(new Error(code), { code }); };
function dataObject(value, allowed, required) {
  return value !== null && typeof value === 'object' && !isProxy(value) && !Array.isArray(value)
    && [Object.prototype, null].includes(Object.getPrototypeOf(value))
    && Reflect.ownKeys(value).every(key => {
      const d = Object.getOwnPropertyDescriptor(value, key);
      return typeof key === 'string' && allowed.includes(key) && d.enumerable && Object.hasOwn(d, 'value');
    }) && required.every(key => Object.hasOwn(value, key));
}
export function validateWorkerModel(model) {
  if (!dataObject(model, ['provider', 'id'], ['provider', 'id'])
    || ![model.provider, model.id].every(value => typeof value === 'string' && value.trim().length > 0 && value.length <= 256 && !/[\x00-\x1f]/.test(value))) fail('INVALID_MODEL');
  return { provider: model.provider, id: model.id };
}
function plainArray(value) {
  return Array.isArray(value) && !isProxy(value) && Object.getPrototypeOf(value) === Array.prototype
    && value.length <= 16384 && Reflect.ownKeys(value).length === value.length + 1
    && Array.from({ length: value.length }, (_, i) => Object.getOwnPropertyDescriptor(value, String(i)))
      .every(d => d?.enumerable && Object.hasOwn(d, 'value'));
}
function supportedStrings(value) {
  if (!plainArray(value) || value.length > 128 || !value.every(v => typeof v === 'string' && v.trim().length > 0 && v.length <= 128 && !/[\x00-\x1f]/.test(v))) fail('INVALID_THINKING_LEVEL');
  return value;
}
export function normalizeWorkerDispatch(input) {
  if (!dataObject(input, ['model', 'thinkingLevel'], [])) fail('INVALID_INPUT');
  const output = {};
  if (Object.hasOwn(input, 'model')) output.model = validateWorkerModel(input.model);
  if (Object.hasOwn(input, 'thinkingLevel')) {
    if (typeof input.thinkingLevel !== 'string' || !input.thinkingLevel.trim() || input.thinkingLevel.length > 128 || /[\x00-\x1f]/.test(input.thinkingLevel) || input.thinkingLevel === 'auto') fail('INVALID_THINKING_LEVEL');
    output.thinkingLevel = input.thinkingLevel;
  }
  return output;
}
function sameCatalogData(a, b, ancestors = new Set()) {
  if (a === null || typeof a !== 'object') return Object.is(a, b);
  if (!b || typeof b !== 'object' || isProxy(a) || isProxy(b) || ancestors.has(a)) return false;
  const keys = Object.keys(a);
  if (Array.isArray(a) ? !plainArray(a) || !plainArray(b) || a.length !== b.length
    : !dataObject(a, keys, []) || !dataObject(b, keys, keys)) return false;
  ancestors.add(a);
  const same = keys.every(key => sameCatalogData(a[key], b[key], ancestors));
  ancestors.delete(a);
  return same;
}
export function validateWorkerSelection(input, catalog) {
  const selection = normalizeWorkerDispatch(input);
  const { model } = selection;
  if (!model) fail('INVALID_MODEL');
  if (!plainArray(catalog)) fail('INVALID_MODEL_CATALOG');
  let selected;
  for (const row of catalog) {
    if (!row || typeof row !== 'object' || isProxy(row)) continue;
    if (Object.getOwnPropertyDescriptor(row, 'provider')?.value !== model.provider
      || Object.getOwnPropertyDescriptor(row, 'id')?.value !== model.id) continue;
    if (selected && !sameCatalogData(selected, row)) fail('INVALID_MODEL_CATALOG');
    selected = row;
  }
  if (!selected) fail('MODEL_NOT_AVAILABLE');
  if (selection.thinkingLevel) {
    const read = key => {
      const d = Object.getOwnPropertyDescriptor(selected, key);
      if (d && (!d.enumerable || !Object.hasOwn(d, 'value'))) fail('INVALID_MODEL_CATALOG');
      return d?.value;
    };
    const levels = read('thinkingLevels'), custom = read('customThinkingLevels');
    const supported = [...(levels === undefined ? [] : supportedStrings(levels)), ...(custom === undefined ? [] : supportedStrings(custom))];
    if (!supported.includes(input.thinkingLevel)) fail('INVALID_THINKING_LEVEL');
  }
  // defaultThinkingLevel is deliberately not read, expanded or persisted.
  return selection;
}
