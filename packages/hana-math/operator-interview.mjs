import { isProxy } from 'node:util/types';
import templates from './messages.generated.mjs';

const [title, ...sections] = templates.operator.split('\n\n');
const parameter = /\{\{(\w+)\}\}/;
export const operatorFields = Object.freeze([...templates.operator.matchAll(/\{\{(\w+)\}\}/g)].map(match => match[1]));
const invalid = () => { throw Object.assign(new Error('PROJECT_OPERATOR_PROFILE_INVALID'), { code: 'PROJECT_OPERATOR_PROFILE_INVALID' }); };

function readAnswers(value, allowRemoval) {
  if (value === null || typeof value !== 'object' || isProxy(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  const result = {};
  for (const key of Reflect.ownKeys(value)) {
    const d = Object.getOwnPropertyDescriptor(value, key);
    if (!operatorFields.includes(key) || !d.enumerable || !Object.hasOwn(d, 'value')) invalid();
    const v = d.value;
    if (v === null && allowRemoval) { result[key] = null; continue; }
    if (key === 'spendWarningUsd') {
      if (!Number.isFinite(v) || v < 0) invalid();
    } else if (typeof v !== 'string' || !v.isWellFormed() || !v.trim() || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/u.test(v) || Buffer.byteLength(v) > 1024) invalid();
    if (['name', 'timezone', 'language'].includes(key) && /[\r\n\u2028\u2029]/u.test(v)) invalid();
    result[key] = v;
  }
  return result;
}

// Missing leaves an answer intact; null explicitly forgets it for future projects.
export function updateOperatorAnswers(current, patch) {
  const next = readAnswers(current, false);
  for (const [key, value] of Object.entries(readAnswers(patch, true))) {
    if (value === null) delete next[key]; else next[key] = value;
  }
  return next;
}

export function renderOperatorProfile(answers) {
  const values = readAnswers(answers, false);
  if (!Object.keys(values).length) return null;
  const lines = [title];
  for (const section of sections) {
    const [heading, ...items] = section.split('\n');
    const entries = [];
    for (const item of items) {
      const key = item.match(parameter)[1];
      if (Object.hasOwn(values, key)) entries.push(item.replace(parameter, () => values[key]));
    }
    if (entries.length) lines.push('', heading, ...entries);
  }
  return lines.join('\n') + '\n';
}
