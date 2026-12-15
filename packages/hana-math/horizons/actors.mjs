export function isOperator(actor) {
  return actor?.role === 'operator' && typeof actor.agentId === 'string' && /^session-[a-f0-9]{24}$/.test(actor.agentId);
}

export function isAuthor(actor) {
  return isOperator(actor) || (actor?.role === 'director' && typeof actor.agentId === 'string' && !!actor.agentId.trim());
}

export function authorIdentity(actor) {
  if (!isAuthor(actor)) return null;
  const { role, agentId, revision } = actor;
  if (role === 'operator') return { role, agentId };
  return Number.isSafeInteger(revision) && revision > 0 ? { role, agentId, revision } : null;
}

// Keep pre-existing Director receipts addressable, even for IDs that look like session aliases.
export function authorKey({ role, agentId }, key) {
  return role === 'director' ? [agentId, key] : [role, agentId, key];
}
