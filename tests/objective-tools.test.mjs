import test from 'node:test';
import assert from 'node:assert/strict';
import { padStrictNullableFields, strictifyJsonSchema, validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import {
  objectiveEvent, objectiveInput, objectiveLeaderDuty, objectiveRole, objectiveToolNames, objectiveTools,
  objectiveOperation,
} from '../packages/hana-math/objective-tools.mjs';

function invalid(name, args) {
  assert.throws(() => objectiveInput(name, args), { code: 'RESEARCH_TOOL_INVALID_INPUT' });
}
function roundTrip(name, args) {
  const strict = strictifyJsonSchema(objectiveTools[name].parameters);
  const padded = padStrictNullableFields(args, strict);
  assert.deepEqual(validateStrictJsonSchemaValue(padded, strict).errors, []);
  assert.deepEqual(objectiveInput(name, padded), args);
}

test('registered tools expose only the actions and scope of their intended identity', () => {
  const main = objectiveToolNames('main');
  const worker = objectiveToolNames('worker');
  const leader = objectiveToolNames('worker', { leader: true });
  const verifier = objectiveToolNames('verifier');
  assert.deepEqual(leader.filter(name => !worker.includes(name)), ['leader_objective_notes', 'objective_report']);
  assert.deepEqual(worker.filter(name => !leader.includes(name)), ['worker_objective_notes']);
  assert.ok(!main.includes('objective_report') && !main.includes('research_mode'));
  assert.ok(!worker.includes('team') && !worker.includes('goal'));
  assert.deepEqual(verifier, ['verifier_fact_get', 'search_arxiv_theorems', 'math_verification_report']);
  const selected = new Set([...main, ...worker, ...leader, ...verifier, 'refiner_fact_graph']);
  selected.delete('search_arxiv_theorems');
  selected.delete('math_verification_report');
  assert.deepEqual(new Set(Object.keys(objectiveTools)), selected);
  for (const [name, tool] of Object.entries(objectiveTools)) {
    assert.equal(name, tool.name);
    for (const node of [tool, ...Object.values(tool.parameters.properties)]) {
      assert.ok(node.description && !node.description.includes('undefined'), name);
    }
  }
  for (const operation of ['objective', 'project_notes', 'objective_notes', 'objective_memory', 'fact_graph']) {
    assert.ok(!Object.hasOwn(objectiveTools, operation));
    for (const role of ['main', 'worker']) assert.equal(objectiveOperation(role + '_' + operation), operation);
  }
  for (const name of worker.filter(name => name.startsWith('worker_'))) {
    assert.ok(!Object.hasOwn(objectiveTools[name].parameters.properties, 'objectiveId'));
  }
  for (const name of ['worker_objective', 'worker_project_notes', 'worker_objective_notes']) {
    assert.deepEqual(objectiveTools[name].parameters.properties.action.enum, [name === 'worker_objective' ? 'get' : 'read']);
  }
  assert.throws(() => objectiveToolNames('leader'), { code: 'ROLE_INVALID' });
});

test('notes and memory enforce the registered identity before service dispatch', () => {
  assert.deepEqual(objectiveTools.main_project_notes.parameters.properties.action.enum, ['read', 'write']);
  roundTrip('main_project_notes', { action: 'write', content: 'The argument reduces to the boundary case.' });
  invalid('main_project_notes', { action: 'read', content: 'B' });
  roundTrip('leader_objective_notes', { action: 'edit', oldText: ' $x$\n', newText: '' });
  invalid('leader_objective_notes', { action: 'edit', oldText: 'A', newText: null });
  invalid('leader_objective_notes', { action: 'read', newText: 'B' });
  const read = { action: 'read', cursor: 'next' };
  for (const name of ['worker_project_notes', 'worker_objective_notes', 'leader_objective_notes', 'main_project_notes']) roundTrip(name, read);
  roundTrip('main_objective_notes', { objectiveId: 'obj-1', cursor: 'next' });
  invalid('main_objective_notes', { cursor: 'next' });
  invalid('main_objective_notes', { action: 'read', objectiveId: 'obj-1' });
  roundTrip('main_objective_memory', { ...read, objectiveId: 'obj-1' });
  invalid('main_objective_memory', read);
  for (const operation of ['objective_notes', 'objective_memory']) {
    invalid('worker_' + operation, { ...read, objectiveId: 'obj-2' });
  }
  roundTrip('main_objective_memory', { action: 'search', objectiveId: 'obj-1', query: 'neck' });
  for (const name of ['main_objective_notes', 'worker_objective_notes', 'worker_project_notes']) {
    invalid(name, { action: 'write', content: 'A', ...(name.startsWith('main_') && { objectiveId: 'obj-1' }) });
  }
  invalid('main_objective_memory', { action: 'write', objectiveId: 'obj-1', content: 'A' });
});

test('assignment, scheduling and revision distinguish missing, empty and unrelated inputs', () => {
  const assignment = { action: 'assign', objectiveId: 'obj-1', researchers: ['Iris', 'Rose'], leader: 'Iris', individualGuidance: { Rose: 'Try a neck.' } };
  roundTrip('team', assignment);
  invalid('team', { ...assignment, individualGuidance: { Other: 'Try a neck.' } });
  invalid('team', { ...assignment, researchers: [] });
  invalid('team', { action: 'transfer', researcher: 'Rose' });
  invalid('main_objective', { action: 'update', objectiveId: 'obj-1', title: '', statement: null });
  roundTrip('main_objective', { action: 'update', objectiveId: 'obj-1', title: 'A' });
  assert.deepEqual(objectiveInput('goal', { action: 'status', factIds: [], narrative: '' }), { action: 'status' });
  invalid('goal', { action: 'status', force: false });
  invalid('goal', { action: 'complete', factIds: ['a'.repeat(16)], force: true });
  invalid('goal', { action: 'complete', factIds: [] });
  invalid('research_mode', { action: 'standby' });
});

test('new results, alternative proofs and graph operations have distinct structural contracts', () => {
  const proof = { factId: 'D', proof: '$A \\implies D$', predecessors: ['A'], external_refs: [{ title: 'Test' }] };
  roundTrip('fact_submit', proof);
  const result = { title: 'D', statement: '$D$', proof: '$A \\implies D$' };
  assert.deepEqual(objectiveInput('fact_submit', { ...result, factId: '', predecessors: [], external_refs: [] }), result);
  invalid('fact_submit', { ...proof, statement: 'Changed.' });
  invalid('fact_submit', { proof: 'Proof only.' });
  invalid('fact_submit', { ...result, external_refs: ['bad'] });
  const change = { action: 'switch_proof', factId: 'D', proofId: 'P2' };
  roundTrip('main_fact_graph', change);
  invalid('main_fact_graph', { ...change, cursor: 'next' });
  for (const name of ['worker_fact_graph', 'refiner_fact_graph']) {
    invalid(name, change);
    invalid(name, { action: 'dependencies', factId: 'D', depth: 0 });
    roundTrip(name, { action: 'diff', left: ['D'], right: ['A'], mode: 'full' });
  }
  invalid('fact_revoke', { action: 'revoke_proof', factId: 'D', reason: 'Gap.' });
  invalid('fact_prune', { action: 'archive', factIds: ['D'] });
  roundTrip('math_reference_read', { action: 'fact_get', reference: 'other', section: 'full', factId: 'D', proofId: 'P2' });
  invalid('math_reference_read', { action: 'fact_search', query: 'neck' });
  invalid('fact_get', { factId: 'D', section: 'statement', proofId: 'P2' });
});

test('role text stays separate from leadership, private guidance and single-pass event data', () => {
  const worker = objectiveRole('worker');
  assert.equal(worker.common, objectiveRole('main').common);
  assert.equal(worker.common, objectiveRole('verifier').common);
  assert.doesNotMatch(worker.duty, /leader/i);
  const base = { researcher: 'Rose', objectiveId: 'obj-1', title: 'Gap', statement: '$x_{{title}}$', members: 'Iris, Rose',
    leaderOrNone: 'Iris', leaderDuty: '', guidanceBlock: '', objectiveNotesOrLocator: 'Notes', materialAndReferenceLocators: '' };
  const opening = objectiveEvent('workerStart', base);
  assert.ok(opening.includes(base.statement));
  assert.ok(objectiveLeaderDuty && !opening.includes(objectiveLeaderDuty));
  assert.ok(objectiveEvent('workerStart', { ...base, leaderDuty: objectiveLeaderDuty }).includes(objectiveLeaderDuty));
  assert.throws(() => objectiveEvent('registered', { title: 'Gap', factId: 'D', submissionId: 's' }), /proofId/);
});
