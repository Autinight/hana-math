import { createHash } from 'node:crypto';
import { types } from 'node:util';
import { isAuthor } from './actors.mjs';

const format = 'hana-math-horizons';
const ids = { inspiration: 'inspirationId', aspiration: 'aspirationId', nomination: 'nominationId', candidate: 'candidateGoalId' };
const assets = ['inspiration', 'aspiration'];
const annotationTypes = { reasoning: '推演', assessment: '独立评价', investigation: '调查记录' };
const matches = (v, pattern) => typeof v === 'string' && pattern.test(v);
const token = v => matches(v, /^[A-Za-z0-9_-][A-Za-z0-9_.-]{0,127}$/) && /[A-Za-z0-9]/.test(v) && !Object.hasOwn(Object.prototype, v);
const digest = v => matches(v, /^[a-f0-9]{64}$/);
const factId = v => matches(v, /^[a-f0-9]{16}$/);
const recordId = (kind, v) => typeof v === 'string' && v.startsWith(`${kind}-`) && /^[a-f0-9]{32}$/.test(v.slice(kind.length + 1));
const text = (v, max) => typeof v === 'string' && v.length <= max && v.trim().length > 0;
const version = v => Number.isSafeInteger(v) && v > 0;

function check(ok) {
  if (!ok) throw Object.assign(new Error('Invalid or unsupported Horizons backup.'), { code: 'HORIZONS_INVALID_BACKUP' });
}

// Validate the input itself, not a JSON round trip that could silently drop
// accessors, extra properties, sparse entries or an unexpected prototype.
function dataProperty(value, key) {
  const d = Object.getOwnPropertyDescriptor(value, key);
  return d?.enumerable && Object.hasOwn(d, 'value') && d.value !== undefined;
}

function keys(value) {
  check(value && typeof value === 'object' && !types.isProxy(value) && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
  const names = Reflect.ownKeys(value);
  check(names.every(k => typeof k === 'string' && dataProperty(value, k)));
  return names;
}

function fields(value, required, optional = []) {
  check(keys(value).every(k => required.includes(k) || optional.includes(k)) && required.every(k => Object.hasOwn(value, k)));
}

function list(value, max = Infinity) {
  check(!types.isProxy(value) && Array.isArray(value) && Object.getPrototypeOf(value) === Array.prototype && value.length <= max);
  check(Reflect.ownKeys(value).length === value.length + 1);
  for (let i = 0; i < value.length; i++) check(dataProperty(value, i));
  return value;
}

function unique(value, test, max) {
  check(list(value, max).every(test) && new Set(value).size === value.length);
}

function attribution(row, nomination = false) {
  fields(row.actor, ['role', 'agentId']);
  check(token(row.actor.agentId) && (nomination ? row.actor.role === 'main' : isAuthor(row.actor)));
  check(typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt)) && new Date(row.updatedAt).toISOString() === row.updatedAt);
  check(text(row.body, 65536) && (row.source === undefined || text(row.source, 4096)));
}

function validPin(ref) {
  return matches(ref.projectId, /^project-[a-z0-9][a-z0-9-]{0,59}$/) && factId(ref.factId)
    && ((ref.artifactId === undefined && ref.contentHash === undefined)
      || (matches(ref.artifactId, /^pa-[a-f0-9]{12}$/) && digest(ref.contentHash)));
}

function checkClaims(row, projects) {
  const seen = new Set();
  for (const claim of list(row.claims, 8)) {
    fields(claim, ['statement', 'proofs']);
    const { statement, proofs } = claim;
    check(text(statement, 65536) && row.body.includes(statement) && !seen.has(statement));
    seen.add(statement);
    for (const ref of list(proofs, 4)) {
      fields(ref, ['projectId', 'factId'], ['artifactId', 'contentHash']);
      check(validPin(ref));
      projects.add(ref.projectId);
    }
  }
}

function annotations(record, expected) {
  if (record.annotations === undefined) return;
  let last = 0;
  for (const note of list(record.annotations)) {
    fields(note, ['annotationId', 'version', 'type', 'body', 'updatedAt', 'actor'], ['source', 'scope', 'claimIndexes']);
    attribution(note);
    const { annotationId, type, scope, claimIndexes } = note;
    check(recordId('annotation', annotationId) && !expected.has(annotationId));
    check(version(note.version) && note.version >= last && note.version <= record.versions.length);
    last = note.version;
    check(typeof type === 'string' && Object.hasOwn(annotationTypes, type));
    check(scope === undefined || text(scope, 2048));
    if (type === 'investigation') check(scope && note.source);
    if (claimIndexes !== undefined) {
      const count = record.versions[last - 1].claims?.length ?? 0;
      unique(claimIndexes, n => Number.isSafeInteger(n) && n >= 0 && n < count, 8);
      check(claimIndexes.length);
    }
    const key = ids[record.kind];
    expected.set(annotationId, { [key]: record[key], version: last, annotationId });
  }
}

