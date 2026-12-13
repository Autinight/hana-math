// Wave 1F (B4 fixed): Zero-Masking Skill Example Contract Test
// Validates EVERY JSON & concrete inline tool call example across all repository SKILL.md files:
//   1. RAW (zero padStrictNullableFields!) against real Draft 2020-12 Strict JSON Schema (tool.parameters)
//   2. Against real registered tool execute() AND real PaperService + ProofArtifactService + PaperStore
//      (confirming valid IDs like pa-0123456789ab / 0123456789abcdef pass real business validation 100%)
//   3. Negative controls proving unpadded shorthand, invalid Artifact IDs, missing required fields, and
//      unknown keys FAIL without any bypass or masking.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';
import { registerPaperStudioTools, buildPaperToolDefinitions } from '../packages/hana-math/paper-studio/paper-tools.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { createPaperSourceReader } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createProjectReadQuery } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';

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

function extractJsonBlocks(markdown, relPath, knownTools) {
  const blocks = [];
  const fenceRe = /```json\s*\n([\s\S]*?)```/g;
  let match;
  while ((match = fenceRe.exec(markdown)) !== null) {
    const before = markdown.slice(Math.max(0, match.index - 600), match.index);
    const toolMatches = [...before.matchAll(/`([a-z][a-z0-9_]+)`/g)].filter((m) => knownTools.has(m[1]));
    const inferredTool = toolMatches.length > 0 ? toolMatches.at(-1)[1] : null;
    blocks.push({ file: relPath, inferredTool, raw: match[1].trim() });
  }
  return blocks;
}

