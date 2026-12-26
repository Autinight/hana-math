// App-owned identities and point reservations. There is one App process per
// dataDir. The index is the commit point. Immutable profiles can be shared by
// a replay or receipt even when their settings have since changed.
import { createHash, randomUUID } from 'node:crypto';
import { createContextStore, contextId } from './context-service.mjs';
import { isResearcherId, isResearcherName } from './project-workers.mjs';
import { validateWorkerModel, validateWorkerSelection } from './worker-selection.mjs';
import { PERSONA_MAX_BYTES, validateAvatar } from './profile-service.mjs';
import template from './researcher-template.generated.mjs';
import { objectiveRole } from './objective-tools.mjs';

export const POOL_ROOT = 'research/private-pool';
const INDEX = POOL_ROOT + '/index.json';
const queues = new Map();
const observers = new Map();
const empty = () => ({ schemaVersion: 1, people: {}, grants: {}, reservations: {}, suspended: false });
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const positive = n => Number.isSafeInteger(n) && n > 0;
const unique = values => new Set(values).size === values.length;
const digest = value => createHash('sha256').update(value).digest('hex');
export function requirePool(condition, code = 'POOL_INVALID_INPUT') {
  if (!condition) throw Object.assign(new Error(code), { code });
}
const keys = (data, allowed) => requirePool(plain(data) && Object.keys(data).every(k => allowed.includes(k)));
const nonempty = value => typeof value === 'string' && value.trim() && value.isWellFormed() && !value.includes('\0');

function roman(value) {
  requirePool(nonempty(value) && !/[\p{Cc}\p{Cf}]/u.test(value), 'POOL_INVALID_ROMAN_NAME');
  const name = value.normalize('NFC').trim().replace(/ +/g, ' ');
  requirePool(isResearcherName(name), 'POOL_INVALID_ROMAN_NAME');
  return name;
}
const canonical = name => name.normalize('NFKC').replaceAll('’', "'").toLowerCase();
function profileIdByName(index, romanName) {
  const key = canonical(romanName);
  return Object.keys(index.people).find(id => canonical(index.people[id].romanName) === key);
}
const fields = ['romanName', 'displayName', 'description', 'identity', 'instructions', 'cost', 'model', 'thinkingLevel', 'avatarDataUrl'];
const defaults = Object.freeze({ description: template.description, identity: template.identity, instructions: template.duty,
  cost: 1, thinkingLevel: null, avatarDataUrl: null });

export function researcherPrompts(profile, { refinement = false } = {}) {
  const parts = [template.heading];
  let identity = profile.identity;
  if (refinement) {
    parts.push(template.writing, template.standards, profile.instructions);
  } else {
    const role = objectiveRole('worker');
    // Profiles persist the original template as well as any personal edits.
    if (identity.trim() === template.identity) identity = role.identity;
    parts.push(role.common, role.duty);
    const preferences = profile.instructions.startsWith(template.duty)
      ? profile.instructions.slice(template.duty.length).trimStart() : profile.instructions;
    if (preferences) parts.push(preferences);
  }
  const agentsMd = parts.join('\n\n') + '\n';
  for (const text of [identity, agentsMd]) requirePool(Buffer.byteLength(text) <= PERSONA_MAX_BYTES, 'POOL_PERSONA_TOO_LARGE');
  return { identity, agentsMd };
}

function validateConfig(input, catalog) {
  keys(input, fields);
  const profile = { ...input, romanName: roman(input.romanName) };
  requirePool(positive(profile.cost), 'POOL_INVALID_COST');
  const singleLine = value => nonempty(value) && !/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(value);
  requirePool(singleLine(profile.displayName) && nonempty(profile.identity) && nonempty(profile.instructions));
  requirePool(singleLine(profile.description) && /[A-Za-z]/.test(profile.description)
    && !/\p{Script=Han}/u.test(profile.description), 'POOL_DESCRIPTION_REQUIRED');
  requirePool(!profile.instructions.includes(template.writing) && !profile.instructions.includes(template.standards), 'POOL_DUPLICATE_STANDARDS');
  // Keep existing profiles readable even if the new duties exceed the launch limit.
  researcherPrompts(profile, { refinement: true });
  if (profile.avatarDataUrl !== null) validateAvatar(profile.avatarDataUrl);
  if (catalog) validateWorkerSelection({ model: profile.model, ...(profile.thinkingLevel === null ? {} : { thinkingLevel: profile.thinkingLevel }) }, catalog);
  return profile;
}

