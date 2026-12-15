import { createHash, randomBytes } from 'node:crypto';
import { readSnapshot, writeSnapshot } from './storage.mjs';
import path from 'node:path';
import { publicAssistant } from '../profile-service.mjs';
import { retireHorizonTasks } from './dialogue.mjs';
import { dashboardHeaders } from '../dashboard-request.mjs';
import { LIVE_APP } from '../ui/dashboard/live-protocol.mjs';

const MAX_BODY = 16 * 1024;
const queues = new Map();
const validAgent = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(id)
  && !/^default$/i.test(id);
const validProjects = ids => Array.isArray(ids) && ids.length <= 200
  && Array.from(ids).every(id => typeof id === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(id));
const hexDigest = value => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
const digest = value => createHash('sha256').update(value).digest('hex');
// Stage a new credential without overwriting the current one if the atomic rename fails.
const key = revision => `horizons.director.${revision % 2}`;

class AccessError extends Error {
  constructor(code, status) { super(code); this.code = code; this.status = status; }
}
function deny() { throw new AccessError('HORIZONS_ACCESS_DENIED', 403); }
function invalid() { throw new AccessError('HORIZONS_INVALID_INPUT', 400); }
function unavailable() { throw new AccessError('HORIZONS_UNAVAILABLE', 503); }

async function assistants(sdk) {
  let result;
  try { result = await sdk.agents.list({ scope: 'all', lifecycle: 'active' }); }
  catch { unavailable(); }
  if (result?.error || result?.ok === false || !Array.isArray(result?.agents)) unavailable();
  const byId = new Map();
  for (const agent of result.agents) {
    if (validAgent(agent?.id)) byId.set(agent.id, byId.has(agent.id) ? null : agent);
  }
  return [...byId.values()].filter(publicAssistant).map(({ id, name }) => ({
    id, name: typeof name === 'string' && name.trim() ? name : id,
  }));
}

async function readBinding(file) {
  let state;
  try { state = JSON.parse(await readSnapshot(file)); }
  catch (error) {
    if (error.code === 'ENOENT') return { agentId: null, revision: 0, projectIds: [], credentialHash: null };
    unavailable();
  }
  if (!Number.isSafeInteger(state?.revision) || state.revision < 1 || !validProjects(state.projectIds)) unavailable();
  if (state.agentId === null) {
    if (state.credentialHash !== null || state.projectIds.length) unavailable();
  } else if (!validAgent(state.agentId) || !hexDigest(state.credentialHash)) unavailable();
  return state;
}

async function saveBinding(file, state) {
  try { await writeSnapshot(file, JSON.stringify(state)); }
  catch { unavailable(); }
}

function snapshot(agents, { agentId, revision, projectIds }) {
  return { agents, agentId, revision, projectIds };
}