function reference(records, kind, id) {
  check(recordId(kind, id) && Object.hasOwn(records, id));
  return records[id];
}

function metadata(records, id) {
  const record = records[id];
  keys(record);
  const { kind } = record;
  check(typeof kind === 'string' && Object.hasOwn(ids, kind) && recordId(kind, id) && record[ids[kind]] === id);
  const required = ['kind', ids[kind], 'projectIds', 'versions'];
  if (kind === 'candidate') {
    fields(record, [...required, 'motivation', 'sourceInspirationIds', 'sourceAspirationIds'], ['annotations']);
    check(text(record.motivation, 2048));
    unique(record.sourceInspirationIds, v => reference(records, 'inspiration', v), 64);
    unique(record.sourceAspirationIds, v => reference(records, 'aspiration', v), 64);
  } else if (kind === 'nomination') {
    fields(record, [...required, 'originProjectId'], ['originGoalId', 'reviewId', 'factIds', 'correctsNominationId']);
    if (record.originGoalId !== undefined) check(token(record.originGoalId));
    if (record.factIds !== undefined) {
      unique(record.factIds, factId, 32);
      check(record.factIds.length);
    }
  } else {
    fields(record, required, ['originProjectId', 'reviewId', 'annotations']);
  }
  if (record.originProjectId !== undefined) check(token(record.originProjectId));
  if (record.reviewId !== undefined) check(record.originProjectId && matches(record.reviewId, /^dr-[a-f0-9]{12}$/));
  unique(record.projectIds, token);
  check(list(record.versions).length);
}

function corrections(records) {
  const done = new Set();
  for (let record of Object.values(records)) {
    const path = new Set();
    while (record.correctsNominationId !== undefined && !done.has(record)) {
      check(!path.has(record));
      path.add(record);
      const original = reference(records, 'nomination', record.correctsNominationId);
      check(original.originProjectId === record.originProjectId);
      record = original;
    }
    for (const item of path) done.add(item);
  }
}

const common = ['version', 'body', 'reason', 'shared', 'actor', 'updatedAt'];

function checkVersions(record, expected) {
  const { kind, versions } = record, key = ids[kind];
  for (const [index, row] of versions.entries()) {
    const receipt = { [key]: record[key], version: index + 1 };
    if (kind === 'candidate') {
      fields(row, [...common, 'status']);
      check(['open', 'deferred', 'withdrawn'].includes(row.status));
      if (!index) check(row.status === 'open' && row.reason === record.motivation);
    } else if (kind === 'nomination') {
      fields(row, [...common, 'status'], ['source', 'inspirationId', 'inspirationVersion']);
      check(row.body === versions[0].body && row.source === versions[0].source);
      if (!index) check(row.status === 'Pending' && row.reason === 'nominate');
      else {
        check(['Accepted', 'Merged', 'Deferred', 'Declined'].includes(row.status));
        receipt.status = row.status;
      }
      if (['Accepted', 'Merged'].includes(row.status)) {
        check(index === versions.length - 1 && recordId('inspiration', row.inspirationId) && version(row.inspirationVersion));
        receipt.inspirationId = row.inspirationId;
        receipt.inspirationVersion = row.inspirationVersion;
      } else check(row.inspirationId === undefined && row.inspirationVersion === undefined);
    } else {
      fields(row, common, kind === 'inspiration' ? ['source', 'claims', 'nominationId'] : ['source', 'claims']);
      if (row.nominationId !== undefined) check(recordId('nomination', row.nominationId));
      if (!index && !row.nominationId) check(row.reason === 'create');
      if (index && versions[index - 1].source) check(row.source);
    }
    attribution(row, kind === 'nomination' && !index);
    check(row.version === index + 1 && text(row.reason, 2048) && typeof row.shared === 'boolean');
    check(assets.includes(kind) || !row.shared);
    expected.set(`${record[key]}:${row.version}`, receipt);
  }
  annotations(record, expected);
}

