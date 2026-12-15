import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hashRequestPayload as hash, IDEMPOTENCY_KEY_RE } from '../idempotency-store.mjs';
import { MAX_PROJECT_REFERENCES } from '../project-references.mjs';
import { isProjectWorkerCount } from '../project-workers.mjs';
import { evidencePolicy } from './evidence.mjs';
import { readSnapshot, writeSnapshot } from './storage.mjs';

const writers = new Map();
const flights = new Set();
const linked = new Set(['ready', 'pending_start', 'start_approved', 'start_rejected', 'start_unconfirmed', 'started']);
const project = id => typeof id === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(id);
const task = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id);
const candidate = id => typeof id === 'string' && /^candidate-[a-f0-9]{32}$/.test(id);
const positive = n => Number.isSafeInteger(n) && n > 0;
const same = (a, b) => hash(a) === hash(b);
const pendingStage = row => row.state === 'pending_create' ? 'create' : row.state === 'pending_start' ? 'start' : null;

function fail(code) {
  throw Object.assign(new Error(`HORIZONS_${code}`), { code: `HORIZONS_${code}` });
}
function requireInput(ok) { if (!ok) fail('INVALID_INPUT'); }
function fields(input, allowed) {
  requireInput(input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).every(k => allowed.includes(k)));
}
function director(actor) {
  if (actor?.role !== 'director' || typeof actor.agentId !== 'string' || !actor.agentId.trim()
      || !positive(actor.revision) || !Array.isArray(actor.projectIds) || !Array.from(actor.projectIds).every(project)) fail('DENIED');
  const { role, agentId, revision, projectIds } = actor;
  return { role, agentId, revision, projectIds: [...projectIds] };
}
async function check(guard) {
  try { if (await guard() !== false) return; }
  catch (error) { if (error?.code?.startsWith('HORIZONS_')) throw error; }
  fail('DENIED');
}

function parseDraft(input) {
  const { candidateGoalId, expectedVersion: version, mode, workers, idempotencyKey } = input;
  const common = ['action', 'candidateGoalId', 'expectedVersion', 'mode', 'workers', 'idempotencyKey'];
  requireInput(candidate(candidateGoalId) && positive(version) && isProjectWorkerCount(workers)
    && typeof idempotencyKey === 'string' && IDEMPOTENCY_KEY_RE.test(idempotencyKey));
  const draft = { candidateGoalId, version, mode, workers };
  if (mode === 'create') {
    fields(input, [...common, 'referenceProjectIds']);
    const { referenceProjectIds: refs = [] } = input;
    requireInput(Array.isArray(refs) && refs.length <= MAX_PROJECT_REFERENCES && Array.from(refs).every(project)
      && new Set(refs).size === refs.length);
    return { ...draft, referenceProjectIds: [...refs] };
  }
  fields(input, [...common, 'sourceProjectId', 'sourceArtifactId', 'contentHash']);
  const { sourceProjectId, sourceArtifactId, contentHash } = input;
  requireInput(mode === 'derive_new_goal' && project(sourceProjectId)
    && typeof sourceArtifactId === 'string' && /^pa-[a-f0-9]{12}$/.test(sourceArtifactId)
    && typeof contentHash === 'string' && /^[a-f0-9]{64}$/.test(contentHash));
  return { ...draft, sourceProjectId, sourceArtifactId, contentHash };
}

async function load(file) {
  let raw;
  try { raw = await readSnapshot(file); }
  catch (error) {
    if (error.code === 'ENOENT') return [];
    fail('IO');
  }
  try {
    const { schemaVersion, rows, checksum } = JSON.parse(raw);
    if (schemaVersion === 1 && Array.isArray(rows) && checksum === hash(rows)) return rows;
  } catch { /* Never reset an unreadable execution ledger. */ }
  fail('CORRUPT');
}

// Serialize the whole read/intent/receipt transaction across service instances.
async function transact(file, guard, apply) {
  const previous = writers.get(file) ?? Promise.resolve();
  const run = previous.then(async () => {
    await check(guard);
    const rows = await load(file);
    async function save(validate = guard) {
      try {
        const data = JSON.stringify({ schemaVersion: 1, rows, checksum: hash(rows) });
        await writeSnapshot(file, data, () => check(validate));
      } catch (error) {
        if (error.code?.startsWith('HORIZONS_')) throw error;
        fail('IO');
      }
    }
    const result = await apply(rows, save);
    await check(guard);
    return result;
  });
  const tail = run.then(() => {}, () => {});
  writers.set(file, tail);
  try { return await run; }
  finally { if (writers.get(file) === tail) writers.delete(file); }
}