export function createHorizonAccess(sdk) {
  const file = typeof sdk?.dataDir === 'string' && path.isAbsolute(sdk.dataDir)
    ? path.join(sdk.dataDir, 'horizons', 'access.json') : null;

  function locked(run) {
    if (!file) return Promise.reject(new AccessError('HORIZONS_UNAVAILABLE', 503));
    const result = (queues.get(file) || Promise.resolve()).then(run);
    const tail = result.then(release, release);
    function release() { if (queues.get(file) === tail) queues.delete(file); }
    queues.set(file, tail);
    return result;
  }

  // The directory may be offline. It is mandatory only when granting or exercising access.
  const availableAgents = () => assistants(sdk).catch(() => []);

  async function bind(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).some(k => !['agentId', 'projectIds', 'expectedRevision'].includes(k))) invalid();
    const { agentId, projectIds = [], expectedRevision } = input;
    if ((agentId !== null && !validAgent(agentId)) || !validProjects(projectIds)
      || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) invalid();
    const next = { agentId, revision: expectedRevision + 1, projectIds: agentId ? [...new Set(projectIds)] : [], credentialHash: null };
    return locked(async () => {
      const current = await readBinding(file);
      if (current.revision !== expectedRevision) throw new AccessError('HORIZONS_REVISION_CONFLICT', 409);
      const agents = agentId ? await assistants(sdk) : await availableAgents();
      if (agentId) {
        if (!agents.some(agent => agent.id === agentId)) deny();
        const credential = randomBytes(32).toString('hex');
        try {
          const bucket = sdk.storage.agent(agentId);
          await bucket.set(key(next.revision), credential);
          if (await bucket.get(key(next.revision)) !== credential) unavailable();
        } catch { unavailable(); }
        next.credentialHash = digest(credential);
      }
      await saveBinding(file, next);
      const result = snapshot(agents, next);
      if (current.revision > 0 && sdk.tasks && !(await retireHorizonTasks(sdk, record => record.revision < next.revision).catch(() => false))) {
        result.cleanupPending = true;
      }
      return result;
    });
  }

  function authorized(run, verify) {
    return locked(async () => {
      const initial = await readBinding(file);
      const { agentId, revision, projectIds } = initial;
      if (!agentId) deny();
      async function check(state) {
        if (state.agentId !== agentId || state.revision !== revision || state.credentialHash !== initial.credentialHash
          || JSON.stringify(state.projectIds) !== JSON.stringify(projectIds)) deny();
        await verify(initial);
        if (!(await assistants(sdk)).some(agent => agent.id === agentId)) deny();
        return true;
      }
      await check(initial);
      const actor = Object.freeze({ role: 'director', agentId, revision, projectIds: Object.freeze(projectIds) });
      return run(actor, async () => check(await readBinding(file)));
    });
  }

  function withDirector(context, run) {
    const { callToken, sessionPath } = context ?? {};
    return authorized(run, async state => {
      if (typeof callToken !== 'string' || !callToken.trim() || typeof sessionPath !== 'string' || !sessionPath.trim()
        || context.callToken !== callToken || context.sessionPath !== sessionPath
        || context.document != null || context.principal?.kind === 'app' || context.appId != null) deny();
      let credential;
      try { credential = await sdk.storage.agent().get(key(state.revision)); }
      catch { deny(); }
      if (!hexDigest(credential) || digest(credential) !== state.credentialHash) deny();
    });
  }

  function withGrant(projectId, revision, run) {
    return authorized(run, state => {
      if (state.revision !== revision || !state.projectIds.includes(projectId)) deny();
    });
  }

  // These callbacks are internal to local settings and initial reconciliation.
  // They do not authenticate a tool caller or dispatch any project operation.
  async function reconcileReviews(reviews, ready) {
    if (!file || !ready()) return;
    const initial = await readBinding(file);
    if (!initial.agentId || !initial.projectIds.length || !(await assistants(sdk)).some(a => a.id === initial.agentId)) return;
    await reviews.reconcile(initial.projectIds, async () => {
      const now = await readBinding(file);
      return ready() && now.revision === initial.revision && now.credentialHash === initial.credentialHash;
    });
  }
  function withUnbound(run) {
    return locked(async () => {
      if ((await readBinding(file)).agentId !== null) throw new AccessError('HORIZONS_UNBIND_REQUIRED', 409);
      return run();
    });
  }
  return { withDirector, withGrant, bind, reconcileReviews, withUnbound,
    withBound: run => authorized(run, () => {}),
    settings: () => locked(async () => snapshot(await availableAgents(), await readBinding(file))),
  };
}

function scopedUi(stamp) {
  const principal = stamp?.principal;
  return stamp?.appId === LIVE_APP && stamp.agentId === null && stamp.document === null
    && principal?.kind === 'app' && principal.appId === LIVE_APP
    && principal.credentialKind === 'app_surface_session' && principal.connectionKind === 'local'
    && typeof principal.credentialId === 'string' && principal.credentialId.trim().length > 0;
}

export async function requestBody(request, limit = MAX_BODY) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json') {
    throw new AccessError('HORIZONS_JSON_REQUIRED', 415);
  }
  const tooLarge = () => { throw new AccessError('HORIZONS_INPUT_TOO_LARGE', 413); };
  if (Number(request.headers.get('content-length')) > limit) tooLarge();
  if (!request.body) invalid();
  let size = 0;
  const chunks = [];
  for await (const chunk of request.body) {
    size += chunk.byteLength;
    if (size > limit) tooLarge();
    chunks.push(chunk);
  }
  try { return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks))); }
  catch { invalid(); }
}

export function registerHorizonSettings(app, access) {
  const route = method => async c => {
    try {
      const request = c.req.raw;
      if (request.method !== method) throw new AccessError('HORIZONS_METHOD_DENIED', 405);
      const check = () => { if (request.signal?.aborted || !scopedUi(c.get?.('appRequestContext'))) deny(); };
      check();
      const input = method === 'POST' ? await requestBody(request) : null;
      check();
      const result = method === 'POST' ? await access.bind(input) : await access.settings();
      check();
      return Response.json({ ok: true, ...result }, { headers: dashboardHeaders });
    } catch (error) {
      const { status, code } = error instanceof AccessError ? error : new AccessError('HORIZONS_UNAVAILABLE', 503);
      return Response.json({ ok: false, error: { code } }, { status, headers: dashboardHeaders });
    }
  };
  app.get('/settings/horizons', route('GET'));
  app.post('/settings/horizons', route('POST'));
}
