import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createResearchRuntime } from '../../packages/hana-math/runtime/research-runtime.mjs';
import { PYTHON_VERSION } from '../../packages/hana-math/runtime/python-launch.mjs';
import { engineSource, proofPython } from './proof-core-fixture.mjs';

const runFile = promisify(execFile);

// Each test owns an isolated package and data directory. The synthetic Host
// runs the packaged entry point with local Python and returns a terminal receipt.
export async function packagedProofCore(t) {
  const base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-refinement-')));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const packageRoot = path.join(base, 'package');
  const dataDir = path.join(base, 'data');
  await fs.mkdir(dataDir);
  await fs.cp(engineSource, path.join(packageRoot, 'engine', 'src'), {
    recursive: true,
    filter: source => !source.includes('__pycache__') && !source.endsWith('.pyc'),
  });
  await fs.mkdir(path.join(packageRoot, 'runtime'));
  for (const entry of ['research_entry.py', 'research_read_frame.py']) {
    await fs.copyFile(new URL('../../packages/hana-math/runtime/' + entry, import.meta.url), path.join(packageRoot, 'runtime', entry));
  }
  const executable = 'dependencies/python/bin/python3';
  await fs.mkdir(path.dirname(path.join(packageRoot, executable)), { recursive: true });
  await fs.writeFile(path.join(packageRoot, executable), 'software runtime placeholder', { mode: 0o700 });
  await fs.writeFile(path.join(packageRoot, 'dependencies/runtime.json'), JSON.stringify({
    schemaVersion: 1, platform: 'darwin', arch: 'arm64', pythonVersion: PYTHON_VERSION, executable,
  }));

  const states = new Map();
  const runtime = {
    async start(input) {
      await runFile(proofPython, input.args, { cwd: input.cwd, timeout: 20000, maxBuffer: 2 << 20 });
      const runtimeId = String(states.size + 1).padStart(8, '0');
      const info = { runtimeId, state: 'exited', exitCode: 0, signal: null, runtime: 'command', profile: 'scoped', network: 'none' };
      states.set(runtimeId, info);
      return { ...info };
    },
    async get(id) { return { ...states.get(id) }; },
    async watch() { throw new Error('exited fixture must not watch'); },
    async stop(id) { return { ...states.get(id) }; },
  };
  return { dataDir, packageRoot, runtime };
}

export async function createPackagedRuntime(t) {
  const { dataDir, packageRoot, runtime } = await packagedProofCore(t);
  const bridge = createResearchRuntime({ dataDir, runtime }, {
    packageRoot, platform: 'darwin', arch: 'arm64', timeoutMs: 20000, cleanupTimeoutMs: 3000,
  });
  t.after(() => bridge.dispose());
  return { dataDir, bridge };
}
