// Synthetic project ledger for tests that start the Research service without ProjectService.
export async function confirmResearcherAdmission(f, projectId) {
  const file = `research/projects/${projectId}/project.json`;
  let project, fresh = false;
  try { project = await f.store.readJson(file); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    fresh = true;
    project = { schemaVersion: 2, collaboration: 'objective', projectId, researchers: [] };
    await f.store.write(file, JSON.stringify(project));
  }
  const refs = project.researchers.flatMap(({ workerId, runs }) => runs.map(runId => ({ workerId, runId })));
  await f.service.confirmProjectAdmission(projectId, refs, () => true, { fresh });
}

export async function recordResearcherRun(f, { projectId, workerId, runId }) {
  const file = `research/projects/${projectId}/project.json`;
  const project = await f.store.readJson(file);
  let worker = project.researchers.find(row => row.workerId === workerId);
  if (!worker) {
    worker = { workerId, runs: [] };
    project.researchers.push(worker);
  }
  worker.runs.push(runId);
  worker.lastRun = runId;
  worker.start = { state: 'started', runId };
  await f.store.write(file, JSON.stringify(project), true);
}
