import { createHash } from 'node:crypto';
import path from 'node:path';
import { readSnapshot, writeSnapshot } from './storage.mjs';

const queues = new Map();
const ids = { inspiration: 'inspirationId', aspiration: 'aspirationId' };
const causes = new Set(['revoked', 'missing', 'tampered', 'malformed', 'cycle', 'seed_invalidated', 'too_large',
  'upstream_revoked', 'upstream_invalidated', 'upstream_tampered', 'upstream_unavailable']);
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const sameProof = (a, b) => a?.projectId === b.projectId && a.factId === b.factId && a.artifactId === b.artifactId;

function fail(code) {
  throw Object.assign(new Error(`HORIZONS_${code}`), { code: `HORIZONS_${code}` });
}

function scope(actor) {
  if (actor?.role === 'user') return 'user';
  if (actor?.role !== 'director' || !actor.agentId || !Array.isArray(actor.projectIds)) fail('DENIED');
  return digest([actor.agentId, actor.revision, [...actor.projectIds].sort()]);
}

async function check(guard) {
  try { if (await guard?.() !== false) return; }
  catch (error) { if (error?.code === 'HORIZONS_ACCESS_DENIED') throw error; }
  fail('DENIED');
}

async function load(file) {
  let raw;
  try { raw = await readSnapshot(file); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    fail('IO');
  }
  try {
    const { schemaVersion, records, checksum } = JSON.parse(raw);
    if (schemaVersion === 1 && Array.isArray(records) && checksum === digest(records)) return records;
  } catch { /* Never overwrite a damaged index with an empty one. */ }
  fail('CORRUPT');
}

function update(file, guard, change) {
  const run = (queues.get(file) ?? Promise.resolve()).then(async () => {
    const records = await load(file);
    if (!change(records)) return check(guard);
    const data = JSON.stringify({ schemaVersion: 1, records, checksum: digest(records) });
    try { await writeSnapshot(file, data, () => check(guard)); }
    catch (error) {
      if (error.code?.startsWith('HORIZONS_')) throw error;
      fail('IO');
    }
  });
  const tail = run.then(release, release);
  function release() { if (queues.get(file) === tail) queues.delete(file); }
  queues.set(file, tail);
  return run;
}

// Proof order is immutable within a version. Keep only the last verified closure,
// never the statement, scope text, proof payload or an upstream project name.
function observeProof(proof, prior, role, dependency, parts) {
  const { projectId, artifactId, factId, validity } = proof;
  const pin = sameProof(prior, proof) ? prior : { projectId, artifactId, factId };
  const cause = causes.has(proof.cause) ? proof.cause : undefined;
  if (validity === 'valid') {
    pin.closureFactIds = [...new Set([factId, ...(dependency?.closureFactIds ?? [])]
      .filter(id => typeof id === 'string' && /^[a-f0-9]{16}$/.test(id)))];
    pin.support = proof.refutation ? 'refutation' : proof.scope ? parts.indexOf(proof.scope) : 'full';
    pin[role] = { validBefore: true };
    pin.result = 'valid';
    delete pin.pending;
  } else if (validity === 'source_unavailable' || cause?.startsWith('upstream_')) {
    // An upstream lookup can depend on grants not named in this entry. Neither
    // its failure nor a later successful lookup by another reader settles it.
    pin[role] = { validBefore: !!pin[role]?.validBefore, cause: cause ?? 'source_unavailable' };
  } else {
    pin.result = ['mismatch', 'not_covered'].includes(validity) ? validity : cause ?? 'invalid';
    if (pin[role]) delete pin[role].cause;
    delete pin.pending;
  }
  return pin;
}

function observeEntry(records, actor, grant, entry, dependencies) {
  const { kind, version, claims = [] } = entry;
  if (!Object.hasOwn(ids, kind)) return false;
  const id = entry[ids[kind]];
  const position = records.findIndex(r => r.id === id);
  const previous = records[position];
  if (previous?.version > version) return false;
  if (previous) records.splice(position, 1);
  if (!claims.some(c => c.proofs.length)) return !!previous;
  const prior = previous?.version === version ? previous : undefined;
  const directorScope = actor.role === 'director' ? grant : prior?.directorScope;
  const checks = claims.map((claim, index) => {
    const parts = claim.proofs.some(p => p.scope) ? [...new Set(claim.statement.slice(1, -1).split(') ∧ ('))] : [];
    const proofs = claim.proofs.map((proof, n) => {
      if (actor.role === 'director' && !actor.projectIds.includes(proof.projectId)) fail('DENIED');
      const old = prior?.checks[index]?.proofs[n];
      if (old && directorScope !== prior.directorScope) delete old.director;
      const dependency = dependencies.find(d => d.index === index && sameProof(d.proof, proof)
        && d.proof.contentHash === proof.contentHash);
      return observeProof(proof, old, actor.role, dependency, parts);
    });
    // A restricted lookup may have produced no scope at all. The decomposition
    // of this immutable statement still applies to the other reader's checks.
    return { partCount: parts.length || prior?.checks[index]?.partCount || 0, proofs };
  });
  records.unshift({ kind, id, version, directorScope, checks, checkedAt: Date.now() });
  return true;
}

