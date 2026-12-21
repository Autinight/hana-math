import { createHash, randomUUID } from 'node:crypto';
import { readSnapshot, writeSnapshot } from './storage.mjs';
import path from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { isAuthor } from './actors.mjs';
import { horizonProject } from './sources.mjs';
import { hashRequestPayload, IDEMPOTENCY_KEY_RE } from '../idempotency-store.mjs';

const ids = {
  inspiration: 'inspirationId', aspiration: 'aspirationId',
  nomination: 'nominationId', candidate: 'candidateGoalId',
};
const assets = ['inspiration', 'aspiration'];
const decisions = ['Accepted', 'Merged', 'Deferred', 'Declined'];
const locks = new Map();

function fail(code, message, details) {
  throw Object.assign(new Error(message), { code: `HORIZONS_${code}`, ...(details && { details }) });
}

function requireInput(ok, field) {
  if (!ok) fail('INVALID_INPUT', `Invalid or missing ${field}.`);
}

const plain = v => v !== null && typeof v === 'object' && [Object.prototype, null].includes(Object.getPrototypeOf(v));
const token = v => typeof v === 'string' && /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/.test(v)
  && /[A-Za-z0-9]/.test(v) && !Object.hasOwn(Object.prototype, v);
const list = (v, test, max = Infinity) => Array.isArray(v) && v.length <= max && Array.from(v).every(test);
const text = max => v => typeof v === 'string' && v.length <= max && v.trim().length > 0;
const version = v => Number.isSafeInteger(v) && v > 0;
const recordId = (kind, v) => typeof v === 'string' && v.startsWith(`${kind}-`) && /^[a-f0-9]{32}$/.test(v.slice(kind.length + 1));

function parseActor(actor) {
  if (plain(actor) && Object.hasOwn(actor, 'role')) {
    if (actor.role === 'user') return { role: 'user' };
    const { role, agentId, projectId } = actor;
    if (token(agentId) && role === 'main' && token(projectId)) return { role, agentId, projectId };
    if (token(agentId) && isAuthor(actor)) return { role, agentId };
  }
  fail('DENIED', 'Invalid archive actor.');
}

function exact(value, keys) {
  return plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
}

function parseProof(proof) {
  const direct = exact(proof, ['projectId', 'factId']);
  requireInput(direct || exact(proof, ['projectId', 'artifactId', 'contentHash', 'factId']), 'proof');
  const { projectId, artifactId, contentHash, factId } = proof;
  requireInput(typeof projectId === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(projectId), 'projectId');
  requireInput(typeof factId === 'string' && /^[a-f0-9]{16}$/.test(factId), 'factId');
  if (direct) return { projectId, factId };
  requireInput(typeof artifactId === 'string' && /^pa-[a-f0-9]{12}$/.test(artifactId), 'artifactId');
  requireInput(typeof contentHash === 'string' && /^[a-f0-9]{64}$/.test(contentHash), 'contentHash');
  return { projectId, artifactId, contentHash, factId };
}

function parseClaims(claims, body) {
  const seen = new Set();
  return claims.map(claim => {
    requireInput(exact(claim, ['statement', 'proofs']), 'claim');
    const { statement, proofs } = claim;
    requireInput(text(65536)(statement) && body.includes(statement) && !seen.has(statement), 'statement');
    seen.add(statement);
    requireInput(Array.isArray(proofs) && proofs.length <= 4, 'proofs');
    return { statement, proofs: Array.from(proofs, parseProof) };
  });
}

