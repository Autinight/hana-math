// Offline contract check. No installed App, session, project, model or network is used.
// node scripts/check-model-tool-arguments.mjs <hana-server-dir> <app-dir>
import assert from 'node:assert/strict';
import { glob, mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [server, app, extra] = process.argv.slice(2);
assert(server && app && !extra, 'Pass the matching Hana Server and App directories');
const { validateToolArguments } = await import(pathToFileURL(resolve(server, 'node_modules/@earendil-works/pi-ai/dist/utils/validation.js')));
const load = name => import(pathToFileURL(resolve(app, name)));
const { registerMathResearch } = await load('research-tools.mjs');
const { registerMathContext } = await load('math-context-tool.mjs');
const { registerSettingsTool } = await load('settings-tools.mjs');
const { registerHorizonTools } = await load('horizons/tools.mjs');
const { registerPaperStudioTools } = await load('paper-studio/paper-tools.mjs');
const { registerWorkflowTools } = await load('workflow-tools.mjs');
const { createDashboardView } = await load('dashboard-view.mjs');
const dataDir = await mkdtemp(join(tmpdir(), 'hana-schema-replay-'));
const tools = new Map();
const unused = () => { throw Error('Example validation must not dispatch a service call'); };
const research = { run: unused, status: unused, setupStatus: unused, setToolMode: unused, result: unused,
  stop: unused, invoke: unused, recordSubmissionInputRejection: unused };
const projects = { create: unused, list: unused, status: unused, stop: unused, result: unused,
  invoke: unused, handles: unused, goal: unused };
const sdk = { dataDir, documents: { requestView: unused, read: unused }, tools: { register(tool) { tools.set(tool.name, tool); return () => {}; } } };
let registration;
try {
  registration = await registerMathResearch(sdk, research, projects);
  await registerMathContext(sdk, { contexts: {}, core: {}, probes: {}, profiles: {} });
  await registerSettingsTool(sdk, {});
  await registerHorizonTools(sdk, {});
  await registerPaperStudioTools(sdk, { handlers: {}, paperService: {} });
  await registerWorkflowTools(sdk, { projects, papers: {} });
  await createDashboardView(sdk, projects).registerTool();

  // Use the installed Host to validate published examples as written. No example is dispatched here.
  const validate = (name, args, source) => {
    const tool = tools.get(name);
    assert(tool, `${source}: unknown tool ${name}`);
    assert.deepEqual(validateToolArguments(tool, { name, arguments: structuredClone(args) }), args, source);
  };
  const covered = new Set();
  const examples = await readFile(new URL('../docs/prompts/calls.md', import.meta.url), 'utf8');
  for (const section of examples.split(/(?=^## T\d+[a-z]* \w+\s*$)/m)) {
    const heading = /^## (T\d+[a-z]*) (\w+)\s*$/m.exec(section);
    if (!heading) continue;
    const [, number, name] = heading;
    const block = /^```json\n(.*?)^```$/ms.exec(section);
    assert(block, `${name} has no JSON examples`);
    const inputs = JSON.parse(block[1]);
    assert(Array.isArray(inputs) && inputs.length, `${name} has no sample calls`);
    for (const input of inputs) validate(name, input, `${number} ${name}`);
    covered.add(name);
  }
  assert.deepEqual(covered, new Set(tools.keys()));
  let examplesChecked = 0;
  for await (const file of glob(['skills/*/SKILL.md', 'roles/*/skills/*/SKILL.md'], { cwd: app })) {
    const text = await readFile(join(app, file), 'utf8');
    for (const block of text.matchAll(/^`{3}json\n([\s\S]*?)^`{3}$/gm)) {
      const paragraph = text.slice(0, block.index).trimEnd().split(/\n\n/).at(-1);
      const name = [...paragraph.matchAll(/`(\w+)`/g)].map(m => m[1]).findLast(key => tools.has(key));
      validate(name, JSON.parse(block[1]), file);
      examplesChecked++;
    }
  }
  // A model must not be offered Main controls or proof selection through a read-only role.
  for (const [name, action] of [['goal', 'stop'], ['goal', 'resume'], ['worker_fact_graph', 'switch_proof']]) {
    assert.ok(!tools.get(name).parameters.properties.action.enum.includes(action), `${name} ${action}`);
  }
  console.log(`${covered.size} registered tools and ${examplesChecked} Skill examples passed Host argument validation`);
} finally { await registration?.dispose(); await rm(dataDir, { recursive: true, force: true }); }
