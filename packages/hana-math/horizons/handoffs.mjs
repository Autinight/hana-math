import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { hashRequestPayload as hash, IDEMPOTENCY_KEY_RE } from '../idempotency-store.mjs';
import { MAX_PROJECT_REFERENCES } from '../project-references.mjs';
import { isProjectWorkerCount } from '../project-workers.mjs';
import { evidencePolicy } from './evidence.mjs';
import { authorIdentity, authorKey } from './actors.mjs';
import { readSnapshot, writeSnapshot } from './storage.mjs';

const writers = new Map();
const flights = new Set();
// Legacy states remain on disk until an explicit dispatch replaces them.
const prepared = new Set(['prepared', 'pending_create', 'create_approved']);
const startable = new Set(['ready', 'pending_start', 'start_approved']);
// Main and Worker selection finish before the project allocates a Goal.
const selectionFailures = new Set(['MODEL_NOT_AVAILABLE', 'INVALID_THINKING_LEVEL', 'TOOL_SELECTION_UNCONFIRMED']);
const creationDenials = new Set([
  'CALLER_UNBOUND', 'PROJECT_CREATOR_DENIED', 'PROJECT_OWNER_DENIED', 'PROJECT_INVALID_INPUT',
  'PROJECT_REFERENCE_NOT_FOUND', 'PROJECT_SUCCESSION_SUBPROJECT_FORBIDDEN', 'PROJECT_SUPERSEDED_READONLY',
  'POOL_LEGACY_DENIED', 'POOL_ROSTER_REQUIRED', 'POOL_INVALID_CAPACITY', 'POOL_ACCESS_DENIED',
  'PROOF_ARTIFACT_NOT_FOUND', 'FORK_ARTIFACT_INVALID', 'FORK_ARTIFACT_SOURCE_UNAVAILABLE',
  'IDEMPOTENCY_KEY_CONFLICT', 'IDEMPOTENCY_INVALID_KEY',
]);
const linked = new Set([...startable, 'start_rejected', 'start_unconfirmed', 'started']);
const project = id => typeof id === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(id);
const task = id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(id);
const candidate = id => typeof id === 'string' && /^candidate-[a-f0-9]{32}$/.test(id);
const positive = n => Number.isSafeInteger(n) && n > 0;
const same = (a, b) => hash(a) === hash(b);

function fail(code) {
  throw Object.assign(new Error(`HORIZONS_${code}`), { code: `HORIZONS_${code}` });
}
function requireInput(ok) { if (!ok) fail('INVALID_INPUT'); }
function fields(input, allowed) {
  requireInput(input && typeof input === 'object' && !Array.isArray(input)
    && Object.keys(input).every(k => allowed.includes(k)));
}
async function check(guard) {
  try { if (await guard() !== false) return; }
  catch (error) { if (error?.code?.startsWith('HORIZONS_')) throw error; }
  fail('DENIED');
}

