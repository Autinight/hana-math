import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';

export async function objectiveProjects(dataDir, ...ids) {
  for (const projectId of ids) {
    const dir = path.join(dataDir, 'research', 'projects', projectId);
    await mkdir(dir, { recursive: true });
    await writeFile(path.join(dir, 'project.json'), JSON.stringify({ projectId, schemaVersion: 2, collaboration: 'objective' }));
  }
}
