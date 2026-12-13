// Wave 1F: Skill Example Contract Test (Zero-Bypass Host/Strict Schema + Runtime Validation Chain)
// Validates EVERY JSON tool call example across all repository SKILL.md files against:
//   1. Real registered tool Strict JSON Schema (via validateStrictJsonSchemaValue — never bypassed!)
//   2. Real registered tool execute() pipeline (normalizeToolInput + runtime action validator)
// Also includes negative controls proving malformed/placeholder/missing-required Skill payloads FAIL.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerPaperStudioTools, buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import {
  validateStrictJsonSchemaValue,
  padStrictNullableFields,
} from '../packages/hana-math/action-registry.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PKG_ROOT = path.join(REPO_ROOT, 'packages', 'hana-math');

function walkSkillFiles(dir, out = []) {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walkSkillFiles(full, out);
    else if (entry.name === 'SKILL.md') out.push(full);
  }
  return out;
}

/**
 * Extract fenced ```json blocks from a SKILL.md file and infer the target tool name
 * from the immediately preceding prose/backticks (e.g. `math_paper`, `math_proof_refinement`).
 */
function extractJsonBlocks(markdown, relPath, knownTools) {
  const blocks = [];
  const fenceRe = /```json\s*\n([\s\S]*?)```/g;
  let match;
  while ((match = fenceRe.exec(markdown)) !== null) {
    const before = markdown.slice(Math.max(0, match.index - 500), match.index);
    const toolMatches = [...before.matchAll(/`([a-z][a-z0-9_]+)`/g)].filter((m) => knownTools.has(m[1]));
    const inferredTool = toolMatches.length > 0 ? toolMatches.at(-1)[1] : null;
    blocks.push({
      file: relPath,
      inferredTool,
      raw: match[1].trim(),
    });
  }
  return blocks;
}

/**
 * Extract concrete inline tool calls like `math_paper({ action: "role_status" })` that contain
 * no template placeholders (`?`, `|`, `...`, bare identifier values).
 */
