import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  readLocalSubgoalsSync,
  countLocalVerifiedFactsSync,
  formatSubgoalReviewSummary,
  formatAssignSubgoalAdvisory,
} from '../packages/hana-math/subgoal-telemetry.mjs';
import { RESEARCH_ROLE_TOOLS } from '../packages/hana-math/research-bindings.mjs';

test('formatSubgoalReviewSummary handles empty, active-healthy, new-facts, zero-solved backlog, stale bindings, and unbound workers', () => {
  // 1. No subgoals yet
  const empty = formatSubgoalReviewSummary({
    subgoals: [],
    workers: [{ workerId: 'worker-1', subgoalId: null, assigned: true, running: true, verifiedFactIds: [] }],
    totalVerifiedFacts: 0,
  });
  assert.match(empty, /Subgoals: 0 active \| Unbound: worker-1/);
  assert.match(empty, /math_subgoal\(create\).*math_assign\(subgoalId\)/);
  assert.doesNotMatch(empty, /facts each/i);

  // 2. Active subgoals with unlinked verified facts -> prompts evolution
  const withNewFacts = formatSubgoalReviewSummary({
    subgoals: [
      { subgoalId: 'sg-01', status: 'active', dependsOnFactIds: ['aaaaaaaaaaaaaaaa'], solvedFactIds: [] },
      { subgoalId: 'sg-02', status: 'active', dependsOnFactIds: [], solvedFactIds: [] },
    ],
    workers: [
      { workerId: 'worker-1', subgoalId: 'sg-01', assigned: true, running: true, verifiedFactIds: ['aaaaaaaaaaaaaaaa', 'bbbbbbbbbbbbbbbb', 'cccccccccccccccc'] },
      { workerId: 'worker-2', subgoalId: 'sg-02', assigned: true, running: true, verifiedFactIds: [] },
    ],
    totalVerifiedFacts: 3,
  });
  assert.match(withNewFacts, /sg-01\[worker-1, \+2 verified\]/);
  assert.match(withNewFacts, /sg-02\[worker-2\]/);
  assert.match(withNewFacts, /Subgoal action: solve completed milestones/);

  // 3. Zero-solved backlog (>=3 verified facts, 0 solved) even when worker verifiedFactIds is empty
  const backlog = formatSubgoalReviewSummary({
    subgoals: [
      { subgoalId: 'sg-01', status: 'active', dependsOnFactIds: [], solvedFactIds: [] },
    ],
    workers: [
      { workerId: 'worker-1', subgoalId: 'sg-01', assigned: true, running: true, verifiedFactIds: [] },
    ],
    totalVerifiedFacts: 4,
  });
  assert.match(backlog, /0 solved/);
  assert.match(backlog, /Subgoal action:/);
  assert.doesNotMatch(backlog, /split|oversized/i, 'Fact count alone is not a reason to split a subgoal');

  // 4. Stale binding to abandoned subgoal + unbound worker
  const stale = formatSubgoalReviewSummary({
    subgoals: [
      { subgoalId: 'sg-01', status: 'abandoned', dependsOnFactIds: [], solvedFactIds: [] },
      { subgoalId: 'sg-02', status: 'active', dependsOnFactIds: [], solvedFactIds: [] },
      { subgoalId: 'sg-03', status: 'solved', dependsOnFactIds: [], solvedFactIds: ['1111111111111111'] },
    ],
    workers: [
      { workerId: 'worker-1', subgoalId: 'sg-01', assigned: true, running: true, verifiedFactIds: [] },
      { workerId: 'worker-2', subgoalId: null, assigned: true, running: false, verifiedFactIds: [] },
      { workerId: 'worker-3', subgoalId: 'sg-02', assigned: true, running: true, verifiedFactIds: [] },
    ],
    totalVerifiedFacts: 2,
  });
  assert.match(stale, /Unbound: worker-2/);
  assert.match(stale, /Stale bindings: worker-1->abandoned:sg-01/);
  assert.match(stale, /Subgoal action:/);

  // 5. Healthy state (all workers bound to active subgoals, solved >= 1, no unlinked facts) -> concise 1-line summary without action spam
  const healthy = formatSubgoalReviewSummary({
    subgoals: [
      { subgoalId: 'sg-01', status: 'solved', dependsOnFactIds: [], solvedFactIds: ['1111111111111111'] },
      { subgoalId: 'sg-02', status: 'active', dependsOnFactIds: ['1111111111111111'], solvedFactIds: [] },
    ],
    workers: [
      { workerId: 'worker-1', subgoalId: 'sg-02', assigned: true, running: true, verifiedFactIds: ['1111111111111111'] },
    ],
    totalVerifiedFacts: 1,
  });
  assert.equal(healthy, 'Subgoals: 1 active (sg-02[worker-1]), 1 solved.');
});