const validators = {
  kind: v => typeof v === 'string' && Object.hasOwn(ids, v),
  type: v => ['reasoning', 'assessment', 'investigation'].includes(v),
  scope: text(2048), claimIndexes: v => list(v, n => Number.isSafeInteger(n) && n >= 0 && n < 8, 8),
  nominationStatus: v => v === 'Pending' || decisions.includes(v),
  relatedTo: v => Object.keys(ids).some(kind => recordId(kind, v)),
  correctsNominationId: v => recordId('nomination', v), originGoalId: token,
  factIds: v => list(v, id => typeof id === 'string' && /^[a-f0-9]{16}$/.test(id), 32),
  query: v => typeof v === 'string' && v.length <= 512,
  offset: v => Number.isSafeInteger(v) && v >= 0 && v <= 1000000,
  limit: v => version(v) && v <= 100,
  idempotencyKey: v => typeof v === 'string' && IDEMPOTENCY_KEY_RE.test(v) && !Object.hasOwn(Object.prototype, v),
  body: text(65536), reason: text(2048), source: text(4096), note: text(4096), shared: v => typeof v === 'boolean',
  originProjectId: token, reviewId: v => typeof v === 'string' && /^dr-[a-f0-9]{12}$/.test(v),
  expectedVersion: version, expectedInspirationVersion: version, decision: v => decisions.includes(v),
  claims: v => Array.isArray(v) && v.length <= 8,
  status: v => ['open', 'deferred', 'withdrawn'].includes(v),
  sourceInspirationIds: v => list(v, id => recordId('inspiration', id), 64),
  sourceAspirationIds: v => list(v, id => recordId('aspiration', id), 64),
};
for (const [kind, key] of Object.entries(ids)) validators[key] = v => recordId(kind, v);

const reads = {
  search: ['kind?', 'query?', 'offset?', 'limit?', 'nominationStatus?', 'relatedTo?', 'originProjectId?'],
  get: Object.values(ids).map(key => `${key}?`),
};
const writes = {
  create: ['kind', 'body', 'source?', 'shared?', 'originProjectId?', 'reviewId?', 'claims?'],
  revise: ['inspirationId?', 'aspirationId?', 'expectedVersion', 'body', 'reason', 'source?', 'shared?', 'claims?'],
  link: ['inspirationId', 'aspirationId', 'note?'],
  unlink: ['inspirationId', 'aspirationId', 'note?'],
  nominate: ['body', 'source?', 'originGoalId?', 'reviewId?', 'factIds?', 'correctsNominationId?'],
  annotate: ['inspirationId?', 'aspirationId?', 'candidateGoalId?', 'expectedVersion', 'type', 'body', 'source?', 'scope?', 'claimIndexes?'],
  review: ['nominationId', 'expectedVersion', 'decision', 'reason', 'inspirationId?', 'expectedInspirationVersion?', 'body?'],
  candidate: ['body', 'reason', 'sourceInspirationIds?', 'sourceAspirationIds?'],
  revise_candidate: ['candidateGoalId', 'expectedVersion', 'body', 'reason', 'status'],
};

function parseInput(actor, input, actions) {
  requireInput(plain(input), 'input');
  const { action } = input;
  requireInput(Object.hasOwn(input, 'action') && typeof action === 'string' && Object.hasOwn(actions, action), 'action');
  if (actions === writes) {
    if (action === 'nominate' ? actor.role !== 'main' : !isAuthor(actor)) fail('DENIED', 'Action not permitted.');
  } else if (actor.role === 'main' && action !== 'search') fail('DENIED', 'Only search is permitted.');
  const fields = actions === writes ? [...actions[action], 'idempotencyKey'] : actions[action];
  const data = { action };
  for (const field of fields) {
    const key = field.replace(/\?$/, '');
    if (field.endsWith('?') && !Object.hasOwn(input, key)) continue;
    const value = input[key];
    requireInput(Object.hasOwn(input, key) && validators[key](value), key);
    data[key] = Array.isArray(value) ? [...value] : value;
  }
  requireInput(Object.keys(input).every(k => Object.hasOwn(data, k)), 'field');
  if (data.claims) data.claims = parseClaims(data.claims, data.body);
  if (action === 'search' && actor.role === 'main' && (data.nominationStatus || data.relatedTo || data.originProjectId)) fail('DENIED', 'Only shared summaries are available.');
  if (action === 'annotate' && data.type === 'investigation') requireInput(data.scope && data.source, 'investigation scope and source');
  if (action === 'get' || action === 'revise' || action === 'annotate') requireInput(Object.values(ids).filter(k => data[k]).length === 1, 'record ID');
  if (action === 'create') {
    requireInput(assets.includes(data.kind), 'kind');
    requireInput(!data.reviewId || data.originProjectId, 'originProjectId');
  }
  if (action === 'review') {
    const merge = data.decision === 'Merged';
    requireInput(!!data.inspirationId === merge && !!data.expectedInspirationVersion === merge, 'merge target and version');
    requireInput(!data.body || merge || data.decision === 'Accepted', 'body');
  }
  return data;
}

