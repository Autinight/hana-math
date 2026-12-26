// Offline contract check. No installed App, session, project, model or network is used.
// node scripts/check-model-tool-arguments.mjs <hana-server-dir> <app-dir>
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [server, app, extra] = process.argv.slice(2);
assert(server && app && !extra, 'Pass the matching Hana Server and App directories');
const { validateToolArguments } = await import(pathToFileURL(resolve(server, 'node_modules/@earendil-works/pi-ai/dist/utils/validation.js')));
const { registerMathResearch } = await import(pathToFileURL(resolve(app, 'research-tools.mjs')));
const projectId = 'project-fixture';
const dataDir = await mkdtemp(join(tmpdir(), 'hana-schema-replay-'));
const context = { sessionPath: '/fixture/session', callToken: 'synthetic-fixture-only' };
const tools = new Map(), calls = [];
const record = (tool, action, args, ctx) => { assert.strictEqual(ctx, context); calls.push({ tool, action, args }); return { ok: true }; };
const unused = () => { throw Error('Unexpected service call'); };
const research = Object.fromEntries(['run', 'status', 'setupStatus', 'setToolMode', 'result', 'stop', 'recordSubmissionInputRejection'].map(k => [k, unused]));
research.invoke = (name, input, ctx) => record(name, input.section ?? input.action, input, ctx);
const projects = Object.fromEntries(['create', 'list', 'status', 'stop', 'result', 'invoke', 'handles', 'goal'].map(k => [k, unused]));
projects.invokeObjective = (name, args, ctx) => record(name, args.action, args, ctx);
projects.handlesRefiner = async ctx => { assert.strictEqual(ctx, context); return false; };
projects.invokeRefiner = (name, args, ctx) => record(name, args.action, args, ctx);
projects.goal = (action, args, ctx) => record('math_goal', action, args, ctx);
projects.status = (projectId, ctx) => record('math_project', 'status', { projectId }, ctx);
projects.stop = (args, ctx) => record('math_project', 'stop', args, ctx);
projects.recheck = (args, ctx) => record('math_project', 'recheck', args, ctx);
projects.refinement = (args, ctx, name) => record(name, args.action, args, ctx);
research.status = (runId, ctx) => record('math_research', 'status', { runId }, ctx);
const sdk = { dataDir, tools: { register(tool) { tools.set(tool.name, tool); return () => {}; } } };
const cases = [
  ['goal', { action: 'status', factIds: [], narrative: '' }, { action: 'status' }],
  ['math_goal', { action: 'stop', projectId, force: true }, { projectId, force: true }],
  ['worker_objective', { action: 'get', cursor: null }, { action: 'get' }],
  ['worker_project_notes', { action: 'read', cursor: null }, { action: 'read' }],
  ['leader_objective_notes', { action: 'write', content: 'note', cursor: null }, { action: 'write', content: 'note' }],
  ['math_research', { action: 'status', runId: 'run-fixture', factId: '', problem: 'fixture' }, { runId: 'run-fixture' }],
  ['math_project', { action: 'status', projectId, runIds: [], problem: 'fixture' }, { projectId }],
  ['math_goal', { action: 'resume', projectId, authorized: false, force: false }, { projectId }],
];
let registration;
try {
  registration = await registerMathResearch(sdk, research, projects);
  const id = 'a'.repeat(16);
  // Cover every research-tool definition, including tools that did not fail on site.
  // This sweep checks Host schemas only and never initiates a write or a model call.
  // Read each section independently so letter-suffixed IDs such as T60a work too.
  // Only this registrar's tools participate. Other App registrars have their own checks.
  const samples = {}, objectiveCases = [];
  const examples = await readFile(new URL('../docs/prompts/calls.md', import.meta.url), 'utf8');
  for (const section of examples.split(/(?=^## T\d+[a-z]* \w+\s*$)/m)) {
    const heading = /^## (T\d+[a-z]*) (\w+)\s*$/m.exec(section);
    if (!heading || !tools.has(heading[2])) continue;
    const [, number, name] = heading;
    const block = /^```json\n(.*?)^```$/ms.exec(section);
    assert(block, `${name} has no JSON examples`);
    const inputs = JSON.parse(block[1]);
    assert(Array.isArray(inputs) && inputs.length, `${name} has no sample calls`);
    assert(!Object.hasOwn(samples, name), `${name} has duplicate sample sections`);
    samples[name] = inputs[0];
    if (/^T60[a-z]*$/.test(number)) {
      for (const input of inputs) objectiveCases.push([name, input, input]);
    }
  }
  const blanks = name => Object.fromEntries(tools.get(name).parameters.required.map(key => [key, null]));
  const empty = blanks('math_proof_refinement');
  const planId = `rp-${'a'.repeat(64)}`;
  const save = { action: 'plan_save', projectId, baseArtifactId: 'pa-0123456789ab', name: 'Direct proof', objective: 'Replace a lemma', type: 'bypass' };
  const taskId = 'rt-0123456789ab';
  for (const args of [
    save, { action: 'plan_get', projectId, planId }, { action: 'plan_start', projectId, planId },
    { action: 'stop_worker', projectId, taskId, runId: 'run-fixture' },
  ]) cases.push(['math_proof_refinement', { ...empty, ...args }, args]);
  const run = { action: 'run_worker', projectId, branchId: 'rb-0123456789ab', taskId, researcher: 'Iris', workerTask: 'Replace a lemma' };
  cases.push(['math_team_refinement', { ...blanks('math_team_refinement'), ...run }, run]);
  cases.push(['math_proof_refinement', { ...empty, ...save, taskBudget: {
    maxWorkers: 1, maxRounds: null, maxFacts: null, timeoutSeconds: null,
  } }, { ...save, taskBudget: { maxWorkers: 1 } }]);
  for (const action of ['stop', 'recheck']) {
    const target = { projectId, researcher: 'Iris', ...(action === 'recheck' && { runId: 'run-1' }) };
    cases.push(['math_project', { action, ...target }, target]);
  }
  const legacyIssue = { location: 'old', issue: 'No classification' };
  const classified = { verdict: 'wrong', repair_hints: 'Review the source.', verification_report: {
    summary: 'Fixture', critical_errors: [{ location: 'A', issue: 'Sign', reason: 'incorrect' }],
    gaps: [{ location: 'B', issue: 'Missing step', reason: 'incomplete' },
      { location: 'C', issue: 'Source unavailable', reason: 'unresolved' }, legacyIssue],
  } };
  const strict = structuredClone(classified);
  strict.verification_report.gaps.at(-1).reason = null;
  const name = 'math_verification_report';
  for (const reason of ['timeout', 'wrong', '', 0, false]) {
    const invalid = structuredClone(strict);
    invalid.verification_report.gaps[0].reason = reason;
    assert.throws(() => validateToolArguments(tools.get(name), { name, arguments: invalid }));
  }
  cases.push([name, strict, classified], [name, classified, classified]);
  cases.push(['fact_get', { factId: id, cursor: null }, { factId: id }],
    ['fact_get', { factId: id, cursor: 'start' }, { factId: id, cursor: 'start' }],
    ['verifier_fact_get', { factId: id, cursor: null }, { factId: id }],
    ['verifier_fact_get', { factId: id, cursor: 'start' }, { factId: id, cursor: 'start' }]);
  assert.deepEqual([...tools.keys()].sort(), Object.keys(samples).sort());
  for (const [name, args] of Object.entries(samples)) assert.deepEqual(validateToolArguments(tools.get(name), { name, arguments: args }), args, name);
  console.log(`${tools.size} research tool registrations passed the Host canonical-argument check`);
  cases.push(...objectiveCases);
  // Main's public schema names map to the service's existing logical operations.
  // Worker, Leader, Verifier and Refiner service calls retain their public names.
  const mainOperations = Object.fromEntries(['objective', 'project_notes', 'objective_notes', 'objective_memory', 'fact_graph']
    .map(name => [`main_${name}`, name]));
  for (const [name, original, canonical, target = 'pass'] of cases) {
    const tool = tools.get(name); assert(tool);
    const before = calls.length;
    let layer = 'Host', parsed;
    try { parsed = validateToolArguments(tool, { name, arguments: original }); } catch (error) { if (target !== 'Host') throw error; }
    if (parsed) {
      const reply = await tool.execute({ ...parsed, context });
      layer = reply.isError ? 'App' : 'pass';
      if (reply.isError) assert.equal(reply.details.error.code, 'RESEARCH_TOOL_INVALID_INPUT');
    }
    assert.equal(layer, target, `${name} ${original.section ?? original.action}`);
    assert.equal(calls.length - before, layer === 'pass' ? 1 : 0);
    if (layer === 'pass') assert.deepEqual(calls.at(-1), { tool: mainOperations[name] ?? name, action: original.section ?? original.action, args: canonical });
    console.log(`${name} ${original.section ?? original.action ?? original.verdict ?? original.cursor ?? 'default'}: ${layer}`);
  }
  for (const action of ['stop', 'resume']) {
    assert.throws(() => validateToolArguments(tools.get('goal'), { name: 'goal', arguments: { action } }), /action/);
  }
  assert.throws(() => validateToolArguments(tools.get('math_goal'), { name: 'math_goal',
    arguments: { action: 'wait', projectId } }), /action/);
  assert.throws(() => validateToolArguments(tools.get('worker_fact_graph'), { name: 'worker_fact_graph',
    arguments: { action: 'switch_proof', factId: id, proofId: id } }), /action/);
  const denials = [
    ['goal', { action: 'complete', factIds: [] }],
    ['math_goal', { action: 'start', projectId, authorized: false }],
    ['math_project', { action: 'status', projectId, researcher: 'Iris' }],
    ['team', { action: 'assign', objectiveId: 'obj-1', researchers: [] }],
    ['math_research', { action: 'result', runId: 'run-fixture', factId: id, limit: 1 }],
    ['main_objective', { action: 'update', objectiveId: 'obj-1' }],
    ['worker_objective_memory', { action: 'write', content: '' }],
    ['leader_objective_notes', { action: 'edit', oldText: '' }],
  ];
  const before = calls.length;
  for (const [name, args] of denials) {
    const tool = tools.get(name), parsed = validateToolArguments(tool, { name, arguments: args });
    const response = await tool.execute({ ...parsed, context });
    assert.equal(response.details?.error?.code, 'RESEARCH_TOOL_INVALID_INPUT', name);
  }
  assert.equal(calls.length, before);
  console.log(`${denials.length} invalid or scope-conflicting requests refused before service dispatch`);
} finally { await registration?.dispose(); await rm(dataDir, { recursive: true, force: true }); }