function validateIndex(index) {
  const valid = value => requirePool(value, 'POOL_LEDGER_INVALID');
  valid(index?.schemaVersion === 1 && plain(index.people) && plain(index.grants)
    && plain(index.reservations) && typeof index.suspended === 'boolean');
  const names = new Set();
  for (const [id, person] of Object.entries(index.people)) {
    valid(isResearcherId(id) && positive(person?.revision) && /^[a-f0-9]{64}$/.test(person.sha256));
    valid(person.retired === undefined || person.retired === true);
    const key = canonical(roman(person.romanName));
    valid(!names.has(key)); names.add(key);
  }
  for (const [id, g] of Object.entries(index.grants)) {
    valid(contextId(id) === id && positive(g?.revision) && positive(g.capacity)
      && Array.isArray(g.members) && unique(g.members.map(m => m.id)));
    valid(g.root === id && !g.parent);
    for (const m of g.members) {
      valid(isResearcherId(m.id) && positive(m.revision) && m.revision <= index.people[m.id]?.revision && !index.people[m.id].retired && typeof m.accepting === 'boolean'
        && typeof m.membership === 'string' && /^[a-f0-9-]{36}$/.test(m.membership));
    }
  }
  for (const [id, lease] of Object.entries(index.reservations)) {
    valid(lease?.id === id && positive(lease.cost) && positive(lease.version) && isResearcherId(lease.person)
      && index.people[lease.person] && !index.people[lease.person].retired && Object.hasOwn(index.grants, lease.projectId)
      && index.grants[lease.projectId].root === lease.root);
  }
  for (const grant of Object.values(index.grants)) valid(balance(index, grant.root).remaining >= 0);
  return index;
}

export function balance(index, root) {
  const capacity = index.grants[root].capacity;
  const used = Object.values(index.reservations).filter(s => s.root === root).reduce((total, s) => total + s.cost, 0);
  return { capacity, remaining: capacity - used };
}

export function launchConfig({ romanName, cost, model, thinkingLevel, identity, instructions }) {
  return digest(JSON.stringify([romanName, cost, model.provider, model.id, thinkingLevel, identity, instructions]));
}

export function memberState(index, projectId, member) {
  const accepting = member.accepting && !index.suspended;
  const active = Object.values(index.reservations).find(a => a.projectId === projectId && a.person === member.id);
  return { member, profileId: member.id, romanName: index.people[member.id].romanName, accepting, active };
}

function serialized(key, run) {
  const result = (queues.get(key) ?? Promise.resolve()).then(run);
  function release() { if (queues.get(key) === tail) queues.delete(key); }
  const tail = result.then(release, release);
  queues.set(key, tail);
  return result;
}

