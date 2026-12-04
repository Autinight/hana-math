// Mac runs a real POSIX child as a protocol reference; Windows runs the
// actual Win32 child. Neither run supplies a real Host lease/GET.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createWindowsManagedReadOwner, WINDOWS_MANAGED_READ_SLOT_BYTES } from '../packages/hana-math/runtime/windows-managed-read-owner.mjs';

const repo = fileURLToPath(new URL('../', import.meta.url));
const launch = promisify(execFile), python = process.env.HANA_TEST_READ_FRAME_PYTHON ?? 'python3.12';
const projectId = 'project-win-slot', factId = 'a'.repeat(16);
const fence = { code: 'RESEARCH_RUNTIME_READ_SLOT_FENCED' };
const names = ['request.frame','result.frame','state.frame'];
const info = { runtime: 'command', runtimeId: 'fixture', state: 'exited', exitCode: 0 };
const withPlatform = process.platform === 'win32' ? 'research_read_windows_slot.py' : 'research_read_frame.py';

async function setup(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-win-slot-test-')));
  const data = path.join(base, 'data'), root = path.join(data, 'research', 'core-calls');
  const pkg = path.join(base, 'package'), runtime = path.join(pkg, 'runtime');
  const sdk = { dataDir: data }, charges = [], calls = [];
  let tenure = Symbol(), allowed = true;
  const guard = () => { if (!allowed) throw Object.assign(Error('fixture revoked'), { code: 'RESEARCH_RUNTIME_DENIED' }); };
  const ownerOf = () => {
    const owner = createWindowsManagedReadOwner(sdk, { withHostSlotLease: (_root, use) => use(tenure) });
    calls.push(owner); return owner;
  };
  t.after(async () => {
    try { await Promise.all(calls.map(o => o.dispose())); }
    finally { await fs.rm(base, { recursive: true, force: true }); }
  });
  const owner = ownerOf();
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  await fs.mkdir(runtime, { recursive: true });
  await fs.cp(path.join(repo, 'engine/src'), path.join(pkg, 'engine/src'), { recursive: true, filter: f => !f.includes('__pycache__') });
  for (const n of [withPlatform, 'research_entry.py']) {
    await fs.copyFile(path.join(repo, 'packages/hana-math/runtime', n), path.join(runtime, n));
  }
  const facts = path.join(data,'context','projects',projectId,'shared','fact_graph','facts');
  await fs.mkdir(facts, { recursive: true });
  await fs.writeFile(path.join(facts, factId + '.md'), `---\nfact_id: ${factId}\npredecessors: []\nexternal_refs: []\nauthor: fixture\nproblem_id: fixture\n---\n## statement\nSynthetic statement.\n## proof\nSynthetic proof.\n`);
  const prepare = async ({ lane = 'fact', using = owner, operation = 'fact_get', id = randomUUID() } = {}) => {
    const request = JSON.stringify({ schemaVersion: 1, requestId: id, operation,
      context: { projectId, role: 'main', author: 'fixture', runId: lane === 'dashboard' ? `control-${randomUUID()}` : 'fixture' },
      arguments: lane === 'fact' ? { fact_id: factId } : {} });
    return using[lane === 'fact' ? 'prepareFact' : 'prepareDashboard']({ data, projectId, requestId: id, request, guard,
      reserve(fresh, use) { charges.push(fresh ? WINDOWS_MANAGED_READ_SLOT_BYTES : 0); return use(root); } });
  };
  const child = (d, args = d.args) => launch(python, ['-I','-S','-B',path.join(runtime,withPlatform),...args], { cwd: d.directory, timeout: 8000 });
  const fingerprint = async dir => Promise.all(names.map(async name => {
    const file = path.join(dir, name), st = await fs.lstat(file, { bigint: true });
    return { dev: st.dev, ino: st.ino, size: st.size, sha: createHash('sha256').update(await fs.readFile(file)).digest('hex') };
  }));
  return { ownerOf, owner, prepare, child, root, fingerprint, charges, revoke: () => { allowed = false; },
    rotate: () => { tenure = Symbol(); } };
}