const current = record => record.versions.at(-1);
const idOf = data => data.inspirationId ?? data.aspirationId ?? data.nominationId ?? data.candidateGoalId;
const sources = data => [...(data.sourceInspirationIds ?? []), ...(data.sourceAspirationIds ?? [])];

// Follow mathematical sources, not ordinary inspiration/aspiration links.
function projects(state, record) {
  if (record.kind === 'candidate') return [...new Set(sources(record).flatMap(id => state.records[id].projectIds))];
  if (record.kind === 'nomination' && current(record).inspirationId) return state.records[current(record).inspirationId].projectIds;
  return record.projectIds;
}

function visible(actor, record) {
  if (actor.role !== 'main') return true;
  return assets.includes(record.kind) && current(record).shared === true;
}

function lookup(state, id) {
  const record = state.records[id];
  if (!record) fail('NOT_FOUND', 'Record unavailable.');
  return record;
}

function summary(record) {
  const { kind } = record;
  const { body, version, updatedAt, shared, status } = current(record);
  const excerpt = body.trim().replace(/\s+/g, ' ').slice(0, 240).replace(/[\uD800-\uDBFF]$/, '');
  return { kind, [ids[kind]]: record[ids[kind]], body: excerpt, version, updatedAt, shared, ...(status && { status }) };
}

function search(state, actor, { kind, query = '', offset = 0, limit = 30, relatedTo, nominationStatus, originProjectId }) {
  let related;
  if (relatedTo) {
    const root = detail(state, relatedTo);
    related = new Set([...root.related.map(idOf), ...sources(root), root.nominationId, root.inspirationId, root.correctsNominationId,
      ...(root.corrections ?? []).map(idOf)].filter(id => id && id !== relatedTo));
  }
  const needle = query.trim().toLowerCase();
  const items = [];
  for (const record of Object.values(state.records)) {
    if ((kind && record.kind !== kind) || !visible(actor, record)) continue;
    if (related && !related.has(idOf(record))) continue;
    if (nominationStatus && (record.kind !== 'nomination' || current(record).status !== nominationStatus)) continue;
    if (originProjectId && !projects(state, record).includes(originProjectId)) continue;
    const row = summary(record);
    const latest = current(record);
    const fields = actor.role === 'main' ? [row.body] : [latest.body, latest.source, record.motivation,
      ...(record.annotations ?? []).flatMap(a => [a.body, a.source, a.scope]), ...projects(state, record),
      ...(latest.claims ?? []).flatMap(c => c.proofs.flatMap(p => [p.factId, p.artifactId])), ...(record.factIds ?? [])];
    if (!needle || fields.some(s => s?.toLowerCase().includes(needle))) items.push(row);
  }
  items.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || idOf(a).localeCompare(idOf(b)));
  return { items: items.slice(offset, offset + limit), total: items.length };
}

function detail(state, id) {
  const record = lookup(state, id);
  const { versions, ...metadata } = record;
  const related = [];
  for (const link of state.links) {
    if (link.inspirationId !== id && link.aspirationId !== id) continue;
    const other = state.records[link.inspirationId === id ? link.aspirationId : link.inspirationId];
    related.push({ ...summary(other), ...(link.note && { note: link.note }) });
  }
  if (assets.includes(record.kind)) {
    for (const candidate of Object.values(state.records)) {
      if (candidate.kind === 'candidate' && sources(candidate).includes(id)) {
        related.push(summary(candidate));
      }
    }
  }
  if (record.kind === 'nomination') {
    const corrections = Object.values(state.records).filter(r => r.correctsNominationId === id);
    if (corrections.length) metadata.corrections = corrections.map(summary);
  }
  return { ...metadata, ...current(record), projectIds: projects(state, record), history: versions.slice(0, -1), related };
}

