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
  'docs/project-succession-and-derivation-checklist.md',
  'docs/design/project-succession-and-derivation.md',
  'docs/design/agent-interface-refactor.md',
  'docs/design/core-architecture-refactor.md',
  'docs/design/core-architecture-rework.md',
  'docs/design/core-architecture-phase3-4-review.md',
  'docs/design/cli-role-backends.md',
  'docs/design/defensive-design-refactor.md',
  'docs/design/defensive-design-results.md',
  'docs/design/native-contracts-and-zero-error-tools.md',
  'docs/design/plan-retirement-and-subgoal-unification.md',
  'docs/design/subgoal-dynamic-evolution.md',
  'docs/design/event-driven-worker-handoff.md',
  'docs/design/context-and-memory-management.md',
  'docs/design/subgoal-drilldown-subprojects.md',
  'docs/design/paper-studio-2.0-methodology.md',
  'docs/design/proof-refinement.md',
  'docs/design/research-horizons.md',
  'docs/research-horizons-checklist.md',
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
