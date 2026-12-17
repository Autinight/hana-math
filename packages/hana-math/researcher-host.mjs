// Host ids are exact locators. A Roman name is never a lookup key at Host,
// even if another agent's id or latinName happens to equal that name.
import { createHash } from 'node:crypto';
import { createContextStore, contextId } from './context-service.mjs';
import { resourceBytes } from './profile-service.mjs';
import { POOL_ROOT, requirePool as check, researcherPrompts } from './private-pool.mjs';
import { isResearcherId } from './project-workers.mjs';
import { researchAppToolNames, researchOperations } from './research-bindings.mjs';
import { validateWorkerSelection } from './worker-selection.mjs';

const app = 'hana-math';
const sha = value => createHash('sha256').update(value).digest('hex');
const visible = a => a?.ownerPluginId === app && ['private', 'plugin_private'].includes(a.visibility);
const ok = v => { check(v && v.ok !== false && !v.error, 'POOL_HOST_UNCONFIRMED'); return v; };
const fields = { identity: 'identity.md', agentsMd: 'AGENTS.md' };

async function byId(sdk, agentId, optional = false) {
  const { agents } = ok(await sdk.agents.list({ lifecycle: 'all' }));
  check(Array.isArray(agents), 'POOL_INSTANCE_UNCONFIRMED');
  const matches = agents.filter(a => a?.id === agentId);
  if (optional && matches.length === 0) return null;
  const a = matches[0];
  check(matches.length === 1 && visible(a) && visible(a.plugin) && a.plugin.kind === 'role'
    && a.plugin.roleId === 'worker' && a.state === 'active' && a.deletedAt == null, 'POOL_INSTANCE_UNCONFIRMED');
  return a;
}

async function ownedProfile(sdk, agentId) {
  const { profile } = ok(await sdk.agents.profile({ agentId, scope: 'own' }));
  check(profile?.id === agentId && visible(profile), 'POOL_INSTANCE_UNCONFIRMED');
  return profile;
}

async function persona(sdk, agentId, key, expected, initialize, guard) {
  const ref = { kind: 'agent', name: agentId, path: fields[key] };
  const saved = ok(await sdk.resources.read(ref));
  const digest = sha(resourceBytes(saved.content));
  if (digest === expected.digest) return;
  check(initialize && saved.version && typeof saved.version === 'object' && Object.keys(saved.version).length,
    'POOL_PERSONA_UNCONFIRMED');
  guard();
  const update = ok(await sdk.resources.writeExpectedVersion(ref, expected.value, saved.version));
  check(update.version && sha(resourceBytes(ok(await sdk.resources.read(ref)).content)) === expected.digest, 'POOL_PERSONA_UNCONFIRMED');
}

async function inspectResearcher(sdk, selection, { refinement = false }) {
  const { agentId, model, prompts } = selection;
  check(/^hmr-[a-f0-9]{40}$/.test(agentId) && prompts, 'POOL_INSTANCE_UNCONFIRMED');
  await byId(sdk, agentId);
  const [profile, config] = await Promise.all([
    ownedProfile(sdk, agentId),
    sdk.agents.config({ agentId, scope: 'own' }).then(v => ok(v).config),
    ...Object.keys(fields).map(key => persona(sdk, agentId, key, { digest: prompts[key] }, false)),
  ]);
  check(profile.memoryPolicy?.enabled === false
    && config?.models?.chat?.provider === model.provider && config.models.chat.id === model.id
    && config?.agent?.latinName === selection.romanName, 'POOL_INSTANCE_UNCONFIRMED');
  await byId(sdk, agentId);
  const enabled = config.extensions?.app?.[app];
  const status = { role: 'worker', agentId, appEnabled: enabled?.enabled !== false,
    resolvedMode: config.tool_call_mode, disabledTools: researchAppToolNames('worker', { refinement, privatePool: true })
      .filter(name => (enabled?.tools?.[name] ?? enabled?.tools?.[researchOperations[name]]) === false) };
  return { status, config };
}

