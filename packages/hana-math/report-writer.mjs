import { randomUUID, createHash } from 'node:crypto';
import { createContextStore } from './context-service.mjs';
import { formatReportSessionTitle } from './session-naming.mjs';

const APP = 'hana-math', KIND = 'math-report-writer';
const IDENTITY = 'Write a human-facing mathematical progress report using only the problem and results embedded in this request. Do not use tools, memory or outside sources.';
const CONTRACT = `${IDENTITY}\n\nYou are a report author, not a proof-verdict service. Follow the embedded REPORT_WRITER_PROMPT.md. Write Markdown prose, never a verification JSON object. Preserve the hypotheses and limitations of each supplied result. Never invent evidence, internal identifiers or research history. Mathematics is text-only; execute no computation.\n`;
const CONTRACT_HASH = createHash('sha256').update(CONTRACT).digest('hex');
const SUMMARY = Object.freeze({
  registryPath: 'report-writer/registry.json', prefix: 'math-report-writer-',
  name: 'Math Report Writer', kind: KIND, identity: IDENTITY, contract: CONTRACT, contractHash: CONTRACT_HASH,
  idPattern: /^math-report-writer-[0-9a-f-]{36}$/, sessionKind: 'math-summary',
});
const fail = code => Object.assign(new Error(code), { code });
const check = (ok, code) => { if (!ok) throw fail(code); };

export function createSummaryWriter({ sdk, sessions, profiles }) {
  check(sdk?.agents?.create && sdk?.agents?.list && typeof sdk.dataDir === 'string'
    && sessions?.start && sessions?.dispose && profiles?.getRoleModel, 'PROJECT_DEPENDENCY_MISSING');
  const store = createContextStore(sdk.dataDir), creations = new Map();
  let disposed = false, disposePromise;
  const handles = new Set();
  function active(guard) { check(!disposed, 'PROJECT_DISPOSED'); guard(); }
  async function agentId(spec, guard) {
    const { registryPath, contractHash } = spec;
    // One creation attempt per kind per App process, with a persisted pre-call marker.
    if (!creations.has(spec)) creations.set(spec, (async () => {
      let registry;
      try { registry = await store.readJson(registryPath); }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        active(guard);
        const id = `${spec.prefix}${randomUUID()}`;
        await store.write(registryPath, JSON.stringify({ schemaVersion: 1, state: 'creating', id, contractHash }) + '\n');
        active(guard);
        const receipt = await sdk.agents.create({ id, name: spec.name, kind: spec.kind,
          memoryPolicy: { enabled: false }, initialFiles: { identity: spec.identity, agents: spec.contract, publicAgents: spec.identity } });
        check(receipt?.agent?.id === id && receipt.agent.ownerPluginId === APP && receipt.agent.visibility === 'plugin_private', 'REPORT_WRITER_CREATE_UNCONFIRMED');
        // A cancelled request may have created an Agent. Retain its confirmed
        // identity without starting a model or rewriting its saved persona.
        registry = { schemaVersion: 1, state: 'created', id, contractHash };
        await store.write(registryPath, JSON.stringify(registry) + '\n', true);
      }
      check(registry?.schemaVersion === 1 && registry.state === 'created' && registry.contractHash === contractHash
        && typeof registry.id === 'string' && spec.idPattern.test(registry.id), 'REPORT_WRITER_CREATION_UNKNOWN');
      return registry.id;
    })());
    const id = await creations.get(spec); active(guard);
    const result = await sdk.agents.list({ scope: 'own', lifecycle: 'all' }); active(guard);
    check(result?.ok !== false && !result?.error && Array.isArray(result?.agents), 'REPORT_WRITER_IDENTITY_UNCONFIRMED');
    const matches = result.agents.filter(row => row.id === id), row = matches[0];
    check(matches.length === 1 && row.state === 'active' && row.deletedAt === null && row.ownerPluginId === APP
      && ['plugin_private', 'private'].includes(row.visibility) && row.plugin?.ownerPluginId === APP
      && ['plugin_private', 'private'].includes(row.plugin.visibility) && row.plugin.kind === spec.kind && !row.plugin.roleId,
    'REPORT_WRITER_IDENTITY_UNCONFIRMED');
    return id;
  }
  async function start({ projectId, reportId, prompt, cwd, deadlineAt, onBound, onUpdate, assertActive, kind }) {
    check(kind === undefined || kind === 'summary', 'PROJECT_INVALID_INPUT');
    check(typeof assertActive === 'function' && typeof onBound === 'function', 'PROJECT_INVALID_INPUT');
    active(assertActive);
    const selected = await profiles.getRoleModel('verifier'); active(assertActive);
    check(selected?.role === 'verifier' && selected.source === 'saved-role' && selected.instanceState === 'active'
      && typeof selected.model?.provider === 'string' && selected.model.provider && typeof selected.model?.id === 'string' && selected.model.id,
    'SAVED_ROLE_INVALID');
    const id = await agentId(SUMMARY, assertActive); active(assertActive);
    const sessionTitle = formatReportSessionTitle({ projectId, reportKind: kind });
    const handle = sessions.start({
      role: 'report-writer', toolless: true, toolNames: [], prompt, cwd,
      kind: `${SUMMARY.sessionKind}:${projectId}:${reportId}`,
      ...(sessionTitle ? { title: sessionTitle } : {}),
      selection: { agentId: id, model: structuredClone(selected.model) }, deadlineAt,
      onBound: async binding => { await onBound(binding); active(assertActive); return { ok: true }; },
      onUpdate: async snapshot => { if (onUpdate) await onUpdate(snapshot); return { ok: true }; },
    });
    handles.add(handle);
    handle.done.then(outcome => { if (outcome.cleanupPending === false) handles.delete(handle); }, () => {}).catch(() => {});
    try { active(assertActive); } catch (error) { await handle.stop(); throw error; }
    return handle;
  }
  function dispose() {
    if (!disposePromise) {
      disposed = true;
      disposePromise = (async () => {
        const stopped = await Promise.allSettled([...handles].map(handle => handle.stop()));
        const result = await sessions.dispose();
        const pending = stopped.some(item => item.status === 'rejected' || item.value?.cleanupPending !== false);
        return { cleanupPending: pending || result?.cleanupPending !== false,
          errors: [...(result?.errors ?? []), ...stopped.filter(item => item.status === 'rejected').map(() => ({ code: 'REPORT_WRITER_STOP_FAILED' }))] };
      })();
    }
    return disposePromise;
  }
  return Object.freeze({ start, dispose });
}
