// Cross-check the two public host projections. Only trusted backend callers may
// opt into home; existing private-session callers retain the App namespace gate.
// Neither titles nor internal sessionKind grant authority.
const APP = 'hana-math';
const object = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value) => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f]/.test(value);
function invalid(message, sessionInfoReason) { return Object.assign(new Error(message), { code: 'SESSION_INFO_INVALID', sessionInfoReason }); }
function check(value, message, reason) { if (!value) throw invalid(message, reason); }
// Disk/list model metadata is optional, not the loaded session configuration.
// Preserve absence vs null without copying other session fields or invoking getters.
function modelFields(value) {
  return Object.fromEntries(['modelId', 'modelProvider'].map((key) => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    const result = !field ? { state: 'missing' }
      : !Object.hasOwn(field, 'value') ? { state: 'invalid' }
        : field.value === null ? { state: 'null', value: null }
          : text(field.value) && field.value.length <= 256 ? { state: 'value', value: field.value } : { state: 'invalid' };
    return [key, result];
  }));
}

export function readResearchSessionInfo(sdk, reference, options = { namespace: 'app' }) {
  return readSessionInfo(sdk, reference, options);
}

// Only the first send has a verified create receipt. The caller must still
// confirm the live tool selection by stable ID and the current assignment.
export function readOpeningWorkerSession(sdk, entry) {
  return readSessionInfo(sdk, { sessionId: entry.sessionId }, { namespace: 'app' }, entry);
}

async function readSessionInfo(sdk, reference, options, opening) {
  check(object(options) && Object.keys(options).length === 1 && Object.hasOwn(options, 'namespace')
    && ['app', 'home'].includes(options.namespace), 'An explicit supported namespace is required');
  const namespace = options.namespace, visibility = namespace === 'home' ? 'public' : 'plugin_private';
  check(object(reference) && Object.keys(reference).length === 1
    && (text(reference.sessionId) || text(reference.sessionPath))
    && Object.keys(reference).every((key) => key === 'sessionId' || key === 'sessionPath'), 'A host session reference is required');
  let timer;
  const work = (async () => {
    const result = await sdk.sessions.get(reference);
    const session = result?.session;
    check(object(result) && result.ok !== false && !result.error && (object(session) || opening && session === null),
      'Session get is unavailable',
      object(result) && result.ok !== false && !result.error && session === null ? 'get.missing' : 'get.invalid');
    // A newly created session may not be indexed yet. Check any visible row
    // against the bound receipt; don't manufacture a get or lifecycle result.
    const { sessionId, agentId, cwd } = session ?? opening;
    const path = session ? session.path : opening.sessionPath;
    const ownership = { ownerPluginId: APP, visibility, namespace };
    check(text(sessionId) && (!reference.sessionId || sessionId === reference.sessionId), 'Session ID mismatch', 'get.sessionId');
    if (session) for (const [key, expected] of Object.entries(ownership)) {
      check(session[key] === expected, `Session get does not confirm ${key}`, `get.${key}`);
    }
    for (const [key, value] of Object.entries({ agentId, cwd, path })) {
      check(text(value), `Session get lacks ${key}`, `get.${key}`);
      if (opening) check(value === opening[key === 'path' ? 'sessionPath' : key], `Created session changed ${key}`, `binding.${key}`);
    }
    const listed = await sdk.sessions.list({ scope: 'own', lifecycle: 'all', ownerPluginId: APP, agentId });
    check(object(listed) && listed.ok !== false && !listed.error && Array.isArray(listed.sessions), 'Session list is unavailable', 'list.invalid');
    // Count before filtering ownership: duplicate stable IDs, even foreign ones,
    // cannot be used to pick whichever row happens to agree with get.
    const matches = listed.sessions.filter((row) => row?.sessionId === sessionId);
    check(matches.length <= 1, 'Session stable ID is ambiguous', 'list.duplicate');
    if (opening) {
      check(!listed.sessions.some(row => row?.path === path && row.sessionId !== sessionId),
        'Session locator has a different stable ID', 'list.sessionId');
    }
    if (!session && !matches.length) return { sessionListEvidence: 'missing' };
    // A present get projection must still prove kind and activity without a list row.
    check(matches.length || opening && session.lifecycle === 'active' && session.kind === opening.kind,
      'Session stable ID is missing', 'list.missing');
    const row = matches[0] ?? session;
    let sessionListEvidence = matches.length ? 'matched' : 'missing';
    for (const [key, expected] of Object.entries({ ...ownership, agentId, cwd, path })) {
      // The get or create receipt already proves these optional list fields.
      if (['agentId', 'cwd', 'namespace'].includes(key) && row[key] == null) {
        sessionListEvidence = 'partial';
        continue;
      }
      check(row[key] === expected, `Session projections disagree on ${key}`, `list.${key}`);
    }
    check(Object.hasOwn(row, 'kind') && (row.kind === null || text(row.kind)), 'Session list lacks public kind', 'list.kind');
    check(['active', 'archived', 'deleted'].includes(row.lifecycle), 'Session list lacks public lifecycle', 'list.lifecycle');
    if (session) for (const key of ['kind', 'lifecycle']) check(!Object.hasOwn(session, key) || session[key] === row[key], `Session projections disagree on ${key}`, `list.${key}`);
    if (opening) {
      check(row.kind === opening.kind, 'Created session kind mismatch', 'binding.kind');
      check(row.lifecycle === 'active' && row.archivedAt == null && session?.archivedAt == null,
        'Created session is not active', 'binding.lifecycle');
      if (!session) return { sessionListEvidence };
    }
    const modelProjection = namespace === 'home' ? { get: modelFields(session), list: modelFields(row) } : null;
    if (modelProjection) for (const key of ['modelId', 'modelProvider']) {
      const left = modelProjection.get[key], right = modelProjection.list[key];
      if (left.state === 'invalid' || right.state === 'invalid'
        || left.state === 'value' && right.state === 'value' && left.value !== right.value) {
        throw Object.assign(invalid(`Session model projections are invalid or disagree on ${key}`), { modelProjection });
      }
    }
    return { sessionId, ...ownership, agentId, cwd, path, kind: row.kind, lifecycle: row.lifecycle,
      ...(opening && { sessionListEvidence }),
      ...(modelProjection ? { modelId: modelProjection.get.modelId.value ?? null,
        modelProvider: modelProjection.get.modelProvider.value ?? null, modelProjection } : {}) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Session identity lookup timed out'), { code: 'AUTHORITY_TIMEOUT' })), 10000);
    })]);
  } finally { clearTimeout(timer); }
}

