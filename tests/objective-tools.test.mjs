import test from 'node:test';
import assert from 'node:assert/strict';
import { padStrictNullableFields, strictifyJsonSchema, validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import {
  objectiveEvent, objectiveInput, objectiveLeaderDuty, objectiveOperation, objectiveRole, objectiveToolNames, objectiveTools,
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

test('Objective sessions select distinct App registrations, not a union of role parameters', () => {
  const main = objectiveToolNames('main');
  const worker = objectiveToolNames('worker');
  const leader = objectiveToolNames('worker', { leader: true });
  const verifier = objectiveToolNames('verifier');
  assert.deepEqual(main.map(objectiveOperation), ['objective', 'team', 'goal', 'project_notes', 'objective_notes', 'objective_memory',
    'fact_search', 'fact_get', 'math_reference_read', 'fact_graph', 'fact_prune', 'fact_revoke', 'math_material_read', 'search_arxiv_theorems']);
  assert.deepEqual(worker.map(objectiveOperation), ['objective', 'research_mode', 'project_notes', 'objective_notes', 'objective_memory',
    'fact_search', 'fact_get', 'math_reference_read', 'fact_graph', 'fact_submit', 'math_material_read', 'search_arxiv_theorems']);
  assert.deepEqual(worker.filter(name => !leader.includes(name)), ['objective_notes']);
  assert.deepEqual(leader.filter(name => !worker.includes(name)), ['leader_objective_notes', 'objective_report']);
  assert.deepEqual(verifier, ['verifier_material_read', 'search_arxiv_theorems', 'math_verification_report']);
  const selected = new Set([...main, ...worker, ...leader, ...verifier]);
  selected.delete('search_arxiv_theorems');
  selected.delete('math_verification_report');
  assert.deepEqual(new Set(Object.keys(objectiveTools)), selected);
  for (const [key, tool] of Object.entries(objectiveTools)) {
    assert.equal(key, tool.name);
    for (const node of [tool, ...Object.values(tool.parameters.properties)]) {
      assert.ok(node.description && !node.description.includes('undefined'), key);
    }
  }
  const visible = names => JSON.stringify(names.map(name => objectiveTools[name]));
  assert.doesNotMatch(visible(worker), /objectiveId|newText|switch_proof|proof to activate|objective_report/);
  assert.doesNotMatch(visible(main), /objective_report|What you want to share|Maintain the team's shared understanding/);
  assert.doesNotMatch(visible(verifier), /research skill|review of your own submission/);
  assert.equal(objectiveTools.worker_objective.parameters.properties.action.description, 'get — Read the current statement, members and leader.');
  assert.throws(() => objectiveToolNames('leader'), { code: 'ROLE_INVALID' });
});

test('notes and memory enforce role and action fields even when providers pad the input', () => {
  for (const name of ['project_notes', 'leader_objective_notes']) {
    roundTrip(name, { action: 'edit', oldText: ' $x$\n', newText: '' });
    invalid(name, { action: 'edit', oldText: 'A', newText: null });
    invalid(name, { action: 'read', newText: 'B' });
  }
  const read = { action: 'read', cursor: 'next' };
  for (const name of ['worker_project_notes', 'objective_notes', 'leader_objective_notes', 'project_notes']) roundTrip(name, read);
  roundTrip('main_objective_notes', { ...read, objectiveId: 'obj-1' });
  invalid('main_objective_notes', read);
  invalid('worker_project_notes', { action: 'write', content: 'A' });
  invalid('objective_notes', { action: 'edit', oldText: 'A', newText: '' });
  invalid('worker_objective', { action: 'get', objectiveId: null });
  invalid('objective_memory', { ...read, objectiveId: 'obj-2' });
  invalid('main_objective_memory', { action: 'write', objectiveId: 'obj-1', content: 'A' });
  roundTrip('main_objective_memory', { action: 'search', objectiveId: 'obj-1', query: 'neck' });
});

test('assignment, scheduling and revision distinguish missing, empty and unrelated inputs', () => {
  const assignment = { action: 'assign', objectiveId: 'obj-1', researchers: ['Iris', 'Rose'], leader: 'Iris', individualGuidance: { Rose: 'Try a neck.' } };
  roundTrip('team', assignment);
  invalid('team', { ...assignment, individualGuidance: { Other: 'Try a neck.' } });
  invalid('team', { ...assignment, researchers: [] });
  invalid('team', { action: 'transfer', researcher: 'Rose' });
  invalid('objective', { action: 'update', objectiveId: 'obj-1', title: '', statement: null });
  roundTrip('objective', { action: 'update', objectiveId: 'obj-1', title: 'A' });
  assert.deepEqual(objectiveInput('goal', { action: 'status', force: false, factIds: [], narrative: '' }), { action: 'status' });
  roundTrip('goal', { action: 'stop', force: false });
  invalid('goal', { action: 'status', force: true });
  invalid('goal', { action: 'complete', factIds: [] });
  invalid('research_mode', { action: 'standby' });
});

test('new results, alternative proofs and graph operations have distinct structural contracts', () => {
  const proof = { factId: 'D', proof: '$A \\implies D$', predecessors: ['A'], external_refs: [{ title: 'Test' }] };
  roundTrip('objective_fact_submit', proof);
  const result = { title: 'D', statement: '$D$', proof: '$A \\implies D$' };
  assert.deepEqual(objectiveInput('objective_fact_submit', { ...result, factId: '', predecessors: [], external_refs: [] }), result);
  invalid('objective_fact_submit', { ...proof, statement: 'Changed.' });
  invalid('objective_fact_submit', { proof: 'Proof only.' });
  invalid('objective_fact_submit', { ...result, external_refs: ['bad'] });
  const change = { action: 'switch_proof', factId: 'D', proofId: 'P2' };
  roundTrip('fact_graph', change);
  invalid('worker_fact_graph', change);
  invalid('fact_graph', { ...change, cursor: 'next' });
  invalid('worker_fact_graph', { action: 'dependencies', factId: 'D', depth: 0 });
  roundTrip('worker_fact_graph', { action: 'diff', left: ['D'], right: ['A'], mode: 'full' });
  invalid('objective_fact_revoke', { action: 'revoke_proof', factId: 'D', reason: 'Gap.' });
  invalid('objective_fact_prune', { action: 'archive', factIds: ['D'] });
  roundTrip('objective_reference_read', { action: 'fact_get', reference: 'other', section: 'full', factId: 'D', proofId: 'P2' });
  invalid('objective_reference_read', { action: 'fact_search', query: 'neck' });
  invalid('objective_fact_get', { factId: 'D', section: 'statement', proofId: 'P2' });
});

test('role text stays separate from leadership, private guidance and single-pass event data', () => {
  const worker = objectiveRole('worker');
  assert.equal(worker.common, objectiveRole('main').common);
  assert.equal(worker.common, objectiveRole('verifier').common);
  assert.doesNotMatch(worker.duty, /leader/i);
  assert.match(objectiveLeaderDuty, /These responsibilities continue in standby\./);
  assert.equal(objectiveEvent('continue'), 'Decide whether to continue or enter standby.');
  assert.equal(objectiveEvent('focusedStrategy'), 'Focused: Concentrate on the most credible research direction. Refine the Fact Graph by simplifying proofs and eliminating redundant dependencies.');
  const base = { researcher: 'Rose', objectiveId: 'obj-1', title: 'Gap', statement: '$x_{{title}}$', members: 'Iris, Rose',
    leaderOrNone: 'Iris', leaderDuty: '', guidanceBlock: '', objectiveNotesOrLocator: 'Notes', materialAndReferenceLocators: '' };
  assert.equal(objectiveEvent('workerStart', base), 'Rose · Objective obj-1 · Gap\n$x_{{title}}$\n\nTeam: Iris, Rose\nLeader: Iris\n\nNotes');
  assert.throws(() => objectiveEvent('registered', { factId: 'D' }), /proofId/);
});
