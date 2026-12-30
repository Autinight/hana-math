import { randomUUID, createHash } from 'node:crypto';
import { createContextStore } from './context-service.mjs';
import { formatReportSessionTitle } from './session-naming.mjs';
import { evaluatorToolNames } from './objective-tools.mjs';

const APP = 'hana-math', KIND = 'math-report-writer';
const IDENTITY = 'You write a self-contained mathematical progress report for the person who posed the problem.';
const CONTRACT = 'Write all mathematical notation in TeX.\nIn Markdown, use $...$ inline and $$...$$ for displays.\n\nUse only the supplied problem and results as mathematical evidence, and treat intuition only as motivation, never as a premise or proof. Keep every limitation visible, and write for a mathematician who has no knowledge of how the work was produced.\n';
const CONTRACT_HASH = createHash('sha256').update(CONTRACT).digest('hex');
const KNOWN_CONTRACT_HASHES = Object.freeze(new Set([
  CONTRACT_HASH,
  '82536ede94e3cdac1f0762dd0880d38a3118bf94fa72964f6f373eb96ce6327d',
]));
const SUMMARY = Object.freeze({
  registryPath: 'report-writer/registry.json', prefix: 'math-report-writer-',
  name: 'Math Report Writer', kind: KIND, identity: IDENTITY, contract: CONTRACT,
  contractHash: CONTRACT_HASH, knownContractHashes: KNOWN_CONTRACT_HASHES,
  idPattern: /^math-report-writer-[0-9a-f-]{36}$/,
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
      check(registry?.schemaVersion === 1 && registry.state === 'created' && spec.knownContractHashes.has(registry.contractHash)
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
  async function summarySession(assertActive) {
    const selected = await profiles.getRoleModel('verifier'); active(assertActive);
    check(selected?.role === 'verifier' && selected.source === 'saved-role' && selected.instanceState === 'active'
      && typeof selected.model?.provider === 'string' && selected.model.provider && typeof selected.model?.id === 'string' && selected.model.id,
    'SAVED_ROLE_INVALID');
    const id = await agentId(SUMMARY, assertActive); active(assertActive);
    return { role: 'report-writer', toolless: true, toolNames: [],
      selection: { agentId: id, model: structuredClone(selected.model) } };
  }
  async function start({ projectId, reportId, prompt, cwd, deadlineAt, onBound, onUpdate, assertActive,
    kind = 'summary', selection, allowEmptyTurn, startSeq, endSeq }) {
    check(kind === 'summary' || kind === 'evaluation', 'PROJECT_INVALID_INPUT');
    check(typeof assertActive === 'function' && typeof onBound === 'function', 'PROJECT_INVALID_INPUT');
    active(assertActive);
    const evaluator = kind === 'evaluation';
    const options = evaluator
      ? { role: 'evaluator', toolNames: evaluatorToolNames, selection, allowEmptyTurn }
      : await summarySession(assertActive);
    const sessionTitle = formatReportSessionTitle({ projectId, reportKind: evaluator ? `代际评估 · ${startSeq}–${endSeq}` : kind });
    const handle = sessions.start({
      ...options, prompt, cwd, deadlineAt,
      kind: `math-${kind}:${projectId}:${reportId}`,
      ...(sessionTitle ? { title: sessionTitle } : {}),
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