function approval(row) {
  const { handoffId, actor, sessionHash, draft, projectId, taskId } = row;
  const stage = pendingStage(row);
  const digest = hash({ handoffId, stage, actor, sessionHash, draft, projectId, taskId });
  return { handoffId, stage, digest, agentId: actor.agentId, ...draft, ...(projectId && { projectId }) };
}
function summary(row) {
  const { handoffId, draft: { candidateGoalId, version, mode }, state, projectId, taskId } = row;
  return { handoffId, candidateGoalId, version, mode, state, ...(projectId && { projectId }), ...(taskId && { taskId }) };
}
function permitted(actor, draft) {
  const required = draft.referenceProjectIds ?? [draft.sourceProjectId];
  return actor.role === 'user' || required.every(id => actor.projectIds.includes(id));
}
function pinned(source, draft) {
  return source?.mode === draft.mode && source.sourceProjectId === draft.sourceProjectId
    && source.sourceArtifactId === draft.sourceArtifactId && source.sourceContentHash === draft.contentHash;
}

export function createHorizonHandoffs({ dataDir, archive, projects, proofArtifacts, checkSources }) {
  requireInput(typeof dataDir === 'string' && path.isAbsolute(dataDir));
  const file = path.join(dataDir, 'horizons', 'handoffs.json');

  async function inspect(actor, draft, guard) {
    const { candidateGoalId, sourceProjectId, sourceArtifactId, contentHash } = draft;
    if (!permitted(actor, draft)) fail('SOURCE_DENIED');
    await check(guard);
    const entry = await archive.read(actor, { action: 'get', candidateGoalId });
    if (entry?.candidateGoalId !== candidateGoalId || entry.version !== draft.version || entry.status !== 'open'
        || (draft.problem !== undefined && entry.body !== draft.problem)) fail('VERSION_CONFLICT');
    requireInput(typeof entry.body === 'string' && entry.body.trim() && !entry.body.includes('\0')
      && Buffer.byteLength(entry.body) <= 128 * 1024);
    const sources = await checkSources(actor, entry, guard);
    if (!Array.isArray(sources) || (draft.sources && !same(sources, draft.sources))) fail('SOURCE_CHANGED');
    if (sourceProjectId) {
      await check(guard);
      const { artifact } = await proofArtifacts.get({ projectId: sourceProjectId, artifactId: sourceArtifactId,
        refreshValidity: true }, evidencePolicy(actor));
      if (artifact?.projectId !== sourceProjectId || artifact.artifactId !== sourceArtifactId || artifact.contentHash !== contentHash
          || artifact.currentValidity?.status !== 'valid' || artifact.currentValidity.sourceAvailable === false) fail('EVIDENCE_MISMATCH');
    }
    return { ...draft, problem: entry.body, sources };
  }

  // A receipt records a past creation. It grants no permission to run another
  // operation and does not require the old question or evidence to be current.
  async function inspectHistory(actor, draft) {
    const { candidateGoalId, version, problem } = draft;
    if (!permitted(actor, draft)) fail('SOURCE_DENIED');
    const entry = await archive.read(actor, { action: 'get', candidateGoalId });
    const approved = entry.version === version ? entry : entry.history?.find(item => item.version === version);
    if (entry.candidateGoalId !== candidateGoalId || approved?.body !== problem) fail('VERSION_CONFLICT');
  }

  async function pending(rawActor) {
    const actor = rawActor === undefined ? null : director(rawActor);
    return { items: (await load(file)).filter(row => pendingStage(row) && (!actor || same(actor, row.actor))).map(approval) };
  }

  async function decide(input, guard, rawActor) {
    const actor = rawActor === undefined ? null : director(rawActor);
    fields(input, ['handoffId', 'stage', 'digest', 'decision']);
    const { handoffId, stage, digest, decision } = input;
    requireInput(['create', 'start'].includes(stage) && ['approve', 'reject'].includes(decision));
    return transact(file, guard, async (rows, save) => {
      const row = rows.find(r => r.handoffId === handoffId);
      if (actor && !same(actor, row?.actor ?? null)) fail('DENIED');
      if (!row || pendingStage(row) !== stage || approval(row).digest !== digest) fail('APPROVAL_CONFLICT');
      if (decision === 'approve') await inspect(row.actor, row.draft, guard);
      row[`${stage}Decision`] = { digest, decision };
      row.state = `${stage}_${decision === 'approve' ? 'approved' : 'rejected'}`;
      await save();
      return summary(row);
    });
  }

  async function dispatch(row, context, guard, save) {
    const { mode, problem, workers, referenceProjectIds, sourceProjectId, sourceArtifactId } = row.draft;
    row.state = 'create_unconfirmed';
    row.attempts = (row.attempts ?? 0) + 1;
    await save();
    await check(guard);
    // Once dispatched, retain the actual receipt even on loss of the caller's grant.
    // This checkpoint never authorizes a link, a second dispatch or a Goal start.
    async function remember(receipt) {
      const id = receipt?.projectId;
      const matches = project(id) && (!row.projectId || row.projectId === id)
        && (mode === 'create' ? task(receipt.taskId) && (!row.taskId || row.taskId === receipt.taskId)
          : pinned(receipt, row.draft) && id !== sourceProjectId && receipt.snapshotCreatedFromBranch !== true);
      if (matches && row.state === 'queued') return;
      if (!row.projectId && project(id)) row.projectId = id;
      if (mode === 'create' && !row.taskId && task(receipt?.taskId)) row.taskId = receipt.taskId;
      row.state = matches ? 'queued' : 'receipt_mismatch';
      await save(() => true);
      if (!matches) fail('RECEIPT_MISMATCH');
    }
    let receipt;
    try {
      if (mode === 'create') {
        const refs = referenceProjectIds.map(projectId => ({ projectId }));
        receipt = await projects.create({ problem, workers, ...(refs.length && { referenceProjects: refs }), startGoal: false },
          context, async receipt => { await remember(receipt); await check(guard); });
      } else {
        // Namespace the fork key by this approved handoff, never by an untrusted
        // caller-supplied key that could alias an unrelated fork on this source.
        receipt = await projects.forkFromProof({ mode, sourceProjectId, sourceArtifactId, newProblem: problem,
          workers, startGoal: false, idempotencyKey: row.handoffId }, context);
      }
    } catch (error) {
      if (!row.projectId && project(error?.projectId)) await remember(error);
      // An explicit service rejection is not a lost reply. Only an unknown
      // outcome without a project ID can be replayed via the fork store.
      if (!row.projectId && /^(PROJECT_|PROOF_|IDEMPOTENCY_|CALLER_|HORIZONS_)/.test(error?.code)) {
        row.state = 'create_failed';
        await save(() => true);
        fail('CREATE_FAILED');
      }
      if (error?.code?.startsWith('HORIZONS_')) throw error;
      fail('CREATE_UNCONFIRMED');
    }
    if (!receipt && !row.projectId) fail('CREATE_UNCONFIRMED');
    if (receipt) await remember(receipt);
  }

  async function reconcile(row, context, guard, save) {
    const { draft, projectId, taskId } = row;
    await check(guard);
    const actual = await projects.horizonReceipt(projectId, context);
    const ordinary = draft.mode === 'create';
    if (actual?.projectId !== projectId || (ordinary && actual.taskId !== taskId)) fail('RECEIPT_MISMATCH');
    if (actual.state !== 'ready') {
      if (linked.has(row.state)) fail('PROJECT_NOT_READY');
      const state = ['queued', 'preparing'].includes(actual.state) ? 'queued' : 'setup_unconfirmed';
      if (state !== row.state) { row.state = state; await save(); }
      return actual;
    }
    // Main changes startup to accepted after a separate Goal start. A lost
    // start reply stays unconfirmed: never infer success or send a second start.
    const afterStart = ['started', 'start_unconfirmed'].includes(row.state) && row.startDecision?.decision === 'approve';
    if ((actual.startup?.state !== 'skipped' && !(afterStart && actual.startup?.state === 'accepted'))
        || actual.startGoal !== false || actual.workers !== draft.workers
        || actual.problem !== (ordinary ? draft.problem : draft.problem.trim())
        || !Array.isArray(actual.referenceProjectIds) || !same(actual.referenceProjectIds, draft.referenceProjectIds ?? [])
        || (ordinary ? actual.derivedFrom != null : !pinned(actual.derivedFrom, draft))) fail('RECEIPT_MISMATCH');
    if (row.state === 'queued' || row.state === 'setup_unconfirmed') {
      await inspectHistory(row.actor, draft);
      row.state = 'ready';
      await save();
    }
    return actual;
  }

  async function run(rawActor, input, context, guard) {
    const actor = director(rawActor);
    if (typeof context?.sessionPath !== 'string' || !context.sessionPath.trim()) fail('DENIED');
    const sessionPath = context.sessionPath;
    const { action, handoffId } = input ?? {};
    requireInput(['prepare', 'execute', 'check', 'request_start', 'start'].includes(action));
    const proposal = action === 'prepare' ? parseDraft(input) : null;
    if (!proposal) {
      fields(input, ['action', 'handoffId']);
      requireInput(typeof handoffId === 'string' && /^handoff-[a-f0-9]{32}$/.test(handoffId));
    }
    const key = proposal && hash([actor.agentId, input.idempotencyKey]);
    const flight = ['execute', 'start'].includes(action) && `${file}:${handoffId}`;
    if (flight && flights.has(flight)) fail('IN_PROGRESS');
    if (flight) flights.add(flight);
    try {
      return await transact(file, guard, async (rows, save) => {
        const row = rows.find(r => proposal ? r.key === key : r.handoffId === handoffId);
        if (row && (!same(row.actor, actor) || row.sessionHash !== hash([row.handoffId, sessionPath]))) fail('DENIED');
        if (proposal) {
          const draft = await inspect(actor, proposal, guard);
          if (row) {
            if (!same(draft, row.draft)) fail('IDEMPOTENCY_CONFLICT');
            return summary(row);
          }
          const id = `handoff-${randomUUID().replaceAll('-', '')}`;
          const next = { handoffId: id, key, actor, sessionHash: hash([id, sessionPath]), draft, state: 'pending_create' };
          rows.push(next);
          await save();
          return summary(next);
        }
        if (!row) fail('NOT_FOUND');
        const starting = action === 'request_start' || action === 'start';
        if (row.projectId && !starting) await inspectHistory(actor, row.draft);
        else await inspect(actor, row.draft, guard);
        if (row.state === 'receipt_mismatch' || row.state === 'create_failed') {
          if (action === 'check') return summary(row);
          fail(row.state === 'receipt_mismatch' ? 'RECEIPT_MISMATCH' : 'CREATE_FAILED');
        }
        if (action === 'execute') {
          if (row.state === 'create_approved' || (row.state === 'create_unconfirmed'
              && row.draft.mode === 'derive_new_goal' && !row.projectId)) await dispatch(row, context, guard, save);
          else if (!row.projectId) fail(row.state === 'create_unconfirmed' ? 'CREATE_UNCONFIRMED' : 'APPROVAL_REQUIRED');
        }
        const actual = row.projectId && await reconcile(row, context, guard, save);
        if (starting) {
          if (!linked.has(row.state) || actual.goalState !== 'unmanaged' || actual.startup?.state !== 'skipped') fail('PROJECT_NOT_IDLE');
          if (action === 'request_start') {
            if (row.state !== 'ready') fail('APPROVAL_CONFLICT');
            row.state = 'pending_start';
            await save();
          } else {
            if (row.state !== 'start_approved') fail('APPROVAL_REQUIRED');
            row.state = 'start_unconfirmed';
            await save();
            await check(guard);
            let result;
            try { result = await projects.goal('start', { projectId: row.projectId, authorized: true }, context); }
            catch { fail('START_UNCONFIRMED'); }
            if (result?.projectId !== row.projectId || result.state !== 'active') fail('START_UNCONFIRMED');
            row.state = 'started';
            await save();
          }
        }
        return summary(row);
      });
    } finally { if (flight) flights.delete(flight); }
  }

  async function links(rawActor, input) {
    const actor = rawActor?.role === 'user' ? { role: 'user' } : director(rawActor);
    fields(input, ['projectId', 'candidateGoalId']);
    const { projectId, candidateGoalId } = input;
    requireInput(Object.keys(input).length === 1 && (project(projectId) || candidate(candidateGoalId)));
    const items = [];
    for (const row of await load(file)) {
      if (!linked.has(row.state) || (projectId && row.projectId !== projectId)
          || (candidateGoalId && row.draft.candidateGoalId !== candidateGoalId)) continue;
      if (actor.role !== 'user' && !same(row.actor, actor) && !actor.projectIds.includes(row.projectId)) continue;
      const { candidateGoalId: id, version, mode } = row.draft;
      try { await inspectHistory(actor, row.draft); }
      catch (error) {
        if (['HORIZONS_NOT_FOUND', 'HORIZONS_DENIED', 'HORIZONS_SOURCE_DENIED', 'HORIZONS_VERSION_CONFLICT'].includes(error?.code)) continue;
        throw error;
      }
      items.push({ candidateGoalId: id, version, projectId: row.projectId, state: row.state, mode });
    }
    return { items };
  }

  return { run, pending, decide, links };
}