test('no Host lease: no disk/reservation or spawn', async () => {
  const owner = createWindowsManagedReadOwner({ get dataDir() { assert.fail('must not access App data'); } });
  await assert.rejects(owner.prepareFact({ reserve() { assert.fail('must not reserve'); } }), { code: 'RESEARCH_RUNTIME_UNSUPPORTED' });
  await owner.dispose();
});

test('twelve real read children reuse fixed file identities; late and duplicate generation cannot publish', async t => {
  const f = await setup(t);
  let first, stamps;
  for (let gen = 1; gen <= 12; gen++) {
    const d = await f.prepare();
    assert.equal(Number(d.args[0]), gen);
    await assert.rejects(f.prepare(), fence);
    if (!first) { first = d; stamps = await f.fingerprint(d.directory); }
    else {
      assert.equal(d.directory, first.directory);
      const before = await f.fingerprint(d.directory);
      await assert.rejects(f.child(d, first.args), { code: 1 });
      assert.deepEqual(await f.fingerprint(d.directory), before);
    }
    const [a, b] = await Promise.allSettled([f.child(d), f.child(d)]);
    assert.equal([a,b].filter(p => p.status === 'fulfilled').length, 1);
    assert.equal([a,b].find(p => p.status === 'rejected').reason.code, 1);
    const result = await d.takePublished(info, 'fixture');
    assert.equal(result.result.fact_id, factId);
    assert.equal(d.accept(), true);
    assert.equal(d.accept(), false);
    assert.deepEqual((await f.fingerprint(d.directory)).map(({sha,...s}) => s), stamps.map(({sha,...s}) => s));
  }
  assert.deepEqual(await fs.readdir(f.root), [path.basename(first.directory)]);
  assert.deepEqual(f.charges, [WINDOWS_MANAGED_READ_SLOT_BYTES, ...Array(11).fill(0)]);
  await assert.rejects(f.prepare({ using: f.ownerOf() }), { code: 'EEXIST' }); // never adopt across reload
  assert.deepEqual(await fs.readdir(f.root), [path.basename(first.directory)]);
});

test('different lane, unsuccessful Host GET, and guard loss after process exit', async t => {
  const f = await setup(t);
  const fact = await f.prepare(), dashboard = await f.prepare({ lane: 'dashboard', operation: 'dashboard_factgraph' });
  assert.notEqual(fact.directory, dashboard.directory);
  await f.child(fact);
  await assert.rejects(fact.takePublished({ ...info, exitCode: 1 }, 'fixture'), { code: 'RESEARCH_RUNTIME_INVALID_RESULT' });
  await assert.rejects(f.prepare(), fence);
  await f.child(dashboard);
  const value = await dashboard.takePublished(info, 'fixture');
  assert.equal(value.ok, true, JSON.stringify(value.error));
  f.revoke();
  assert.equal(dashboard.accept(), false);
  await assert.rejects(f.prepare({ lane: 'dashboard', operation: 'dashboard_factgraph' }), fence);
  assert.equal((await fs.readdir(f.root)).length, 2);
});

test('replacement refuses even a byte-identical publication; unknown start cannot consume more budget', async t => {
  const f = await setup(t), d = await f.prepare();
  await f.child(d);
  const name = path.join(d.directory, 'result.frame');
  await fs.rename(name, path.join(path.dirname(f.root), 'replaced'));
  await fs.copyFile(path.join(path.dirname(f.root), 'replaced'), name);
  await assert.rejects(d.takePublished(info, 'fixture'), fence);
  await assert.rejects(f.prepare(), fence);
  const dash = await f.prepare({ lane: 'dashboard', operation: 'dashboard_factgraph' });
  dash.fence(); // unknown spawn/timeout; keep the entire slot charged
  await assert.rejects(f.prepare({ lane: 'dashboard', operation: 'dashboard_factgraph' }), fence);
  assert.equal((await fs.readdir(f.root)).length, 2);
});

test('Host lease tenure change after accept fences the slot before reprepare', async t => {
  const f = await setup(t), d = await f.prepare();
  await f.child(d);
  await d.takePublished(info, 'fixture'); assert.equal(d.accept(), true);
  const snapshot = await f.fingerprint(d.directory);
  f.rotate();
  await assert.rejects(f.prepare(), fence);
  assert.deepEqual(await f.fingerprint(d.directory), snapshot);
});
