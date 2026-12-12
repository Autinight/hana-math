import { ROLE_IDS, PAPER_ROLE_IDS, profileService, registerEditors, roleDefaultAvatarUrl } from './profile-service.mjs';
import { registerWorkspaceDashboardRoutes } from './workspace-dashboard-routes.mjs';
import { registerTexSettings } from './paper-compile-service.mjs';
import { registerPaperDashboardRoutes } from './paper-studio/paper-dashboard-routes.mjs';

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

export async function loadPanel(sdk, texService) {
  // This roster is available during bootstrap: isolate per-role binding/avatar errors
  // so one broken role never hides all other Math roles.
  const profiles = profileService(sdk);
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

export async function registerPanel(sdk, dashboardView, workspaceDashboard, texService, paperService) {
  await sdk.routes.register((app) => {
    app.get('/panel', async (context) => context.json(await loadPanel(sdk, texService)));
    registerEditors(app, profileService(sdk));
    if (texService) registerTexSettings(app, texService);
    dashboardView?.registerRoutes(app);
    if (workspaceDashboard) registerWorkspaceDashboardRoutes(app, workspaceDashboard);
    if (paperService) registerPaperDashboardRoutes(app, paperService, { texCompiler: texService });
  });
}
