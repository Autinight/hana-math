import { registerPoolSettings } from './private-pool-settings.mjs';
import { ROLE_IDS, PAPER_ROLE_IDS, profileService, registerEditors, roleDefaultAvatarUrl } from './profile-service.mjs';
import { registerWorkspaceDashboardRoutes } from './workspace-dashboard-routes.mjs';
import { registerTexSettings } from './paper-compile-service.mjs';
import { registerPaperDashboardRoutes } from './paper-studio/paper-dashboard-routes.mjs';
import { dashboardHeaders } from './dashboard-request.mjs';
import { registerHorizonRoutes } from './horizons/routes.mjs';
import { registerHorizonSettings } from './horizons/access.mjs';
import { LIVE_APP } from './ui/dashboard/live-protocol.mjs';

function isLocalAppSurface(stamp) {
  const principal = stamp?.principal;
  return stamp?.appId === LIVE_APP && stamp.agentId === null && stamp.document === null
    && principal?.kind === 'app' && principal.appId === LIVE_APP
    && principal.credentialKind === 'app_surface_session' && principal.connectionKind === 'local'
    && typeof principal.credentialId === 'string' && principal.credentialId.trim().length > 0;
}

function projectRoleSubset(result, ids) {
  if (result?.ok === false || result?.error || !Array.isArray(result?.roles)) throw new Error('Invalid role list');
  return ids.map((id) => {
    const matches = result.roles.filter((role) => role?.roleId === id && role.appId === 'hana-math');
    if (matches.length !== 1 || typeof matches[0].agent?.name !== 'string' || !matches[0].agent.name.trim()) throw new Error('Missing or ambiguous role');
    const { agent } = matches[0];
    return { id, name: agent.name, yuan: typeof agent.yuan === 'string' ? agent.yuan : null };
  });
}

export function projectRoles(result) {
  return projectRoleSubset(result, ROLE_IDS);
}

export function projectPaperRoles(result) {
  if (result?.ok === false || result?.error || !Array.isArray(result?.roles)) throw new Error('Invalid role list');
  const hasAnyPaperRole = result.roles.some((role) => role?.appId === 'hana-math' && PAPER_ROLE_IDS.includes(role?.roleId));
  if (!hasAnyPaperRole) return null;
  return projectRoleSubset(result, PAPER_ROLE_IDS);
}

async function readSection(load) {
  try { return { state: 'ready', items: await load() }; }
  catch { return { state: 'error', items: [] }; }
}

async function enrichRoleItems(items, profiles, bindings) {
  return Promise.all(items.map(async (item) => {
    const binding = bindings[item.id];
    if (!binding || binding.state === 'unavailable') {
      return { ...item, agentId: null, state: 'unavailable', errorCode: binding?.errorCode ?? 'ROLE_BINDING_UNAVAILABLE',
        avatarUrl: roleDefaultAvatarUrl(item.id), avatarSource: 'reference' };
    }
    const agent = binding.agent;
    const avatarInfo = await profiles.avatar('role', item.id).catch(() => ({ avatarUrl: roleDefaultAvatarUrl(item.id), avatarSource: 'reference' }));
    return { ...item, ...(agent ? { name: agent.name, yuan: typeof agent.yuan === 'string' ? agent.yuan : item.yuan } : {}), agentId: agent?.id || null, ...avatarInfo };
  }));
}

