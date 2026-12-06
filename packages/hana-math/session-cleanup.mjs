// Best-effort cleanup for disposable App-owned research sessions (worker, verifier, probe).
// Never touches user-facing main sessions and never throws into callers.

export const DEFAULT_RETAIN_VERIFIER_SESSIONS = 10;
const RETIREABLE_ROLES = new Set(['worker', 'verifier', 'probe']);
const MAX_SEEN = 4096;

function validId(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export async function retireResearchSession(sdk, sessionId) {
  if (!validId(sessionId)) return false;
  if (typeof sdk?.sessions?.archive !== 'function' || typeof sdk?.sessions?.delete !== 'function') return false;
  try {
    await sdk.sessions.archive({ sessionId, scope: 'own' });
  } catch {
    // Session may already be archived or deleted; still attempt delete below.
  }
  try {
    const deleted = await sdk.sessions.delete({ sessionId, scope: 'own' });
    return deleted?.ok !== false && !deleted?.error;
  } catch (error) {
    try { void sdk?.logger?.warn?.('Session cleanup skipped', { sessionId, code: error?.code ?? null }); } catch {}
    return false;
  }
}

export function createSessionCleanup(sdk, { retainVerifierSessions = DEFAULT_RETAIN_VERIFIER_SESSIONS } = {}) {
  const retain = Number.isInteger(retainVerifierSessions) && retainVerifierSessions >= 0
    ? retainVerifierSessions : DEFAULT_RETAIN_VERIFIER_SESSIONS;
  const seen = new Set();
  const verifierQueue = [];
  const pending = new Set();

  function track(sessionId) {
    if (seen.has(sessionId)) return false;
    seen.add(sessionId);
    if (seen.size > MAX_SEEN) {
      const oldest = seen.values().next().value;
      if (oldest !== undefined) seen.delete(oldest);
    }
    return true;
  }

  function schedule(sessionId) {
    const job = Promise.resolve().then(() => retireResearchSession(sdk, sessionId)).catch(() => false);
    pending.add(job);
    job.finally(() => pending.delete(job));
    return job;
  }

  function retire(role, sessionId) {
    if (!RETIREABLE_ROLES.has(role) || !validId(sessionId)) return;
    if (!track(sessionId)) return;
    if (role === 'verifier' && retain > 0) {
      verifierQueue.push(sessionId);
      while (verifierQueue.length > retain) schedule(verifierQueue.shift());
      return;
    }
    schedule(sessionId);
  }

  function retireEntries(entries) {
    if (!Array.isArray(entries)) return;
    for (const entry of entries) {
      if (!entry || !RETIREABLE_ROLES.has(entry.role) || !validId(entry.sessionId)) continue;
      if (entry.active || entry.cleanupPending || entry.finalizing || entry.sendPending || entry.setupPending) continue;
      retire(entry.role, entry.sessionId);
    }
  }

  async function drain(timeoutMs = 2000) {
    if (!pending.size) return;
    const ms = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : 2000;
    let timer;
    try {
      await Promise.race([
        Promise.allSettled([...pending]),
        new Promise((resolve) => { timer = setTimeout(resolve, ms); timer.unref?.(); }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  return Object.freeze({ retire, retireEntries, drain });
}
