import fs from 'node:fs/promises';
import path from 'node:path';

const appRoot = new URL('../../packages/hana-math/', import.meta.url);
// Runtime's local ESM closure in the released layout, including modules outside
// runtime/. Copy real bytes before launching the child; never import the repo
// or extend its grants from inside a disposable package.
export const runtimeModules = [
  'runtime/core-protocol.mjs', 'runtime/core-files.mjs', 'runtime/core-ipc.mjs',
  'runtime/core-process.mjs', 'runtime/core-response.mjs',
  'runtime/research-runtime.mjs', 'runtime/managed-read-owner.mjs',
  'runtime/owned-core-exchange.mjs', 'runtime/python-launch.mjs',
  'worker-context.mjs', 'project-workers.mjs', 'read-pages.mjs', 'fact-page.mjs',
];

export async function copyResearchRuntimeModules(packageRoot) {
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  await Promise.all(runtimeModules.map(name => fs.copyFile(new URL(name, appRoot), path.join(packageRoot, name))));
}
