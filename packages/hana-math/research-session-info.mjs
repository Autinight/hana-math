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

export async function readResearchSessionInfo(sdk, reference, options = { namespace: 'app' }) {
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
    check(object(result) && result.ok !== false && !result.error && object(session), 'Session get is unavailable',
      object(result) && result.ok !== false && !result.error && session === null ? 'get.missing' : 'get.invalid');
    const { sessionId, agentId, cwd, path } = session;
    const ownership = { ownerPluginId: APP, visibility, namespace };
    check(text(sessionId) && (!reference.sessionId || sessionId === reference.sessionId), 'Session ID mismatch', 'get.sessionId');
    for (const [key, expected] of Object.entries(ownership)) {
      check(session[key] === expected, `Session get does not confirm ${key}`, `get.${key}`);
    }
    for (const [key, value] of Object.entries({ agentId, cwd, path })) {
      check(text(value), `Session get lacks ${key}`, `get.${key}`);
    }
    const listed = await sdk.sessions.list({ scope: 'own', lifecycle: 'all', ownerPluginId: APP, agentId });
    check(object(listed) && listed.ok !== false && !listed.error && Array.isArray(listed.sessions), 'Session list is unavailable', 'list.invalid');
    // Count before filtering ownership: duplicate stable IDs, even foreign ones,
    // cannot be used to pick whichever row happens to agree with get.
    const matches = listed.sessions.filter((row) => row?.sessionId === sessionId);
    check(matches.length <= 1, 'Session stable ID is ambiguous', 'list.duplicate');
    check(matches.length === 1, 'Session stable ID is missing', 'list.missing');
    const row = matches[0];
    for (const [key, expected] of Object.entries({ ...ownership, agentId, cwd, path })) {
      // The get projection already proves these optional list fields.
      if (['agentId', 'cwd', 'namespace'].includes(key) && row[key] == null) continue;
      check(row[key] === expected, `Session projections disagree on ${key}`, `list.${key}`);
    }
    check(Object.hasOwn(row, 'kind') && (row.kind === null || text(row.kind)), 'Session list lacks public kind', 'list.kind');
    check(['active', 'archived', 'deleted'].includes(row.lifecycle), 'Session list lacks public lifecycle', 'list.lifecycle');
    for (const key of ['kind', 'lifecycle']) {
      check(!Object.hasOwn(session, key) || session[key] === row[key], `Session projections disagree on ${key}`, `list.${key}`);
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
      ...((session.active === true || row.active === true) ? { active: true } : {}),
      ...(modelProjection ? { modelId: modelProjection.get.modelId.value ?? null,
        modelProvider: modelProjection.get.modelProvider.value ?? null, modelProjection } : {}) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Session identity lookup timed out'), { code: 'AUTHORITY_TIMEOUT' })), 10000);
    })]);
  } finally { clearTimeout(timer); }
}

/** Check one bound session without fetching the Host's full list into the App. */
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
    check(object(result) && result.ok !== false && !result.error && object(session), 'Session get is unavailable',
      object(result) && result.ok !== false && !result.error && session === null ? 'get.missing' : 'get.invalid');
    check(text(session.sessionId) && (!reference.sessionId || session.sessionId === reference.sessionId)
      && session.ownerPluginId === APP && session.visibility === visibility && session.namespace === namespace
      && text(session.agentId) && text(session.cwd) && text(session.path), 'Session get does not prove an owned App session');
    // The Host looks up active sessions and may omit lifecycle in this projection.
    check(session.archivedAt == null && (!Object.hasOwn(session, 'lifecycle') || session.lifecycle === 'active'), 'Session is not active');
    const hasKind = Object.hasOwn(session, 'kind');
    const hasSessionKind = !hasKind && Object.hasOwn(session, 'sessionKind');
    const resolvedKind = hasKind ? session.kind : hasSessionKind ? session.sessionKind : undefined;
    if (hasKind || hasSessionKind) check(resolvedKind === null || text(resolvedKind), 'Session kind is invalid');
    return { sessionId: session.sessionId, ownerPluginId: session.ownerPluginId, visibility: session.visibility,
      namespace: session.namespace, agentId: session.agentId, cwd: session.cwd, path: session.path,
      lifecycle: 'active',
      ...(session.active === true ? { active: true } : {}),
      ...(hasKind || hasSessionKind ? { kind: resolvedKind } : {}) };
  })();
  try {
    return await Promise.race([work, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Object.assign(new Error('Session identity lookup timed out'), { code: 'AUTHORITY_TIMEOUT' })), 10000);
    })]);
  } finally { clearTimeout(timer); }
}
