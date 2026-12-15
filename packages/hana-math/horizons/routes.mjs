import { dashboardHeaders } from '../dashboard-request.mjs';
import { requestBody } from './access.mjs';
import { checkEvidence } from './evidence.mjs';
import { horizonReader, readHorizon, validateHorizonRequest } from './tools.mjs';

const user = Object.freeze({ role: 'user' });
const response = (body, status = 200) => Response.json(body, { status, headers: dashboardHeaders });
const error = (code, status) => response({ error: { code } }, status);
const backupLimit = 16 * 1024 * 1024;
const statuses = {
  HORIZONS_INVALID_INPUT: 400, HORIZONS_INVALID_BACKUP: 400, HORIZONS_NOT_FOUND: 404,
  HORIZONS_DENIED: 403, HORIZONS_ACCESS_DENIED: 403, HORIZONS_SOURCE_DENIED: 403,
  HORIZONS_UNBIND_REQUIRED: 409, HORIZONS_ARCHIVE_NOT_EMPTY: 409, HORIZONS_APPROVAL_CONFLICT: 409,
  HORIZONS_VERSION_CONFLICT: 409, HORIZONS_SOURCE_CHANGED: 409, HORIZONS_EVIDENCE_MISMATCH: 409,
  HORIZONS_JSON_REQUIRED: 415, HORIZONS_INPUT_TOO_LARGE: 413,
};

function parameters(action, url) {
  const input = { action };
  for (const [key, value] of new URL(url).searchParams) {
    if (!horizonReader.allowedKeysByAction[action].has(key) || Object.hasOwn(input, key)) return null;
    if (key === 'limit' || key === 'offset') {
      if (!/^\d{1,7}$/.test(value)) return null;
      input[key] = Number(value);
    } else input[key] = value;
  }
  return validateHorizonRequest(horizonReader, input);
}

export function registerHorizonRoutes(app, services, isLocalAppSurface) {
  const { access, archive, handoffs, proofArtifacts } = services;
  function local(method, run) {
    return async c => {
      const request = c.req.raw;
      const guard = () => {
        if (request.method !== method || (method === 'GET' && request.body != null) || request.signal?.aborted
          || !isLocalAppSurface(c.get?.('appRequestContext'))) throw Object.assign(new Error(), { code: 'HORIZONS_DENIED' });
        return true;
      };
      try {
        guard();
        const result = await run(request, guard);
        guard();
        return response(result);
      } catch (e) {
        if (Object.hasOwn(statuses, e?.code)) return error(e.code, statuses[e.code]);
        return error('HORIZONS_UNAVAILABLE', 503);
      }
    };
  }

  for (const action of ['search', 'get', 'alerts', 'export']) {
    app.get(`/horizons/api/${action}`, local('GET', async (request, guard) => {
      const input = parameters(action === 'export' ? 'get' : action, request.url);
      if (!input || (action === 'export' && !input.inspirationId && !input.aspirationId)) {
        throw Object.assign(new Error(), { code: 'HORIZONS_INVALID_INPUT' });
      }
      const result = await readHorizon(services, user, input, guard);
      if (action !== 'export') return result;
      const { exportMarkdown } = await import('./transfer.mjs');
      return exportMarkdown(result);
    }));
  }

  // Only the local App UI can record a decision. No model tool accepts it,
  // and no surface route has access to the project execution path.
  app.get('/settings/horizons/handoffs', local('GET', () => access.withBound(actor => handoffs.pending(actor))));
  app.post('/settings/horizons/handoffs', local('POST', async (request, guard) => {
    const input = await requestBody(request);
    guard();
    await access.withBound((actor, check) => handoffs.decide(input, async () => guard() && await check(), actor));
    return { ok: true };
  }));
  app.get('/settings/horizons/backup', local('GET', async () => {
    const backup = await archive.backup();
    if (Buffer.byteLength(JSON.stringify(backup)) > backupLimit) throw Object.assign(new Error(), { code: 'HORIZONS_INPUT_TOO_LARGE' });
    return backup;
  }));
  app.post('/settings/horizons/restore', local('POST', async (request, guard) => {
    const payload = await requestBody(request, backupLimit);
    guard();
    const restored = await access.withUnbound(() => archive.restore(payload, guard, row => checkEvidence(proofArtifacts, row, user)));
    return { ok: true, ...restored };
  }));
}