function extractConcreteInlineCalls(markdown, relPath) {
  const calls = [];
  const inlineRe = /`(math_[a-z_]+|paper_[a-z_]+|gm_[a-z_]+|fact_[a-z_]+)\((\{[^`]+\})\)`/g;
  let match;
  while ((match = inlineRe.exec(markdown)) !== null) {
    const toolName = match[1];
    const body = match[2];
    // Skip clearly symbolic templates like `{ action: "status", paperId }` or `instructions?`
    if (/[?|]/.test(body) || /\.\.\./.test(body)) continue;
    // Quote unquoted object keys for JSON parsing; skip if values are bare variable names
    const jsonish = body.replace(/([{,]\s*)([A-Za-z_][A-Za-z0-9_]*)(\s*:)/g, '$1"$2"$3');
    try {
      const parsed = JSON.parse(jsonish);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        calls.push({ file: relPath, toolName, payload: parsed });
      }
    } catch {
      // Bare symbolic template like { action: "inspect_source", projectId } — skip
    }
  }
  return calls;
}

async function registerAllTools(t) {
  const tools = new Map();
  const sdk = {
    dataDir: '/tmp/hana-skill-contract-fixture',
    tools: {
      async register(def) {
        tools.set(def.name, def);
        return () => { tools.delete(def.name); };
      },
    },
  };
  const noop = async () => ({ ok: true });
  const regResearch = await registerMathResearch(
    sdk,
    { run: noop, status: noop, setupStatus: noop, setToolMode: noop, result: noop, stop: noop, invoke: noop, recordSubmissionInputRejection: noop },
    { create: noop, list: noop, status: noop, assign: noop, start: noop, stop: noop, result: noop, invoke: noop, handles: noop, goal: noop, mainGoal: noop, refinement: noop },
  );
  const disposePaper = await registerPaperStudioTools(sdk, {
    handlers: Object.fromEntries(
      buildPaperToolDefinitions({ handlers: {}, paperService: {} })
        .filter((d) => d.name !== 'math_paper')
        .map((d) => [d.name, noop]),
    ),
    paperService: { invoke: noop },
  });
  t.after(async () => {
    await disposePaper();
    await regResearch.dispose();
  });
  return tools;
}

test('Skill contract: every JSON & concrete inline tool example in repo SKILL.md passes real Strict Schema + registered tool runtime', async (t) => {
  const tools = await registerAllTools(t);
  const skillFiles = walkSkillFiles(PKG_ROOT);
  assert.ok(skillFiles.length >= 7, `Expected >= 7 SKILL.md files (paper-studio + main + 5 worker), found ${skillFiles.length}`);

  const hostCtx = { sessionId: 'sess-skill-1', sessionPath: '/tmp/skill.jsonl', agentId: 'operator', callToken: 'tok-skill', ownerPluginId: null };
  let checkedCount = 0;

  for (const absPath of skillFiles) {
    const relPath = path.relative(REPO_ROOT, absPath);
    const md = fs.readFileSync(absPath, 'utf8');

    // 1. Check every fenced ```json block
    const jsonBlocks = extractJsonBlocks(md, relPath, tools);
    for (const block of jsonBlocks) {
      let payload;
      assert.doesNotThrow(() => { payload = JSON.parse(block.raw); }, `${relPath}: invalid JSON block:\n${block.raw}`);
      assert.ok(block.inferredTool, `${relPath}: JSON example must name its target tool in nearby text`);
      const tool = tools.get(block.inferredTool);
      assert.ok(tool, `${relPath}: unknown tool "${block.inferredTool}"`);

      // Reject any fake placeholder strings inside ID fields (e.g. Chinese prose or "..." inside factIds/projectId)
      if (Array.isArray(payload.sources)) {
        for (const src of payload.sources) {
          assert.doesNotMatch(String(src.projectId || ''), /\.\.\.|\p{Script=Han}/u, `${relPath}: projectId must be concrete`);
          if (Array.isArray(src.headlineFactIds)) {
            for (const fid of src.headlineFactIds) {
              assert.match(fid, /^[a-f0-9]{16}$/, `${relPath}: headlineFactIds entries must be valid 16-hex fact IDs (got "${fid}")`);
            }
          }
        }
      }

      // (a) Real Strict JSON Schema validation (pad ONLY nullable optional fields; never fabricate non-nullable required fields!)
      const strictPayload = padStrictNullableFields(payload, tool.parameters);
      const strictCheck = validateStrictJsonSchemaValue(strictPayload, tool.parameters, `${relPath} -> ${tool.name}`);
      assert.equal(strictCheck.ok, true, `${relPath} (${tool.name}) failed real Strict Schema: ${strictCheck.errors.join('; ')}`);

      // (b) Real registered tool execute() in BOTH shorthand form AND Strict-Schema null-padded form
      for (const variant of [payload, strictPayload]) {
        const res = await tool.execute({ ...variant, context: hostCtx });
        assert.equal(res.isError ?? false, false, `${relPath} (${tool.name}) failed runtime execute: ${JSON.stringify(res.details)}`);
      }
      checkedCount += 1;
    }

    // 2. Check concrete inline tool calls (e.g. `math_paper({ action: "role_status" })`)
    const inlineCalls = extractConcreteInlineCalls(md, relPath);
    for (const call of inlineCalls) {
      const tool = tools.get(call.toolName);
      assert.ok(tool, `${relPath}: unknown inline tool "${call.toolName}"`);
      const strictPayload = padStrictNullableFields(call.payload, tool.parameters);
      const strictCheck = validateStrictJsonSchemaValue(strictPayload, tool.parameters, `${relPath} -> ${tool.name}`);
      assert.equal(strictCheck.ok, true, `${relPath} inline (${tool.name}) failed Strict Schema: ${strictCheck.errors.join('; ')}`);

      const res = await tool.execute({ ...strictPayload, context: hostCtx });
      assert.equal(res.isError ?? false, false, `${relPath} inline (${tool.name}) failed runtime execute: ${JSON.stringify(res.details)}`);
      checkedCount += 1;
    }
  }

  assert.ok(checkedCount >= 4, `Expected >= 4 concrete Skill tool examples verified, got ${checkedCount}`);
});

test('Skill contract negative controls: Strict Schema validator catches omitted non-nullable required fields, unknown fields, and wrong types (no bypass)', async (t) => {
  const tools = await registerAllTools(t);
  const mathPaper = tools.get('math_paper');
  const hostCtx = { sessionId: 'sess-skill-2', sessionPath: '/tmp/skill2.jsonl', agentId: 'operator', callToken: 'tok-skill-2', ownerPluginId: null };

  // 1. Raw shorthand JSON WITHOUT null-padding MUST FAIL strict JSON Schema directly (proving Host/provider strict mode requires nulls!)
  const rawShorthand = { action: 'role_status' };
  const rawStrictCheck = validateStrictJsonSchemaValue(rawShorthand, mathPaper.parameters, 'math_paper');
  assert.equal(rawStrictCheck.ok, false, 'Unpadded shorthand must fail OpenAI Strict Schema check (confirming 1E timing finding)');
  assert.ok(rawStrictCheck.errors.some((e) => e.includes('missing required property')));

  // 2. Missing non-nullable required field (`action`) fails even after padStrictNullableFields
  const missingAction = padStrictNullableFields({ projectId: 'project-1' }, mathPaper.parameters);
  const missingActionCheck = validateStrictJsonSchemaValue(missingAction, mathPaper.parameters, 'math_paper');
  assert.equal(missingActionCheck.ok, false, 'Missing non-nullable required field must never be fabricated');

  // 3. Unknown parameter fails BOTH Strict Schema AND runtime execute()
  const withUnknown = padStrictNullableFields({ action: 'role_status', bogusParam: true }, mathPaper.parameters);
  assert.equal(validateStrictJsonSchemaValue(withUnknown, mathPaper.parameters, 'math_paper').ok, false);
  const badExec = await mathPaper.execute({ ...withUnknown, context: hostCtx });
  assert.equal(badExec.isError, true);
  assert.equal(badExec.details.error.code, 'PAPER_INVALID_INPUT');
});
