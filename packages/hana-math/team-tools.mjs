import { sessionFileId } from './tool-contracts.mjs';
import { readCursorSchema } from './read-pages.mjs';
import { nullableSchema, validateAgainstRawSchema } from './action-registry.mjs';

const text = { type: 'string', minLength: 1 };
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
export const names = { type: 'array', items: { ...text, maxLength: 64 }, uniqueItems: true };
export const capacity = positive;
function tool(properties, required = ['action']) {
  for (const [key, schema] of Object.entries(properties)) {
    if (!required.includes(key)) properties[key] = nullableSchema(schema);
  }
  return { type: 'object', additionalProperties: false, required, properties };
}
export function teamTools(modelSelection) {
  return {
    math_staffing: tool({
      action: { type: 'string', enum: ['read', 'authorize'] },
      projectId: text, expectedRevision: { ...positive, minimum: 0 },
      researchers: names, capacity, suspended: names, cursor: readCursorSchema,
    }, ['action', 'projectId']),
    math_researcher: tool({
      action: { type: 'string', enum: ['create', 'check', 'update', 'retire'] },
      expectedRevision: positive,
      romanName: text, displayName: text, avatarFileId: sessionFileId, description: text, identity: text, instructions: text,
      cost: positive, ...modelSelection,
    }, ['action', 'romanName']),
  };
}

export function teamInput(input, schema) {
  return validateAgainstRawSchema(input, schema, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
}
