// Composed software check: real packaged Python facade (research_entry.py) ->
// real Runtime -> registered tool. Opaque oversized fixture file; no model,
// live Host or mathematical content.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createResearchRuntime } from '../packages/hana-math/runtime/research-runtime.mjs';
import { registerMathResearch } from '../packages/hana-math/research-tools.mjs';

const repo = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const run = promisify(execFile);
const python = process.env.HANA_TEST_DASHBOARD_PYTHON ?? 'python3.12';
const MAX_JSON = 1 << 20;
const binding = { projectId: 'project-python-refusal', runId: 'run-python-refusal', role: 'main', author: 'fixture' };

async function packaged(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'python-refusal-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'package'), dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir, { recursive: true });
  await fs.cp(path.join(repo, 'engine/src'), path.join(packageRoot, 'engine/src'), {
    recursive: true, filter: (source) => !source.includes('__pycache__') && !source.endsWith('.pyc') });
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  await fs.copyFile(path.join(repo, 'packages/hana-math/runtime/research_entry.py'), path.join(packageRoot, 'runtime/research_entry.py'));
  // Install-receipt placeholder only; the fixture SDK runs python3.12 itself.
  await fs.mkdir(path.join(packageRoot, 'dependencies/python/bin'), { recursive: true });
  await fs.writeFile(path.join(packageRoot, 'dependencies/python/bin/python3'), 'software runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({ schemaVersion: 1,
    platform: 'darwin', arch: 'arm64', pythonVersion: '3.12.14', executable: 'dependencies/python/bin/python3' }));
  const envelopes = [], states = new Map();
  const sdk = { dataDir, runtime: {
    async start(input) {
      await run(python, input.args, { cwd: input.cwd, timeout: 20000, maxBuffer: 2 << 20 });
      envelopes.push(JSON.parse(await fs.readFile(input.args[5], 'utf8')));
      const info = { runtimeId: envelopes.length.toString().padStart(8, '0'), state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
      states.set(info.runtimeId, info); return { ...info };
    },
    async get(id) { return { ...states.get(id) }; },
    async watch() { throw new Error('exited fixture must not watch'); },
    async stop(id) { return { ...states.get(id) }; },
  } };
  const bridge = createResearchRuntime(sdk, { packageRoot, platform: 'darwin', arch: 'arm64', timeoutMs: 20000, cleanupTimeoutMs: 3000 });
  t.after(() => bridge.dispose());
  return { base, dataDir, packageRoot, sdk, bridge, envelopes };
}

test('real Python capacity refusal reaches the registered tool as a checked rejection', async t => {
  const f = await packaged(t);
  const shared = path.join(f.dataDir, 'context/projects', binding.projectId, 'shared');
  await fs.mkdir(path.join(shared, 'global_memory'), { recursive: true });
  await fs.writeFile(path.join(shared, 'global_memory/verification.jsonl'), 'x'.repeat(MAX_JSON + 10));
  const tools = new Map(), unused = async () => { throw new Error('unused fixture business operation'); };
  const service = Object.fromEntries(['run', 'status', 'stop', 'setupStatus', 'setToolMode', 'invoke', 'recordSubmissionInputRejection'].map(k => [k, unused]));
  service.result = async (runId, factId, ctx, options) => {
    assert.equal(factId, undefined); assert.deepEqual(options, {});
    return f.bridge.call(binding, 'fact_list_page', options);
  };
  const registration = await registerMathResearch({ dataDir: f.dataDir, tools: { register: async tool => { tools.set(tool.name, tool); return () => {}; } } }, service);
  t.after(() => registration.dispose());
  const reply = await tools.get('math_research').execute({ action: 'result', runId: binding.runId,
    context: { sessionPath: '/fixture/creator.jsonl', callToken: 'opaque-fixture' } });

  assert.equal(f.envelopes.length, 1);
  const [envelope] = f.envelopes;
  assert.equal(envelope.ok, false);
  assert.equal(envelope.error.code, 'size_limit');
  assert.deepEqual(envelope.diagnostic, { version: 1, reason: 'shared-verification-bytes', observed: MAX_JSON + 1,
    observedLowerBound: true, limit: MAX_JSON, reserve: 0 });

  assert.equal(reply.isError, true);
  const error = reply.details.error;
  assert.equal(error.code, 'RESEARCH_RUNTIME_REJECTED');
  assert.deepEqual(error.rejection, { version: 1, origin: 'checked-facade-result', observation: 'at-refusal',
    reason: 'shared-verification-bytes', resource: 'verification-trace', unit: 'bytes', observed: MAX_JSON + 1,
    observedLowerBound: true, limit: MAX_JSON, reserve: 0, suggestedAction: 'report-capacity' });
  assert.equal(error.runtime.indeterminate, false); assert.equal(error.runtime.cleanup.confirmed, true);
  const text = JSON.stringify(reply);
  for (const leak of [f.base, 'verification.jsonl', 'file exceeds']) assert.ok(!text.includes(leak), leak);
});
