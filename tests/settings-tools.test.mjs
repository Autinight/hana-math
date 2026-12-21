import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { padStrictNullableFields, validateStrictJsonSchemaValue } from '../packages/hana-math/action-registry.mjs';
import { objectiveProjects } from './helpers/horizons-projects.mjs';
import { createHorizonAccess } from '../packages/hana-math/horizons/access.mjs';
import { createHorizonArchive } from '../packages/hana-math/horizons/archive.mjs';
import { createPaperCompileService } from '../packages/hana-math/paper-compile-service.mjs';
import { ALL_ROLE_IDS, profileService } from '../packages/hana-math/profile-service.mjs';
import { createPrivatePool } from '../packages/hana-math/private-pool.mjs';
import { registerSettingsTool } from '../packages/hana-math/settings-tools.mjs';

const ordinary = { sessionPath: 'ordinary-session' }, director = { sessionPath: 'director-session' };
const assistant = id => ({ id, name: id, visibility: 'public', state: 'active', ownerPluginId: null, secret: 'NOT_PUBLIC' });
const model = { provider: 'host', id: 'synthetic' };
const avatar = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aMiwAAAAASUVORK5CYII=', 'base64');
const texPath = path.resolve('/synthetic/texlive/bin/pdflatex');
const storage = () => {
  const items = new Map();
  return { async get(key, fallback) { return items.get(key) ?? fallback; }, async set(key, value) { items.set(key, value); } };
};

async function fixture(t) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'math-settings-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const agents = [assistant('one'), assistant('two'), { ...assistant('hana-math-main'), visibility: 'plugin_private',
    ownerPluginId: 'hana-math', plugin: { ownerPluginId: 'hana-math', visibility: 'plugin_private', kind: 'role', roleId: 'main' } }];
  const roles = ALL_ROLE_IDS.map(roleId => ({ roleId, appId: 'hana-math', agent: { name: roleId },
    prompts: { identity: 'Template', agents: 'Instructions' } }));
  const config = { agent: { name: 'Main' }, models: { chat: model }, apiKey: 'NOT_PUBLIC' };
  const docs = new Map(['AGENTS.md', 'identity.md'].map(name => [name, { content: name, version: { sequence: 1 } }]));
  const files = new Map(), stores = new Map(agents.map(agent => [agent.id, storage()]));
  const tools = [], staged = [], reads = [], allowed = new Set([ordinary, director]);
  const sdk = {
    dataDir, tools: { async register(tool) { tools.push(tool); } },
    storage: { global: storage(), agent: id => stores.get(id) },
    roles: { async list() { return { roles }; }, async get({ roleId }) { return { role: roles.find(r => r.roleId === roleId) }; } },
    models: { async listAvailable() { return { models: [{ ...model, thinkingLevels: ['high'], apiKey: 'NOT_PUBLIC' }] }; } },
    agents: {
      async list() { return { agents }; }, async config() { return { config }; },
      async updateConfig({ partial }) { Object.assign(config.models, partial.models); return { config }; },
      async update({ name }) { config.agent.name = name; return { ok: true }; },
    },
    resources: {
      async stage(input) {
        staged.push(input);
        const fileId = `file-${staged.length}`;
        files.set(fileId, await fs.readFile(input.path));
        return { resource: { kind: 'session-file', fileId, sessionId: 'current', secret: 'NOT_PUBLIC' }, file: { path: 'NOT_PUBLIC' } };
      },
      async stat(ref) {
        if (ref.kind === 'agent') return { exists: true, isDirectory: false, version: docs.get(ref.path).version };
        return { exists: files.has(ref.fileId), isDirectory: false, version: { size: files.get(ref.fileId)?.length } };
      },
      async read(ref) {
        if (ref.kind === 'agent') return docs.get(ref.path);
        reads.push(ref);
        return { content: files.get(ref.fileId).toJSON() };
      },
      async writeExpectedVersion(ref, content, version) {
        const file = docs.get(ref.path);
        if (file.version.sequence !== version.sequence) return { conflict: true };
        const updated = { content, version: { sequence: version.sequence + 1 } };
        docs.set(ref.path, updated);
        return updated;
      },
    },
  };
  await sdk.storage.global.set('profile.role.main', { agentId: 'hana-math-main' });
  const projects = { async authorizeOperator(context) {
    if (!allowed.has(context)) throw Object.assign(new Error('NOT_PUBLIC'), { code: 'PROJECT_OPERATOR_DENIED' });
    return { role: 'operator', agentId: 'session-' + (context === ordinary ? 'a' : 'b').repeat(24) };
  } };
  await objectiveProjects(dataDir, pin.projectId);
  const horizons = { access: createHorizonAccess(sdk), archive: createHorizonArchive(sdk), proofArtifacts: {} };
  const profiles = profileService(sdk);
  const texCompiler = createPaperCompileService(sdk, {
    async resolveExecutable(candidates) { return { path: candidates.length === 1 ? candidates[0] : texPath }; },
    async execCompiler(command, args, { cwd }) {
      if (command !== texPath) return { exitCode: 1, stderr: 'NOT_PUBLIC' };
      await fs.writeFile(path.join(cwd, 'main.log'), 'This is pdfTeX, synthetic\nOutput written on main.pdf (1 page).\nNOT_PUBLIC');
      await fs.writeFile(path.join(cwd, 'main.fls'), `PWD ${cwd}\nINPUT main.tex\nOUTPUT main.pdf\n`);
      await fs.writeFile(path.join(cwd, 'main.pdf'), '%PDF-1.7\n%%EOF\n');
      return { exitCode: 0 };
    },
  });
  await registerSettingsTool(sdk, { projects, horizons, profiles, texCompiler });
  assert.deepEqual(tools.map(tool => tool.name), ['math_settings']);
  const [tool] = tools;
  async function call(input, context = ordinary) {
    const reply = await tool.execute({ ...input, context });
    assert.doesNotMatch(JSON.stringify(reply), /NOT_PUBLIC|credentialHash|callToken/);
    assert.deepEqual(JSON.parse(reply.content[0].text), reply.details);
    return reply;
  }
  async function run(input, context) {
    const padded = padStrictNullableFields(input, tool.parameters);
    const { errors } = validateStrictJsonSchemaValue(padded, tool.parameters);
    assert.deepEqual(errors, []);
    const reply = await call(padded, context);
    assert.ok(!reply.isError, JSON.stringify(reply.details));
    return reply.details;
  }
  return { sdk, allowed, files, reads, staged, tool, run, call, profiles, horizons, projects };
}