function changes({ partCount, proofs }, role) {
  const changed = new Map(), parts = new Set();
  let refuted = false;
  for (const pin of proofs) {
    if (!pin.closureFactIds) continue; // Never a verified basis, even on the first failed read.
    const local = pin[role];
    if (pin.result === 'valid' && !pin.pending && !local?.cause) {
      if (pin.support === 'full') return [];
      if (pin.support === 'refutation') refuted = true;
      else parts.add(pin.support);
      continue;
    }
    // A broadcast is only a request to recheck, not a fresh 'revoked' result.
    const shared = pin.pending ? 'needs_review' : pin.result;
    const cause = local?.validBefore && local.cause ? local.cause : shared;
    if (cause === 'valid') continue;
    const { projectId, factId } = pin;
    changed.set(`${projectId}:${factId}`, { projectId, factId, cause });
  }
  if (refuted || (partCount && parts.size === partCount)) return [];
  return [...changed.values()];
}

async function visibleItems(archive, actor, grant, record) {
  const { kind, id, version, checks, directorScope } = record;
  const role = grant === 'user' || directorScope === grant ? actor.role : null;
  const pending = checks.flatMap((claim, claimIndex) => changes(claim, role).map(change => ({ claimIndex, ...change })));
  if (!pending.length) return [];
  let entry;
  try { entry = await archive.read(actor, { action: 'get', [ids[kind]]: id }); }
  catch (error) {
    if (error.code === 'HORIZONS_NOT_FOUND' || error.code === 'HORIZONS_DENIED') return [];
    throw error;
  }
  if (entry?.kind !== kind || entry[ids[kind]] !== id || entry.version !== version) return [];
  // detail() already filters candidates by *all* of their current sources.
  const candidateGoalIds = (entry.related ?? []).filter(r => r.kind === 'candidate').map(r => r.candidateGoalId);
  const items = [];
  for (const change of pending) {
    const { projectId, factId, claimIndex } = change;
    if (actor.role === 'director' && !actor.projectIds.includes(projectId)) continue;
    if (!entry.claims?.[claimIndex]?.proofs.some(p => p.projectId === projectId && p.factId === factId)) continue;
    const annotationIds = (entry.annotations ?? []).filter(a => a.version === version && a.claimIndexes?.includes(claimIndex))
      .map(a => a.annotationId);
    items.push({ kind, id, version, ...change, ...(candidateGoalIds.length && { candidateGoalIds }),
      ...(annotationIds.length && { annotationIds }) });
  }
  return items;
}

export function createHorizonAlerts({ dataDir, archive }) {
  if (typeof dataDir !== 'string' || !path.isAbsolute(dataDir) || typeof archive?.read !== 'function') fail('INVALID_INPUT');
  const file = path.join(dataDir, 'horizons', 'alerts.json');
  return {
    async observe(actor, entry, dependencies = [], guard) {
      const grant = scope(actor);
      return update(file, guard, records => observeEntry(records, actor, grant, entry, dependencies));
    },
    async revoked({ projectId, revokedFactIds = [], affectedArtifacts = [] }) {
      const facts = new Set(revokedFactIds), artifacts = new Set(affectedArtifacts.map(a => a.artifactId));
      return update(file, null, records => {
        let changed = false;
        for (const record of records) for (const claim of record.checks) for (const pin of claim.proofs) {
          if (pin.projectId !== projectId || pin.result !== 'valid' || pin.pending) continue;
          if ((pin.artifactId && artifacts.has(pin.artifactId)) || pin.closureFactIds.some(id => facts.has(id))) {
            pin.pending = true;
            changed = true;
          }
        }
        return changed;
      });
    },
    async list(actor, { offset = 0, limit = 30 } = {}, guard, notices = []) {
      const grant = scope(actor);
      if (!Number.isSafeInteger(offset) || offset < 0 || offset > 1000000
        || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) fail('INVALID_INPUT');
      await queues.get(file);
      const items = [...notices];
      for (const record of await load(file)) items.push(...await visibleItems(archive, actor, grant, record));
      await check(guard);
      return { items: items.slice(offset, offset + limit), total: items.length };
    },
  };
}
