import test from 'node:test';
import assert from 'node:assert/strict';
import { padStrictNullableFields, strictifyJsonSchema, validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { objectiveInput, objectiveTools } from '../packages/hana-math/objective-tools.mjs';

function roundTrip(name, args) {
  const strict = strictifyJsonSchema(objectiveTools[name].parameters);
  const padded = padStrictNullableFields(args, strict);
  assert.deepEqual(validateStrictJsonSchemaValue(padded, strict).errors, []);
  assert.deepEqual(objectiveInput(name, padded), args);
}

test('strict tool inputs preserve the chosen leader, private guidance and note content', () => {
  const objectiveId = 'obj-1';
  roundTrip('team', { action: 'assign', objectiveId, researchers: ['Iris', 'Rose'],
    leader: 'Iris', individualGuidance: { Rose: 'Try a neck.' } });
  roundTrip('team', { action: 'set_leader', objectiveId, leader: 'Rose' });
  roundTrip('main_objective_notes', { objectiveId });
  roundTrip('main_project_notes', { action: 'write', content: 'The argument reduces to the boundary case.' });
  roundTrip('leader_objective_notes', { action: 'edit', oldText: ' $x$\n', newText: '' });
});

test('a new proof may cite dependencies but cannot change the existing statement', () => {
  const proof = { factId: 'D', proof: '$A \\implies D$', predecessors: ['A'], external_refs: [{ title: 'Test' }] };
  roundTrip('fact_submit', proof);
  assert.throws(() => objectiveInput('fact_submit', { ...proof, statement: 'Changed.' }),
    { code: 'RESEARCH_TOOL_INVALID_INPUT' });
});
