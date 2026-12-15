// macOS arm64, Node 22+, Python 3.12. Synthetic active workspace, real one-shot Core frames.
// mkdir -p dist/graph13/base
// git archive 9127900 engine/src packages/hana-math tests/helpers tests/fact-page-fixture.mjs | tar -x -C dist/graph13/base
// cp -R packages/hana-math/sdk dist/graph13/base/packages/hana-math/
// node scripts/benchmark-dashboard-graph.mjs dist/graph13/base > dist/graph13/runs.jsonl
// Each side gets one untimed census/profile then five interleaved timed runs. No Host/UI/model.
import assert from 'node:assert/strict';
import { execFile, execFileSync } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createHash } from 'node:crypto';

const run = promisify(execFile);
const root = path.resolve(import.meta.dirname, '..');
const tmp = path.join(root, 'dist/graph13/tmp');
await fs.mkdir(tmp, { recursive: true });
const sha = s => createHash('sha256').update(s).digest('hex');
const round = n => Math.round(n * 100) / 100;
const sum = (items, fn) => items.reduce((s, v) => s + fn(v), 0);
const stats = values => {
  const sorted = values.sort((a, b) => a - b);
  return { median: sorted[2], min: sorted[0], max: sorted.at(-1) };
};

async function measure(tree, probe) {
  const { fixture } = await import(path.join(tree, 'tests/helpers/project-service-fixture.mjs'));
  const { createAppResearchCore } = await import(path.join(tree, 'packages/hana-math/runtime/research-runtime.mjs'));
  const pkg = await fs.mkdtemp(path.join(tmp, 'pkg-'));
  await fs.cp(path.join(tree, 'engine/src'), path.join(pkg, 'engine/src'), { recursive: true });
  await fs.mkdir(path.join(pkg, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(pkg, 'dependencies/python/bin/python3'), 'fixture', { mode: 0o700 });
  await fs.writeFile(path.join(pkg, 'dependencies/runtime.json'), JSON.stringify({ schemaVersion: 1,
    platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3' }));
  await fs.mkdir(path.join(pkg, 'runtime'));
  for (const file of ['research_entry.py', 'research_read_frame.py']) {
    await fs.copyFile(path.join(tree, 'packages/hana-math/runtime', file), path.join(pkg, 'runtime', file));
  }
  let core, drift = false, calls = [];
  const cleanup = [], receipts = new Map();
  const f = await fixture({ after: fn => cleanup.push(fn) }, { createCore: options => core.createCore(options) });
  core = createAppResearchCore(f.sdk, { packageRoot: pkg });
  try {
    f.research.projectWorkerMonitor = (id, worker, runId) => ({ state: f.jobs.get(runId).state === 'running' ? 'active' : 'idle' });
    const p = await f.create({ problem: 'Benchmark graph', startGoal: false });
    await f.service.assign({ task: 'Synthetic task' }, p.context);
    await f.service.start({ projectId: p.projectId }, p.context);
    const dashboard = f.service.workspaceDashboard, scope = await dashboard.current(() => true);
    assert.equal(scope.state, 'active');
    const { dashboardSelection } = await import(path.join(tree, 'packages/hana-math/dashboard-request.mjs'));
    const read = route => dashboard.read(dashboardSelection(route), scope.generation, () => true);
    const dir = path.join(f.dataDir, 'context/projects', p.projectId, 'shared/fact_graph/facts');
    await fs.mkdir(dir, { recursive: true });
    // Same DAG, statement, proof and serialized bytes as test_dashboard_factgraph.py::test_m07_... .
    const nodes = Array.from({ length: 3157 }, (_, i) => ({ id: (i + 1).toString(16).padStart(16, '0'),
      author: `worker-${i % 4 + 1}`, statement: `Fact ${i}: synthetic statement for M-07 scale benchmark.`, predecessors: [] }));
    for (let i = 1; i <= 1100; i++) nodes[i].predecessors.push(nodes[i - 1].id);
    for (let i = 10, left = 8616 - 1100; left; i++) {
      for (let k = 1; k <= 5 && left; k++) if (!nodes[i].predecessors.includes(nodes[i - k].id)) {
        nodes[i].predecessors.push(nodes[i - k].id); left--;
      }
    }
    const edges = [], hashes = [], proof = i => `Proof ${i}: ${'x'.repeat(200)}`;
    async function write(i) {
      const n = nodes[i];
      const body = `---\nfact_id: ${n.id}\nproblem_id: m07-scale\nauthor: ${n.author}\npredecessors: [${n.predecessors.join(', ')}]\nexternal_refs: []\n---\n\n## statement\n${n.statement}\n\n## proof\n${proof(i)}\n`;
      hashes[i] = [n.id, sha(body)];
      const file = path.join(dir, n.id + '.md');
      await fs.writeFile(file + '.tmp', body);
      await fs.rename(file + '.tmp', file);
    }
    for (const [i, n] of nodes.entries()) {
      n.depth = Math.max(0, ...n.predecessors.map(id => nodes[parseInt(id, 16) - 1].depth + 1));
      n.detailLoaded = false;
      for (const source of n.predecessors) edges.push({ source, target: n.id });
      await write(i);
    }
    const version = () => sha(JSON.stringify({ facts: hashes, kind: 'hana-math-fact-index', projectId: p.projectId, version: 1 }));
    const fixtureHash = sha(JSON.stringify(hashes));
    f.sdk.runtime = {
      async start(cmd) {
        assert.equal(cmd.args[3], path.join(pkg, 'runtime/research_read_frame.py'));
        const frame = name => fs.readFile(path.join(cmd.cwd, `${name}.frame`));
        const payload = async name => JSON.parse((await frame(name)).subarray(0, (await frame('state')).readUInt32BE(33)));
        const req = await payload('request');
        assert.equal(req.operation, 'dashboard_factgraph');
        const { mode = 'full', offset, asOf } = req.arguments;
        if (drift && offset > 0) { drift = false; nodes[0].statement += ' changed'; await write(0); }
        const args = [...cmd.args];
        if (probe) args.splice(3, 0, path.join(import.meta.dirname, 'benchmark-dashboard-probe.py'));
        const start = performance.now();
        const { stdout, stderr } = await run('/usr/bin/time', ['-l', 'python3.12', ...args], { cwd: cmd.cwd, timeout: 30000 });
        const ms = round(performance.now() - start);
        const res = await payload('result'), bytes = (await frame('state')).readUInt32BE(33);
        assert.ok(bytes <= 1 << 20 && res.requestId === req.requestId);
        if (res.ok && asOf) assert.equal(res.result.asOf, asOf);
        if (offset > 0) assert.ok(asOf);
        const rss = Number(stderr.match(/(\d+)\s+maximum resident set size/)[1]);
        calls.push({ mode, offset, pinned: !!asOf, ms, rss, bytes, rows: res.result?.page?.returned,
          status: res.ok ? 'ok' : res.error.code, ...(probe ? { counts: JSON.parse(stdout) } : {}) });
        const receipt = { runtimeId: req.requestId, state: 'exited', exitCode: 0, runtime: 'command', profile: 'scoped', network: 'none' };
        receipts.set(receipt.runtimeId, receipt);
        return receipt;
      },
      async get(id) { return receipts.get(id); }, watch() { assert.fail('unexpected watch'); }, stop() { assert.fail('unexpected stop'); },
    };
    const result = { fixtureHash, load: os.loadavg(), cpus: os.cpus().length, phases: {} };
    for (const phase of ['first', 'poll', 'details', 'update', 'drift']) {
      if (phase === 'update' || phase === 'drift') { nodes[1].statement += '!'; await write(1); }
      drift = phase === 'drift';
      calls = [];
      const start = performance.now(), details = [];
      let graph;
      if (phase === 'details') {
        for (const i of [0, 1100, 3156]) details.push([i, await read(`/api/fact/${nodes[i].id}`)]);
      } else graph = await read('/api/factgraph');
      const ms = round(performance.now() - start);
      assert.deepEqual(calls.filter(c => c.status !== 'ok').map(c => c.status),
        phase === 'first' ? ['size_limit'] : phase === 'drift' ? ['fact_page_changed'] : [], JSON.stringify(calls));
      const hit = phase === 'poll' && calls.length === 0;
      if (phase === 'details') {
        assert.equal(calls.filter(c => c.mode === 'fact').length, 3);
        if (tree === root) assert.ok(calls.every(c => c.pinned));
        for (const [i, d] of details) {
          assert.equal(d.id, nodes[i].id); assert.equal(d.proof, proof(i)); assert.equal(d.statement, nodes[i].statement);
          assert.deepEqual(d.predecessors, nodes[i].predecessors);
          if (tree === root || d.asOf) assert.equal(d.asOf, version());
        }
      } else {
        assert.ok(hit || calls.some(c => c.mode === 'index' && c.rows > 0));
        assert.equal(graph?.nodes?.length, nodes.length, JSON.stringify(graph?.state));
        assert.deepEqual(graph.nodes, nodes); assert.deepEqual(graph.edges, edges);
        assert.equal(graph.max_depth, Math.max(...nodes.map(n => n.depth)));
        if (tree === root || graph.asOf) assert.equal(graph.asOf, version());
      }
      const work = probe ? Object.fromEntries(['reads', 'bytes', 'hashes', 'nodes', 'frontmatter', 'bodies', 'topology']
        .map(k => [k, sum(calls, c => c.counts[k])])) : undefined;
      const pageMs = round(sum(calls.filter(c => c.offset > 0 && c.status === 'ok'), c => c.ms));
      result.phases[phase] = { ms, pageMs, coreRss: Math.max(0, ...calls.map(c => c.rss)),
        nodePeakKiB: process.resourceUsage().maxRSS, hit, work, calls };
    }
    return result;
  } finally {
    await core.dispose();
    for (const fn of cleanup) await fn();
    await fs.rm(pkg, { recursive: true, force: true });
  }
}

const [base, mode] = process.argv.slice(2);
if (mode) {
  console.log(JSON.stringify(await measure(path.resolve(base), mode === 'probe')));
} else {
  const runs = { before: [], after: [] };
  let hash;
  for (let i = 0; i <= 5; i++) for (const [side, tree] of Object.entries({ before: path.resolve(base), after: root })) {
    const raw = execFileSync(process.execPath, [import.meta.filename, tree, i ? 'time' : 'probe'],
      { env: { ...process.env, TMPDIR: tmp }, encoding: 'utf8', timeout: 120000 });
    const sample = JSON.parse(raw);
    hash ??= sample.fixtureHash;
    assert.equal(sample.fixtureHash, hash);
    console.log(JSON.stringify({ side, i, ...sample }));
    if (i) runs[side].push(sample.phases);
  }
  for (const [side, samples] of Object.entries(runs)) for (const phase of Object.keys(samples[0])) {
    const summary = Object.fromEntries(['ms', 'pageMs', 'coreRss', 'nodePeakKiB'].map(k => [k, stats(samples.map(r => r[phase][k]))]));
    console.log(JSON.stringify({ side, phase, summary, hits: samples.filter(r => r[phase].hit).length }));
  }
}
