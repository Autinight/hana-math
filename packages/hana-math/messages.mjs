import templates from './messages.generated.mjs';

// Substitute once. User material can contain braces, Markdown and literal template keys.
export function message(key, values = {}, variant = 0) {
  const template = templates[key]?.[variant];
  if (!template) throw new Error(`Unknown prompt ${key}[${variant}]`);
  return template.replace(/\{\{(\w+)\}\}/g, (_, field) => {
    if (!Object.hasOwn(values, field) || values[field] == null) throw new Error(`Missing ${field} for ${key}`);
    return String(values[field]);
  });
}
