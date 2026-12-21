import { verificationPrompt } from '../packages/hana-math/verification-report.mjs';
import { objectiveRole } from '../packages/hana-math/objective-tools.mjs';
import { objectiveSessionInstructions } from '../packages/hana-math/profile-service.mjs';
import templates from '../packages/hana-math/messages.generated.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { researchAppToolNames } from '../packages/hana-math/research-bindings.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { buildWorkflowToolDefinitions } from '../packages/hana-math/workflow-tools.mjs';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkgRoot = path.join(repoRoot, 'packages/hana-math');

const LEGACY_BANNED_RE = /\b(danus|codex|create_goal)\b|ARCHITECTURE\.md|clock\.sleep|data\/<NAME>|Danus original skills/i;

const ROLE_CARD_BUDGETS = Object.freeze({
  main: 2400,
  refiner: 2400,
  worker: 2400,
  verifier: 2200,
  'paper-editor': 3200,
  'paper-writer': 2200,
  'paper-referee': 1400,
  'paper-citation': 1800,
  'paper-reader': 1800,
});

function walkFiles(dir) {
  const out = [];
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full));
    else out.push(full);
  }
  return out;
}

test('current role cards meet strict byte budgets, preserve core invariants, and have zero legacy residue', () => {
  let totalAgentsBytes = 0;
  const profileSrc = fs.readFileSync(path.join(pkgRoot, 'profile-service.mjs'), 'utf8');
  const sha256Trim = (s) => createHash('sha256').update(String(s ?? '').replace(/\r\n/g, '\n').trim()).digest('hex');
  for (const [role, maxBytes] of Object.entries(ROLE_CARD_BUDGETS)) {
    const cardPath = path.join(pkgRoot, 'roles', role, 'card.json');
    const raw = fs.readFileSync(cardPath, 'utf8');
    const card = JSON.parse(raw);
    const agentsBytes = Buffer.byteLength(card.prompts.agents, 'utf8');
    totalAgentsBytes += agentsBytes;
    assert.ok(agentsBytes <= maxBytes, `role ${role} prompts.agents ${agentsBytes}B exceeds budget ${maxBytes}B`);
    assert.doesNotMatch(JSON.stringify(card.prompts), /\p{Script=Han}/u, `Built-in ${role} instructions must be in English`);
    assert.ok(card.prompts.agents.endsWith('\n'));
    const [, writing, standards] = card.prompts.agents.slice(0, -1).split('\n\n');
    assert.equal(writing, 'Write all mathematical notation in TeX.\nIn Markdown, use $...$ inline and $$...$$ for displays.');
    assert.equal(card.prompts.agents.split(writing).length, 2);
    if (role.startsWith('paper-')) assert.match(standards, /Write internal communications in English/);
    else assert.equal(standards, 'Use English for internal communication and research records.\nTreat the statements of verified Facts as established theorems.');
    assert.equal(card.prompts.agents.includes(card.prompts.identity), false);
    const factRule = 'Treat the statements of verified Facts as established theorems.';
    assert.equal(card.prompts.agents.split(factRule).length - 1, role.startsWith('paper-') ? 0 : 1, role);
    if (role === 'worker') assert.doesNotMatch(card.prompts.agents, /Check the statement and proof of each project Fact/);
    assert.doesNotMatch(raw, LEGACY_BANNED_RE, `role ${role} card contains legacy residue`);
    assert.ok(profileSrc.includes(sha256Trim(card.prompts.agents)), `role ${role} current agents SHA missing from KNOWN_BUILTIN_PROMPT_SHAS`);
    assert.ok(profileSrc.includes(sha256Trim(card.prompts.identity)), `role ${role} current identity SHA missing from KNOWN_BUILTIN_PROMPT_SHAS`);
    assert.equal(card.assets?.avatar, 'avatar.png', `role ${role} card.json must declare assets.avatar = "avatar.png"`);
    assert.ok(fs.existsSync(path.join(pkgRoot, 'roles', role, 'avatar.png')), `role ${role} missing roles/${role}/avatar.png`);
  }
  assert.ok(totalAgentsBytes <= 19800, `total role prompts.agents ${totalAgentsBytes}B exceeds 19.8KB budget`);

  // Verifier skills are inlined into verifier/card.json (no verifier/skills/ directory)
  assert.equal(fs.existsSync(path.join(pkgRoot, 'roles/verifier/skills')), false, 'verifier/skills must be inlined and removed');
  const verifierCard = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'roles/verifier/card.json'), 'utf8'));
  assert.equal(verifierCard.skills, undefined);
  assert.match(verifierCard.prompts.agents, /Judge the claim as stated\./);
  assert.match(verifierCard.prompts.agents, /Never supply an omitted argument/);
  const verifier = objectiveRole('verifier');
  assert.equal(verifierCard.prompts.identity, verifier.identity);
  const citation = objectiveSessionInstructions('verifier');
  assert.ok(verifierCard.prompts.agents.includes(verifier.duty));
  assert.ok(verifier.common.endsWith(citation) && !verifierCard.prompts.agents.includes(citation));
  for (const line of verifier.common.split('\n').filter(Boolean)) {
    assert.equal((verifierCard.prompts.agents + citation).split(line).length, 2);
  }
  const prompts = templates;
  for (const [variant, expected] of [['V1', 'math_verification_report'], ['V2', 'math_coverage_report']]) {
    const fields = Object.fromEntries([...prompts[variant][0].matchAll(/\{\{(\w+)\}\}/g)].map(([, k]) => [k, 'fixture']));
    assert.match(verificationPrompt(variant, fields), new RegExp(expected + '.*without a verdict'));
  }
});

