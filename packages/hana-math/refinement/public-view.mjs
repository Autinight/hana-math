export function withoutRefinerSession({ leadSession, refinerSessionId, refinerSessionPath, ...record }) {
  return record;
}

function withoutVerifierSession({ verifierSessionId, ...evidence }) {
  return evidence;
}

export function publicArtifact(artifact) {
  const snapshot = artifact.validationSnapshot;
  if (!snapshot?.coverageEvidence) return artifact;
  return { ...artifact, validationSnapshot: {
    ...snapshot, coverageEvidence: withoutVerifierSession(snapshot.coverageEvidence),
  } };
}

function publicReview(review) {
  if (!review.coverageVerification) return review;
  return { ...review, coverageVerification: withoutVerifierSession(review.coverageVerification) };
}

function publicTask(task) {
  return task.candidateReview ? { ...task, candidateReview: publicReview(task.candidateReview) } : { ...task };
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