function denied(reply, code) {
  assert.equal(reply.isError, true);
  assert.equal(reply.details.error.code, code);
}

test('math_settings authorizes the Host context before every action and rejects injected or wrong-action fields', async t => {
  const { tool, call, reads, staged, projects } = await fixture(t);
  assert.equal(tool.parameters.additionalProperties, false);
  assert.deepEqual(tool.parameters.required, Object.keys(tool.parameters.properties));
  for (const action of tool.parameters.properties.action.enum) {
    denied(await call({ action, actor: 'user' }, { ...ordinary }), 'PROJECT_OPERATOR_DENIED');
  }
  for (const raw of [{ action: 'get', sessionId: 'other' }, { action: 'backup', callToken: 'bogus' },
    { action: 'restore', fileId: '../file' }, { action: 'restore', path: '/tmp/backup.json' },
    { action: 'restore', fileId: 'valid', sessionPath: 'other' }, { action: 'bind_director', agentId: 'one' },
    { action: 'bind_director', agentId: null, expectedRevision: 0 }, { action: 'unbind_director', agentId: 'one', expectedRevision: 0 },
    { action: 'get_role', roleId: 'one' }, { action: 'save_role', roleId: 'main', revision: 'r', changes: {} },
    { action: 'save_role', roleId: 'main', revision: 'r', changes: { apiKey: 'secret' } },
    { action: 'save_tex', compilerPath: null }, { action: 'test_tex', sourceBytes: 'untrusted' }]) {
    denied(await call(raw), 'SETTINGS_INVALID_INPUT');
  }
  assert.deepEqual([reads, staged], [[], []]);
  projects.authorizeOperator = async () => { throw Object.assign(new Error('NOT_PUBLIC'), { code: 'HORIZONS_REVISION_CONFLICT' }); };
  const rejected = await call({ action: 'unbind_director', expectedRevision: 0 });
  assert.equal(rejected.isError, true);
  assert.equal(rejected.details.error.details, undefined);
});

