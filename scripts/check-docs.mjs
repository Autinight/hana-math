#!/usr/bin/env node
/** Docs gate: resolve relative links and repo paths in tracked living docs, enforce size limits. Read-only. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LIVE = [
  'README.md',
  'AGENTS.md',
  'docs/README.md',
  'docs/development.md',
  'docs/roadmap.md',
  'docs/next.md',
  'docs/confirmed-fixes.md',
  'docs/architecture/runtime.md',
  'docs/architecture/projects.md',
  'docs/architecture/research.md',
  'docs/architecture/proofs.md',
  'docs/architecture/horizons.md',
  'docs/design/paper-studio-2.0-methodology.md',
  'docs/design/private-worker-pool.md',
  'docs/design/objective-tools.md',
  'docs/design/context-delivery.md',
  'docs/design/research-tools.md',
  'docs/design/role-writing-contract.md',
  'docs/design/tool-writing-contract.md',
  // Prompt sources and review guides.
  'docs/prompts/README.md',
  'docs/prompts/auxiliary.md',
  'docs/prompts/calls.md',
  'docs/prompts/catalog.md',
  'docs/prompts/checks.md',
  'docs/prompts/examples.md',
  'docs/prompts/inventory.md',
  'docs/prompts/main.md',
  'docs/prompts/paper.md',
  'docs/prompts/receipts.md',
  'docs/prompts/recovery.md',
  'docs/prompts/refinement.md',
  'docs/prompts/research.md',
  'docs/prompts/roles.md',
  'docs/prompts/roster.md',
  'docs/prompts/skills-app.md',
  'docs/prompts/skills-methods.md',
  'docs/prompts/tools/control.md',
  'docs/prompts/tools/graph.md',
  'docs/prompts/tools/horizons.md',
  'docs/prompts/tools/knowledge.md',
  'docs/prompts/tools/manuscript.md',
  'docs/prompts/tools/planning.md',
  'docs/prompts/tools/project.md',
  'docs/prompts/tools/proof.md',
  'docs/prompts/tools/refinement.md',
  'docs/prompts/tools/review.md',
  'docs/prompts/tools/settings.md',
  'docs/prompts/tools/study.md',
  'docs/checklist.md',
  'docs/design/worker-validation.md',
  'packages/hana-math/README.md',
  'engine/README.md',
  'engine/CONTRACTS.md',
];
const LIMITS = {
  'README.md': 40,
  'AGENTS.md': 20,
  'docs/README.md': 40,
  'docs/roadmap.md': 60,
  'docs/development.md': 90,
};
const CODE_ROOTS = ['tests/', 'scripts/', 'packages/', 'engine/'];
const errors = [];

const exists = (rel) => fs.existsSync(path.join(REPO, rel));
const lines = (rel) => fs.readFileSync(path.join(REPO, rel), 'utf8').split('\n').length;

for (const rel of LIVE) {
  if (!exists(rel)) { errors.push(`${rel}: missing`); continue; }
  const text = fs.readFileSync(path.join(REPO, rel), 'utf8');
  if (LIMITS[rel] && lines(rel) > LIMITS[rel]) errors.push(`${rel}: ${lines(rel)} lines, limit ${LIMITS[rel]}`);
  for (const [, target] of text.matchAll(/\]\(([^)#\s]+)(?:#[^)\s]*)?\)/g)) {
    if (/^(?:https?:|mailto:)/.test(target)) continue;
    if (!exists(path.posix.normalize(path.posix.join(path.posix.dirname(rel), target)))) errors.push(`${rel}: broken link ${target}`);
  }
  for (const [, code] of text.matchAll(/`([^`\n]+)`/g)) {
    if (/[*?]/.test(code)) continue;
    const plain = code.replace(/:(?:\d+(?:[-–]\d+)?(?:,\d+(?:[-–]\d+)?)*|:[\w.]+)$/, '');
    const local = path.posix.normalize(path.posix.join(path.posix.dirname(rel), plain));
    if (!CODE_ROOTS.some((root) => plain.startsWith(root))) continue;
    if (!exists(plain) && !exists(local)) errors.push(`${rel}: path not found ${code}`);
  }
}

if (errors.length) { console.error(errors.join('\n')); process.exit(1); }
console.log(`docs ok: ${LIVE.length} files`);