export function createPrivatePool(sdk, { modelCatalogTimeoutMs = 15000 } = {}) {
  const store = createContextStore(sdk.dataDir);
  const scope = store.absolute(INDEX);
  function subscribe(fn) {
    if (!observers.has(scope)) observers.set(scope, new Set());
    const listeners = observers.get(scope);
    listeners.add(fn);
    return () => { listeners.delete(fn); if (!listeners.size && observers.get(scope) === listeners) observers.delete(scope); };
  }
  function changed(projectId, reason, memberId) {
    for (const fn of observers.get(scope) ?? []) {
      try { fn({ projectId, reason, memberId }); } catch { /* delivery never rolls back authorization */ }
    }
  }
  const profilePath = (id, sha) => `${POOL_ROOT}/profiles/${id}/${sha}.json`;
  async function models() {
    let timer;
    const catalog = await Promise.race([
      Promise.resolve().then(() => sdk.models.listAvailable()),
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error('MODEL_CATALOG_TIMEOUT'), { code: 'MODEL_CATALOG_TIMEOUT' })), modelCatalogTimeoutMs);
        timer.unref?.();
      }),
    ]).finally(() => clearTimeout(timer));
    requirePool(catalog?.ok !== false && !catalog?.error && Array.isArray(catalog?.models), 'MODEL_CATALOG_INVALID');
    return catalog.models;
  }
  async function readProfile(id, sha) {
    requirePool(isResearcherId(id) && /^[a-f0-9]{64}$/.test(sha), 'POOL_PROFILE_CHANGED');
    const bytes = await store.read(profilePath(id, sha));
    requirePool(digest(bytes) === sha, 'POOL_PROFILE_CHANGED');
    const profile = JSON.parse(bytes.toString('utf8'));
    requirePool(profile.profileId === id, 'POOL_PROFILE_CHANGED');
    return profile;
  }
  async function loadProfile(index, id, catalog) {
    const mark = index.people[id];
    requirePool(mark, 'POOL_UNKNOWN_PROFILE');
    const { profileId, revision, ...options } = await readProfile(id, mark.sha256);
    requirePool(mark.revision === revision && mark.romanName === options.romanName, 'POOL_PROFILE_CHANGED');
    return { profileId, revision, ...validateConfig(options, catalog) };
  }

  async function requireEmptyDirectory() {
    const entries = await store.list(POOL_ROOT);
    requirePool(entries.every(name => name === '.DS_Store' || name.startsWith('._')), 'POOL_LEDGER_INVALID');
  }
  // Presentation reads a committed index without queuing behind launches or creating a pool.
  async function snapshot() {
    try { return validateIndex(await store.readJson(INDEX)); }
    catch (err) {
      if (err.code !== 'ENOENT') throw err;
      try { await requireEmptyDirectory(); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      return empty();
    }
  }
  function transaction(run) {
    return serialized(store.absolute(INDEX), async () => {
      let witness;
      try { witness = await store.readWitness(INDEX); }
      catch (e) {
        if (e?.code !== 'ENOENT') throw e;
        // Creation requires an absent or empty directory (e.g. crash right after mkdir).
        // Never reset a non-empty pool directory that lost index.json.
        try { await store.mkdir(POOL_ROOT, true); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          await requireEmptyDirectory();
        }
        await store.write(INDEX, JSON.stringify(empty()), false);
        witness = await store.readWitness(INDEX);
      }
      const index = validateIndex(JSON.parse(witness.bytes.toString('utf8')));
      async function commit({ guard = () => {}, recheck } = {}) {
        const bytes = JSON.stringify(validateIndex(index));
        await store.writeGuarded(INDEX, bytes, { guard, async recheck() {
          await recheck?.();
          requirePool(await store.fileIdentity(INDEX) === witness.identity, 'POOL_CONFLICT');
        } });
        witness = await store.readWitness(INDEX);
        requirePool(witness.bytes.toString('utf8') === bytes, 'POOL_COMMIT_UNCONFIRMED');
      }
      return run({ index, commit, store, readProfile, load: (id, catalog) => loadProfile(index, id, catalog), models });
    });
  }

  async function settings() {
    const [profiles, catalog] = await Promise.all([
      transaction(async ({ index, load }) => {
        const ids = Object.keys(index.people).filter(id => !index.people[id].retired);
        const settled = await Promise.allSettled(ids.map(id => load(id)));
        return {
          people: settled.filter(r => r.status === 'fulfilled').map(r => r.value),
          suspended: index.suspended,
        };
      }),
      models().catch(() => null),
    ]);
    return {
      template: defaults, writing: template.writing, standards: template.standards, ...profiles,
      models: catalog?.map(({ provider, id, name, thinkingLevels = [], customThinkingLevels = [], reasoning }) => ({
        provider, id, name: name ?? id, reasoning, thinkingLevels: [...new Set([...thinkingLevels, ...customThinkingLevels])],
      })) ?? null,
    };
  }

  function checkProfile(romanName) {
    const name = roman(romanName);
    return transaction(async ({ index, load }) => {
      const id = profileIdByName(index, name);
      if (!id) return { found: false };
      const profile = await load(id);
      return { found: true, romanName: profile.romanName, revision: profile.revision, cost: profile.cost,
        ...(index.people[id].retired && { retired: true }) };
    });
  }

  function saveProfile(input, authority) {
    const director = authority?.actor === 'director';
    keys(input, [...(director ? ['targetName', 'retire'] : ['profileId', 'copyFrom']), 'expectedRevision', 'changes']);
    const { profileId: selected, copyFrom, expectedRevision, changes, targetName, retire } = structuredClone(input);
    keys(changes, fields);
    requirePool(!(selected && copyFrom) && typeof authority?.guard === 'function', 'POOL_ACCESS_DENIED');
    if (director) {
      requirePool(typeof authority.recheck === 'function', 'POOL_ACCESS_DENIED');
      if (expectedRevision === 0) {
        requirePool(!retire && targetName === undefined);
        if (!Object.hasOwn(changes, 'displayName')) changes.displayName = roman(changes.romanName);
      } else requirePool(positive(expectedRevision) && !Object.hasOwn(changes, 'romanName'));
    } else requirePool(authority.actor === 'operator', 'POOL_ACCESS_DENIED');
    return transaction(async tx => {
      const { index, load, commit } = tx;
      authority.guard();
      const profileId = director && expectedRevision ? profileIdByName(index, roman(targetName)) : selected;
      if (director && expectedRevision) requirePool(profileId, 'POOL_UNKNOWN_PROFILE');
      const from = profileId ?? copyFrom;
      requirePool(!index.people[from]?.retired, 'POOL_PROFILE_RETIRED');
      const current = from === undefined ? null : await load(from);
      requirePool((current?.revision ?? 0) === expectedRevision, 'POOL_CONFLICT');
      if (retire) {
        const held = Object.values(index.reservations).filter(lease => lease.person === profileId);
        for (const lease of held) await authority.reconcileLease?.(tx, lease);
        requirePool(held.every(lease => !index.reservations[lease.id]), 'POOL_PROFILE_BUSY');
      }
      const id = profileId ?? 'person-' + randomUUID().replaceAll('-', '');
      const revision = profileId ? current.revision + 1 : 1;
      const { profileId: _, revision: __, ...base } = current ?? defaults;
      if (!profileId) requirePool(Object.hasOwn(changes, 'romanName'), 'POOL_INVALID_ROMAN_NAME');
      const config = { ...base, ...changes };
      const modelChanged = !profileId || config.model?.id !== current.model.id || config.model?.provider !== current.model.provider;
      if (director && modelChanged && !Object.hasOwn(changes, 'thinkingLevel')) config.thinkingLevel = null;
      const select = modelChanged || config.thinkingLevel !== current.thinkingLevel;
      if (!select) validateWorkerModel(config.model);
      const next = validateConfig(config, select ? await models() : null);
      researcherPrompts(next);
      const owner = profileIdByName(index, next.romanName);
      requirePool(!owner || id === owner, 'POOL_NAME_TAKEN');
      const profile = { profileId: id, revision, ...next };
      const bytes = JSON.stringify(profile);
      requirePool(Buffer.byteLength(bytes) <= 2 * 1024 * 1024, 'POOL_PROFILE_TOO_LARGE');
      const sha256 = digest(bytes), path = profilePath(id, sha256);
      try { await store.write(path, bytes); }
      catch (error) { if (error.code !== 'EEXIST' || digest(await store.read(path)) !== sha256) throw error; }
      index.people[id] = { revision, romanName: next.romanName, sha256, ...(retire && { retired: true }) };
      const rosterChanged = retire || profileId && ['romanName', 'cost', 'description'].some(key => next[key] !== current[key]);
      const affected = rosterChanged ? Object.entries(index.grants).filter(([, g]) => g.members.some(m => m.id === id)) : [];
      for (const [, g] of affected) {
        if (retire) g.members = g.members.filter(m => m.id !== id);
        g.revision++;
      }
      await commit(authority);
      for (const [projectId] of affected) changed(projectId, retire || current.romanName !== next.romanName ? 'roster' : 'member', id);
      return profile;
    });
  }

  async function team(index, projectId, checkModels = false) {
    const grant = index.grants[projectId];
    requirePool(Object.hasOwn(index.grants, projectId), 'POOL_ROSTER_REQUIRED');
    const catalog = checkModels && grant.members.length ? await models() : null;
    const rows = await Promise.all(grant.members.map(async m => ({
      ...await loadProfile(index, m.id, catalog), ...memberState(index, projectId, m),
    })));
    return { grant, rows, ...balance(index, grant.root) };
  }

  async function roster(projectId, { validate = false, operator = false } = {}) {
    return transaction(async ({ index }) => {
      const { grant, rows, capacity, remaining } = await team(index, contextId(projectId), validate);
      const researchers = rows.map((row, i) => operator
        ? { ...publicResearcher(row), profileId: row.profileId, locallySuspended: !grant.members[i].accepting }
        : publicResearcher(row));
      return { revision: grant.revision, capacity, remaining, researchers };
    });
  }

  let stopRevoked;
  async function authorize(input, authority) {
    keys(input, ['projectId', 'researchers', 'capacity', 'expectedRevision', 'suspended', ...(authority?.actor === 'operator' ? ['profileIds'] : [])]);
    const { projectId, researchers, capacity, expectedRevision, suspended = [], profileIds } = structuredClone(input);
    contextId(projectId);
    requirePool(Array.isArray(researchers), 'POOL_ROSTER_REQUIRED');
    if (profileIds !== undefined) requirePool(Array.isArray(profileIds) && profileIds.length === researchers.length);
    requirePool(Array.isArray(suspended) && unique(suspended) && suspended.every(n => researchers.includes(n)), 'POOL_INVALID_ROSTER');
    requirePool(authority && ['operator', 'director'].includes(authority.actor)
      && typeof authority.guard === 'function' && typeof authority.recheck === 'function', 'POOL_ACCESS_DENIED');
    requirePool(positive(capacity), 'POOL_INVALID_CAPACITY');
    const revoked = [];
    const result = await transaction(async ({ index, commit }) => {
      authority.guard();
      const prior = index.grants[projectId];
      requirePool((prior?.revision ?? 0) === expectedRevision, 'POOL_CONFLICT');
      const members = researchers.map((name, i) => {
        const matches = Object.entries(index.people).filter(([, p]) => !p.retired && p.romanName === name);
        requirePool(matches.length === 1, 'POOL_NAME_UNAVAILABLE');
        const [id, profile] = matches[0];
        if (profileIds) requirePool(profileIds[i] === id, 'POOL_CONFLICT');
        const previous = prior?.members.find(m => m.id === id);
        return { id, revision: profile.revision, accepting: !suspended.includes(name),
          membership: previous?.membership ?? randomUUID(), ...(previous?.step && { step: previous.step }) };
      });
      requirePool(unique(members.map(m => m.id)), 'POOL_NAME_UNAVAILABLE');
      const authorizedBy = { role: authority.actor, ...(authority.actor === 'director'
        ? { agentId: authority.agentId, revision: authority.bindingRevision } : {}) };
      const grant = { root: projectId, revision: expectedRevision + 1, members, capacity, authorizedBy };
      const rosterChanged = prior?.members.length !== members.length || members.some((member, i) =>
        prior.members[i].id !== member.id || prior.members[i].accepting !== member.accepting);
      index.grants[projectId] = grant;
      // Suspension affects new admissions only. Removal invalidates the old
      // membership immediately, but its points belong to the terminating run.
      for (const lease of Object.values(index.reservations)) {
        if (lease.projectId !== projectId || lease.kind !== 'goal'
          || members.some(m => m.id === lease.person && m.membership === lease.membership)) continue;
        lease.stopping = true;
        revoked.push(lease);
      }
      const { rows, remaining } = await team(index, projectId);
      requirePool(remaining >= 0, 'POOL_CAPACITY_IN_USE');
      await commit(authority);
      if (rosterChanged) changed(projectId, 'roster');
      else if (prior.capacity !== capacity) changed(projectId, 'capacity');
      return { revision: grant.revision, capacity, remaining, researchers: rows.map(publicResearcher) };
    });
    if (revoked.length) await stopRevoked?.(projectId, revoked);
    return result;
  }

  function authorizedNames(projectId) {
    return transaction(({ index }) => {
      const grant = index.grants[projectId];
      requirePool(grant, 'POOL_ROSTER_REQUIRED');
      return new Map(grant.members.map(({ id }) => [id, index.people[id].romanName]));
    });
  }

  return Object.freeze({ settings, saveProfile, checkProfile, authorize, roster, authorizedNames, transaction, snapshot, team, subscribe,
    onRevoked(stop) { stopRevoked = stop; } });
}

export function publicResearcher({ romanName, description, cost, accepting, active }) {
  return { romanName, description, cost, status: active ? active.stopping ? 'stopping' : 'busy' : accepting ? 'available' : 'suspended',
    ...(!accepting ? { accepting: false, suspended: true } : {}) };
}
