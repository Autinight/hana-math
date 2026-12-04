import { ROLE_IDS, profileService, registerEditors } from './profile-service.mjs';
import { registerWorkspaceDashboardRoutes } from './workspace-dashboard-routes.mjs';
import { registerTexSettings } from './paper-compile-service.mjs';

export function projectRoles(result) {
  if (result?.ok === false || result?.error || !Array.isArray(result?.roles)) throw new Error('Invalid role list');
  return ROLE_IDS.map((id) => {
    const matches = result.roles.filter((role) => role?.roleId === id && role.appId === 'hana-math');
    if (matches.length !== 1 || typeof matches[0].agent?.name !== 'string' || !matches[0].agent.name.trim()) throw new Error('Missing or ambiguous role');
    const { agent } = matches[0];
    return { id, name: agent.name, yuan: typeof agent.yuan === 'string' ? agent.yuan : null };
  });
}

async function readSection(load) {
  try { return { state: 'ready', items: await load() }; }
  catch { return { state: 'error', items: [] }; }
}

export async function loadPanel(sdk, texService) {
  // This roster is available during bootstrap: isolate per-role binding/avatar errors
  // so one broken role never hides all other Math roles.
  const profiles = profileService(sdk);
  const [roles, tex] = await Promise.all([
    readSection(async () => {
      const items = projectRoles(await sdk.roles.list());
      const bindings = await profiles.roleBindings().catch(() => ({}));
      return Promise.all(items.map(async (item) => {
        const binding = bindings[item.id];
        if (!binding || binding.state === 'unavailable') {
          return { ...item, agentId: null, state: 'unavailable', errorCode: binding?.errorCode ?? 'ROLE_BINDING_UNAVAILABLE',
            avatarUrl: './assets/avatars/preset.png', avatarSource: 'reference' };
        }
        const agent = binding.agent;
        const avatarInfo = await profiles.avatar('role', item.id).catch(() => ({ avatarUrl: './assets/avatars/preset.png', avatarSource: 'reference' }));
        return { ...item, ...(agent ? { name: agent.name, yuan: typeof agent.yuan === 'string' ? agent.yuan : item.yuan } : {}), agentId: agent?.id || null, ...avatarInfo };
      }));
    }),
    texService ? texService.getSettingsPanel().catch(() => ({
      configuredPath: null, resolvedPath: null, mode: 'auto', available: false,
      error: { code: 'TEX_SETTINGS_READ_FAILED', message: '暂时无法读取 LaTeX 编译设置。' },
    })) : Promise.resolve(null),
  ]);
  return tex ? { roles, tex } : { roles };
}

export async function registerPanel(sdk, dashboardView, workspaceDashboard, texService) {
  await sdk.routes.register((app) => {
    app.get('/panel', async (context) => context.json(await loadPanel(sdk, texService)));
    registerEditors(app, profileService(sdk));
    if (texService) registerTexSettings(app, texService);
    dashboardView?.registerRoutes(app);
    if (workspaceDashboard) registerWorkspaceDashboardRoutes(app, workspaceDashboard);
  });
}