function expectVersion(record, expectedVersion) {
  const latest = current(record);
  if (latest.version === expectedVersion) return;
  const base = record.versions[expectedVersion - 1];
  const changedFields = ['body', 'source', 'shared', 'status', 'nominationId', 'claims']
    .filter(key => !isDeepStrictEqual(base?.[key], latest[key]));
  fail('VERSION_CONFLICT', 'Record version changed. Reload before editing.', {
    kind: record.kind, expectedVersion, currentVersion: latest.version, changedFields,
  });
}

function addRecord(state, kind, metadata = {}) {
  const id = `${kind}-${randomUUID().replaceAll('-', '')}`;
  const record = { kind, [ids[kind]]: id, versions: [], projectIds: [], ...metadata };
  state.records[id] = record;
  return record;
}

function append(record, actor, { body, reason, shared = false, source, ...fields }) {
  // Keep the sources of prior versions searchable when claims change.
  for (const claim of fields.claims ?? []) {
    for (const { projectId } of claim.proofs) {
      if (!record.projectIds.includes(projectId)) record.projectIds.push(projectId);
    }
  }
  const version = record.versions.length + 1;
  record.versions.push({
    version, body, reason, shared, actor: { role: actor.role, agentId: actor.agentId },
    updatedAt: new Date().toISOString(), ...(source && { source }), ...fields,
  });
  const key = ids[record.kind];
  return { [key]: record[key], version };
}

function review(state, actor, input) {
  const { nominationId, decision, reason } = input;
  const nomination = lookup(state, nominationId);
  expectVersion(nomination, input.expectedVersion);
  const original = current(nomination);
  if (['Accepted', 'Merged'].includes(original.status)) fail('ALREADY_REVIEWED', 'Nomination already incorporated.');
  const result = { status: decision };
  if (decision === 'Accepted' || decision === 'Merged') {
    const { originProjectId } = nomination;
    const target = decision === 'Merged' ? lookup(state, input.inspirationId)
      : addRecord(state, 'inspiration', { originProjectId, ...(nomination.reviewId && { reviewId: nomination.reviewId }) });
    if (decision === 'Merged') expectVersion(target, input.expectedInspirationVersion);
    const before = current(target);
    const body = input.body ?? (before ? `${before.body}\n\n${original.body}` : original.body);
    requireInput(validators.body(body), 'merged body');
    if (!target.projectIds.includes(originProjectId)) target.projectIds.push(originProjectId);
    const receipt = append(target, actor, { body, source: original.source ?? before?.source, nominationId, reason });
    result.inspirationId = receipt.inspirationId;
    result.inspirationVersion = receipt.version;
  }
  return { ...append(nomination, actor, { body: original.body, source: original.source, reason, ...result }), ...result };
}

