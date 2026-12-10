import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import {
  PAPER_ROLE_IDS,
  PAPER_ROLE_BUILTIN_TOOLS,
  PAPER_ROLE_APP_TOOLS,
  paperRoleToolNames,
  checkPaperFileAccess,
} from '../packages/hana-math/paper-studio/paper-roles.mjs';
import { loadPanel, projectPaperRoles } from '../packages/hana-math/panel-service.mjs';

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../packages/hana-math');

test('all 5 Paper Studio role cards exist, match prompt-sources.json hashes, and enforce strict tool boundaries', () => {
  const promptSources = JSON.parse(fs.readFileSync(path.join(appRoot, 'prompt-sources.json'), 'utf8'));
  assert.deepEqual(PAPER_ROLE_IDS, [
    'paper-editor', 'paper-writer', 'paper-referee', 'paper-citation', 'paper-reader',
  ]);
  assert.equal(fs.existsSync(path.join(appRoot, 'roles', 'paper-auditor')), false, 'paper-auditor should be retired');

  for (const id of PAPER_ROLE_IDS) {
    const cardPath = path.join(appRoot, 'roles', id, 'card.json');
    const card = JSON.parse(fs.readFileSync(cardPath, 'utf8'));
    assert.equal(card.kind, 'CharacterCard');
    assert.equal(card.schemaVersion, 1);
    assert.equal(card.agent.id, `math-${id}`);
    assert.ok(card.prompts.agents.endsWith('\n'));
    assert.equal(
      createHash('sha256').update(card.prompts.agents, 'utf8').digest('hex'),
      promptSources.paperRoles[id].agentsSha256,
    );
  }

  // Strict tool boundary invariants:
  // 1. paper-referee and paper-reader have ZERO source project tools
  for (const blindRole of ['paper-referee', 'paper-reader']) {
    const tools = paperRoleToolNames(blindRole);
    assert.ok(!tools.includes('paper_source_graph'), `${blindRole} must not have paper_source_graph`);
    assert.ok(!tools.includes('paper_source_memory'), `${blindRole} must not have paper_source_memory`);
    assert.ok(!tools.includes('web_search'), `${blindRole} must not have web_search`);
  }
  // 2. paper-reader has NO paper_review_submit hard rejection power
  assert.ok(!paperRoleToolNames('paper-reader').includes('paper_review_submit'));
  // 3. paper-writer is strictly offline (no web_search / web_fetch)
  assert.ok(!PAPER_ROLE_BUILTIN_TOOLS['paper-writer'].includes('web_search'));
  assert.ok(!PAPER_ROLE_BUILTIN_TOOLS['paper-writer'].includes('web_fetch'));
  assert.ok(PAPER_ROLE_APP_TOOLS['paper-writer'].includes('paper_compile'));
  // 4. paper-citation has online tools + paper_ledger_update, no paper_review_submit
  assert.ok(PAPER_ROLE_BUILTIN_TOOLS['paper-citation'].includes('web_search'));
  assert.ok(PAPER_ROLE_APP_TOOLS['paper-citation'].includes('paper_ledger_update'));
  assert.ok(!PAPER_ROLE_APP_TOOLS['paper-citation'].includes('paper_review_submit'));
  // 5. paper-editor has paper_dispatch & paper_deliver
  assert.ok(PAPER_ROLE_APP_TOOLS['paper-editor'].includes('paper_dispatch'));
  assert.ok(PAPER_ROLE_APP_TOOLS['paper-editor'].includes('paper_deliver'));
});

test('checkPaperFileAccess enforces per-role read/write isolation', () => {
  // Editor: owns planning docs (OUTLINE.md, BRIEF.md, NOTATION.md), cannot write manuscript/*.tex or refs.bib directly
  assert.equal(checkPaperFileAccess('paper-editor', 'read', 'versions/v1/manuscript/main.tex', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-editor', 'write', 'OUTLINE.md', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-editor', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-editor', 'patch', 'versions/v1/manuscript/sections/02-main.tex', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-editor', 'write', 'versions/v1/manuscript/refs.bib', 'v1').ok, false);

  // Writer: writes only active version manuscript/* (excluding refs.bib) and NOTATION.md
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'versions/v1/manuscript/refs.bib', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-writer', 'patch', 'versions/v1/manuscript/refs.bib', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'NOTATION.md', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'BRIEF.md', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'versions/v1/reviews/referee-round-1.json', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-writer', 'write', 'versions/v2/manuscript/main.tex', 'v1').ok, false);

  // Retired paper-auditor is denied; paper-citation is strictly read-only on paper_file
  assert.equal(checkPaperFileAccess('paper-auditor', 'read', 'versions/v1/manuscript/main.tex', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-citation', 'read', 'versions/v1/manuscript/main.tex', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-citation', 'patch', 'REFERENCE_LEDGER.json', 'v1').ok, false);

  // Referee: blind read-only (blocks NARRATIVE.md, OUTLINE.md, audit reports)
  assert.equal(checkPaperFileAccess('paper-referee', 'read', 'versions/v1/manuscript/main.tex', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-referee', 'read', 'BRIEF.md', 'v1').ok, true);
  assert.equal(checkPaperFileAccess('paper-referee', 'read', 'NARRATIVE.md', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-referee', 'read', 'OUTLINE.md', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-referee', 'read', 'versions/v1/reviews/audit-round-1.json', 'v1').ok, false);
  assert.equal(checkPaperFileAccess('paper-referee', 'write', 'versions/v1/manuscript/main.tex', 'v1').ok, false);

  // Reader: may only write versions/<active>/reviews/diagnosis-*.json, reads only BRIEF/STYLE/manuscript/diagnosis
  assert.equal(checkPaperFileAccess('paper-reader', 'write', 'versions/v2/reviews/diagnosis-v1.json', 'v2').ok, true);
  assert.equal(checkPaperFileAccess('paper-reader', 'write', 'versions/v2/reviews/referee-round-1.json', 'v2').ok, false);
  assert.equal(checkPaperFileAccess('paper-reader', 'write', 'versions/v2/manuscript/main.tex', 'v2').ok, false);
  assert.equal(checkPaperFileAccess('paper-reader', 'read', 'BRIEF.md', 'v2').ok, true);
  assert.equal(checkPaperFileAccess('paper-reader', 'read', 'NARRATIVE.md', 'v2').ok, false);
});

test('panel-service exposes paperRoles group alongside research roles when all 5 cards are listed', async () => {
  const allIds = ['main', 'worker', 'verifier', 'explorer', ...PAPER_ROLE_IDS];
  const roleRows = allIds.map(id => {
    const card = JSON.parse(fs.readFileSync(path.join(appRoot, 'roles', id, 'card.json'), 'utf8'));
    return { roleId: id, appId: 'hana-math', agent: card.agent, prompts: card.prompts };
  });
  const projected = projectPaperRoles({ roles: roleRows });
  assert.deepEqual(projected.map(r => r.id), PAPER_ROLE_IDS);

  const sdk = {
    roles: { async list() { return { roles: roleRows }; } },
    agents: { async list() { return { agents: [] }; } },
    storage: { global: { async get() { return null; } } },
  };
  const data = await loadPanel(sdk);
  assert.equal(data.roles.state, 'ready');
  assert.equal(data.roles.items.length, 4);
  assert.equal(data.paperRoles.state, 'ready');
  assert.deepEqual(data.paperRoles.items.map(r => r.id), PAPER_ROLE_IDS);
});
