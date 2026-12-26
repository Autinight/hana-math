// Host ids are exact locators. A Roman name is never a lookup key at Host,
// even if another agent's id or latinName happens to equal that name.
import { createHash } from 'node:crypto';
import { createContextStore, contextId } from './context-service.mjs';
import { resourceBytes } from './profile-service.mjs';
import { POOL_ROOT, requirePool as check, researcherPrompts } from './private-pool.mjs';
import { isResearcherId } from './project-workers.mjs';
import { isOwnedRole, researchAppToolNames, researchOperations } from './research-bindings.mjs';
import { validateWorkerSelection } from './worker-selection.mjs';

const app = 'hana-math';
const queues = new Map();
const sha = value => createHash('sha256').update(value).digest('hex');
const visible = a => a?.ownerPluginId === app && ['private', 'plugin_private'].includes(a.visibility);
const ok = v => { check(v && v.ok !== false && !v.error, 'POOL_HOST_UNCONFIRMED'); return v; };
const fields = { identity: 'identity.md', agentsMd: 'AGENTS.md' };
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.getPrototypeOf(value) === Object.prototype;
const positive = n => Number.isSafeInteger(n) && n > 0;
const MARKER_KEYS = ['schemaVersion', 'profileId', 'agentId', 'hash', 'state', 'displayNameRevision'];
const MARKER_STATES = ['creating', 'initializing', 'ready'];

function serialized(key, run) {
  const result = (queues.get(key) ?? Promise.resolve()).then(run);
  function release() { if (queues.get(key) === tail) queues.delete(key); }
  const tail = result.then(release, release);
  queues.set(key, tail);
  return result;
}

async function byId(sdk, agentId, optional = false) {
  const { agents } = ok(await sdk.agents.list({ lifecycle: 'all' }));
  check(Array.isArray(agents), 'POOL_INSTANCE_UNCONFIRMED');
  const matches = agents.filter(a => a?.id === agentId);
  if (optional && matches.length === 0) return null;
  check(matches.length === 1 && isOwnedRole(matches[0], 'worker'), 'POOL_INSTANCE_UNCONFIRMED');
  return matches[0];
}

async function ownedProfile(sdk, agentId) {
  const { profile } = ok(await sdk.agents.profile({ agentId, scope: 'own' }));
  check(profile?.id === agentId && visible(profile), 'POOL_INSTANCE_UNCONFIRMED');
  return profile;
}

async function initializePersona(sdk, agentId, key, value, digest, guard) {
  const ref = { kind: 'agent', name: agentId, path: fields[key] };
  const saved = ok(await sdk.resources.read(ref));
  if (sha(resourceBytes(saved.content)) === digest) return;
  check(saved.version && typeof saved.version === 'object' && Object.keys(saved.version).length, 'POOL_PERSONA_UNCONFIRMED');
  guard();
  const update = ok(await sdk.resources.writeExpectedVersion(ref, value, saved.version));
  check(update.version && sha(resourceBytes(ok(await sdk.resources.read(ref)).content)) === digest, 'POOL_PERSONA_UNCONFIRMED');
}

async function readResearcherConfig(sdk, selection, { refinement = false, leader = false }) {
  const { agentId, model } = selection;
  const [profile, config] = await Promise.all([
    ownedProfile(sdk, agentId),
    sdk.agents.config({ agentId, scope: 'own' }).then(v => ok(v).config),
  ]);
  check(profile.memoryPolicy?.enabled === false
    && (!Object.hasOwn(profile, 'experiencePolicy') || profile.experiencePolicy === undefined || profile.experiencePolicy?.enabled === false)
    && config?.models?.chat?.provider === model.provider && config.models.chat.id === model.id
    && config?.agent?.latinName === selection.romanName, 'POOL_INSTANCE_UNCONFIRMED');
  const enabled = config.extensions?.app?.[app];
  const status = { role: 'worker', agentId, appEnabled: enabled?.enabled !== false,
    resolvedMode: config.tool_call_mode, disabledTools: researchAppToolNames('worker', { refinement, objective: !refinement, leader })
      .filter(name => (enabled?.tools?.[name] ?? enabled?.tools?.[researchOperations[name]]) === false) };
  return { status, config };
}

function checkedInstanceId({ agentId }) {
  check(/^hmr-[a-f0-9]{40}$/.test(agentId), 'POOL_INSTANCE_UNCONFIRMED');
  return agentId;
}

async function inspectResearcher(sdk, selection, options) {
  const agentId = checkedInstanceId(selection);
  await byId(sdk, agentId);
  const inspected = await readResearcherConfig(sdk, selection, options);
  await byId(sdk, agentId);
  return inspected;
}

export async function researcherStatus(sdk, selection, options = {}) {
  return (await inspectResearcher(sdk, selection, options)).status;
}

// Core lookups check this Worker's live ownership in bindings.authorize after reading the configuration.
export async function boundResearcherStatus(sdk, selection, binding, scope) {
  check(binding.role === 'worker' && binding.agentId === checkedInstanceId(selection), 'POOL_INSTANCE_UNCONFIRMED');
  return (await readResearcherConfig(sdk, selection, scope)).status;
}

