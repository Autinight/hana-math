import fs from 'node:fs/promises';
import path from 'node:path';

const appRoot = new URL('../../packages/hana-math/', import.meta.url);

export async function copyResearchRuntimeModules(packageRoot) {
  await fs.mkdir(path.join(packageRoot, 'runtime'), { recursive: true });
  const modules = await Array.fromAsync(fs.glob(['*.mjs', 'runtime/*.mjs'], { cwd: appRoot }));
  await Promise.all(modules.map(name => fs.copyFile(new URL(name, appRoot), path.join(packageRoot, name))));
}