// A review creates two versions but only one receipt. Match both directions,
// including earlier merges whose nominationId is no longer the latest one.
function checkSources(records, expected) {
  const incorporated = new Set();
  for (const record of Object.values(records)) {
    const projects = new Set(record.originProjectId ? [record.originProjectId] : []);
    let previous;
    for (const row of record.versions) {
      if (row.claims !== undefined) checkClaims(row, projects);
      if (row.nominationId !== previous?.nominationId) {
        const nomination = reference(records, 'nomination', row.nominationId);
        const decision = nomination.versions.at(-1);
        check(decision.status === (previous ? 'Merged' : 'Accepted'));
        check(decision.inspirationId === record.inspirationId && decision.inspirationVersion === row.version);
        check(row.actor.role === decision.actor.role && row.actor.agentId === decision.actor.agentId);
        check(row.reason === decision.reason && !row.shared && row.claims === undefined);
        check(row.source === (decision.source ?? previous?.source));
        if (!previous) check(record.originProjectId === nomination.originProjectId && record.reviewId === nomination.reviewId);
        projects.add(nomination.originProjectId);
        incorporated.add(row.nominationId);
        expected.delete(`${record.inspirationId}:${row.version}`);
      }
      previous = row;
    }
    // Candidate scopes are resolved from selected records at read time; ordinary
    // links do not propagate scope. Assets retain *all* historical proof scopes.
    check(record.projectIds.length === projects.size && record.projectIds.every(id => projects.has(id)));
  }
  for (const record of Object.values(records)) {
    if (record.kind === 'nomination' && record.versions.at(-1).inspirationId) check(incorporated.has(record.nominationId));
  }
}

function checkReceipts({ records, links, receipts }, expected) {
  const linked = new Set();
  for (const link of list(links)) {
    fields(link, ['inspirationId', 'aspirationId'], ['note']);
    reference(records, 'inspiration', link.inspirationId);
    reference(records, 'aspiration', link.aspirationId);
    check(link.note === undefined || text(link.note, 4096));
    const pair = `${link.inspirationId}:${link.aspirationId}`;
    check(!linked.has(pair));
    linked.add(pair);
  }
  for (const key of keys(receipts)) {
    check(digest(key));
    const item = receipts[key];
    fields(item, ['hash', 'receipt']);
    check(digest(item.hash));
    const r = item.receipt;
    keys(r);
    check(version(r.version));
    if (r.inspirationId !== undefined && r.aspirationId !== undefined) {
      // Re-link and unlink leave the same receipt, even after the link is gone.
      fields(r, ['inspirationId', 'aspirationId', 'version']);
      check(reference(records, 'inspiration', r.inspirationId).versions.length >= r.version);
      reference(records, 'aspiration', r.aspirationId);
      linked.delete(`${r.inspirationId}:${r.aspirationId}`);
      continue;
    }
    const id = r.nominationId ?? r.inspirationId ?? r.aspirationId ?? r.candidateGoalId;
    check(typeof id === 'string');
    const tag = r.annotationId ?? `${id}:${r.version}`;
    const receipt = expected.get(tag);
    check(receipt);
    fields(r, Object.keys(receipt));
    check(Object.keys(receipt).every(k => r[k] === receipt[k]));
    expected.delete(tag);
  }
  check(!expected.size && !linked.size);
}

function snapshot(state) {
  fields(state, ['records', 'links', 'receipts']);
  const { records } = state;
  for (const id of keys(records)) metadata(records, id);
  corrections(records);
  const expected = new Map();
  for (const record of Object.values(records)) checkVersions(record, expected);
  checkSources(records, expected);
  checkReceipts(state, expected);
  const json = JSON.stringify(state);
  return { state: JSON.parse(json), checksum: createHash('sha256').update(json).digest('hex') };
}

export function makeBackup(state) {
  return { format, schemaVersion: 1, ...snapshot(state) };
}

export function parseBackup(payload) {
  fields(payload, ['format', 'schemaVersion', 'state', 'checksum']);
  check(payload.format === format && payload.schemaVersion === 1 && digest(payload.checksum));
  const result = snapshot(payload.state);
  check(payload.checksum === result.checksum);
  return result.state;
}

const claimLabels = { verified: '项目内部已验证', partially_verified: '部分已验证', unverified: '未验证', needs_review: '待复核', refuted: '已反驳' };
const validities = ['valid', 'invalid', 'source_unavailable', 'mismatch', 'not_covered'];
const causes = ['revoked', 'missing', 'tampered', 'malformed', 'cycle', 'seed_invalidated', 'too_large',
  'upstream_revoked', 'upstream_invalidated', 'upstream_tampered', 'upstream_unavailable'];

function requireEntry(ok) {
  if (!ok) throw Object.assign(new Error('Invalid Horizons entry.'), { code: 'HORIZONS_INVALID_INPUT' });
}

