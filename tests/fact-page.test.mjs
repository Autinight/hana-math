import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { factPageOptions, validateFactPage } from '../packages/hana-math/fact-page.mjs';
import { proofCoreCaller, seedFacts } from './helpers/proof-core-fixture.mjs';

test('the App can follow Core cursors without omissions or overstating page coverage', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-pages-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const projectId = 'project-pages';
  const ids = seedFacts(path.join(root, 'context', 'projects', projectId, 'shared'), projectId, [
    { key: 'a', statement: 'First premise.' },
    { key: 'b', statement: 'Second premise.' },
    { key: 'c', statement: 'Consequence.', preds: ['a', 'b'] },
  ]);
  const call = proofCoreCaller(root, 'control-pages');
  const page = async options => validateFactPage(await call(projectId, 'fact_list_page', options), projectId, options);
  const first = await page({ limit: 2 });
  const cursor = first.page.nextCursor;
  assert.ok(cursor);
  assert.throws(() => factPageOptions({ cursor }, { projectId: 'project-other' }), { code: 'FACT_PAGE_INVALID_INPUT' });
  const last = await page(factPageOptions({ cursor }, { projectId }));
  assert.equal(last.page.hasMore, false);
  assert.equal(last.page.allFactsIncluded, false);
  assert.equal(last.page.asOf, first.page.asOf);
  const rows = [...first.facts, ...last.facts];
  assert.deepEqual(rows.map(row => row.fact_id).sort(), Object.values(ids).sort());
  assert.deepEqual(new Set(rows.find(row => row.fact_id === ids.c).predecessors), new Set([ids.a, ids.b]));
  assert.equal((await page({})).page.allFactsIncluded, true);

  for (const corrupt of [
    { ...first, page: { ...first.page, allFactsIncluded: true } },
    { ...first, facts: [first.facts[0], first.facts[0]] },
    { ...first, facts: [{ ...first.facts[0], markdown: 'private proof' }, first.facts[1]] },
  ]) assert.throws(() => validateFactPage(corrupt, projectId, { limit: 2 }), { code: 'FACT_RESULT_INVALID' });
});
