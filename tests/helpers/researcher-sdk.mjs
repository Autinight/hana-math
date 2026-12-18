// Software-only SDK resources for tests. No claim of Host permissions.
import assert from 'node:assert/strict';
export function installResearcherFixture(sdk, agents) {
  const configs = new Map(), resources = new Map(), profiles = new Map(), created = [];
  const config = sdk.agents.config;
  const key = ref => ref.name + '/' + ref.path;
  function put(id, name, content) {
    resources.set(id + '/' + name, { content, version: { sequence: 1 + (resources.get(id + '/' + name)?.version.sequence ?? 0) } });
  }
  Object.assign(sdk.agents, {
    async createFromRole(input) {
      assert.equal(input.importMemory, false);
      assert.equal(input.roleId, 'worker');
      assert.match(input.id, /^hmr-[a-f0-9]{40}$/);
      assert.ok(!agents.some(a => a.id === input.id));
      created.push(input);
      const agent = { id: input.id, name: input.name, visibility: 'plugin_private', ownerPluginId: 'hana-math',
        state: 'active', deletedAt: null, plugin: { visibility: 'plugin_private', ownerPluginId: 'hana-math', kind: 'role', roleId: 'worker' } };
      agents.push(agent);
      configs.set(input.id, { agent: { name: input.name } });
      profiles.set(input.id, { ...agent, memoryPolicy: { enabled: true }, experiencePolicy: { enabled: false } });
      for (const file of ['identity.md', 'AGENTS.md']) put(input.id, file, 'template');
      return { agent: { ...agent, roleId: 'worker' } };
    },
    async update({ agentId, memoryPolicy }) { assert.ok(profiles.has(agentId)); profiles.get(agentId).memoryPolicy = memoryPolicy; return { ok: true }; },
    async profile({ agentId }) { return { profile: structuredClone(profiles.get(agentId)) }; },
    async config(input) {
      return configs.has(input.agentId) ? { config: structuredClone(configs.get(input.agentId)) } : config(input);
    },
    async updateConfig({ agentId, partial }) {
      const current = configs.get(agentId), patch = structuredClone(partial);
      assert.ok(current);
      configs.set(agentId, { ...current, ...patch, agent: { ...current.agent, ...patch.agent } });
      return { ok: true };
    },
  });
  Object.assign(sdk.resources, {
    async read(ref) { assert.equal(ref.kind, 'agent'); return structuredClone(resources.get(key(ref))); },
    async writeExpectedVersion(ref, value, version) {
      const previous = resources.get(key(ref)); assert.deepEqual(version, previous.version);
      put(ref.name, ref.path, value); return { version: resources.get(key(ref)).version };
    },
  });
  return { configs, profiles, created, resources, put };
}