test('formatAssignSubgoalAdvisory handles empty, small, and large active subgoal lists', () => {
  const none = formatAssignSubgoalAdvisory({ activeSubgoalIds: [] });
  assert.match(none, /math_subgoal\(create\).*subgoalId/);

  const few = formatAssignSubgoalAdvisory({ activeSubgoalIds: ['sg-01', 'sg-02'] });
  assert.match(few, /active subgoals: sg-01, sg-02\./);
  assert.match(few, /subgoalId:null/);

  const many = formatAssignSubgoalAdvisory({
    activeSubgoalIds: ['sg-01', 'sg-02', 'sg-03', 'sg-04', 'sg-05', 'sg-06', 'sg-07', 'sg-08'],
  });
  assert.match(many, /sg-01, sg-02, sg-03, sg-04, sg-05, sg-06, \+2 more/);
});

test('readLocalSubgoalsSync and countLocalVerifiedFactsSync read and invalidate cache on disk changes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hana-sg-telemetry-'));
  try {
    assert.deepEqual(readLocalSubgoalsSync(dir), []);
    assert.equal(countLocalVerifiedFactsSync(dir), 0);

    const factsDir = path.join(dir, 'fact_graph', 'facts');
    fs.mkdirSync(factsDir, { recursive: true });
    fs.writeFileSync(path.join(factsDir, '0123456789abcdef.md'), 'fact 1\n');
    fs.writeFileSync(path.join(factsDir, 'not-a-fact.txt'), 'ignored\n');
    assert.equal(countLocalVerifiedFactsSync(dir), 1);

    fs.writeFileSync(path.join(dir, 'subgoals.json'), JSON.stringify({
      version: 1,
      subgoals: [{ subgoalId: 'sg-01', status: 'active', title: 'Lemma 1' }],
    }));
    const first = readLocalSubgoalsSync(dir);
    assert.equal(first.length, 1);
    assert.equal(first[0].subgoalId, 'sg-01');

    // Update both files (different size triggers cache refresh even within same fs mtime tick)
    fs.writeFileSync(path.join(dir, 'subgoals.json'), JSON.stringify({
      version: 1,
      subgoals: [
        { subgoalId: 'sg-01', status: 'solved', title: 'Lemma 1' },
        { subgoalId: 'sg-02', status: 'active', title: 'Lemma 2' },
      ],
    }));
    const updated = readLocalSubgoalsSync(dir);
    assert.equal(updated.length, 2);
    assert.equal(updated[0].status, 'solved');

    // Corrupt file fails open to empty array
    fs.writeFileSync(path.join(dir, 'subgoals.json'), '{not-json');
    assert.deepEqual(readLocalSubgoalsSync(dir), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('worker role gets read-only math_subgoal_read without write math_subgoal; verifier gets neither', () => {
  assert.equal(RESEARCH_ROLE_TOOLS.worker.includes('math_subgoal_read'), true);
  assert.equal(RESEARCH_ROLE_TOOLS.worker.includes('math_subgoal'), false);
  assert.equal(RESEARCH_ROLE_TOOLS.verifier.includes('math_subgoal_read'), false);
  assert.equal(RESEARCH_ROLE_TOOLS.verifier.includes('math_subgoal'), false);
  assert.equal(RESEARCH_ROLE_TOOLS.main.includes('math_subgoal'), true);
});
