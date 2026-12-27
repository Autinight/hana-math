// Software-only Project Host receipts; the managed runtime fixture runs the real isolated Python entry on temporary files.
import test from 'node:test';
import { packagedProofCore } from './helpers/proof-runtime-fixture.mjs';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fixture, origin, defer } from './helpers/project-service-fixture.mjs';
import { fixtureFactDigestBatch } from './helpers/project-fact-digest-fixture.mjs';
import { createAppResearchCore } from '../packages/hana-math/runtime/research-runtime.mjs';

const op = 'fact_digest_batch';
const ids = Array.from({ length: 16 }, (_, i) => (i + 1).toString(16).padStart(16, '0')).reverse();
const markdown = id => `---\nfact_id: ${id}\npredecessors: []\n---\n## proof\nOpaque 合成 body for ${id}\r\n`;
const proof = args => fixtureFactDigestBatch(args, markdown);
const sha = raw => createHash('sha256').update(raw).digest('hex');
const absent = filename => assert.rejects(fs.lstat(filename), { code: 'ENOENT' });
const readJson = async filename => JSON.parse(await fs.readFile(filename, 'utf8'));
async function setup(t, options = {}) {
  const f = await fixture(t, options), p = await f.create();
  const dir = path.join(f.dataDir, 'research/projects', p.projectId);
  return { f, p, dir, target: path.join(dir, 'targets/main.json'), input: { projectId: p.projectId, factIds: ids },
    audit: runId => readJson(path.join(dir, 'core', `${runId}.json`)) };
}

test('Main cannot publish a target or invoke the internal digest operation', async t => {
  const { f, p, target, input } = await setup(t);
  const before = f.calls.tasks.length;
  await assert.rejects(f.service.finalize(input, p.context), { code: 'PROJECT_FINALIZE_DENIED' });
  await assert.rejects(f.service.invokeObjective(op, { fact_ids: ids }, p.context), { code: 'ROLE_DENIED' });
  await absent(target); assert.equal(f.calls.tasks.length, before);
});

test('an incomplete digest set cannot overwrite a saved target', async t => {
  const { f, input, target, audit } = await setup(t, { async coreCall(_binding, operation, args) {
    if (operation === 'fact_get') return { fact_id: args.fact_id, predecessors: [], markdown: markdown(args.fact_id) };
    assert.equal(operation, op);
    const out = proof(args);
    delete out.factDigests[ids[0]];
    return out;
  } });
  const first = await f.service.finalize({ ...input, factIds: [ids[0]] }, origin);
  await assert.rejects(f.service.finalize(input, origin), { code: 'PROJECT_CORE_INVALID_RESULT' });
  assert.deepEqual(await readJson(target), first);
  const operation = await audit(f.calls.core.at(-1).binding.runId);
  assert.equal(operation.outcome.state, 'failed'); assert.equal(f.tasks.get(operation.taskId).status, 'failed');
});

test('loss of creator authority during a Core read prevents publication', async t => {
  const entered = defer(), proceed = defer();
  const { f, input, target } = await setup(t, { async coreCall(_binding, operation, args) {
    assert.equal(operation, op); entered.resolve(); await proceed.promise; return proof(args);
  } });
  const pending = f.service.finalize(input, origin); pending.catch(() => {});
  await entered.promise;
  f.host.get(origin.sessionPath).ownerPluginId = 'hana-math';
  proceed.resolve();
  await assert.rejects(pending, { code: 'PROJECT_OWNER_DENIED' });
  await absent(target);
});

for (const [factIds, status] of [[ids, 'canceled'], [[ids[0]], 'pruned']]) {
  test(`${factIds.length}-fact finalize: ${status} releases the task but preserves the previous target until a fresh read`, async t => {
    const { f, input, target, audit } = await setup(t, { async coreCall(binding, operation, args) {
      if (f.calls.core.length === 2) {
        const { taskId } = await audit(binding.runId);
        if (status === 'pruned') {
          const get = f.sdk.tasks.get;
          f.sdk.tasks.get = id => id === taskId ? null : get(id);
        } else await f.sdk.tasks.cancel(taskId);
      }
      return operation === op ? proof(args) : { fact_id: args.fact_id, predecessors: [], markdown: markdown(args.fact_id) };
    } });
    const first = await f.service.finalize({ ...input, factIds: [ids[1]] }, origin);
    const request = { ...input, factIds };
    await assert.rejects(f.service.finalize(request, origin), { code: 'PROJECT_CORE_SETTLEMENT_FAILED' });
    assert.deepEqual(await readJson(target), first);
    const view = await f.service.doctor({ projectId: input.projectId }, origin);
    assert.equal(view.ready, true, JSON.stringify(view));
    const next = await f.service.finalize(request, origin);
    assert.deepEqual(next.factIds, factIds); assert.deepEqual(await readJson(target), next);
  });
}

test('finalization pins the digests of the stored bytes and a failed read preserves the target',
  { skip: process.platform !== 'darwin' || process.arch !== 'arm64', timeout: 30000 }, async t => {
    const { packageRoot, runtime } = await packagedProofCore(t);
    const { f, p, input, target } = await setup(t, { createCore: options => owner.createCore(options) });
    f.sdk.runtime = runtime;
    const owner = createAppResearchCore(f.sdk, { packageRoot });
    t.after(() => owner.dispose());
    const facts = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts');
    await fs.mkdir(facts, { recursive: true });
    for (const id of ids) await fs.writeFile(path.join(facts, id + '.md'), markdown(id));
    const result = await f.service.finalize(input, origin);
    const expected = Object.fromEntries(ids.map(id => [id, sha(markdown(id))]));
    assert.deepEqual(result.factDigests, expected);
    assert.deepEqual(await readJson(target), result);
    await fs.unlink(path.join(facts, ids[0] + '.md'));
    await assert.rejects(f.service.finalize(input, origin), { code: 'RESEARCH_RUNTIME_REJECTED' });
    assert.deepEqual(await readJson(target), result);
  });