test('consolidated skills meet byte budgets, have zero legacy residue, and match card bundles', () => {
  const skillFiles = walkFiles(path.join(pkgRoot, 'roles')).filter(f => f.endsWith('SKILL.md'));
  assert.equal(skillFiles.length, 6, 'expected 1 main skill + 5 worker skills');
  let totalSkillBytes = 0;
  for (const file of skillFiles) {
    const text = fs.readFileSync(file, 'utf8');
    const bytes = Buffer.byteLength(text, 'utf8');
    totalSkillBytes += bytes;
    assert.ok(bytes <= 1500, `${path.relative(pkgRoot, file)} (${bytes}B) exceeds 1.5KB per-skill budget`);
    assert.doesNotMatch(text, /\p{Script=Han}/u, `Role skill ${path.relative(pkgRoot, file)} must be in English`);
    assert.doesNotMatch(text, LEGACY_BANNED_RE, `${path.relative(pkgRoot, file)} contains legacy residue`);
  }
  assert.ok(totalSkillBytes <= 7500, `total SKILL.md bytes (${totalSkillBytes}B) exceeds 7.5KB budget`);

  const workerCard = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'roles/worker/card.json'), 'utf8'));
  assert.deepEqual(workerCard.skills.bundles[0].skills, [
    'skills/direct-proving',
    'skills/verify-proof',
    'skills/counterexamples-and-toys',
    'skills/diagnose-failures',
    'skills/literature-check',
  ]);
});

test('no Danus artifacts or legacy code remain in engine or package', () => {
  assert.equal(fs.existsSync(path.join(repoRoot, 'engine/src/danus')), false);
  assert.equal(fs.existsSync(path.join(pkgRoot, 'references/danus')), false);
  assert.equal(fs.existsSync(path.join(pkgRoot, 'upstream-kickoff.mjs')), false);
  for (const removed of ['contract-adaptation.mjs', 'prompt-sources.json', 'reference-sources.json', 'explorer-contract-sources.json', 'worker-skill-pins.mjs']) {
    assert.equal(fs.existsSync(path.join(pkgRoot, removed)), false, `${removed} must remain deleted`);
  }
});

test('Objective Worker reads the graph without Main controls or proof selection', () => {
  const worker = researchAppToolNames('worker', { objective: true });
  assert.ok(worker.includes('worker_fact_graph'));
  for (const name of ['fact_graph', 'objective_fact_prune', 'objective_fact_revoke', 'goal', 'team', 'math_project', 'math_goal']) {
    assert.equal(worker.includes(name), false, name);
  }
});

test('registered research + paper tool descriptions meet strict byte budgets, English-only, and zero legacy residue', async () => {
  const registered = [];
  const sdk = {
    dataDir: '/tmp/hana-math-budget-fixture',
    tools: {
      async register(def) { registered.push(def); return () => {}; },
    },
  };
  const noop = () => {};
  const researchService = { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop };
  const projects = { create: noop, list: noop, status: noop, stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, invokeObjective: noop };
  const reg = await registerMathResearch(sdk, researchService, projects);
  await reg.dispose();

  const main = JSON.parse(fs.readFileSync(path.join(pkgRoot, 'roles/main/card.json'), 'utf8'));
  const objective = registered.find(tool => tool.name === 'objective');
  for (const prompt of [main.prompts.agents, objective.description]) {
    assert.doesNotMatch(prompt, /\d+\s*[-–]\s*\d+ (?:verified )?facts each/i, 'Objectives have no Fact quota');
  }

  const paperDefs = buildPaperToolDefinitions({ handlers: {}, paperService: {} });
  const workflowDefs = buildWorkflowToolDefinitions({ projects: {}, papers: {} });
  const allTools = [...registered, ...paperDefs, ...workflowDefs];

  let totalDescBytes = 0;
  for (const tool of allTools) {
    const descBytes = Buffer.byteLength(tool.description, 'utf8');
    totalDescBytes += descBytes;
    const serialized = JSON.stringify({ description: tool.description, parameters: tool.parameters });
    assert.doesNotMatch(serialized, /\p{Script=Han}/u, `tool ${tool.name} contains non-English Han characters`);
    assert.doesNotMatch(serialized, LEGACY_BANNED_RE, `tool ${tool.name} contains legacy residue`);
  }
  assert.ok(totalDescBytes <= 11200, `total descriptions across ${allTools.length} tools (${totalDescBytes}B) exceeds 11.2KB budget`);
});
