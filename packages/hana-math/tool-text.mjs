import copy from './tool-text.generated.mjs';

export function actionFields(required = [], optional = []) {
  return { required, fields: [...required, ...optional] };
}

export function describeAction(action, meaning, { fields, required }) {
  const needed = fields.filter(key => required.includes(key));
  const optional = fields.filter(key => !required.includes(key));
  const args = [];
  if (needed.length) args.push(`Required (${needed.join(', ')}).`);
  if (optional.length) args.push(`Optional (${optional.join(', ')}).`);
  return `${action} — ${meaning} ${args.join(' ') || 'No other fields.'}`;
}

// Shared schema nodes can mean different things at each path, e.g. two Fact
// IDs in a replacement pair. Give each occurrence its own public description.
export function toolDeclaration(name, schema, actions) {
  const text = copy[name];
  function annotate({ description, ...node }, path, field) {
    if (field) {
      const values = node.enum ?? node.anyOf?.find(branch => branch.enum)?.enum ?? [];
      const parts = [text[path]];
      for (const value of values) {
        const meaning = text[path + '=' + value];
        if (path === 'action') parts.push(describeAction(value, meaning, actions[value]));
        else if (meaning) parts.push(value + ' — ' + meaning);
      }
      node.description = parts.join('\n');
    }
    if (node.properties) node.properties = Object.fromEntries(Object.entries(node.properties)
      .map(([key, child]) => [key, annotate(child, path ? path + '.' + key : key, true)]));
    if (node.items) node.items = annotate(node.items, path + '[]', false);
    if (node.anyOf) node.anyOf = node.anyOf.map(branch => annotate(branch, path, false));
    return node;
  }
  return { name, description: text.$, parameters: structuredClone(annotate(schema, '', false)) };
}