function apply(state, actor, input) {
  const { body, source, shared, reason, originProjectId, reviewId, inspirationId, aspirationId, note, claims } = input;
  switch (input.action) {
    case 'create': {
      const record = addRecord(state, input.kind, {
        ...(originProjectId && { originProjectId, projectIds: [originProjectId] }), ...(reviewId && { reviewId }),
      });
      return append(record, actor, { body, source, shared, reason: 'create', ...(claims && { claims }) });
    }
    case 'revise': {
      const record = lookup(state, idOf(input));
      expectVersion(record, input.expectedVersion);
      const prior = current(record);
      return append(record, actor, { body, source: source ?? prior.source, shared, reason, ...(claims && { claims }),
        ...(prior.nominationId && { nominationId: prior.nominationId }) });
    }
    case 'link':
    case 'unlink': {
      const inspiration = lookup(state, inspirationId);
      lookup(state, aspirationId);
      state.links = state.links.filter(link => link.inspirationId !== inspirationId || link.aspirationId !== aspirationId);
      if (input.action === 'link') state.links.push({ inspirationId, aspirationId, ...(note && { note }) });
      return { inspirationId, aspirationId, version: current(inspiration).version };
    }
    case 'nominate': {
      const { correctsNominationId, factIds, originGoalId } = input;
      if (correctsNominationId && state.records[correctsNominationId]?.originProjectId !== actor.projectId) {
        fail('NOT_FOUND', 'Original nomination unavailable.');
      }
      const record = addRecord(state, 'nomination', { originProjectId: actor.projectId, projectIds: [actor.projectId],
        ...(reviewId && { reviewId }), ...(originGoalId && { originGoalId }), ...(factIds?.length && { factIds: [...new Set(factIds)] }),
        ...(correctsNominationId && { correctsNominationId }) });
      return append(record, actor, { body, source, reason: 'nominate', status: 'Pending' });
    }
    case 'annotate': {
      const record = lookup(state, idOf(input));
      expectVersion(record, input.expectedVersion);
      const { version, claims = [] } = current(record);
      const { type, scope, claimIndexes = [] } = input;
      requireInput(claimIndexes.every(index => index < claims.length), 'claimIndexes');
      const annotationId = 'annotation-' + randomUUID().replaceAll('-', '');
      (record.annotations ??= []).push({ annotationId, version, type, body, ...(source && { source }), ...(scope && { scope }),
        ...(claimIndexes.length && { claimIndexes: [...new Set(claimIndexes)] }), updatedAt: new Date().toISOString(),
        actor: { role: actor.role, agentId: actor.agentId } });
      return { [ids[record.kind]]: idOf(record), version, annotationId };
    }
    case 'review': return review(state, actor, input);
    case 'candidate': {
      for (const id of sources(input)) lookup(state, id);
      const record = addRecord(state, 'candidate', {
        motivation: reason,
        sourceInspirationIds: [...new Set(input.sourceInspirationIds)], sourceAspirationIds: [...new Set(input.sourceAspirationIds)],
      });
      return append(record, actor, { body, reason, status: 'open' });
    }
    case 'revise_candidate': {
      const record = lookup(state, input.candidateGoalId);
      expectVersion(record, input.expectedVersion);
      return append(record, actor, { body, reason, status: input.status });
    }
  }
}