function parseDraft(input, pool) {
  const { candidateGoalId, expectedVersion: version, mode, workers, researchers, capacity, idempotencyKey } = input;
  const staffing = pool ? { researchers, capacity } : { workers };
  const common = ['action', 'candidateGoalId', 'expectedVersion', 'mode', 'idempotencyKey', ...Object.keys(staffing)];
  requireInput(candidate(candidateGoalId) && positive(version)
    && typeof idempotencyKey === 'string' && IDEMPOTENCY_KEY_RE.test(idempotencyKey));
  if (pool) requireInput(positive(capacity) && Array.isArray(researchers) && new Set(researchers).size === researchers.length);
  else requireInput(isProjectWorkerCount(workers));
  const draft = { candidateGoalId, version, mode, ...staffing };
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

function inspectRoster(pool, draft, projectId) {
  return pool.transaction(({ index }) => {
    const byName = new Map(Object.entries(index.people).filter(([, p]) => !p.retired).map(([id, person]) => [person.romanName, id]));
    const selected = draft.researchers.map(name => byName.get(name));
    if (selected.includes(undefined) || draft.profileIds && !same(selected, draft.profileIds)) fail('ROSTER_CHANGED');
    if (projectId) {
      const grant = index.grants[projectId];
      if (!grant) fail('ROSTER_REQUIRED');
      if (grant.capacity !== draft.capacity || grant.members.length !== selected.length
        || grant.members.some(member => !selected.includes(member.id))) fail('ROSTER_CHANGED');
    }
    return selected;
  });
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

function summary(row) {
  const { handoffId, draft: { candidateGoalId, version, mode }, projectId, taskId } = row;
  const state = prepared.has(row.state) ? 'prepared' : startable.has(row.state) ? 'ready' : row.state;
  return { handoffId, candidateGoalId, version, mode, state, ...(projectId && { projectId }), ...(taskId && { taskId }) };
}
function matchesConfiguration(config, draft) {
  const ordinary = draft.mode === 'create';
  return config.startGoal === false && config.workers === draft.workers && Array.isArray(config.referenceProjectIds)
    && same(config.referenceProjectIds, draft.referenceProjectIds ?? [])
    && config.problem === (ordinary ? draft.problem : draft.problem.trim())
    && (ordinary ? config.derivedFrom == null : pinned(config.derivedFrom, draft));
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
        refreshValidity: true }, evidencePolicy);
      if (artifact?.projectId !== sourceProjectId || artifact.artifactId !== sourceArtifactId || artifact.contentHash !== contentHash
          || artifact.currentValidity?.status !== 'valid' || artifact.currentValidity.sourceAvailable === false) fail('EVIDENCE_MISMATCH');
    }
    return { ...draft, problem: entry.body, sources };
  }

  // A receipt refers to the original draft even after the candidate changes.
  async function inspectHistory(actor, draft) {
    const { candidateGoalId, version, problem } = draft;
    const entry = await archive.read(actor, { action: 'get', candidateGoalId });
    const original = entry.version === version ? entry : entry.history?.find(item => item.version === version);
    if (entry.candidateGoalId !== candidateGoalId || original?.body !== problem) fail('VERSION_CONFLICT');
  }

  async function dispatch(row, context, guard, save) {
    const { mode, problem, workers, referenceProjectIds, sourceProjectId, sourceArtifactId } = row.draft;
    const setup = workers === undefined ? { startGoal: false } : { workers, startGoal: false };
    row.state = 'create_unconfirmed';
    row.attempts = (row.attempts ?? 0) + 1;
    await save();
    await check(guard);
    // Keep the actual receipt even if the Director changes during dispatch.
    async function remember(receipt) {
      const id = receipt?.projectId;
      const matches = project(id) && (!row.projectId || row.projectId === id)
        && (mode === 'create' ? task(receipt.taskId) && (!row.taskId || row.taskId === receipt.taskId)
          : pinned(receipt, row.draft) && id !== sourceProjectId && receipt.snapshotCreatedFromBranch !== true);
      if (matches && row.state === 'setup_unconfirmed') return;
      if (!row.projectId && project(id)) row.projectId = id;
      if (mode === 'create' && !row.taskId && task(receipt?.taskId)) row.taskId = receipt.taskId;
      // Pin the receipt now, but publish a queue link only after an authorized
      // reconciliation has checked the project's task and state.
      row.state = matches ? 'setup_unconfirmed' : 'receipt_mismatch';
      await save(() => true);
      if (!matches) fail('RECEIPT_MISMATCH');
    }
    let receipt;
    try {
      if (mode === 'create') {
        const refs = referenceProjectIds.map(projectId => ({ projectId }));
        receipt = await projects.create({ problem, ...setup, ...(refs.length && { referenceProjects: refs }) },
          context, async receipt => { await remember(receipt); await check(guard); });
      } else {
        // Namespace the fork key by this handoff, never by an untrusted
        // caller-supplied key that could alias an unrelated fork on this source.
        receipt = await projects.forkFromProof({ mode, sourceProjectId, sourceArtifactId, newProblem: problem,
          ...setup, idempotencyKey: row.handoffId }, context);
      }
    } catch (error) {
      if (!row.projectId && project(error?.projectId)) {
        if (mode === 'create' && error.taskId == null) {
          row.projectId = error.projectId;
          row.state = 'setup_unconfirmed';
          await save(() => true);
        } else await remember(error);
      }
      if (!row.projectId && row.attempts === 1 && creationDenials.has(error?.code)) {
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

  async function reconcile(actor, row, context, guard, save) {
    const { draft, projectId, taskId } = row;
    await check(guard);
    const actual = await projects.horizonReceipt(projectId, context);
    const ordinary = draft.mode === 'create';
    async function mismatch() {
      // Keep the IDs for a later check, but do not advertise a disputed queue entry.
      if (row.state === 'queued') { row.state = 'setup_unconfirmed'; await save(); }
      fail('RECEIPT_MISMATCH');
    }
    if (actual?.projectId !== projectId || (ordinary && taskId && actual.taskId !== taskId)) return mismatch();
    if (ordinary && !taskId) {
      if (!task(actual.taskId) || !matchesConfiguration(actual, draft)) return mismatch();
      row.taskId = actual.taskId;
      await save();
    }
    if (actual.state !== 'ready') {
      if (linked.has(row.state)) fail('PROJECT_NOT_READY');
      const state = ['queued', 'preparing'].includes(actual.state) ? 'queued' : 'setup_unconfirmed';
      if (state !== row.state) { row.state = state; await save(); }
      return actual;
    }
    // A separate math_goal start can precede the first check. A managed Goal
    // explains an accepted kickoff, but cannot confirm a lost handoff start.
    const managed = actual.goalState && actual.goalState !== 'unmanaged';
    if ((actual.startup?.state !== 'skipped' && !(managed && actual.startup?.state === 'accepted'))
        || !matchesConfiguration(actual, draft)) return mismatch();
    if (row.state === 'queued' || row.state === 'setup_unconfirmed') {
      await inspectHistory(actor, draft);
      row.state = 'ready';
      await save();
    }
    return actual;
  }

  async function run(rawActor, input, context, guard, pool) {
    const actor = authorIdentity(rawActor);
    if (!actor || typeof context?.sessionPath !== 'string' || !context.sessionPath.trim()) fail('DENIED');
    const { action, handoffId } = input ?? {};
    requireInput(['prepare', 'execute', 'check', 'start'].includes(action));
    const proposal = action === 'prepare' ? parseDraft(input, pool) : null;
    if (!proposal) {
      fields(input, ['action', 'handoffId']);
      requireInput(typeof handoffId === 'string' && /^handoff-[a-f0-9]{32}$/.test(handoffId));
    }
    const key = proposal && hash(authorKey(actor, input.idempotencyKey));
    const flight = ['execute', 'start'].includes(action) && `${file}:${handoffId}`;
    if (flight && flights.has(flight)) fail('IN_PROGRESS');
    if (flight) flights.add(flight);
    try {
      return await transact(file, guard, async (rows, save) => {
        const row = rows.find(r => proposal ? r.key === key : r.handoffId === handoffId);
        if (proposal) {
          const draft = await inspect(actor, proposal, guard);
          if (pool) draft.profileIds = await inspectRoster(pool, draft);
          if (row) {
            if (!same(draft, row.draft)) fail('IDEMPOTENCY_CONFLICT');
            return summary(row);
          }
          const id = `handoff-${randomUUID().replaceAll('-', '')}`;
          const next = { handoffId: id, key, actor, draft, state: 'prepared' };
          rows.push(next);
          await save();
          return summary(next);
        }
        if (!row) fail('NOT_FOUND');
        const starting = action === 'start';
        if (action === 'check' || (row.projectId && !starting)) await inspectHistory(actor, row.draft);
        else await inspect(actor, row.draft, guard);
        if (row.state === 'receipt_mismatch' || row.state === 'create_failed') {
          if (action === 'check') return summary(row);
          fail(row.state === 'receipt_mismatch' ? 'RECEIPT_MISMATCH' : 'CREATE_FAILED');
        }
        if (action === 'execute' && !row.projectId) {
          if (row.state === 'create_rejected') fail('DENIED');
          if (!prepared.has(row.state) && !(row.state === 'create_unconfirmed' && row.draft.mode === 'derive_new_goal')) {
            fail('CREATE_UNCONFIRMED');
          }
          if (pool && !row.draft.researchers) fail('ROSTER_REQUIRED');
          if (row.draft.researchers) await inspectRoster(pool, row.draft);
          row.executedBy ??= actor;
          await dispatch(row, context, guard, save);
        }
        const actual = row.projectId && await reconcile(actor, row, context, guard, save);
        if (starting) {
          if (row.state === 'start_rejected') fail('DENIED');
          if (actual?.goalState !== 'unmanaged' || actual.startup?.state !== 'skipped') fail('PROJECT_NOT_IDLE');
          if (row.state === 'start_unconfirmed') fail('START_UNCONFIRMED');
          if (!startable.has(row.state)) fail('PROJECT_NOT_IDLE');
          if (row.draft.researchers) await inspectRoster(pool, row.draft, row.projectId);
          const before = row.state;
          row.startedBy = actor;
          row.state = 'start_unconfirmed';
          await save();
          await check(guard);
          let result;
          try { result = await projects.goal('start', { projectId: row.projectId, authorized: true }, context); }
          catch (error) {
            if (!selectionFailures.has(error?.code)) fail('START_UNCONFIRMED');
            row.state = before;
            delete row.startedBy;
            await save();
            fail(error.code);
          }
          if (result?.projectId !== row.projectId || result.state !== 'active') fail('START_UNCONFIRMED');
          row.state = 'started';
          await save();
        }
        return summary(row);
      });
    } finally { if (flight) flights.delete(flight); }
  }

  async function links(rawActor, input) {
    const actor = rawActor?.role === 'user' ? { role: 'user' } : authorIdentity(rawActor);
    if (!actor) fail('DENIED');
    fields(input, ['projectId', 'candidateGoalId']);
    const { projectId, candidateGoalId } = input;
    requireInput(Object.keys(input).length === 1 && (project(projectId) || candidate(candidateGoalId)));
    const items = [];
    for (const row of await load(file)) {
      const confirmed = linked.has(row.state) || row.state === 'queued';
      if (projectId && (!confirmed || row.projectId !== projectId)) continue;
      if (candidateGoalId && row.draft.candidateGoalId !== candidateGoalId) continue;
      if (!confirmed && !prepared.has(row.state) && !['create_unconfirmed', 'setup_unconfirmed'].includes(row.state)) continue;
      const { handoffId, candidateGoalId: id, version, mode, state } = summary(row);
      try { await inspectHistory(actor, row.draft); }
      catch (error) {
        if (['HORIZONS_NOT_FOUND', 'HORIZONS_VERSION_CONFLICT'].includes(error?.code)) continue;
        throw error;
      }
      items.push({ handoffId, candidateGoalId: id, version, mode, state: state === 'start_rejected' ? 'ready' : state,
        ...(confirmed && row.projectId && { projectId: row.projectId }) });
    }
    return { items };
  }

  return { run, links };
}
