import { createProofArtifactService } from '../proof-artifact-service.mjs';
import { createProofRefinementService } from '../proof-refinement-service.mjs';
import { BASE } from './primitives.mjs';
import { originalProblem } from './succession.mjs';

export function createProjectProofs({
  sdk, store, createCore, resolveProofProjectState, dataDir, verifyGoalCoverage, syncRefinementScope,
}) {
  // Shared per-project serializer coordinating fact_revoke against atomic Proof Artifact publish/restore
  // Keep the lock across publication, outside the slow Core preparation.
  const factMutationLocks = new Map();
  function withFactMutationLock(projectId, fn) {
    const prev = factMutationLocks.get(projectId) || Promise.resolve();
    const run = prev.catch(() => {}).then(fn);
    const tail = run.then(() => {}, () => {});
    factMutationLocks.set(projectId, tail);
    tail.finally(() => {
      if (factMutationLocks.get(projectId) === tail) factMutationLocks.delete(projectId);
    });
    return run;
  }
  const proofArtifacts = createProofArtifactService({
    sdk,
    store,
    createCore,
    withFactMutationLock,
    resolveProjectState: async projectId => {
      const info = await resolveProofProjectState(projectId);
      if (info.state === 'completed') {
        try { info.problemText = originalProblem(await store.readJson(`${BASE}/${projectId}/input.json`)); }
        catch (error) {
          if (error.code !== 'ENOENT') throw error;
          info.problemText = null; // Historical artifacts are readable, but cannot certify a missing goal.
        }
      }
      return info;
    },
  });
  const INTERNAL_REVOKE_AUTHORITY = Object.freeze({});
  let horizonRevocationNotifier = null;
  function setHorizonRevocationNotifier(fn) {
    horizonRevocationNotifier = typeof fn === 'function' ? fn : null;
  }
  let paperRevocationNotifier = null;
  function setPaperRevocationNotifier(fn) {
    paperRevocationNotifier = typeof fn === 'function' ? fn : null;
  }
  async function broadcastFactRevocation({ projectId, revokedFactIds = [], invalidProofs = [], reason = '', actor = 'main', skipBranchMark = false } = {}, internalGrant = null) {
    const revList = Array.isArray(revokedFactIds) ? [...new Set(revokedFactIds.filter(Boolean))] : [];
    if (!projectId || !revList.length && !invalidProofs.length) {
      return { projectId: projectId || null, revokedFactIds: [], affectedArtifacts: [], affectedBranches: [], affectedPapers: [] };
    }
    // Correction is already committed. Continue independent notifications and
    // return only the names of incomplete updates, never their private errors.
    const impactUnconfirmed = [];
    let affectedArtifacts;
    try {
      const refreshed = await proofArtifacts.list({ projectId, refreshValidity: true });
      affectedArtifacts = (refreshed.artifacts || [])
        .filter(({ currentValidity: v }) => v?.status === 'invalid' && (v.revokedFactIds?.some(id => revList.includes(id))
          || invalidProofs.some(({ factId, proofId }) => v.revokedProofs?.[factId] === proofId)))
        .map((a) => ({
          artifactId: a.artifactId,
          artifactFamilyId: a.artifactFamilyId,
          artifactKind: a.artifactKind,
          isCanonical: a.isCanonical,
          revokedFactIds: a.currentValidity.revokedFactIds,
          revokedProofs: a.currentValidity.revokedProofs,
        }));
    } catch { impactUnconfirmed.push('artifacts'); }

    let affectedBranches = [];
    if (!skipBranchMark) {
      try {
        const br = await proofRefinement.markRevokedFactsImpact(
          { projectId, revokedFactIds: revList, affectedArtifacts, reason, actor },
          internalGrant === INTERNAL_REVOKE_AUTHORITY ? INTERNAL_REVOKE_AUTHORITY : null,
        );
        affectedBranches = br.affectedBranches || [];
      } catch { impactUnconfirmed.push('refinement'); }
    }

    let affectedPapers = [];
    if (typeof paperRevocationNotifier === 'function') {
      try {
        const pr = await paperRevocationNotifier({ projectId, revokedFactIds: revList, invalidProofs, reason });
        affectedPapers = pr?.affectedPapers || [];
      } catch { impactUnconfirmed.push('papers'); }
    }

    if (horizonRevocationNotifier) {
      try { await horizonRevocationNotifier({ projectId, revokedFactIds: revList, affectedArtifacts }); }
      catch { impactUnconfirmed.push('horizons'); }
    }
    return { projectId, revokedFactIds: revList, affectedArtifacts, affectedBranches, affectedPapers,
      ...(impactUnconfirmed.length && { impactUnconfirmed }) };
  }

  const proofRefinement = createProofRefinementService({
    sdk,
    dataDir,
    createCore,
    proofArtifacts,
    verifyGoalCoverage: input => verifyGoalCoverage(input),
    withFactMutationLock,
    resolveProjectState: resolveProofProjectState,
    internalRevokeAuthority: INTERNAL_REVOKE_AUTHORITY,
    onBranchScopeUpdated: ({ projectId, branchId, allowedFactIds }) => {
      syncRefinementScope(projectId, branchId, allowedFactIds);
    },
    onFactsRevoked: async ({ projectId, revokedFactIds, invalidProofs = [], reason, actor }) => broadcastFactRevocation({
      projectId,
      revokedFactIds,
      invalidProofs,
      reason,
      actor,
      skipBranchMark: true,
    }),
  });
  return {
    proofArtifacts, proofRefinement, withFactMutationLock, setHorizonRevocationNotifier,
    setPaperRevocationNotifier, broadcastFactRevocation,
    broadcastMainCorrection: args => broadcastFactRevocation(args, INTERNAL_REVOKE_AUTHORITY),
  };
}
