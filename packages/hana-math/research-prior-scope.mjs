import { contextId } from './context-service.mjs';
import { isResearcherId } from './project-workers.mjs';

const MAX_HISTORY = 4096;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const unconfirmed = () => Object.assign(new Error('PROJECT_HISTORY_UNCONFIRMED'), { code: 'PROJECT_HISTORY_UNCONFIRMED' });
function requireProof(value) { if (!value) throw unconfirmed(); }

// Corroborate the authorized Project reference set with its persisted start
// records and the independent worker locator. No global history enumeration.
export async function readPriorProjectScope(store, projectId, expected, guard) {
  return (await readPriorAdmissionScope(store, projectId, expected, guard)).refs;
}

export async function readPriorAdmissionScope(store, projectId, expected, guard) {
  requireProof(Array.isArray(expected) && expected.length <= MAX_HISTORY);
  const supplied = new Map();
  for (const ref of expected) {
    requireProof(record(ref) && Object.keys(ref).length === 2 && Object.hasOwn(ref, 'workerId') && Object.hasOwn(ref, 'runId'));
    requireProof(isResearcherId(ref.workerId)); contextId(ref.runId);
    requireProof(!supplied.has(ref.runId)); supplied.set(ref.runId, ref.workerId);
  }
  const location = `research/projects/${projectId}/project.json`;
  const project = await store.readJson(location); guard();
  requireProof(project?.projectId === projectId && project.schemaVersion === 2 && project.collaboration === 'objective'
    && project.projectKind !== 'subproject' && !project.parentProjectId && !project.depth
    && Array.isArray(project.researchers) && project.researchers.every(w => isResearcherId(w?.workerId))
    && new Set(project.researchers.map(w => w.workerId)).size === project.researchers.length);
  const refs = new Map();
  for (const worker of project.researchers) {
    const { workerId } = worker;
    requireProof(record(worker.start) && Array.isArray(worker.runs)
      && refs.size + worker.runs.length <= MAX_HISTORY);
    if (worker.runs.length === 0) {
      requireProof(worker.lastRun === null && worker.start.state === 'idle' && worker.start.runId == null);
    } else {
      // A lost launch receipt does not change which run owns this worker's history.
      requireProof(['started', 'settled', 'unknown'].includes(worker.start.state) && worker.start.runId === worker.lastRun
        && worker.runs.at(-1) === worker.lastRun);
    }
    for (const runId of worker.runs) {
      contextId(runId); requireProof(!refs.has(runId)); refs.set(runId, workerId);
    }
    let locator;
    try { locator = await store.readJson(`context/projects/${projectId}/workers/${workerId}/run-ref.json`); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    guard();
    requireProof(worker.lastRun === null ? locator === undefined : record(locator) && Object.keys(locator).length === 4
      && locator.schemaVersion === 1 && locator.projectId === projectId && locator.workerId === workerId && locator.runId === worker.lastRun);
  }
  requireProof(supplied.size === refs.size && [...refs].every(([runId, workerId]) => supplied.get(runId) === workerId));
  // The current creator and run references come from one project snapshot.
  return { refs, owner: [project.creator, project.creatorRejected] };
}
