import { randomUUID } from 'node:crypto';
import { defineActionTool } from './action-registry.mjs';
import { createContextStore } from './context-service.mjs';
import { isOperator } from './horizons/actors.mjs';
import { checkEvidence } from './horizons/evidence.mjs';
import { loadPanel } from './panel-service.mjs';
import { ALL_ROLE_IDS, ProfileError, resourceBytes } from './profile-service.mjs';

const backupLimit = 16 * 1024 * 1024;
const text = (maxLength, minLength = 1) => ({ type: 'string', minLength, maxLength });
const fileId = { ...text(256), pattern: '^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$' };
const settings = defineActionTool({
  name: 'math_settings',
  description: 'External assistants, including Director. get lists Math roles, TeX and director.agents. Bind or replace with agentId and expectedRevision from director.revision; unbind with expectedRevision alone. get_role before save_role. backup delivers a Horizons JSON attachment; restore only a trusted current-session fileId into an empty archive. Does not transfer bindings.',
  properties: {
    agentId: { ...text(64), description: 'Target public assistant for bind_director.' },
    expectedRevision: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER - 1 },
    roleId: { type: 'string', enum: ALL_ROLE_IDS },
    revision: { ...text(96), description: 'editor.revision from get_role or save_role.' },
    changes: { type: 'object', additionalProperties: false,
      description: 'Changed role fields only. Presets require a model from editor.models. Empty thinkingLevel resets to model default. avatarFileId is a session PNG/JPEG/WebP up to 512 KiB.',
      properties: {
        name: text(128), latinName: text(128, 0), thinkingLevel: text(128, 0), avatarFileId: fileId,
        model: { type: 'object', additionalProperties: false, required: ['provider', 'id'], properties: { provider: text(256), id: text(512) } },
        identity: text(131072, 0), agentsMd: text(131072, 0),
      } },
    compilerPath: { ...text(4096, 0), description: 'Absolute TeX compiler path or empty string for auto. test_tex without a path tests saved settings without changing them.' },
    fileId,
  },
  actions: {
    get: { sideEffects: false },
    bind_director: { required: ['agentId', 'expectedRevision'] },
    unbind_director: { required: ['expectedRevision'] },
    get_role: { required: ['roleId'], sideEffects: false },
    save_role: { required: ['roleId', 'revision', 'changes'] },
    get_tex: { sideEffects: false }, save_tex: { required: ['compilerPath'] }, test_tex: { optional: ['compilerPath'] },
    backup: {}, restore: { required: ['fileId'] },
  },
});

const reply = (details, isError = false) => ({ content: [{ type: 'text', text: JSON.stringify(details) }], details, ...(isError ? { isError } : {}) });
const fail = code => { throw Object.assign(new Error(code), { code }); };
const withoutAvatar = ({ avatarUrl, ...data }) => data;

function safeCode(error) {
  const code = error?.code;
  if (typeof code !== 'string') return 'SETTINGS_UNAVAILABLE';
  if (error instanceof ProfileError || /^(?:HORIZONS|SETTINGS|PAPER_COMPILE|PROJECT_OPERATOR)_[A-Z0-9_]{1,72}$/.test(code)
    || ['CALLER_UNBOUND', 'PROJECT_OWNER_DENIED', 'TEX_SETTINGS_READ_FAILED', 'APP_CAPABILITY_DENIED',
      'CAPABILITY_DENIED', 'FORBIDDEN', 'PERMISSION_DENIED'].includes(code)) return code;
  return 'SETTINGS_UNAVAILABLE';
}

function texResult({ logExcerpt, error, ...result }) {
  return { ...result, error: error ? { code: safeCode(error) } : null };
}

async function readAttachment(sdk, context, id, limit, tooLarge) {
  const ref = { kind: 'session-file', fileId: id, sessionPath: context.sessionPath };
  const stat = await sdk.resources.stat(ref);
  const size = stat?.version?.size ?? stat?.size;
  if (stat?.exists !== true || stat.error || stat.ok === false || stat.isDirectory || !Number.isSafeInteger(size) || size < 0) fail('SETTINGS_FILE_UNAVAILABLE');
  if (size > limit) fail(tooLarge);
  const read = await sdk.resources.read(ref);
  if (!read || read.error || read.ok === false) fail('SETTINGS_FILE_UNAVAILABLE');
  const bytes = resourceBytes(read.content);
  if (bytes.length > limit) fail(tooLarge);
  if (bytes.length !== size) fail('SETTINGS_FILE_CHANGED');
  return bytes;
}