function extractConcreteInlineCalls(markdown, relPath) {
  const calls = [];
  const inlineRe = /`(math_[a-z_]+|paper_[a-z_]+|gm_[a-z_]+|fact_[a-z_]+)\((\{[^`]+\})\)`/g;
  let match;
  while ((match = inlineRe.exec(markdown)) !== null) {
    const toolName = match[1];
    const body = match[2];
    if (/[?|]/.test(body) || /\.\.\./.test(body)) continue;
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

async function setupRealPaperEnv(t) {
  const base = await fsp.realpath(await fsp.mkdtemp(path.join(os.tmpdir(), 'hana-skill-real-')));
  t.after(() => fsp.rm(base, { recursive: true, force: true }));
  const dataDir = path.join(base, 'data');

  const projectId = 'project-example-001';
  const factId = '0123456789abcdef';
  const artifactId = 'pa-0123456789ab';
  const contentHash = 'a'.repeat(64);
  const statement = 'Main Theorem on Synthetic Domain.';

  // Seed a real ProofArtifact record + index matching the exact concrete Skill example IDs
  const artDir = path.join(dataDir, 'proof-artifacts', projectId, 'artifacts');
  await fsp.mkdir(artDir, { recursive: true });
  const artifactRecord = {
    schemaVersion: 1,
    artifactId,
    artifactFamilyId: 'goal-proof',
    projectId,
    goalId: 'goal-example-001',
    artifactKind: 'goal_proof',
    coversOriginalGoal: true,
    displayVersion: 'v1.0',
    title: 'Main Theorem on Synthetic Domain',
    description: 'Synthetic skill-contract artifact',
    targetStatement: statement,
    parentArtifactIds: [],
    rootFactIds: [factId],
    proofManifest: {
      closureFactIds: [factId],
      factCount: 1,
      edgeCount: 0,
      maxDepth: 0,
      edges: [],
      factDigests: {},
    },
    facts: [
      {
        factId,
        statement,
        proof: 'Complete synthetic proof.',
        predecessors: [],
        sha256: 'b'.repeat(64),
      },
    ],
    definitions: {},
    externalReferences: [],
    contentHash,
    validationSnapshot: {
      status: 'verified',
      targetCoverageVerified: true,
      statementExactMatch: true,
      verifiedAt: new Date().toISOString(),
    },
    createdAt: new Date().toISOString(),
    createdBy: 'skill-contract-test',
  };
  await fsp.writeFile(path.join(artDir, `${artifactId}.json`), `${JSON.stringify(artifactRecord, null, 2)}\n`, 'utf8');
  const indexRecord = {
    schemaVersion: 1,
    projectId,
    canonicalArtifactId: artifactId,
    families: {
      'goal-proof': {
        artifactFamilyId: 'goal-proof',
        artifactKind: 'goal_proof',
        currentArtifactId: artifactId,
        versionIds: [artifactId],
      },
    },
    artifacts: {
      [artifactId]: {
        artifactId,
        artifactFamilyId: 'goal-proof',
        projectId,
        goalId: 'goal-example-001',
        artifactKind: 'goal_proof',
        coversOriginalGoal: true,
        displayVersion: 'v1.0',
        title: artifactRecord.title,
        targetStatement: statement,
        parentArtifactIds: [],
        rootFactIds: [factId],
        closureFactIds: [factId],
        factCount: 1,
        edgeCount: 0,
        maxDepth: 0,
        externalRefCount: 0,
        contentHash,
        validationSnapshot: artifactRecord.validationSnapshot,
        createdAt: artifactRecord.createdAt,
        createdBy: artifactRecord.createdBy,
      },
    },
    history: [],
    updatedAt: new Date().toISOString(),
  };
  await fsp.writeFile(path.join(dataDir, 'proof-artifacts', projectId, 'index.json'), `${JSON.stringify(indexRecord, null, 2)}\n`, 'utf8');

  const callCore = async (_pid, op) => {
    if (op === 'proof_artifact_check_validity') {
      return { status: 'valid', valid: true, missingFactIds: [], revokedFactIds: [], tamperedFactIds: [] };
    }
    if (op === 'fact_get') {
      return { fact_id: factId, statement, proof: 'Complete synthetic proof.', predecessors: [], external_refs: [], markdown: `---\nfact_id: ${factId}\npredecessors: []\n---\n${statement}\n` };
    }
    if (op === 'fact_graph_map') {
      return { facts: [{ fact_id: factId, predecessors: [], depth: 0, statement }], subgoals: [], abandoned: [] };
    }
    if (op === 'glossary') return { glossary: {} };
    return {};
  };

  const proofArtifacts = createProofArtifactService({
    dataDir,
    callCore,
    resolveProjectState: async () => ({ state: 'completed', goalStatement: statement, completionFactIds: [factId] }),
  });
  const paperStore = createPaperStore({ dataDir });
  const readQuery = createProjectReadQuery({
    dataDir,
    callCore,
    listProjects: async () => [{ projectId, title: 'Synthetic Skill Project', state: 'completed', goalState: 'completed', completionFactIds: [factId] }],
    getProjectStatus: async () => ({ projectId, title: 'Synthetic Skill Project', state: 'completed', goalState: 'completed', completionFactIds: [factId] }),
  });
  const sourceReader = createPaperSourceReader({ readQuery, proofArtifacts });
  const profiles = {
    getRoleModel: async (role) => ({ role, instanceState: 'active', agentId: `agent-${role}`, model: { provider: 'fixture', id: 'model-1' } }),
    listPaperRoleStatus: async () => ({ ready: true, missingRoles: [], roles: [] }),
  };
  const paperService = createPaperService({ dataDir }, {
    paperStore,
    readQuery,
    sourceReader,
    proofArtifacts,
    profiles,
    createEditorSession: async () => ({ sessionId: 'ed-skill-1', sessionPath: '/tmp/ed-skill-1.jsonl', agentId: 'paper-editor' }),
    sendEditorMessage: async () => ({ accepted: true }),
  });

  const tools = new Map();
  const sdk = {
    dataDir,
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
    paperService,
  });
  t.after(async () => {
    await disposePaper();
    await regResearch.dispose();
  });
  return { tools, dataDir, paperService };
}

test('Skill contract (zero-masking): every JSON & concrete inline tool example in repo SKILL.md passes RAW Strict JSON Schema + real PaperService', async (t) => {
  const { tools } = await setupRealPaperEnv(t);
  const skillFiles = walkSkillFiles(PKG_ROOT);
  assert.ok(skillFiles.length >= 7, `Expected >= 7 SKILL.md files (paper-studio + main + 5 worker), found ${skillFiles.length}`);

  const hostCtx = { sessionId: 'sess-skill-1', sessionPath: '/tmp/skill.jsonl', agentId: 'operator', callToken: 'tok-skill', ownerPluginId: null };
  let checkedCount = 0;

  for (const absPath of skillFiles) {
    const relPath = path.relative(REPO_ROOT, absPath);
    const md = fs.readFileSync(absPath, 'utf8');

    // 1. Check EVERY fenced ```json block RAW (ZERO null padding / ZERO masking!)
    const jsonBlocks = extractJsonBlocks(md, relPath, tools);
    for (const block of jsonBlocks) {
      let payload;
      assert.doesNotThrow(() => { payload = JSON.parse(block.raw); }, `${relPath}: invalid JSON block:\n${block.raw}`);
      assert.ok(block.inferredTool, `${relPath}: JSON example must name its target tool in nearby text`);
      const tool = tools.get(block.inferredTool);
      assert.ok(tool, `${relPath}: unknown tool "${block.inferredTool}"`);

      // Validate RAW payload directly against registered tool.parameters (Draft 2020-12 Strict Schema, ZERO padding!)
      const rawStrictCheck = validateStrictJsonSchemaValue(payload, tool.parameters, `${relPath} -> ${tool.name}`);
      assert.equal(
        rawStrictCheck.ok,
        true,
        `${relPath} (${tool.name}, action=${payload.action}) FAILED RAW Strict Schema (zero padding allowed!): ${rawStrictCheck.errors.join('; ')}`,
      );

      // Execute RAW payload through REAL registered tool + REAL PaperService!
      const res = await tool.execute({ ...payload, context: hostCtx });
      assert.equal(
        res.isError ?? false,
        false,
        `${relPath} (${tool.name}, action=${payload.action}) FAILED REAL service execute: ${JSON.stringify(res.details)}`,
      );
      checkedCount += 1;
    }

    // 2. Check ANY concrete inline tool calls RAW (ZERO padding!)
    const inlineCalls = extractConcreteInlineCalls(md, relPath);
    for (const call of inlineCalls) {
      const tool = tools.get(call.toolName);
      assert.ok(tool, `${relPath}: unknown inline tool "${call.toolName}"`);
      const rawStrictCheck = validateStrictJsonSchemaValue(call.payload, tool.parameters, `${relPath} inline -> ${tool.name}`);
      assert.equal(
        rawStrictCheck.ok,
        true,
        `${relPath} inline (${tool.name}) FAILED RAW Strict Schema: ${rawStrictCheck.errors.join('; ')}`,
      );
      const res = await tool.execute({ ...call.payload, context: hostCtx });
      assert.equal(
        res.isError ?? false,
        false,
        `${relPath} inline (${tool.name}) FAILED REAL execute: ${JSON.stringify(res.details)}`,
      );
      checkedCount += 1;
    }
  }

  assert.ok(checkedCount >= 4, `Expected >= 4 concrete RAW Skill tool examples verified against real PaperService, got ${checkedCount}`);
});

