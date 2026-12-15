import { createHash } from 'node:crypto';

export function operatorKey(ctx) {
  const path = ctx?.sessionPath;
  if (typeof path !== 'string' || !path.trim()) return null;
  return `session-${createHash('sha256').update(path).digest('hex').slice(0, 24)}`;
}

// Attribution only, outside any existing Horizon binding lock. The key itself has no Horizon dependency.
export async function callerLabel(sdk, ctx) {
  const key = operatorKey(ctx);
  if (!key) return 'operator:unknown';
  const { createHorizonAccess } = await import('./horizons/access.mjs');
  return createHorizonAccess(sdk).withDirector(ctx, actor => `director:${actor.agentId}`)
    .catch(() => `operator:${key}`);
}
