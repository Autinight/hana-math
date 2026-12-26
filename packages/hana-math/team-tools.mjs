import { actionFields } from './tool-text.mjs';
import { sessionFileId } from './tool-contracts.mjs';
import { readCursorSchema } from './read-pages.mjs';
import { nullableSchema, validateAgainstRawSchema } from './action-registry.mjs';

const text = { type: 'string', minLength: 1 };
const positive = { type: 'integer', minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
export const names = { type: 'array', items: { ...text, maxLength: 64 }, uniqueItems: true };
export const capacity = positive;
function tool(shared, properties, actions) {
  const required = ['action', shared];
  for (const [key, schema] of Object.entries(properties)) {
    if (!required.includes(key)) properties[key] = nullableSchema(schema);
  }
  const action = { type: 'string', enum: Object.keys(actions) };
  return { schema: { type: 'object', additionalProperties: false, required, properties: { action, ...properties } }, actions };
}
export function teamTools(modelSelection) {
  const profile = {
    displayName: text, avatarFileId: sessionFileId, description: text, identity: text, instructions: text,
    cost: positive, ...modelSelection,
  };
  const changes = Object.keys(profile);
  return {
    math_staffing: tool('projectId', {
      projectId: text, expectedRevision: { ...positive, minimum: 0 },
      researchers: names, capacity, suspended: names, cursor: readCursorSchema,
    }, {
      read: actionFields(['projectId'], ['cursor']),
      authorize: actionFields(['projectId', 'expectedRevision', 'researchers', 'capacity'], ['suspended']),
    }),
    math_researcher: tool('romanName', { expectedRevision: positive, romanName: text, ...profile }, {
      create: actionFields(['romanName', 'model'], changes.filter(key => key !== 'model')),
      check: actionFields(['romanName']),
      update: actionFields(['romanName', 'expectedRevision'], changes),
      retire: actionFields(['romanName', 'expectedRevision']),
    }),
  };
}

export function teamInput(input, schema) {
  return validateAgainstRawSchema(input, schema, { errorCode: 'RESEARCH_TOOL_INVALID_INPUT' });
}
