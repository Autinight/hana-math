import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selectNode } from '../scripts/test.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const directory = name => ({ name, isDirectory: () => true });

test('Node 22 discovers the newest numerically ordered host with a verified Node 26', () => {
  const selected = selectNode({ execPath: '/system/node', version: '22.23.3', serverRoot: '/hosts',
    readDirectory: () => ['1.9.99-release', '1.11.0-release', '1.10.0-release', '1.12.0-release'].map(directory),
    spawn: candidate => {
      if (candidate.includes('1.12.0')) return { error: new Error('not executable'), status: null };
      return { status: 0, stdout: candidate.includes('1.11.0') ? 'v22.23.3\n' : 'v26.12.1\n' };
    },
  });
  assert.equal(selected, '/hosts/1.10.0-release/node');
});

test('Node 22 fails explicitly rather than silently running without an available Node 26', () => {
  assert.throws(() => selectNode({ version: '22.23.3', serverRoot: '/hosts',
    readDirectory: () => [directory('1.10.0-release')],
    spawn: () => ({ status: 0, stdout: 'v22.23.3\n' }),
  }), /Node 26 is required/);
});

function fixtureCommand(t, fixture) {
  const project = mkdtempSync(path.join(os.tmpdir(), 'hana-test-command-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  for (const dir of ['scripts', 'tests']) mkdirSync(path.join(project, dir));
  const launcher = path.join(project, 'scripts/test.mjs');
  copyFileSync(path.join(root, 'scripts/test.mjs'), launcher);
  for (const [file, code] of Object.entries(fixture)) writeFileSync(path.join(project, file), code);
  const selected = selectNode();
  const env = { ...process.env };
  delete env.NODE_OPTIONS;
  delete env.NODE_TEST_CONTEXT;
  return args => {
    const result = spawnSync(selected, [launcher, '--test-reporter=tap', ...args], {
      cwd: path.dirname(project), env, encoding: 'utf8', timeout: 8000,
    });
    assert.ifError(result.error);
    assert.equal(result.signal, null);
    return result;
  };
}

test('the launcher runs all test files, skips helpers and propagates a failing exit', t => {
  const launch = fixtureCommand(t, {
    'tests/first.test.mjs': "import test from 'node:test'; test('first', () => {});",
    'tests/second.test.mjs': "import test from 'node:test'; test('second', () => { throw Error('intentional failure'); });",
    'tests/helper.mjs': "throw Error('helper ran');",
  });
  const result = launch([]);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stdout, /^ok \d+ - first/m);
  assert.match(result.stdout, /intentional failure/);
  assert.doesNotMatch(result.stdout, /helper ran/);
  assert.equal(launch(['--test-name-pattern=first']).status, 0);
});