test('Skill contract negative controls: unpadded shorthand, invalid Artifact ID, missing required fields, and unknown keys all FAIL', async (t) => {
  const { tools } = await setupRealPaperEnv(t);
  const mathPaper = tools.get('math_paper');
  const hostCtx = { sessionId: 'sess-skill-2', sessionPath: '/tmp/skill2.jsonl', agentId: 'operator', callToken: 'tok-skill-2', ownerPluginId: null };

  // 1. Unpadded shorthand FAILS raw Strict JSON Schema (proving zero masking!)
  const rawShorthand = { action: 'role_status' };
  const rawStrictCheck = validateStrictJsonSchemaValue(rawShorthand, mathPaper.parameters, 'math_paper');
  assert.equal(rawStrictCheck.ok, false, 'Unpadded shorthand must fail Strict Schema directly');

  // 2. Invalid artifactId format (`pa-example-001` instead of `pa-<12 hex>`) FAILS real PaperService!
  const allNulls = Object.fromEntries(Object.keys(mathPaper.parameters.properties).map((k) => [k, null]));
  const badArtifactRes = await mathPaper.execute({
    ...allNulls,
    action: 'create',
    autoDraft: false,
    sources: [{ projectId: 'project-example-001', artifactId: 'pa-example-001', artifactContentHash: null, label: 'Bad', headlineFactIds: ['0123456789abcdef'] }],
    context: hostCtx,
  });
  assert.equal(badArtifactRes.isError, true, 'Malformed pa-example-001 must fail real PaperService');

  // 3. Unknown parameter FAILS BOTH Strict Schema AND runtime execute()
  const withUnknown = { ...allNulls, action: 'role_status', bogusParam: true };
  assert.equal(validateStrictJsonSchemaValue(withUnknown, mathPaper.parameters, 'math_paper').ok, false);
  const badExec = await mathPaper.execute({ ...withUnknown, context: hostCtx });
  assert.equal(badExec.isError, true);
  assert.equal(badExec.details.error.code, 'PAPER_INVALID_INPUT');
});
