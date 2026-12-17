import copy from './tool-text.generated.mjs';

// Shared schema nodes can mean different things at each path, e.g. two Fact
// IDs in a replacement pair. Give each occurrence its own public description.
export function toolDeclaration(name, schema, variant = name) {
  const text = copy[variant];
  function annotate({ description, ...node }, path, field) {
    if (field) {
      const values = node.enum ?? node.anyOf?.find(branch => branch.enum)?.enum ?? [];
      const parts = [text[path]];
      for (const value of values) {
        const meaning = text[path + '=' + value];
        if (meaning) parts.push(value + ' — ' + meaning);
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