test('ordinary and Director sessions share the panel roster, revision conflicts and offline unbind', async t => {
  const { sdk, run, call, horizons } = await fixture(t);
  const panel = await run({ action: 'get' });
  assert.deepEqual(panel.roles.items.map(row => row.id), ['main', 'refiner', 'worker', 'verifier']);
  assert.deepEqual([...panel.roles.items, ...panel.paperRoles.items].map(row => row.id), ALL_ROLE_IDS);
  assert.deepEqual(panel.director, { agents: [{ id: 'one', name: 'one' }, { id: 'two', name: 'two' }], agentId: null, revision: 0 });
  assert.equal(panel.tex.mode, 'auto');
  denied(await call({ action: 'bind_director', agentId: 'hana-math-main', expectedRevision: 0 }), 'HORIZONS_ACCESS_DENIED');
  const first = await run({ action: 'bind_director', agentId: 'one', expectedRevision: 0 });
  assert.equal(first.agentId, 'one');
  const changed = await run({ action: 'bind_director', agentId: 'two', expectedRevision: first.revision }, director);
  assert.equal(changed.agentId, 'two');
  const stale = await call({ action: 'unbind_director', expectedRevision: first.revision });
  denied(stale, 'HORIZONS_REVISION_CONFLICT');
  assert.deepEqual(stale.details.error.details, { agentId: 'two', revision: 2 });
  sdk.agents.list = async () => { throw new Error('NOT_PUBLIC'); };
  assert.deepEqual(await run({ action: 'unbind_director', expectedRevision: 2 }, director), { agents: [], agentId: null, revision: 3 });
  assert.deepEqual((await run({ action: 'get' })).director, await horizons.access.settings());
});

test('missing Director settings do not hide the independent role and TeX sections', async t => {
  const { run, horizons } = await fixture(t);
  horizons.access.settings = async () => { throw Object.assign(new Error('NOT_PUBLIC'), { code: 'HORIZONS_UNAVAILABLE' }); };
  const panel = await run({ action: 'get' });
  assert.deepEqual(panel.director, { error: { code: 'HORIZONS_UNAVAILABLE' } });
  assert.equal(panel.tex.mode, 'auto');
  assert.deepEqual([...panel.roles.items, ...panel.paperRoles.items].map(row => row.id), ALL_ROLE_IDS);
});

test('two concurrent Director changes at one binding revision have one winner', async t => {
  const { call, horizons } = await fixture(t);
  const replies = await Promise.all([ordinary, director].map((context, i) =>
    call({ action: 'bind_director', agentId: i ? 'two' : 'one', expectedRevision: 0 }, context)));
  assert.equal(replies.filter(r => r.isError).length, 1);
  const winner = replies.find(r => !r.isError).details;
  assert.deepEqual(winner, await horizons.access.settings());
  const conflict = replies.find(r => r.isError);
  denied(conflict, 'HORIZONS_REVISION_CONFLICT');
  assert.deepEqual(conflict.details.error.details, { agentId: winner.agentId, revision: 1 });
});

test('role edits use the original profile revision, preserve concurrent independent fields and reject conflicts', async t => {
  const { run, call, profiles, files } = await fixture(t);
  const get = { action: 'get_role', roleId: 'main' };
  const { editor } = await run(get);
  assert.equal(editor.identity, 'identity.md');
  assert.deepEqual(editor.models[0].thinkingLevels, ['high']);
  const other = await profiles.get('role', 'main');
  await profiles.save('role', 'main', { revision: other.revision, name: 'UI edit', latinName: '', model,
    identity: other.identity, agentsMd: other.agentsMd });
  const save = { action: 'save_role', roleId: 'main', revision: editor.revision };
  const conflict = await call({ ...save, changes: { name: 'stale edit' } }, director);
  denied(conflict, 'CONFLICT');
  assert.deepEqual(conflict.details.error.details.changedFields, ['name']);
  assert.ok(conflict.details.error.details.currentRevision);
  assert.notEqual(conflict.details.error.details.currentRevision, editor.revision);
  assert.doesNotMatch(JSON.stringify(conflict), /UI edit|identity.md|stale edit/);
  denied(await call({ ...save, changes: { model: { provider: 'host', id: 'not-in-directory' } } }), 'INVALID_MODEL');
  files.set('avatar', avatar);
  const saved = await run({ ...save, changes: { model, thinkingLevel: 'high', identity: 'New role', avatarFileId: 'avatar' } }, director);
  assert.equal(saved.editor.name, 'UI edit');
  assert.equal(saved.editor.identity, 'New role');
  assert.equal(saved.editor.avatarSource, 'math');
  assert.doesNotMatch(JSON.stringify(saved), /base64/);
  assert.equal((await profiles.get('role', 'main')).thinkingLevel, 'high');
  denied(await call({ ...save, changes: { name: 'reuse revision' } }), 'CONFLICT');
  await run({ ...save, revision: saved.editor.revision, changes: { thinkingLevel: '' } });
  assert.equal((await run(get)).editor.thinkingLevel, null);
});