export async function loadPanel(sdk, texService, profiles = profileService(sdk)) {
  // This roster is available during bootstrap: isolate per-role binding/avatar errors
  // so one broken role never hides all other Math roles.
  const [rolePayload, tex] = await Promise.all([
    (async () => {
      try {
        const listed = await sdk.roles.list();
        const researchItems = projectRoles(listed);
        let paperItems = null;
        let paperSection = null;
        try {
          paperItems = projectPaperRoles(listed);
        } catch {
          paperSection = { state: 'error', items: [] };
        }
        const idsToBind = paperItems ? [...ROLE_IDS, ...PAPER_ROLE_IDS] : ROLE_IDS;
        const bindings = await profiles.roleBindings(idsToBind).catch(() => ({}));
        const roles = { state: 'ready', items: await enrichRoleItems(researchItems, profiles, bindings) };
        if (paperItems) {
          paperSection = { state: 'ready', items: await enrichRoleItems(paperItems, profiles, bindings) };
        }
        return { roles, paperRoles: paperSection };
      } catch {
        return { roles: { state: 'error', items: [] }, paperRoles: null };
      }
    })(),
    texService ? texService.getSettingsPanel().catch(() => ({
      configuredPath: null, resolvedPath: null, mode: 'auto', available: false,
      error: { code: 'TEX_SETTINGS_READ_FAILED', message: '暂时无法读取 LaTeX 编译设置。' },
    })) : Promise.resolve(null),
  ]);
  return {
    roles: rolePayload.roles,
    ...(rolePayload.paperRoles ? { paperRoles: rolePayload.paperRoles } : {}),
    ...(tex ? { tex } : {}),
  };
}

export async function registerPanel(sdk, dashboardView, workspaceDashboard, texService, paperService, toolMetrics = null, horizons = null) {
  await sdk.routes.register((app) => {
    app.get('/panel', async (context) => context.json(await loadPanel(sdk, texService)));
    registerEditors(app, profileService(sdk));
    if (texService) registerTexSettings(app, texService);
    dashboardView?.registerRoutes(app);
    if (workspaceDashboard) registerWorkspaceDashboardRoutes(app, workspaceDashboard);
    if (paperService) registerPaperDashboardRoutes(app, paperService, { texCompiler: texService });
    if (horizons?.pool) registerPoolSettings(app, { pool: horizons.pool, projects: horizons.projects, isLocalAppSurface });
    if (horizons) {
      registerHorizonSettings(app, horizons.access);
      registerHorizonRoutes(app, horizons, isLocalAppSurface);
    }
    if (toolMetrics && typeof toolMetrics.query === 'function') {
      app.get('/api/tool-metrics', async (c) => {
        const stamp = typeof c.get === 'function' ? c.get('appRequestContext') : null;
        if (!isLocalAppSurface(stamp)) {
          return Response.json(
            { ok: false, error: { code: 'TOOL_METRICS_FORBIDDEN', message: 'Local App surface session required.' } },
            { status: 403, headers: dashboardHeaders },
          );
        }
        try {
          const url = new URL(c.req.url, 'http://localhost');
          const allowedParams = new Set(['tool', 'action', 'errorCategory', 'errorCode', 'sinceMs', 'limit', 'minCalls']);
          for (const key of url.searchParams.keys()) {
            if (!allowedParams.has(key)) {
              const err = new Error(`Unsupported query parameter: ${key}`);
              err.code = 'TOOL_METRICS_INVALID_INPUT';
              throw err;
            }
          }
          const tool = url.searchParams.get('tool') || null;
          const action = url.searchParams.get('action') || null;
          const errorCategory = url.searchParams.get('errorCategory') || null;
          const errorCode = url.searchParams.get('errorCode') || null;
          const sinceMsRaw = url.searchParams.get('sinceMs');
          const limitRaw = url.searchParams.get('limit');
          const minCallsRaw = url.searchParams.get('minCalls');
          const sinceMs = sinceMsRaw !== null && sinceMsRaw !== '' ? Number(sinceMsRaw) : null;
          const limit = limitRaw !== null && limitRaw !== '' ? Number(limitRaw) : 20;
          const minCalls = minCallsRaw !== null && minCallsRaw !== '' ? Number(minCallsRaw) : 1;
          const data = toolMetrics.query({ tool, action, errorCategory, errorCode, sinceMs, limit, minCalls });
          return Response.json(data, { status: 200, headers: dashboardHeaders });
        } catch (err) {
          const code = err?.code === 'TOOL_METRICS_INVALID_INPUT' ? err.code : 'TOOL_METRICS_QUERY_FAILED';
          return Response.json(
            { ok: false, error: { code, message: 'Invalid tool metrics query parameters.' } },
            { status: 400, headers: dashboardHeaders },
          );
        }
      });
    }
  });
}