function checksum(state) {
  return createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

async function load(file) {
  let raw;
  try { raw = await readSnapshot(file); }
  catch (error) {
    if (error.code === 'ENOENT') return { records: {}, links: [], receipts: {} };
    fail('IO', 'Archive could not be read.');
  }
  try {
    const snapshot = JSON.parse(raw);
    const { state } = snapshot;
    if (snapshot.schemaVersion === 1 && plain(state.records) && Array.isArray(state.links) && plain(state.receipts)
        && snapshot.checksum === checksum(state)) return state;
  } catch { /* Invalid JSON or snapshot structure. Never treat it as an empty archive. */ }
  fail('CORRUPT', 'Invalid or unsupported archive. No changes saved.');
}

async function checkGuard(guard) {
  try { if (await guard() !== false) return; }
  catch (error) { if (typeof error?.code === 'string' && error.code.startsWith('HORIZONS_')) throw error; }
  fail('DENIED', 'Archive authorization changed.');
}

async function commit(file, state, guard) {
  try {
    const data = JSON.stringify({ schemaVersion: 1, checksum: checksum(state), state });
    await writeSnapshot(file, data, () => checkGuard(guard));
  } catch (error) {
    if (error.code?.startsWith('HORIZONS_')) throw error;
    fail('IO', 'Archive could not be saved.');
  }
}

// Project membership is a read projection, not a migration. Only direct mathematical
// dependencies propagate it; a link to a retired asset cannot hide an independent one.
async function currentArchive(dataDir, state) {
  const retired = new Set();
  for (const id of new Set(Object.values(state.records).flatMap(record => record.projectIds))) {
    if (!await horizonProject(dataDir, id)) retired.add(id);
  }
  if (!retired.size) return state;
  const records = Object.fromEntries(Object.entries(state.records).filter(([, record]) =>
    !projects(state, record).some(id => retired.has(id))));
  const included = item => Object.values(ids).every(key => !item[key] || Object.hasOwn(records, item[key]));
  return { records, links: state.links.filter(included),
    receipts: Object.fromEntries(Object.entries(state.receipts).filter(([, item]) => included(item.receipt))) };
}

async function transact(file, dataDir, actor, input, guard, verifySource) {
  const state = await load(file);
  const active = await currentArchive(dataDir, state);
  for (const id of [...Object.values(ids).map(key => input[key]), input.correctsNominationId, ...sources(input)]) {
    if (id) lookup(active, id);
  }
  const key = hashRequestPayload([actor.role, actor.agentId, actor.projectId ?? null, input.idempotencyKey]);
  // Main's Goal is captured on first write, not supplied by the caller.
  const { originGoalId, ...request } = input;
  const hash = hashRequestPayload(request);
  const prior = state.receipts[key];
  if (prior) {
    if (!active.receipts[key]) fail('NOT_FOUND', 'Record unavailable.');
    if (prior.hash !== hash) fail('IDEMPOTENCY_CONFLICT', 'Key already used for another request.');
    await checkGuard(guard);
    return prior.receipt;
  }
  if (verifySource) await checkGuard(verifySource);
  const receipt = apply(state, actor, input);
  state.receipts[key] = { hash, receipt };
  await commit(file, state, guard);
  return receipt;
}

export function createHorizonArchive({ dataDir } = {}) {
  requireInput(typeof dataDir === 'string' && path.isAbsolute(dataDir), 'dataDir');
  const file = path.join(dataDir, 'horizons', 'archive.json');
  const readCurrent = async () => currentArchive(dataDir, await load(file));
  async function requireProject(projectId) {
    if (!await horizonProject(dataDir, projectId)) fail('NOT_FOUND', 'Project unavailable.');
  }
  async function locked(action) {
    const run = (locks.get(file) ?? Promise.resolve()).then(action);
    const tail = run.then(() => {}, () => {});
    locks.set(file, tail);
    try { return await run; }
    finally { if (locks.get(file) === tail) locks.delete(file); }
  }
  return {
    requireProject,
    async read(rawActor, rawInput) {
      const actor = parseActor(rawActor);
      const input = parseInput(actor, rawInput, reads);
      const state = await readCurrent();
      return input.action === 'search' ? search(state, actor, input) : detail(state, idOf(input));
    },
    async openSnapshot(rawActor) {
      const actor = parseActor(rawActor);
      const state = await readCurrent();
      return {
        get(rawInput) {
          const input = parseInput(actor, rawInput, reads);
          return detail(state, idOf(input));
        },
      };
    },
    async pendingCorrections(rawActor) {
      const actor = parseActor(rawActor);
      if (actor.role === 'main') fail('DENIED', 'Only shared summaries are available.');
      const state = await readCurrent();
      return Object.values(state.records).filter(r => r.kind === 'nomination' && r.correctsNominationId
        && current(r).status === 'Pending')
        .map(r => ({ kind: r.kind, id: r.nominationId, version: current(r).version, cause: 'nomination_corrected' }));
    },
    async write(rawActor, rawInput, guard = () => {}, verifySource) {
      const actor = parseActor(rawActor);
      const input = parseInput(actor, rawInput, writes);
      requireInput(typeof guard === 'function', 'guard');
      requireInput(verifySource === undefined || typeof verifySource === 'function', 'verifySource');
      const refs = [actor.projectId, input.originProjectId, ...(input.claims ?? []).flatMap(c => c.proofs.map(p => p.projectId))];
      for (const id of new Set(refs)) if (id) await requireProject(id);
      return locked(() => transact(file, dataDir, actor, input, guard, verifySource));
    },
    async backup() {
      const { makeBackup } = await import('./transfer.mjs');
      return makeBackup(await readCurrent());
    },
    async restore(payload, guard, recheck) {
      const { parseBackup } = await import('./transfer.mjs');
      const state = await currentArchive(dataDir, parseBackup(payload));
      const records = Object.values(state.records);
      let needsReview = 0;
      for (const record of records) {
        const latest = current(record);
        if (!latest.claims?.length) continue;
        await checkGuard(guard);
        const checked = await recheck(latest);
        needsReview += checked.claims.filter(c => c.status !== 'verified').length;
      }
      return locked(async () => {
        const existing = await load(file);
        if (Object.keys(existing.records).length || existing.links.length || Object.keys(existing.receipts).length) {
          fail('ARCHIVE_NOT_EMPTY', 'Recovery requires an empty archive.');
        }
        await commit(file, state, guard);
        return { restored: records.length, needsReview };
      });
    },
  };
}
