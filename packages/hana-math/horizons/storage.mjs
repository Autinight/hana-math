import { randomUUID } from 'node:crypto';
import { constants, lstatSync, renameSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createContextStore } from '../context-service.mjs';

// Both files live immediately below dataDir/horizons. The archive is a multi-record
// snapshot, not an individual context material with a 2 MiB size limit.
export async function readSnapshot(file) {
  const dir = path.dirname(file);
  for (const item of [path.dirname(dir), dir]) {
    if (!(await fs.lstat(item)).isDirectory()) throw new Error('Invalid archive directory');
  }
  if (!(await fs.lstat(file)).isFile()) throw new Error('Invalid archive file');
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    if (!(await handle.stat()).isFile()) throw new Error('Invalid archive file');
    return await handle.readFile('utf8');
  } finally { await handle.close(); }
}

export async function writeSnapshot(file, data, guard) {
  const dir = path.dirname(file);
  await createContextStore(path.dirname(dir)).mkdir('horizons');
  const before = await fs.lstat(dir, { bigint: true });
  const tmp = `${file}.${randomUUID()}.tmp`;
  const handle = await fs.open(tmp, 'wx', 0o600);
  try {
    try {
      await handle.writeFile(data);
      // Node's permission model disables fsync even for writable App data.
      if (!process.permission) await handle.sync();
    } finally { await handle.close(); }
    await guard?.();
    const current = lstatSync(dir, { bigint: true });
    if (!current.isDirectory() || current.dev !== before.dev || current.ino !== before.ino) throw new Error('Archive directory changed');
    renameSync(tmp, file);
  } catch (error) {
    await fs.unlink(tmp).catch(() => {});
    throw error;
  }
}
