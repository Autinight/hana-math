import lines from './lines.generated.mjs';
import templates from './messages.generated.mjs';

// Substitute once. User material can contain braces, Markdown and literal template keys.
export function message(key, values = {}, variant = 0) {
  const template = templates[key]?.[variant];
  if (!template) throw new Error(`Unknown prompt ${key}[${variant}]`);
  return substitute(template, values, key);
}

export function line(key, values = {}) { return substitute(lines[key], values, key); }

export function substitute(template, values, key) {
  return template.replace(/\{\{(\w+)\}\}/g, (_, field) => {
    if (!Object.hasOwn(values, field) || values[field] == null) throw new Error(`Missing ${field} for ${key}`);
    return String(values[field]);
  });
}

export function referenceText(refs = []) {
  return refs.map(({ projectId, label, note }) => substitute(templates.R3[0].split('\n')[0]
    .replace(' · {{label}}', label ? ' · {{label}}' : '').replace(' · {{note}}', note ? ' · {{note}}' : ''),
  { projectId, label, note }, 'R3')).join('\n');
}
