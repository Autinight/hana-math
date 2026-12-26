import * as fs from 'node:fs/promises';
import path from 'node:path';
import { assertProofPin } from '../proof-artifact-pins.mjs';
import { contextId } from '../context-service.mjs';
import {
  evaluateUpstreamSeedProvenance,
  evaluateSeedSources,
} from '../seed-provenance.mjs';
import { FACT_ID_RE, isPlainObject, fail, check } from './records.mjs';

const MAX_CLOSURE_FACTS = 512;

function hasExactFields(value, keys) {
  return isPlainObject(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function validateFactEvidence(dto, projectId, factId) {
  const validIds = ids => Array.isArray(ids) && ids.length <= MAX_CLOSURE_FACTS && new Set(ids).size === ids.length
    && [...ids].every(id => typeof id === 'string' && FACT_ID_RE.test(id));
  const manifest = dto?.proofManifest;
  const ids = manifest?.closureFactIds, digests = manifest?.factDigests;
  check(hasExactFields(dto, ['projectId', 'factId', 'statement', 'predecessors', 'sha256', 'pruned', 'proofManifest'])
    && dto.projectId === projectId && dto.factId === factId && typeof dto.pruned === 'boolean'
    && typeof dto.statement === 'string' && dto.statement.trim() && !dto.statement.includes('\0')
    && hasExactFields(manifest, ['closureFactIds', 'factDigests'])
    && validIds(ids) && ids.includes(factId) && hasExactFields(digests, ids)
    && ids.every(id => typeof digests[id] === 'string' && /^[a-f0-9]{64}$/.test(digests[id]))
    && dto.sha256 === digests[factId] && validIds(dto.predecessors)
    && (ids.length === 1 || dto.predecessors.length > 0)
    && dto.predecessors.every(id => id !== factId && Object.hasOwn(digests, id)),
  'PROOF_ARTIFACT_CORE_INVALID', 'Unexpected response from proof_fact_evidence');
}

export function createProofValidity({
  rootDir, ctxStore, injectedCore, invokeCore, assertOpen, evidenceProjectInfo,
}) {
  // Check the same local facts under the mutation lock immediately before advancing pointers.
  async function assertClosureLiveOnDisk(projectId, { closureFactIds, factDigests, proofIds = {} }, {
    revokedCode = 'PROOF_FACT_REVOKED', restoring = false,
  } = {}) {
    const root = `context/projects/${projectId}/shared/fact_graph`;
    const read = async relative => {
      try { return await ctxStore.read(`${root}/${relative}`); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    };
    const { localInvalidatedSeedFactIds, upstream } = await evaluateSeedSources(rootDir, projectId, closureFactIds);
    const prunedFactIds = [];
    for (const fid of closureFactIds) {
      check(typeof fid === 'string' && FACT_ID_RE.test(fid), 'PROOF_FACT_TAMPERED', 'Invalid closure fact ID');
      if (localInvalidatedSeedFactIds.includes(fid)) {
        throw fail(revokedCode, `Seed fact ${fid} was invalidated`, { invalidatedSeedFactId: fid });
      }
      if (await read(`_revoked/${fid}.md`)) {
        throw fail(revokedCode, `Fact ${fid} was revoked`, { revokedFactId: fid });
      }
      let rawBytes = await read(`facts/${fid}.md`);
      if (!rawBytes) {
        rawBytes = await read(`_pruned/${fid}.md`);
        if (!rawBytes) throw fail(revokedCode, `Fact ${fid} is no longer available`, { missingFactId: fid });
        if (!restoring) {
          const details = { prunedFactIds: [fid], recoveryAction: 'fact_prune.restore' };
          throw Object.assign(fail('PROOF_FACT_PRUNED', `Restore ${fid} before extracting a new proof`,
            { ...details, missingFactId: fid }), details);
        }
        prunedFactIds.push(fid);
      }
      await assertProofPin(ctxStore, projectId, fid, rawBytes, {
        proofId: proofIds[fid], sha256: factDigests[fid], historical: restoring, revokedCode,
      });
    }
    if (upstream.status === 'invalid') {
      const firstId = upstream.upstreamRevokedFactIds[0]
        || upstream.upstreamInvalidatedFactIds[0]
        || upstream.upstreamTamperedFactIds[0]
        || null;
      throw fail(revokedCode, `Upstream seeded dependency ${firstId || ''} is invalid/revoked; atomic artifact commit blocked.`, {
        upstreamRevokedFactIds: upstream.upstreamRevokedFactIds,
        upstreamInvalidatedFactIds: upstream.upstreamInvalidatedFactIds,
        upstreamTamperedFactIds: upstream.upstreamTamperedFactIds,
      });
    }
    if (restoring) check(upstream.sourceAvailable, 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID', 'Upstream source unavailable');
    return { prunedFactIds, upstream };
  }

  async function sourceFactGraphPresent(projectId) {
    if (injectedCore) return true;
    try {
      const st = await fs.lstat(path.join(rootDir, 'context', 'projects', projectId, 'shared', 'fact_graph'));
      return !st.isSymbolicLink() && st.isDirectory();
    } catch {
      return false;
    }
  }

  /** Dynamically check current mathematical validity against live fact_graph without mutating immutable snapshots. */
  async function evaluateCurrentValidity(projectId, artifact, policy) {
    const checkedAt = new Date().toISOString();
    const present = await sourceFactGraphPresent(projectId);
    if (!present) {
      return {
        status: 'source_unavailable',
        checkedAt,
        sourceAvailable: false,
        revokedFactIds: [],
        missingFactIds: [],
        tamperedFactIds: [],
        revocationReasons: {},
        reason: 'Source project fact_graph is no longer present on disk; preserved immutable evidence snapshot remains readable.',
      };
    }
    try {
      const res = await invokeCore(projectId, 'proof_artifact_check_validity', {
        closureFactIds: artifact.proofManifest.closureFactIds,
        factDigests: artifact.proofManifest.factDigests,
      });
      const localStatus = res.status === 'valid' ? 'valid' : 'invalid';
      const invalidatedSeedFactIds = Array.isArray(res.invalidatedSeedFactIds) ? res.invalidatedSeedFactIds : [];
      const invalidationReasons = isPlainObject(res.invalidationReasons) ? res.invalidationReasons : {};
      const upstream = await evaluateUpstreamSeedProvenance(rootDir, projectId, artifact.proofManifest.closureFactIds, policy);

      const { sourceAvailable } = upstream;
      let finalStatus = localStatus;
      const reasonParts = [];
      if (typeof res.reason === 'string' && res.reason) {
        reasonParts.push(res.reason);
      }
      if (upstream.status === 'invalid') {
        finalStatus = 'invalid';
        if (upstream.upstreamRevokedFactIds.length > 0) {
          reasonParts.push(`upstream revoked seed dependency (${upstream.upstreamRevokedFactIds.length}): ${upstream.upstreamRevokedFactIds.join(', ')}`);
        }
        if (upstream.upstreamInvalidatedFactIds.length > 0) {
          reasonParts.push(`upstream invalidated seed dependency (${upstream.upstreamInvalidatedFactIds.length}): ${upstream.upstreamInvalidatedFactIds.join(', ')}`);
        }
        if (upstream.upstreamTamperedFactIds.length > 0) {
          reasonParts.push(`upstream seed digest mismatch (${upstream.upstreamTamperedFactIds.length}): ${upstream.upstreamTamperedFactIds.join(', ')}`);
        }
      }
      if (!sourceAvailable) {
        if (finalStatus === 'valid') {
          finalStatus = 'source_unavailable';
        }
        reasonParts.push(`upstream source fact_graph is unavailable for seeded dependency (${upstream.upstreamUnavailableFactIds.length}): ${upstream.upstreamUnavailableFactIds.join(', ')}`);
      }

      return {
        status: finalStatus,
        checkedAt: res.checkedAt || checkedAt,
        sourceAvailable,
        revokedFactIds: Array.isArray(res.revokedFactIds) ? res.revokedFactIds : [],
        revokedProofIds: Array.isArray(res.revokedProofIds) ? res.revokedProofIds : [],
        revokedProofs: isPlainObject(res.revokedProofs) ? res.revokedProofs : {},
        invalidatedSeedFactIds,
        missingFactIds: Array.isArray(res.missingFactIds) ? res.missingFactIds : [],
        tamperedFactIds: Array.isArray(res.tamperedFactIds) ? res.tamperedFactIds : [],
        revocationReasons: isPlainObject(res.revocationReasons) ? res.revocationReasons : {},
        invalidationReasons,
        upstreamRevokedFactIds: upstream.upstreamRevokedFactIds,
        upstreamRevocationReasons: upstream.upstreamRevocationReasons,
        upstreamInvalidatedFactIds: upstream.upstreamInvalidatedFactIds,
        upstreamInvalidationReasons: upstream.upstreamInvalidationReasons,
        upstreamTamperedFactIds: upstream.upstreamTamperedFactIds,
        upstreamUnavailableFactIds: upstream.upstreamUnavailableFactIds,
        reason: finalStatus === 'valid' ? null : reasonParts.join('; '),
      };
    } catch (err) {
      return {
        status: 'source_unavailable',
        checkedAt,
        sourceAvailable: false,
        revokedFactIds: [],
        missingFactIds: [],
        tamperedFactIds: [],
        revocationReasons: {},
        reason: `Unable to evaluate live fact_graph validity (${err?.code || 'CORE_UNAVAILABLE'}).`,
      };
    }
  }

  // Internal evidence read only: policy is supplied by the caller, never via Core arguments.
  async function factEvidence(input, policy) {
    assertOpen();
    check(hasExactFields(input, ['projectId', 'factId']) && typeof input.factId === 'string' && FACT_ID_RE.test(input.factId),
      'PROOF_ARTIFACT_INVALID_INPUT', 'Expected projectId and a full factId');
    const projectId = contextId(input.projectId);
    const { factId } = input;
    await evidenceProjectInfo(projectId);
    let dto;
    try {
      dto = await invokeCore(projectId, 'proof_fact_evidence', { factId });
    } catch (err) {
      // The mapped code is useful to callers; the underlying exception may contain a disk path.
      throw fail(err.code, 'Unable to read fact evidence');
    }
    validateFactEvidence(dto, projectId, factId);
    return { ...dto, currentValidity: await evaluateCurrentValidity(projectId, dto, policy) };
  }
  return { assertClosureLiveOnDisk, evaluateCurrentValidity, factEvidence };
}