test('loss of operator access during an attachment read stops the avatar edit', async t => {
  const { run, call, sdk, allowed, files } = await fixture(t);
  const { editor } = await run({ action: 'get_role', roleId: 'main' });
  const read = sdk.resources.read;
  files.set('avatar', avatar);
  sdk.resources.read = async ref => {
    if (ref.kind === 'session-file') allowed.delete(ordinary);
    return read(ref);
  };
  denied(await call({ action: 'save_role', roleId: 'main', revision: editor.revision,
    changes: { avatarFileId: 'avatar' } }), 'PROJECT_OPERATOR_DENIED');
  assert.equal((await run({ action: 'get_role', roleId: 'main' }, director)).editor.avatarSource, editor.avatarSource);
});

test('partial role saves report fields already applied and require a fresh revision', async t => {
  const { run, call, sdk } = await fixture(t);
  const { editor } = await run({ action: 'get_role', roleId: 'main' });
  sdk.resources.writeExpectedVersion = async () => { throw new Error('NOT_PUBLIC'); };
  const change = { action: 'save_role', roleId: 'main', revision: editor.revision, changes: { name: 'Edited', identity: 'New' } };
  const partial = await call(change);
  denied(partial, 'PARTIAL_SAVE');
  assert.deepEqual(partial.details.error.applied, ['name']);
  denied(await call(change), 'CONFLICT');
  const current = await run({ action: 'get_role', roleId: 'main' });
  assert.equal(current.editor.name, 'Edited');
  assert.equal(current.editor.identity, editor.identity);
});

test('TeX save, auto reset and non-persistent test use the compiler service and never echo host logs', async t => {
  const { run, call } = await fixture(t);
  denied(await call({ action: 'save_tex', compilerPath: '/bin/sh' }), 'PAPER_COMPILE_PATH_INVALID');
  const saved = await run({ action: 'save_tex', compilerPath: texPath }, director);
  assert.equal(saved.tex.mode, 'custom');
  const result = await run({ action: 'test_tex' });
  assert.equal(result.ok, true);
  assert.equal(result.version, 'This is pdfTeX, synthetic');
  assert.equal(result.pdfBytes, Buffer.byteLength('%PDF-1.7\n%%EOF\n'));
  denied(await call({ action: 'test_tex', compilerPath: path.resolve('/other/texlive/bin/pdflatex') }), 'PAPER_COMPILE_TEX_ERROR');
  assert.equal((await run({ action: 'get_tex' })).tex.configuredPath, texPath);
  assert.equal((await run({ action: 'save_tex', compilerPath: '' })).tex.mode, 'auto');
});

const pin = { projectId: 'project-synthetic', factId: '0123456789abcdef' };
const statement = '合成主张 x ≥ 0';
async function populate(archive) {
  return archive.write({ role: 'director', agentId: 'one' }, { action: 'create', kind: 'inspiration', body: statement,
    claims: [{ statement, proofs: [pin] }], idempotencyKey: 'synthetic-1' });
}

async function staff(sdk, romanName) {
  const pool = createPrivatePool(sdk);
  const operator = { actor: 'operator', guard() {}, async recheck() {} };
  const profile = await pool.saveProfile({ expectedRevision: 0, changes: { romanName, displayName: romanName, model } }, operator);
  await pool.authorize({ projectId: pin.projectId, researchers: [romanName], capacity: 2, expectedRevision: 0 }, operator);
  return { profile, roster: () => pool.roster(pin.projectId, { operator: true }) };
}