async function stageBackup(sdk, archive, context, guard) {
  const backup = await archive.backup();
  const json = JSON.stringify(backup);
  const bytes = Buffer.byteLength(json);
  if (bytes > backupLimit) fail('HORIZONS_INPUT_TOO_LARGE');
  const store = createContextStore(sdk.dataDir);
  const name = `horizons/backup-${randomUUID()}.json`;
  await store.write(name, json);
  try {
    await guard();
    const receipt = await sdk.resources.stage({ path: store.absolute(name), name: 'hana-math-horizons.json', mime: 'application/json', deliverAs: 'attachment' });
    const resource = receipt?.resource;
    if (receipt?.error || receipt?.ok === false || resource?.kind !== 'session-file'
      || typeof resource.sessionId !== 'string' || !resource.sessionId.trim() || (context.sessionId != null && context.sessionId !== resource.sessionId)
      || typeof resource.fileId !== 'string' || resource.fileId.length > fileId.maxLength || !new RegExp(fileId.pattern).test(resource.fileId)) fail('SETTINGS_STAGE_UNCONFIRMED');
    return { fileId: resource.fileId, resource: { kind: 'session-file', fileId: resource.fileId, sessionId: resource.sessionId },
      bytes, checksum: backup.checksum };
  } finally {
    await store.remove(name).catch(() => {});
  }
}

export async function registerSettingsTool(sdk, { projects, horizons, texCompiler, profiles }) {
  await sdk.tools.register({ name: settings.name, description: settings.description, parameters: settings.strictSchema,
    async execute({ context, ...raw }) {
      let caller;
      const guard = async () => {
        const actor = await projects.authorizeOperator(context);
        if (!isOperator(actor) || (caller && caller !== actor.agentId)) fail('PROJECT_OPERATOR_DENIED');
        caller = actor.agentId;
      };
      try {
        await guard();
        const { action, ...input } = settings.validateAndStrip(raw, { checkActionRequired: true, errorCode: 'SETTINGS_INVALID_INPUT' });
        switch (action) {
          case 'get': {
            const [panel, director] = await Promise.all([
              loadPanel(sdk, texCompiler, profiles),
              horizons.access.settings().catch(cause => ({ error: { code: safeCode(cause) } })),
            ]);
            for (const section of [panel.roles, panel.paperRoles]) if (section) section.items = section.items.map(withoutAvatar);
            return reply({ ...panel, tex: texResult(panel.tex), director });
          }
          case 'bind_director': case 'unbind_director': {
            try {
              return reply(await horizons.access.bind({ agentId: input.agentId ?? null, expectedRevision: input.expectedRevision }));
            } catch (cause) {
              if (cause?.code !== 'HORIZONS_REVISION_CONFLICT') throw cause;
              const current = await horizons.access.settings().catch(() => null);
              if (!current) throw cause;
              return reply({ error: { code: cause.code, details: { agentId: current.agentId, revision: current.revision } } }, true);
            }
          }
          case 'get_role':
            return reply({ editor: withoutAvatar(await profiles.get('role', input.roleId)) });
          case 'save_role': {
            if (!Object.keys(input.changes).length) fail('SETTINGS_INVALID_INPUT');
            const { avatarFileId, ...changes } = input.changes;
            if (avatarFileId) {
              const bytes = await readAttachment(sdk, context, avatarFileId, 512 * 1024, 'SETTINGS_AVATAR_TOO_LARGE');
              await guard();
              const type = bytes[0] === 137 ? 'png' : bytes[0] === 255 ? 'jpeg' : 'webp';
              changes.avatarDataUrl = `data:image/${type};base64,${bytes.toString('base64')}`;
            }
            const editor = await profiles.save('role', input.roleId, { revision: input.revision, ...changes }, { partial: true });
            return reply({ editor: withoutAvatar(editor) });
          }
          case 'get_tex': return reply({ tex: texResult(await texCompiler.getSettingsPanel()) });
          case 'save_tex': return reply({ tex: texResult(await texCompiler.saveSettings(input)) });
          case 'test_tex': {
            const result = texResult(await texCompiler.testCompiler(input));
            return reply(result, !result.ok);
          }
          case 'backup': return reply(await stageBackup(sdk, horizons.archive, context, guard));
          case 'restore': {
            const bytes = await readAttachment(sdk, context, input.fileId, backupLimit, 'HORIZONS_INPUT_TOO_LARGE');
            let payload;
            try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); }
            catch { fail('HORIZONS_INVALID_BACKUP'); }
            return reply(await horizons.archive.restore(payload, guard, row => checkEvidence(horizons.proofArtifacts, row)));
          }
        }
      } catch (cause) {
        const error = { code: safeCode(cause) };
        if (cause instanceof ProfileError && cause.applied) error.applied = cause.applied;
        if (cause instanceof ProfileError && cause.code === 'CONFLICT' && cause.details) error.details = cause.details;
        return reply({ error }, true);
      }
    },
  });
}
