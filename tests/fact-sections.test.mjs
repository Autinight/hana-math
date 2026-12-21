import test from 'node:test';
import assert from 'node:assert/strict';
import { factSections } from '../packages/hana-math/fact-sections.mjs';
import { extractCanonicalStatement } from '../packages/hana-math/paper-studio/paper-source-reader.mjs';
import { formatResearchNarrative } from '../packages/hana-math/paper-studio/project-read-query.mjs';
import { createRefinementScope } from '../packages/hana-math/refinement/scope.mjs';

const factId = '0123456789abcdef';
const statement = 'The outward conormal is radial.\n\n## Hypotheses\nAssume the free boundary condition.';
const proof = 'First step.\n\n## Second step\nLast step.';
const intuition = 'Do not treat this as proof.';
const markdown = `---\nfact_id: ${factId}\nauthor: Iris\n---\n\n## statement\n${statement}\n\n## proof\n${proof}\n\n## intuition\n${intuition}\n`;
const fact = { fact_id: factId, markdown, predecessors: [] };

test('Objective records preserve each byte of the statement hashed for the independent review', () => {
  const statement = '  Flux\r\n## Hypotheses\n极小曲面.\n';
  const proof = '\n  A proof.  ';
  const record = `---\nfact_id: ${factId}\nproof_id: fedcba9876543210\n---\n\n## statement\n${statement}\n\n## proof\n${proof}\n`;
  assert.deepEqual(factSections(record, factId), { statement, proof, intuition: '' });
});

test('B15 narrative retains the whole statement without its proof', () => {
  assert.deepEqual(factSections(markdown), { statement, proof, intuition });
  assert.throws(() => extractCanonicalStatement({ ...fact, markdown: markdown + '\n## proof\nAmbiguous' }), { code: 'PAPER_SOURCE_INVALID_STATEMENT' });
  const options = { projectId: 'project', factIds: [factId], factStatements: { [factId]: extractCanonicalStatement(fact) } };
  assert.ok(formatResearchNarrative(options).includes(statement));
  assert.ok(!formatResearchNarrative(options).includes(proof));
  const narrative = '  Custom\n\n## Hypotheses\n  TeX $x$.';
  assert.ok(formatResearchNarrative({ ...options, narrative }).includes(narrative));
});

test('B15 refinement by accepted ID and by complete record preserve the same sections', async () => {
  assert.equal(Buffer.byteLength(statement), 82);
  assert.equal(Buffer.byteLength(proof), 38);
  for (const byId of [true, false]) {
    const branch = { status: 'open', newFactIds: [], newFactRecords: [], taskIds: [], baseClosureFactIds: [], importedFactIds: [] };
    const noop = () => {};
    const scope = createRefinementScope({
      assertOpen: noop, assertProjectNotSuperseded: noop, readIndex: () => ({ branches: {}, tasks: {} }),
      withProjectLock: (_, action) => action(), readBranch: () => branch, saveBranch: noop, saveIndex: noop,
      emitScopeUpdate: noop, invokeCore: (_, op, args) => {
        assert.equal(op, 'fact_get'); assert.equal(args.fact_id, factId); return fact;
      },
    });
    const expected = { factId, statement, proof, intuition, author: 'Iris', predecessors: [] };
    await scope.recordBranchFact({ projectId: 'project', branchId: 'branch', ...(byId ? { factId } : { fact: expected }) });
    assert.deepEqual(branch.newFactRecords[0], { ...expected, recordedAt: branch.newFactRecords[0].recordedAt, sha256: null });
  }
});
