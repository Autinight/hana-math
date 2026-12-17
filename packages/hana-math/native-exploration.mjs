export const NATIVE_EXPLORATION_TOOLS = Object.freeze(['subagent', 'subagent_reply', 'subagent_message', 'subagent_close']);
export const MODERN_EXPLORATION_TOOLS = Object.freeze(['agent']);

export function hasNativeExplorationTools(names) {
  return Array.isArray(names) && (MODERN_EXPLORATION_TOOLS.every(name => names.includes(name))
    || NATIVE_EXPLORATION_TOOLS.every(name => names.includes(name)));
}

export function hasNoNativeExplorationTools(names) {
  return Array.isArray(names) && MODERN_EXPLORATION_TOOLS.every(name => !names.includes(name))
    && NATIVE_EXPLORATION_TOOLS.every(name => !names.includes(name));
}

// Tool-selection availability only; a separate confirmed explorer descriptor is required. Never authority.
export function nativeExplorationState(selection) {
  if (selection?.exploration?.state === 'available' && hasNativeExplorationTools(selection.requested)) return 'available';
  if (selection?.exploration?.state === 'unavailable' && selection.exploration.errorCode === 'APP_HOST_ERROR'
    && hasNoNativeExplorationTools(selection.requested)) return 'unavailable';
  return 'unknown';
}

export function explorerProjection(value, mainAgentId) {
  const sha = v => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v);
  const thinkingLevel = typeof value?.thinkingLevel === 'string' && value.thinkingLevel.trim().length > 0
    && value.thinkingLevel.trim().length <= 128 && !/[\x00-\x1f\x7f]/.test(value.thinkingLevel)
    ? value.thinkingLevel.trim() : null;
  if (value?.schemaVersion === 1 && value.state === 'available' && value.role === 'explorer'
    && typeof value.agentId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value.agentId) && value.agentId !== mainAgentId
    && typeof value.model?.provider === 'string' && /^[^\/\x00-\x20\x7f]{1,256}$/.test(value.model.provider)
    && typeof value.model?.id === 'string' && /^[^\x00-\x20\x7f]{1,1024}$/.test(value.model.id)
    && ['adapterContractSha256', 'adapterIdentitySha256', 'configuredIdentitySha256', 'configuredContractSha256'].every(k => sha(value.contract?.[k]))) {
    return { schemaVersion: 1, state: 'available', role: 'explorer', agentId: value.agentId, model: { provider: value.model.provider, id: value.model.id },
      ...(thinkingLevel ? { thinkingLevel } : {}),
      contract: structuredClone(value.contract), selectionEvidence: 'saved-role-config-and-persona-readback', actualChildModel: 'unknown', nativeLaunchSupport: 'unverified' };
  }
  return { state: 'unavailable', errorCode: typeof value?.errorCode === 'string' && /^[A-Z0-9_]{1,96}$/.test(value.errorCode) ? value.errorCode : 'EXPLORER_UNCONFIRMED' };
}
export async function resolveNativeExplorer(profiles, mainAgentId) {
  try {
    if (typeof profiles?.getExplorerSelection !== 'function') return { state: 'unavailable', errorCode: 'EXPLORER_PROFILE_UNAVAILABLE' };
    return explorerProjection(await profiles.getExplorerSelection(), mainAgentId);
  } catch (error) { return explorerProjection({ errorCode: error?.code }, mainAgentId); }
}
