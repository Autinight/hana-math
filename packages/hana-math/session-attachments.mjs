import { AVATAR_LIMIT, resourceBytes } from './profile-service.mjs';

export const sessionFileId = { type: 'string', minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$' };
const fail = code => { throw Object.assign(new Error(code), { code }); };

export async function readAttachment(sdk, context, id, limit, tooLarge) {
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

export async function readAvatarAttachment(sdk, context, fileId) {
  const bytes = await readAttachment(sdk, context, fileId, AVATAR_LIMIT, 'SETTINGS_AVATAR_TOO_LARGE');
  const type = bytes[0] === 137 ? 'png' : bytes[0] === 255 ? 'jpeg' : 'webp';
  return `data:image/${type};base64,${bytes.toString('base64')}`;
}
