import { AVATAR_LIMIT, resourceBytes } from './profile-service.mjs';

const fail = code => { throw Object.assign(new Error(code), { code }); };

export async function readAttachment(sdk, context, id, limit, tooLarge) {
  const ref = { kind: 'session-file', fileId: id, sessionPath: context.sessionPath };
  let stat, bytes;
  try { stat = await sdk.resources.stat(ref); }
  catch { fail('SETTINGS_FILE_UNAVAILABLE'); }
  const size = stat?.version?.size ?? stat?.size;
  if (stat?.exists !== true || stat.error || stat.ok === false || stat.isDirectory || !Number.isSafeInteger(size) || size < 0) fail('SETTINGS_FILE_UNAVAILABLE');
  if (size > limit) fail(tooLarge);
  try {
    const read = await sdk.resources.read(ref);
    if (read && !read.error && read.ok !== false) bytes = resourceBytes(read.content);
  } catch { fail('SETTINGS_FILE_UNAVAILABLE'); }
  if (!bytes) fail('SETTINGS_FILE_UNAVAILABLE');
  if (bytes.length > limit) fail(tooLarge);
  if (bytes.length !== size) fail('SETTINGS_FILE_CHANGED');
  return bytes;
}

export async function readAvatarAttachment(sdk, context, fileId) {
  const bytes = await readAttachment(sdk, context, fileId, AVATAR_LIMIT, 'SETTINGS_AVATAR_TOO_LARGE');
  const type = bytes[0] === 137 ? 'png' : bytes[0] === 255 ? 'jpeg' : 'webp';
  return `data:image/${type};base64,${bytes.toString('base64')}`;
}