test('backup stages only the math archive; session-file restore rechecks live evidence and never overwrites the archive or binding', async t => {
  const { run, call, files, staged, horizons, sdk } = await fixture(t);
  const source = await staff(sdk, 'Iris');
  denied(await call({ action: 'get_role', roleId: source.profile.profileId }), 'SETTINGS_INVALID_INPUT');
  assert.doesNotMatch(JSON.stringify(await run({ action: 'get_role', roleId: 'worker' })), /Iris/);
  const { inspirationId } = await populate(horizons.archive);
  await run({ action: 'bind_director', agentId: 'two', expectedRevision: 0 });
  const transfer = await run({ action: 'backup' }, director);
  assert.deepEqual(transfer.resource, { kind: 'session-file', fileId: 'file-1', sessionId: 'current' });
  assert.doesNotMatch(JSON.stringify(transfer), /合成主张|records|path/);
  assert.equal(staged[0].deliverAs, 'attachment');
  assert.equal(staged[0].mime, 'application/json');
  const bytes = files.get(transfer.fileId);
  assert.equal(bytes.length, transfer.bytes);
  assert.deepEqual(JSON.parse(bytes), await horizons.archive.backup());
  assert.doesNotMatch(bytes.toString(), /credential|sessionPath|callToken|"two"|Iris|profileId/);
  await assert.rejects(fs.stat(staged[0].path), { code: 'ENOENT' });
  const restore = { action: 'restore', fileId: transfer.fileId };
  denied(await call(restore, director), 'HORIZONS_ARCHIVE_NOT_EMPTY');
  const target = await fixture(t);
  const destination = await staff(target.sdk, 'Sage');
  const priorRoster = await destination.roster();
  const binding = await target.run({ action: 'bind_director', agentId: 'one', expectedRevision: 0 });
  target.files.set(transfer.fileId, bytes);
  const observed = [];
  target.horizons.proofArtifacts.factEvidence = async (input, policy) => {
    observed.push([input, policy]);
    const sha256 = 'a'.repeat(64);
    return { ...pin, statement, sha256, proofManifest: { closureFactIds: [pin.factId], factDigests: { [pin.factId]: sha256 } },
      currentValidity: { status: 'valid' } };
  };
  assert.deepEqual(await target.run(restore), { restored: 1, needsReview: 0 });
  assert.deepEqual(observed, [[pin, { requireProvenance: true }]]);
  assert.equal((await target.horizons.archive.read({ role: 'user' }, { action: 'get', inspirationId })).body, statement);
  assert.deepEqual(await target.horizons.access.settings(), binding);
  assert.deepEqual(await destination.roster(), priorRoster);
  assert.deepEqual(target.reads, [{ kind: 'session-file', fileId: transfer.fileId, sessionPath: ordinary.sessionPath }]);
  const missing = await fixture(t);
  missing.files.set(transfer.fileId, bytes);
  missing.horizons.proofArtifacts.factEvidence = async () => { throw new Error('NOT_PUBLIC'); };
  assert.deepEqual(await missing.run(restore, director), { restored: 1, needsReview: 1 });
  assert.deepEqual((await createPrivatePool(missing.sdk).settings()).people, []);
});

test('restore refuses invalid, oversized or no longer authorized data; failed staging never claims delivery', async t => {
  const { call, files, reads, sdk, horizons, allowed } = await fixture(t);
  sdk.resources.stage = async () => ({ ok: false, resource: { kind: 'session-file', fileId: 'fake', sessionId: 's' } });
  denied(await call({ action: 'backup' }), 'SETTINGS_STAGE_UNCONFIRMED');
  sdk.resources.stage = async () => { throw Object.assign(new Error('NOT_PUBLIC'), { code: 'APP_CAPABILITY_DENIED' }); };
  denied(await call({ action: 'backup' }), 'APP_CAPABILITY_DENIED');
  files.set('oversized', { length: 16 * 1024 * 1024 + 1 });
  denied(await call({ action: 'restore', fileId: 'oversized' }), 'HORIZONS_INPUT_TOO_LARGE');
  assert.equal(reads.length, 0);
  files.set('corrupt', Buffer.from('{"bad":"NOT_PUBLIC"}'));
  denied(await call({ action: 'restore', fileId: 'corrupt' }), 'HORIZONS_INVALID_BACKUP');
  const sourceDir = await fs.mkdtemp(path.join(sdk.dataDir, 'source-'));
  await objectiveProjects(sourceDir, pin.projectId);
  const source = createHorizonArchive({ dataDir: sourceDir });
  await populate(source);
  const backup = await source.backup();
  files.set('resigned', Buffer.from(JSON.stringify({ ...backup, checksum: '0'.repeat(64) })));
  denied(await call({ action: 'restore', fileId: 'resigned' }), 'HORIZONS_INVALID_BACKUP');
  files.set('backup', Buffer.from(JSON.stringify(backup)));
  horizons.proofArtifacts.factEvidence = async () => { allowed.delete(ordinary); };
  denied(await call({ action: 'restore', fileId: 'backup' }), 'HORIZONS_DENIED');
  assert.deepEqual((await horizons.archive.backup()).state.records, {});
});
