import { setRefinementWorkerRuns } from './primitives.mjs';

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value);

export function withoutRefinerSession({ leadSession, refinerSessionId, refinerSessionPath, ...record }) {
  return record;
}

function withoutVerifierSession(evidence) {
  if (!isPlainObject(evidence)) return evidence;
  const { verifierSessionId, ...rest } = evidence;
  return rest;
}

export function publicArtifact(artifact) {
  if (!isPlainObject(artifact)) return artifact;
  const snapshot = artifact.validationSnapshot;
  if (!isPlainObject(snapshot) || !isPlainObject(snapshot.coverageEvidence)) return artifact;
  return { ...artifact, validationSnapshot: {
    ...snapshot, coverageEvidence: withoutVerifierSession(snapshot.coverageEvidence),
  } };
}

function publicReview(review) {
  if (!isPlainObject(review) || !isPlainObject(review.coverageVerification)) return review;
  return { ...review, coverageVerification: withoutVerifierSession(review.coverageVerification) };
}

function publicTask(task) {
  return task.candidateReview ? { ...task, candidateReview: publicReview(task.candidateReview) } : { ...task };
}

function mapWorkerEntry(entry, names) {
  if (!entry || !Object.hasOwn(entry, 'workerId')) return entry;
  const { workerId, ...rest } = entry;
  return { ...rest, researcher: names.get(workerId) ?? null };
}

export function mapTaskResearchers(task, { active, pending, names }) {
  // Only leases confer activity. Attachments supply launch evidence, never membership.
  const saved = task.activeWorkerRuns ?? (task.activeWorkerRun ? [task.activeWorkerRun] : []);
  const mapped = { ...task };
  setRefinementWorkerRuns(mapped, active.map(run => {
    const attached = saved.find(row => row.runId === run.runId && row.workerId === run.workerId);
    return mapWorkerEntry(attached ?? run, names);
  }));
  if (pending.length) mapped.pendingResearchers = pending.map(id => names.get(id) ?? null);
  else delete mapped.pendingResearchers;
  for (const key of ['lastWorkerHandoff', 'lastWorkerExit']) {
    if (mapped[key]) mapped[key] = mapWorkerEntry(mapped[key], names);
  }
  return mapped;
}

export function publicProofResult(result) {
  const view = { ...result };
  if (view.branch) view.branch = withoutRefinerSession(view.branch);
  if (view.branches) view.branches = view.branches.map(withoutRefinerSession);
  if (view.artifact) view.artifact = publicArtifact(view.artifact);
  if (view.artifacts) view.artifacts = view.artifacts.map(publicArtifact);
  if (view.candidateReview) view.candidateReview = publicReview(view.candidateReview);
  if (view.task) view.task = publicTask(view.task);
  if (view.tasks) view.tasks = view.tasks.map(publicTask);
  return view;
}