export async function researcherStatus(sdk, selection, options = {}) {
  return (await inspectResearcher(sdk, selection, options)).status;
}

export async function prepareResearcher(sdk, { projectId, profile, assertAdmission, refinement = false }) {
  const store = createContextStore(sdk.dataDir);
  contextId(projectId);
  assertAdmission();
  const { profileId, romanName, model, thinkingLevel } = profile;
  check(isResearcherId(profileId), 'POOL_UNKNOWN_PROFILE');
  const names = { name: profile.displayName.trim(), latinName: romanName, latinNameSource: 'user' };
  validateWorkerSelection({ model, ...(thinkingLevel && { thinkingLevel }) }, ok(await sdk.models.listAvailable()).models);
  const body = researcherPrompts(profile);
  const prompts = Object.fromEntries(Object.entries(body).map(([key, value]) => [key, sha(value)]));
  const hash = sha(JSON.stringify([projectId, profileId, romanName, model.provider, model.id, thinkingLevel, prompts]));
  const agentId = 'hmr-' + hash.slice(0, 40);
  const path = `${POOL_ROOT}/instances/${agentId}.json`;
  const marker = { schemaVersion: 1, projectId, profileId, agentId, hash };
  const selection = { role: 'worker', source: 'private-pool', instanceState: 'active', agentId, model, romanName, prompts,
    ...(thinkingLevel && { thinkingLevel }) };
  const prior = await store.readJson(path).catch(e => { if (e.code !== 'ENOENT') throw e; return null; });
  if (prior) {
    check(Object.entries(marker).every(([key, value]) => prior[key] === value), 'POOL_INSTANCE_UNCONFIRMED');
    check(['creating', 'initializing', 'ready'].includes(prior.state), 'POOL_CREATION_UNCONFIRMED');
  } else {
    check(!await byId(sdk, agentId, true), 'POOL_INSTANCE_UNCONFIRMED');
    assertAdmission();
    await store.write(path, JSON.stringify({ ...marker, state: 'creating' }));
    try { assertAdmission(); }
    catch (error) { await store.remove(path); throw error; }
    const { agent } = ok(await sdk.agents.createFromRole({ id: agentId, roleId: 'worker', name: names.name, importMemory: false }));
    check(agent?.id === agentId && agent.roleId === 'worker', 'POOL_INSTANCE_UNCONFIRMED');
  }
  if (prior?.state !== 'ready') {
    check(await byId(sdk, agentId, true), 'POOL_CREATION_UNCONFIRMED');
    if (prior) await ownedProfile(sdk, agentId);
    if (prior?.state !== 'initializing') await store.write(path, JSON.stringify({ ...marker, state: 'initializing' }), true);
    await byId(sdk, agentId);
    assertAdmission();
    ok(await sdk.agents.update({ agentId, memoryPolicy: { enabled: false } }));
    assertAdmission();
    ok(await sdk.agents.updateConfig({ agentId, partial: { agent: names, tool_call_mode: 'full',
      models: { chat: model, ...(thinkingLevel && { chat_thinking_level: thinkingLevel }) } } }));
    for (const [key, value] of Object.entries(body)) {
      await persona(sdk, agentId, key, { digest: prompts[key], value }, true, assertAdmission);
    }
  }
  const { status, config } = await inspectResearcher(sdk, selection, { refinement });
  check(status.appEnabled && !status.disabledTools.length && status.resolvedMode === 'full', 'ROLE_TOOLS_DISABLED');
  assertAdmission();
  if (prior?.state !== 'ready') {
    await store.write(path, JSON.stringify({ ...marker, state: 'ready' }), true);
  } else if (config.agent.name !== names.name || config.agent.latinNameSource !== names.latinNameSource) {
    ok(await sdk.agents.updateConfig({ agentId, partial: { agent: names } }));
  }
  return selection;
}
