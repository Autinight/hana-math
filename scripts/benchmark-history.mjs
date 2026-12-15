// From repo root, Node 26: mkdir -p dist && TMPDIR="$PWD/dist" HISTORY_BASE=9127900 node --test --test-name-pattern='^history benchmark' scripts/benchmark-history.mjs
// Omit HISTORY_BASE for a single exploratory run. Only the service differs between sides.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import test from 'node:test';
import { deferredStoppedWorkers } from '../tests/research-service.test.mjs';

async function baseline(revision) {
  assert.match(revision, /^[a-f0-9]{7,40}$/);
  const module = 'packages/hana-math/research-service.mjs';
  const target = new URL(`../${module}?${revision}`, import.meta.url).href;
  const source = execFileSync('git', ['show', `${revision}:${module}`], { encoding: 'utf8' });
  const hook = registerHooks({ load(url, context, next) {
    return url === target ? { format: 'module', source, shortCircuit: true } : next(url, context);
  } });
  try { return (await import(target)).createResearchService; } finally { hook.deregister(); }
}

// Count successful reads, not file probes. Profile only in non-timing runs.
function trace(t, f, current) {
  const { open } = fs, { parse, stringify } = JSON;
  const opening = t.mock.method(fs, 'open', async (path, ...args) => {
    const handle = await open(path, ...args);
    if (current() && /\/run-old-\d+\/run.json$/.test(path)) {
      const read = handle.readFile.bind(handle);
      handle.readFile = async () => {
        const bytes = await read(); current().reads++; current().bytes += bytes.length; return bytes;
      };
    }
    return handle;
  });
  syncBuiltinESMExports();
  t.after(() => { opening.mock.restore(); syncBuiltinESMExports(); });
  t.mock.method(JSON, 'parse', (...args) => {
    const value = parse(...args);
    if (current() && value?.runId?.startsWith('run-old-') && value.mode === 'project-worker') current().parses++;
    return value;
  });
  t.mock.method(JSON, 'stringify', (value, ...args) => {
    if (current() && value?.runId?.startsWith('run-old-') && value.mode === 'project-worker' && typeof args[0] === 'function') current().canonical++;
    return stringify(value, ...args);
  });
  for (const [domain, names] of [['tasks', ['get', 'list', 'listSchedules', 'create', 'schedule']], ['sessions', ['get', 'list', 'context']]]) {
    const api = f.sdk[domain];
    for (const name of names) {
      const fn = api[name];
      t.mock.method(api, name, (...args) => {
        if (current()) current().host.push(`${domain}.${name}:${args[0]?.sessionId ?? (name === 'get' ? args[0] : '')}`);
        return fn.apply(api, args);
      });
    }
  }
}

async function sample(t, count, create, profile, timeout = false) {
  const { f, store, service, projectId, refs, journalBytes, verify, origin } = await deferredStoppedWorkers(t, { count, create });
  const result = {};
  let row;
  if (profile) trace(t, f, () => row);
  async function measure(name, action) {
    row = profile ? { reads: 0, bytes: 0, parses: 0, canonical: 0, host: [] } : {};
    const start = performance.now(), value = await action();
    if (!profile) row.ms = performance.now() - start;
    if (profile && !timeout) {
      const calls = Object.groupBy(row.host, x => x.split(':')[0]);
      row.host = Object.fromEntries(Object.entries(calls).map(([name, list]) => [name, list.length]));
    }
    result[name] = row; row = null; return value;
  }
  const admit = () => service.confirmProjectAdmission(projectId, refs, () => true);
  if (timeout) {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const entered = Promise.withResolvers(), release = Promise.withResolvers(), get = f.sdk.tasks.get;
    f.sdk.tasks.get = async id => {
      const task = await get(id);
      if (id === `core-${count - 1}`) { entered.resolve(); await release.promise; }
      return task;
    };
    await measure('timeout', async () => {
      const pending = verify(); await entered.promise; t.mock.timers.tick(10001); assert.equal(await pending, false);
    });
    await measure('late', async () => { release.resolve(); await new Promise(resolve => setImmediate(resolve)); });
    assert.equal(service.projectWorkerDiagnostic(projectId, refs.at(-1).runId).recoveryUnsettled, true);
    assert.equal(await measure('retry', () => verify()), true);
    assert.equal(f.calls.taskCreate.length + f.calls.abort.length + f.calls.unschedule.length, 0);
  } else {
    assert.equal(await measure('recover', () => verify()), true);
    await measure('admit', admit);
    // ProjectService calls admission for both assign and start. Queue a real fixture
    // worker; stop it and sync the synthetic project between timed dispatches.
    for (const phase of ['dispatch1', 'dispatch2']) {
      const job = await measure(phase, async () => {
        await admit(); await admit(); return service.startWorkerRun({ projectId, workerId: 'worker-1' }, origin);
      });
      assert.equal(job.state, 'queued'); await service.stopProjectWorker(projectId, job.runId);
      const file = `research/projects/${projectId}/project.json`, project = await store.readJson(file);
      refs.push({ workerId: job.workerId, runId: job.runId }); project.worker.runs.push(job.runId);
      Object.assign(project.worker, { lastRun: job.runId, start: { state: 'started', runId: job.runId } });
      await store.write(file, JSON.stringify(project), true);
    }
    assert.equal(f.calls.taskCreate.length, 2); assert.equal(f.calls.schedule.length, 2);
    if (profile) {
      assert.deepEqual(Object.values(result).map(x => x.reads), [2 * count, count, 2 * count + Number(count > 0), 2 * count]);
      assert.equal(result.recover.host['tasks.get'] ?? 0, 2 * count);
      assert.equal(result.recover.host['sessions.context'] ?? 0, count);
      assert.deepEqual(result.admit.host, {});
    }
  }
  for (const [file, bytes] of journalBytes) assert.equal((await store.read(file)).toString(), bytes);
  return result;
}

test('history benchmark', async t => {
  const base = process.env.HISTORY_BASE;
  const sides = base ? { before: await baseline(base), after: undefined } : { initial: undefined };
  const report = { base, node: process.version, cores: os.cpus().length, counts: {}, timings: {}, load: [] };
  for (const repeat of Array.from({ length: base ? 6 : 2 }, (_, i) => i)) {
    for (const [side, create] of Object.entries(sides)) {
      report.load.push({ repeat, side, load: os.loadavg() });
      for (const count of repeat ? [0, 65, 260] : [0, 65, 260, 4]) {
        await t.test(`${side}-${repeat}-${count}`, async t => {
          const rows = await sample(t, count, create, !repeat, count === 4);
          if (!repeat) report.counts[`${side}-${count}`] = rows;
          else for (const [phase, { ms }] of Object.entries(rows)) (report.timings[`${side}-${count}-${phase}`] ??= []).push(ms);
        });
      }
    }
  }
  const stats = values => {
    const sorted = values.toSorted((a, b) => a - b);
    return { min: sorted[0], median: sorted[Math.floor(sorted.length / 2)], max: sorted.at(-1) };
  };
  report.ms = Object.fromEntries(Object.entries(report.timings).map(([key, values]) => [key, stats(values)]));
  assert.equal(Object.keys(report.counts).length, Object.keys(sides).length * 4);
  assert.equal(Object.keys(report.timings).length, Object.keys(sides).length * 12);
  for (const series of Object.values(report.timings)) assert.equal(series.length, base ? 5 : 1);
  t.after(async t => {
    assert.ok(t.passed); report.errors = 0;
    await fs.writeFile(`dist/history-${base ? 'comparison' : 'initial'}.json`, JSON.stringify(report, null, 2));
  });
});