function byline(row) {
  requireEntry(version(row.version) && text(row.body, 65536) && (row.source === undefined || text(row.source, 4096)));
  requireEntry(isAuthor(row.actor) && token(row.actor.agentId) && typeof row.updatedAt === 'string' && Number.isFinite(Date.parse(row.updatedAt)));
  return `${row.updatedAt} · ${row.actor.role === 'operator' ? 'Operator' : 'Director'} ${row.actor.agentId}`;
}

function proofLine(ref, historical) {
  requireEntry(validPin(ref));
  const parts = [`项目 ${ref.projectId}`, `Fact ${ref.factId}`];
  if (ref.artifactId) parts.push(`Artifact ${ref.artifactId}`, `SHA-256 ${ref.contentHash}`);
  if (!historical) {
    parts.push(validities.includes(ref.validity) ? ref.validity : '待核对');
    if (causes.includes(ref.cause)) parts.push(ref.cause);
    if (digest(ref.sha256)) parts.push(`SHA-256 ${ref.sha256}`);
    if (ref.pruned === true) parts.push('已剪枝');
    if (ref.refutation === true) parts.push('反驳依据');
    if (typeof ref.scope === 'string') parts.push(`范围：${ref.scope}`);
    if (typeof ref.isCanonical === 'boolean') parts.push(ref.isCanonical ? '规范版本' : '非规范版本');
    if (typeof ref.coversOriginalGoal === 'boolean') parts.push(ref.coversOriginalGoal ? '覆盖原目标' : '未认证覆盖原目标');
  }
  return `- ${parts.join(' · ')}`;
}

function revision(lines, row, historical) {
  const author = byline(row);
  requireEntry(text(row.reason, 2048));
  lines.push(`## ${historical ? '历史版本' : '当前版本'} v${row.version}`, '', row.body, '',
    `- ${author}`, `- 说明：${row.reason}`);
  if (row.source) lines.push(`- 出处：${row.source}`);
  if (recordId('nomination', row.nominationId)) lines.push(`- 提名：${row.nominationId}`);
  for (const [index, claim] of (row.claims ?? []).entries()) {
    requireEntry(text(claim.statement, 65536) && row.body.includes(claim.statement));
    let label = '历史引用，未复核';
    if (!historical) label = typeof claim.status === 'string' && Object.hasOwn(claimLabels, claim.status)
      ? `${claimLabels[claim.status]} (${claim.status})` : '待核对';
    lines.push('', `### 主张 ${index + 1} · ${label}`, '', claim.statement, '');
    for (const ref of claim.proofs) lines.push(proofLine(ref, historical));
  }
  lines.push('');
}

// The caller authorizes the detail and refreshes only its current claims.
// Never stringify the enriched detail, related summaries, or a proof object.
export function exportMarkdown(entry) {
  const kind = entry?.kind;
  requireEntry(assets.includes(kind) && recordId(kind, entry[ids[kind]]));
  const id = entry[ids[kind]];
  const lines = [`# ${kind === 'inspiration' ? '灵感' : '野望'} · ${id}`, ''];
  revision(lines, entry, false);
  lines.push('## 来源索引', '');
  if (token(entry.originProjectId)) lines.push(`- 原项目：${entry.originProjectId}`);
  if (matches(entry.reviewId, /^dr-[a-f0-9]{12}$/)) lines.push(`- 精炼回顾：${entry.reviewId}`);
  for (const project of entry.projectIds ?? []) if (token(project)) lines.push(`- 项目：${project}`);
  for (const row of entry.related ?? []) {
    if (![...assets, 'candidate'].includes(row.kind)) continue;
    const other = row[ids[row.kind]];
    if (recordId(row.kind, other)) lines.push(`- 关联：${other}`);
  }
  lines.push('');
  for (const old of entry.history ?? []) revision(lines, old, true);
  for (const note of entry.annotations ?? []) {
    if (note.private || note.shared === false || (note.visibility && note.visibility !== 'shared')
      || typeof note.type !== 'string' || !Object.hasOwn(annotationTypes, note.type)) continue;
    const author = byline(note);
    requireEntry(recordId('annotation', note.annotationId));
    lines.push(`## ${annotationTypes[note.type]} · v${note.version}（非证明依据）`, '', note.body, '',
      `- ${note.annotationId} · ${author}`);
    if (note.claimIndexes?.length) {
      requireEntry(Array.isArray(note.claimIndexes) && note.claimIndexes.every(Number.isSafeInteger));
      lines.push(`- 对应主张：${note.claimIndexes.map(i => i + 1).join('、')}`);
    }
    if (typeof note.scope === 'string') lines.push(`- 范围：${note.scope}`);
    if (note.source) lines.push(`- 出处：${note.source}`);
    lines.push('');
  }
  return { filename: `${id}-v${entry.version}.md`, markdown: lines.join('\n') };
}