export async function prepareResearcher(sdk, { projectId, profile, assertAdmission, refinement = false }) {
  const store = createContextStore(sdk.dataDir);
  contextId(projectId);
  assertAdmission();
  check(profile && typeof profile === 'object' && !Array.isArray(profile), 'POOL_UNKNOWN_PROFILE');
  const { profileId, revision, romanName, model } = profile;
  check(isResearcherId(profileId) && positive(revision), 'POOL_UNKNOWN_PROFILE');
  check(typeof profile.displayName === 'string' && profile.displayName.trim(), 'POOL_INVALID_INPUT');
  const thinkingLevel = profile.thinkingLevel ?? null;
  const names = { name: profile.displayName.trim(), latinName: romanName, latinNameSource: 'user' };
  validateWorkerSelection({ model, ...(thinkingLevel !== null ? { thinkingLevel } : {}) }, ok(await sdk.models.listAvailable()).models);
  const body = researcherPrompts(profile, { refinement });
  const prompts = Object.fromEntries(Object.entries(body).map(([key, value]) => [key, sha(value)]));
  const hash = sha(JSON.stringify([profileId, romanName, model.provider, model.id, thinkingLevel, prompts]));
  const agentId = 'hmr-' + hash.slice(0, 40);
  const path = `${POOL_ROOT}/instances/${agentId}.json`;
  const marker = { schemaVersion: 2, profileId, agentId, hash };
  const selection = { role: 'worker', source: 'private-pool', instanceState: 'active', agentId, model, romanName,
    ...(thinkingLevel && { thinkingLevel }) };
  return serialized(store.absolute(path), async () => {
    assertAdmission();
    const prior = await store.readJson(path).catch(e => {
      if (e?.code === 'ENOENT') return undefined;
      if (e instanceof SyntaxError) check(false, 'POOL_INSTANCE_UNCONFIRMED');
      throw e;
    });
    if (prior !== undefined) {
      check(plain(prior)
        && Object.keys(prior).every(key => MARKER_KEYS.includes(key))
        && Object.entries(marker).every(([key, value]) => prior[key] === value)
        && positive(prior.displayNameRevision), 'POOL_INSTANCE_UNCONFIRMED');
      check(MARKER_STATES.includes(prior.state), 'POOL_CREATION_UNCONFIRMED');
    }
    const recordedRevision = prior?.displayNameRevision ?? 0;
    const canUpdateDisplayName = revision >= recordedRevision;
    const nextDisplayNameRevision = Math.max(recordedRevision, revision);
    const agentPatch = canUpdateDisplayName ? names : { latinName: romanName, latinNameSource: 'user' };
    const existingAgent = prior !== undefined ? await byId(sdk, agentId, true) : null;
    // A delayed Host create may still arrive after a timeout. Only a known
    // rejection can release its reservation before the instance is visible.
    check(prior?.state !== 'creating' || existingAgent, 'POOL_CREATION_UNCONFIRMED');
    const needsCreate = !existingAgent;
    if (needsCreate) {
      if (prior === undefined) check(!await byId(sdk, agentId, true), 'POOL_INSTANCE_UNCONFIRMED');
      assertAdmission();
      await store.write(path, JSON.stringify({ ...marker, state: 'creating', displayNameRevision: nextDisplayNameRevision }), prior !== undefined);
      try { assertAdmission(); }
      catch (error) { await store.remove(path); throw error; }
      try {
        const { agent } = ok(await sdk.agents.createFromRole({ id: agentId, roleId: 'worker', name: names.name, importMemory: false }));
        check(agent?.id === agentId && agent.roleId === 'worker', 'POOL_INSTANCE_UNCONFIRMED');
      } catch (error) {
        const rejected = ['permission', 'unsupported', 'host'].includes(error?.kind) || error?.code === 'APP_HOST_ERROR';
        if (rejected && !await byId(sdk, agentId, true).catch(() => true)) await store.remove(path).catch(() => {});
        throw error;
      }
    }
    if (needsCreate || prior?.state !== 'ready') {
      check(await byId(sdk, agentId, true), 'POOL_CREATION_UNCONFIRMED');
      if (!needsCreate && prior !== undefined) await ownedProfile(sdk, agentId);
      const persistedRevision = needsCreate ? nextDisplayNameRevision : recordedRevision;
      if (needsCreate || prior?.state !== 'initializing') {
        assertAdmission();
        await store.write(path, JSON.stringify({ ...marker, state: 'initializing', displayNameRevision: persistedRevision }), true);
      }
      await byId(sdk, agentId);
      assertAdmission();
      ok(await sdk.agents.update({ agentId, memoryPolicy: { enabled: false } }));
      assertAdmission();
      if (nextDisplayNameRevision > persistedRevision) {
        await store.write(path, JSON.stringify({ ...marker, state: 'initializing', displayNameRevision: nextDisplayNameRevision }), true);
      }
      ok(await sdk.agents.updateConfig({ agentId, partial: { agent: agentPatch, tool_call_mode: 'full',
        models: { chat: model, ...(thinkingLevel && { chat_thinking_level: thinkingLevel }) } } }));
      for (const [key, value] of Object.entries(body)) {
        await initializePersona(sdk, agentId, key, value, prompts[key], assertAdmission);
      }
    }
    const { status, config } = await inspectResearcher(sdk, selection, { refinement });
    check(status.appEnabled && !status.disabledTools.length && status.resolvedMode === 'full', 'ROLE_TOOLS_DISABLED');
    assertAdmission();
    if (needsCreate || prior?.state !== 'ready') {
      await store.write(path, JSON.stringify({ ...marker, state: 'ready', displayNameRevision: nextDisplayNameRevision }), true);
    } else {
      const needsName = canUpdateDisplayName && config.agent.name !== names.name;
      const needsLatinSource = config.agent.latinNameSource !== names.latinNameSource;
      if (needsName || needsLatinSource) {
        ok(await sdk.agents.updateConfig({ agentId, partial: { agent: agentPatch } }));
      }
      if (revision > prior.displayNameRevision) {
        await store.write(path, JSON.stringify({ ...marker, state: 'ready', displayNameRevision: revision }), true);
      }
    }
    return selection;
  });
}