/** O(1) hot-path check for an already bound active session (sessions.get only, no full sessions.list scan). */
export async function readFastSessionInfo(sdk, reference, options = { namespace: 'app' }) {
  check(object(options) && Object.keys(options).length === 1 && Object.hasOwn(options, 'namespace')
    && ['app', 'home'].includes(options.namespace), 'An explicit supported namespace is required');
  const namespace = options.namespace, visibility = namespace === 'home' ? 'public' : 'plugin_private';
  check(object(reference) && Object.keys(reference).length === 1
    && (text(reference.sessionId) || text(reference.sessionPath))
    && Object.keys(reference).every((key) => key === 'sessionId' || key === 'sessionPath'), 'A host session reference is required');
  let timer;
  const work = (async () => {
    const result = await sdk.sessions.get(reference);
    const session = result?.session;
    check(object(result) && result.ok !== false && !result.error && object(session), 'Session get is unavailable');
    check(text(session.sessionId) && (!reference.sessionId || session.sessionId === reference.sessionId)
      && session.ownerPluginId === APP && session.visibility === visibility && session.namespace === namespace
      && text(session.agentId) && text(session.cwd) && text(session.path), 'Session get does not prove an owned App session');
    if (Object.hasOwn(session, 'lifecycle')) check(session.lifecycle === 'active', 'Session is not active');
    if (Object.hasOwn(session, 'kind')) check(session.kind === null || text(session.kind), 'Session kind is invalid');
    return { sessionId: session.sessionId, ownerPluginId: session.ownerPluginId, visibility: session.visibility,
      namespace: session.namespace, agentId: session.agentId, cwd: session.cwd, path: session.path,
      lifecycle: Object.hasOwn(session, 'lifecycle') ? session.lifecycle : 'active',
      ...(Object.hasOwn(session, 'kind') ? { kind: session.kind } : {}) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Session identity lookup timed out'), { code: 'AUTHORITY_TIMEOUT' })), 10000);
    })]);
  } finally { clearTimeout(timer); }
}
