import { requestBody } from './horizons/access.mjs';
import { dashboardHeaders } from './dashboard-request.mjs';
import { requirePool } from './private-pool.mjs';

// Only an authenticated local App surface can view the directory or edit a
// profile. The model's math_settings tool never calls this route.
export function registerPoolSettings(app, { pool, projects, isLocalAppSurface }) {
  const endpoint = '/settings/researchers';
  function handler(method) {
    return async c => {
      const req = c.req.raw;
      const guard = () => requirePool(!req.signal?.aborted && req.method === method
        && isLocalAppSurface(c.get?.('appRequestContext')), 'POOL_ACCESS_DENIED');
      try {
        guard();
        let data;
        if (method === 'GET') {
          data = await pool.settings();
          data.projects = await projects.privateProjectList();
        } else {
          const { action, ...input } = await requestBody(req, 2 * 1024 * 1024);
          guard();
          if (action === 'profile') data = { profile: await pool.saveProfile(input, { actor: 'operator', guard }) };
          else if (action === 'read' || action === 'authorize') data = await projects.privateProjectSettings(action, input, guard);
          else requirePool(false);
        }
        guard();
        return Response.json({ ok: true, ...data }, { headers: dashboardHeaders });
      } catch (error) {
        const code = /^(POOL_[A-Z_]+|MODEL_NOT_AVAILABLE|INVALID_THINKING_LEVEL|INVALID_AVATAR|MATH_BOOTSTRAP_PENDING)$/.test(error?.code)
          ? error.code : 'POOL_UNAVAILABLE';
        const status = code === 'POOL_ACCESS_DENIED' ? 403 : code === 'POOL_UNAVAILABLE' || code === 'MATH_BOOTSTRAP_PENDING'
          ? 503 : ['POOL_CONFLICT', 'POOL_NAME_TAKEN'].includes(code) ? 409 : 400;
        return Response.json({ ok: false, error: { code } }, { status, headers: dashboardHeaders });
      }
    };
  }
  app.get(endpoint, handler('GET'));
  app.post(endpoint, handler('POST'));
}
