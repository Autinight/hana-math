// Public cross-project read-only query layer for Paper Studio (and future cross-project Main reads).
// Strictly read-only: never mutates source projects, Fact Graph, Global Memory, or Goal records.
// Truth tiering: Fact Graph is canonical math authority; Global Memory is explicitly tagged
// authority: "non-canonical-memory" so no consumer mistakes findings/obstacles for proved theorems.
import templates from '../messages.generated.mjs';
import { message, substitute } from '../messages.mjs';
import { createContextStore, contextId } from '../context-service.mjs';
import { createProjectCoreAccess, PROJECT_CORE_STATE_PERSISTED } from '../project-core-access.mjs';
import { isObjectiveProject, normalizeProjectLineage } from '../data-compat.mjs';
import { validateFactPage } from '../fact-page.mjs';

export const CANONICAL_GRAPH_AUTHORITY = 'canonical-fact-graph';
export const NON_CANONICAL_MEMORY_AUTHORITY = 'non-canonical-memory';
export const RESEARCH_NARRATIVE_FILENAME = 'RESEARCH_NARRATIVE.md';
export const MAX_NARRATIVE_BYTES = 64 * 1024;
const MAX_BATCH_FACTS = 64;
const FACT_ID_RE = /^[a-f0-9]{16}$/;
const SOURCE_REF_RE = /^([a-z0-9-]+):(?:(pa-[a-f0-9]{12}):)?([a-f0-9]{16})(?::([a-f0-9]{16}))?$/;

export const READ_ONLY_CORE_OPS = Object.freeze(new Set([
  'objective_fact_graph',
  'fact_list_page',
  'fact_get',
  'proof_artifact_check_validity',
  'fact_search',
  'graph_neighbors',
]));

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

/** Format a RESEARCH_NARRATIVE.md handoff document written at source project completion. */
export function formatResearchNarrative({ projectId, goalId = null, completedAt, factIds = [], narrative = '', problemSummary = '', factStatements = {} } = {}) {
  check(typeof projectId === 'string' && projectId.length > 0, 'PAPER_QUERY_INVALID_INPUT', 'projectId is required');
  const ids = Array.isArray(factIds) ? factIds.filter(id => typeof id === 'string' && FACT_ID_RE.test(id)) : [];
  let head = templates.P9[5];
  if (!goalId) head = head.replace(' · Goal {{goalId}}', '');
  if (!Number.isSafeInteger(completedAt)) head = head.replace(' · completed {{completedAt}}', '');
  if (!ids.length) head = head.split('\nHeadline Facts')[0];
  const blocks = [substitute(head, {
    projectId, goalId, factIds: ids.join(', '),
    completedAt: Number.isSafeInteger(completedAt) ? new Date(completedAt).toISOString() : null,
  }, 'P9')];
  if (typeof narrative === 'string' && narrative.trim()) blocks.push(message('P9', { narrative }, 6));
  if (ids.length || problemSummary?.trim()) {
    const [summary, question, conclusions] = templates.P9[7].split('\n\n');
    blocks.push(summary);
    if (problemSummary?.trim()) blocks.push(substitute(question, { problem: problemSummary }, 'P9'));
    if (ids.length) {
      const [heading, ...row] = conclusions.split('\n');
      const statements = ids.map(factId => substitute(row.join('\n'), {
        factId,
        completeStatement: factStatements[factId]?.trim()
          ? factStatements[factId] : 'The registered statement was unavailable when this summary was prepared.',
      }, 'P9'));
      blocks.push(heading + '\n' + statements.join('\n\n'));
    }
  }
  return blocks.join('\n\n') + '\n';
}

/** Validate an optional narrative string passed to goal.complete. */
export function validateCompletionNarrative(value) {
  if (value === undefined) return undefined;
  check(typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
    && Buffer.byteLength(value, 'utf8') <= MAX_NARRATIVE_BYTES,
    'MAIN_CONTROL_INVALID_INPUT', 'narrative must be non-empty UTF-8 text (<= 64 KiB, no NUL)');
  return value;
}

/** Read a UTF-8 file safely from store, returning null if ENOENT. */
async function readOptionalText(store, relativePath) {
  try {
    const buf = await store.read(relativePath);
    return buf.toString('utf8');
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

async function readOptionalJson(store, relativePath) {
  try {
    return await store.readJson(relativePath);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

function isCorruptJsonError(error) {
  return error instanceof SyntaxError
    || error?.name === 'SyntaxError'
    || ['CONTEXT_INVALID_JSON', 'CONTEXT_JSON_INVALID', 'INVALID_JSON'].includes(error?.code);
}

// Malformed records do not hide healthy projects. Storage failures must reach the caller.
async function readListingRecord(store, relativePath) {
  try {
    return await readOptionalJson(store, relativePath);
  } catch (error) {
    if (isCorruptJsonError(error)) return null;
    throw error;
  }
}

/**
 * Create a strictly read-only cross-project query service.
 *
 * Options:
 * - sdk: Hana App SDK (provides dataDir and tasks for Core access)
 * - dataDir: fallback when sdk is omitted (for pure unit tests)
 * - createCore: factory for Python Core runtime (used via createProjectCoreAccess)
 * - readCore: optional injected async (projectId, operation, args) => result (bypasses Core spawn in tests)
 * - store: optional createContextStore(dataDir) override
 * - allowedProjectIds: optional string[] restricting which projects may be queried (null = any valid projectId)
 * - defaultProjectId: optional string used when caller omits projectId (single-source ergonomics)
 * - author: logical reader label for read-only Core calls (default 'paper-studio-reader')
 */
export function createProjectReadQuery({
  sdk = null,
  dataDir = sdk?.dataDir,
  createCore = null,
  readCore = null,
  store = null,
  allowedProjectIds = null,
  defaultProjectId = null,
  lookupPinnedFact = null,
  author = 'paper-studio-reader',
} = {}) {
  const effectiveStore = store || (typeof dataDir === 'string' ? createContextStore(dataDir) : null);
  const allowed = Array.isArray(allowedProjectIds)
    ? new Set(allowedProjectIds.map(id => contextId(id)))
    : null;
  const fallbackProjectId = defaultProjectId !== null && defaultProjectId !== undefined
    ? contextId(defaultProjectId)
    : (allowed && allowed.size === 1 ? [...allowed][0] : null);

  // Per-project serialized read-only CoreAccess pool (lazy, never writes source project core/ records).
  const corePool = new Map();
  const coreQueues = new Map();
  let disposed = false;

  function resolveProjectId(projectId) {
    check(!disposed, 'PAPER_QUERY_DISPOSED', 'ProjectReadQuery has been disposed');
    const chosen = projectId === undefined || projectId === null || projectId === ''
      ? fallbackProjectId
      : contextId(projectId);
    check(typeof chosen === 'string' && chosen.length > 0, 'PAPER_QUERY_PROJECT_REQUIRED',
      'projectId is required when querying across multiple source projects');
    if (allowed) {
      check(allowed.has(chosen), 'PAPER_QUERY_PROJECT_FORBIDDEN',
        `Project ${chosen} is not mounted as a readable source`);
    }
    return chosen;
  }

  async function callCoreRead(projectId, operation, args = {}) {
    check(READ_ONLY_CORE_OPS.has(operation), 'PAPER_QUERY_FORBIDDEN_OPERATION',
      `Operation ${operation} is not permitted in read-only query layer`);
    const pid = resolveProjectId(projectId);
    if (typeof readCore === 'function') {
      return readCore(pid, operation, args);
    }
    check(sdk && typeof createCore === 'function', 'PAPER_QUERY_CORE_UNAVAILABLE',
      'Core read adapter is not configured');
    // Serialize read calls per project because createProjectCoreAccess allows one active call at a time.
    const prev = coreQueues.get(pid) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    coreQueues.set(pid, prev.catch(() => {}).then(() => gate));
    await prev.catch(() => {});
    try {
      let access = corePool.get(pid);
      if (!access) {
        access = createProjectCoreAccess(sdk, {
          projectId: pid,
          author,
          createCore,
          // Strictly read-only: acknowledge in-memory without writing into source project records.
          onState: () => PROJECT_CORE_STATE_PERSISTED,
        });
        corePool.set(pid, access);
      }
      return await access.call(operation, args);
    } finally {
      release();
    }
  }

  async function factGraphMap({ projectId, cursor } = {}) {
    const pid = resolveProjectId(projectId);
    const data = await callCoreRead(pid, 'objective_fact_graph', { action: 'map', ...(cursor ? { cursor } : {}) });
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  /** Paginate canonical verified facts in a source project. */
  async function factListPage({ projectId, cursor, limit } = {}) {
    const pid = resolveProjectId(projectId);
    const args = {};
    if (cursor !== undefined) args.cursor = cursor;
    if (limit !== undefined) args.limit = limit;
    const data = await callCoreRead(pid, 'fact_list_page', args);
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...validateFactPage(data, pid, args) };
  }

  async function checkProofPins({ projectId, proofPins }) {
    const pid = resolveProjectId(projectId);
    const ids = Object.keys(proofPins);
    // A paper may span more than the Core's 512-fact validity request limit.
    for (let offset = 0; offset < ids.length; offset += 512) {
      const closureFactIds = ids.slice(offset, offset + 512);
      const validity = await callCoreRead(pid, 'proof_artifact_check_validity', {
        closureFactIds, factDigests: Object.fromEntries(closureFactIds.map(id => [id, proofPins[id].sha256])),
      });
      if (validity.status !== 'valid') {
        throw Object.assign(fail('PAPER_PROJECT_PROOF_INVALID', validity.reason || 'Invalid pinned project proof'),
          { currentValidity: validity });
      }
    }
  }

  async function archivedProof({ projectId, factId, proofId }) {
    const pid = resolveProjectId(projectId);
    check(typeof factId === 'string' && FACT_ID_RE.test(factId) && typeof proofId === 'string' && FACT_ID_RE.test(proofId),
      'PAPER_QUERY_INVALID_INPUT', 'Invalid pinned fact or proof ID');
    const bytes = await effectiveStore.read(`context/projects/${pid}/shared/fact_graph/proofs/${factId}/${proofId}.md`);
    const markdown = bytes.toString('utf8');
    const head = markdown.split('\n---\n', 1)[0];
    const list = /^predecessors: \[([^\]]*)\]$/m.exec(head);
    check(list, 'PAPER_SOURCE_INVALID_FACT', 'Missing archived proof predecessors');
    return { fact_id: factId, markdown, predecessors: list[1] ? list[1].split(', ') : [] };
  }

  /** A qualified skeleton/ledger reference must never fall through to the live projection. */
  async function factGet({ projectId, factId, artifactId, proofId } = {}) {
    const ref = typeof factId === 'string' && SOURCE_REF_RE.exec(factId);
    const pid = resolveProjectId(projectId ?? ref?.[1]);
    const id = ref?.[3] ?? factId;
    check(typeof id === 'string' && FACT_ID_RE.test(id)
      && (artifactId === undefined || typeof artifactId === 'string' && /^pa-[a-f0-9]{12}$/.test(artifactId))
      && (proofId === undefined || typeof proofId === 'string' && FACT_ID_RE.test(proofId)),
    'PAPER_QUERY_INVALID_INPUT', 'Invalid source fact, artifact or proof ID');
    const pinned = await lookupPinnedFact?.(pid, id, { artifactId: artifactId ?? ref?.[2], proofId: proofId ?? ref?.[4], ref: ref?.[0] });
    check(pinned || !(ref || artifactId || proofId), 'PAPER_SOURCE_PIN_MISMATCH', 'No matching mounted proof');
    const fact = pinned ?? await callCoreRead(pid, 'fact_get', { fact_id: id });
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, fact };
  }

  /** Batch read up to 64 canonical facts from a project. */
  async function factBatchGet({ projectId, artifactId, factIds, strict = false } = {}) {
    const pid = resolveProjectId(projectId);
    check(Array.isArray(factIds) && factIds.length > 0 && factIds.length <= MAX_BATCH_FACTS,
      'PAPER_QUERY_INVALID_INPUT', `factIds must be a non-empty array of at most ${MAX_BATCH_FACTS} IDs`);
    const uniqueIds = [...new Set(factIds)];
    for (const id of uniqueIds) {
      check(typeof id === 'string' && (FACT_ID_RE.test(id) || SOURCE_REF_RE.test(id)),
        'PAPER_QUERY_INVALID_INPUT', `Invalid factId: ${id}`);
    }
    const facts = [];
    const missing = [];
    for (const id of uniqueIds) {
      try {
        const { fact } = await factGet({ projectId: pid, artifactId, factId: id });
        facts.push(fact);
      } catch (error) {
        if (strict) throw error;
        missing.push({ factId: id, code: error?.code || 'FACT_READ_FAILED' });
      }
    }
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, facts, missing };
  }

  /** BM25 search across canonical facts in a source project. */
  async function factSearch({ projectId, cursor, query, limit = 10 } = {}) {
    const pid = resolveProjectId(projectId);
    check(typeof query === 'string' && query.trim().length > 0, 'PAPER_QUERY_INVALID_INPUT', 'query is required');
    const data = await callCoreRead(pid, 'fact_search', { query, limit, ...(cursor ? { cursor } : {}) });
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  async function graphNeighbors({ projectId, cursor, anchorId, depth = 1 } = {}) {
    const pid = resolveProjectId(projectId);
    check(typeof anchorId === 'string' && FACT_ID_RE.test(anchorId), 'PAPER_QUERY_INVALID_INPUT');
    const data = await callCoreRead(pid, 'graph_neighbors', {
      ...(cursor ? { cursor } : {}),
      anchorId,
      depth,
    });
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  /** Read source project glossary.json (strictly read-only). */
  async function glossary({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    if (!effectiveStore) return { projectId: pid, glossary: {}, count: 0 };
    const raw = await readOptionalJson(effectiveStore, `context/projects/${pid}/shared/fact_graph/glossary.json`);
    const map = isPlainObject(raw) ? raw : {};
    return { projectId: pid, glossary: map, count: Object.keys(map).length };
  }

  async function projectSummary(pid) {
    let problem = null;
    let researchNarrative = null;
    let completion = null;
    let goalState = null;

    if (effectiveStore) {
      problem = await readOptionalText(effectiveStore, `context/projects/${pid}/main/PROBLEM.md`);
      researchNarrative = await readOptionalText(effectiveStore, `research/projects/${pid}/${RESEARCH_NARRATIVE_FILENAME}`)
        ?? await readOptionalText(effectiveStore, `context/projects/${pid}/main/${RESEARCH_NARRATIVE_FILENAME}`);
      const goalRecord = await readOptionalJson(effectiveStore, `research/main-controls/${pid}.json`);
      if (isPlainObject(goalRecord)) {
        goalState = typeof goalRecord.state === 'string' ? goalRecord.state : null;
        if (isPlainObject(goalRecord.completion) && Array.isArray(goalRecord.completion.factIds)) {
          completion = {
            at: goalRecord.completion.at ?? null,
            factIds: goalRecord.completion.factIds.filter(id => typeof id === 'string' && FACT_ID_RE.test(id)),
          };
        }
      }
    }

    return { problem, researchNarrative, goalState, completion, completionFactIds: completion?.factIds ?? [] };
  }

  async function projectDocs({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    const summary = await projectSummary(pid);
    const operator = effectiveStore ? await readOptionalText(effectiveStore, `context/projects/${pid}/main/OPERATOR.md`) : null;
    const projectNotes = effectiveStore ? await readOptionalText(effectiveStore, `research/projects/${pid}/objectives/project.md`) : null;
    return {
      authority: NON_CANONICAL_MEMORY_AUTHORITY,
      projectId: pid,
      ...summary,
      operator,
      projectNotes,
    };
  }

  /**
   * List readable source research projects across the App dataDir (strictly read-only).
   * Never exposes creator/main session paths, tokens, or credentials so any Hana assistant
   * can safely discover mountable research projects for Paper Studio.
   */
  async function listProjects({ canMountSource } = {}) {
    check(!disposed, 'PAPER_QUERY_DISPOSED', 'ProjectReadQuery has been disposed');
    if (!effectiveStore) return { count: 0, projects: [] };
    let entries;
    try {
      entries = await effectiveStore.list('research/projects');
    } catch (err) {
      if (err?.code === 'ENOENT') return { count: 0, projects: [] };
      throw err;
    }
    const projectIds = [...entries]
      .filter(name => typeof name === 'string' && /^project-[a-z0-9][a-z0-9-]{0,59}$/.test(name))
      .filter(pid => (!allowed || allowed.has(pid)) && (!canMountSource || canMountSource(pid)))
      .sort();

    const rows = [];
    for (const pid of projectIds) {
      const projMeta = await readListingRecord(effectiveStore, `research/projects/${pid}/project.json`);
      if (!isObjectiveProject(projMeta) || projMeta.state !== 'ready') continue;
      try {
        const lineage = normalizeProjectLineage(projMeta, { projectId: pid });
        if (lineage.projectKind !== 'primary' || lineage.lifecycle === 'staging') continue;
      } catch (err) {
        if (err?.code === 'PROJECT_RECORD_INVALID') continue;
        throw err;
      }

      const problem = await readOptionalText(effectiveStore, `context/projects/${pid}/main/PROBLEM.md`);
      const narrative = await readOptionalText(effectiveStore, `research/projects/${pid}/${RESEARCH_NARRATIVE_FILENAME}`)
        ?? await readOptionalText(effectiveStore, `context/projects/${pid}/main/${RESEARCH_NARRATIVE_FILENAME}`);
      const goalRecord = await readListingRecord(effectiveStore, `research/main-controls/${pid}.json`);
      const goalState = typeof goalRecord?.state === 'string' ? goalRecord.state : null;
      const completionFactIds = isPlainObject(goalRecord?.completion) && Array.isArray(goalRecord.completion.factIds)
        ? goalRecord.completion.factIds.filter(id => typeof id === 'string' && FACT_ID_RE.test(id))
        : [];
      const problemPreview = typeof problem === 'string'
        ? problem.trim().replace(/\s+/g, ' ').slice(0, 240)
        : '';

      rows.push({
        projectId: pid,
        state: projMeta.state,
        goalState,
        completed: goalState === 'completed' || completionFactIds.length > 0,
        completionFactIds,
        hasResearchNarrative: Boolean(narrative && narrative.trim()),
        problemPreview,
      });
    }
    return { count: rows.length, projects: rows };
  }

  async function factSummary(projectId, limit) {
    let index = await factListPage({ projectId, limit: limit === 0 ? 1 : undefined });
    const totalFacts = index.page.total;
    if (limit === 0) return { totalFacts, terminalFacts: null };

    // A later page can cite any earlier Fact, so select tips only after the last page.
    const facts = [...index.facts];
    while (index.page.hasMore) {
      index = await factListPage({ projectId, cursor: index.page.nextCursor });
      facts.push(...index.facts);
    }
    const referenced = new Set(facts.flatMap(f => f.predecessors));
    const terminalFacts = facts.filter(f => !referenced.has(f.fact_id)).slice(0, limit)
      .map(({ fact_id, statementPreview, statementPreviewTruncated }) => ({
        factId: fact_id, statementPreview, statementPreviewTruncated,
      }));
    return { totalFacts, terminalFacts };
  }

  /**
   * Read-only inspection of one source project for Paper Studio mounting:
   * problem text, goalState, completionFactIds, narrative preview, totalFacts,
   * and terminal (out-degree 0) verified facts as candidate headlineFactIds.
   */
  async function inspectProject({ projectId, maxTerminalFacts = 32 } = {}) {
    const pid = resolveProjectId(projectId);
    const docs = await projectSummary(pid);
    const limit = Number.isInteger(maxTerminalFacts) && maxTerminalFacts >= 0
      ? Math.min(maxTerminalFacts, 64)
      : 32;
    // Keep completion records available if the index changes during inspection.
    const { totalFacts, terminalFacts } = await factSummary(pid, limit)
      .catch(() => ({ totalFacts: null, terminalFacts: null }));
    const suggestedHeadlineFactIds = docs.completionFactIds.length > 0
      ? [...docs.completionFactIds]
      : terminalFacts?.map(f => f.factId) ?? null;

    return {
      projectId: pid,
      goalState: docs.goalState,
      completed: docs.goalState === 'completed' || docs.completionFactIds.length > 0,
      problemPreview: typeof docs.problem === 'string' ? docs.problem.trim().slice(0, 2000) : '',
      hasResearchNarrative: Boolean(docs.researchNarrative && docs.researchNarrative.trim()),
      researchNarrativePreview: typeof docs.researchNarrative === 'string' ? docs.researchNarrative.trim().slice(0, 1500) : '',
      completionFactIds: docs.completionFactIds,
      graphAvailable: totalFacts !== null,
      totalFacts,
      terminalFacts,
      suggestedHeadlineFactIds,
    };
  }

  /** Create a scoped view restricted to a paper's mounted source projects (single project auto-defaults projectId). */
  function scope({ projectIds, defaultProjectId: scopedDefault = null, lookupPinnedFact: lookup = lookupPinnedFact } = {}) {
    check(Array.isArray(projectIds) && projectIds.length > 0, 'PAPER_QUERY_INVALID_INPUT', 'projectIds must be non-empty');
    const normalized = [...new Set(projectIds.map(id => contextId(id)))];
    if (allowed) {
      for (const pid of normalized) {
        check(allowed.has(pid), 'PAPER_QUERY_PROJECT_FORBIDDEN', `Project ${pid} is outside parent query scope`);
      }
    }
    return createProjectReadQuery({
      sdk,
      dataDir,
      createCore,
      readCore: callCoreRead,
      store: effectiveStore,
      allowedProjectIds: normalized,
      lookupPinnedFact: lookup,
      defaultProjectId: scopedDefault ?? (normalized.length === 1 ? normalized[0] : null),
      author,
    });
  }

  async function dispose() {
    disposed = true;
    const accesses = [...corePool.values()];
    corePool.clear();
    await Promise.allSettled(accesses.map(access => access.dispose()));
  }

  return Object.freeze({
    resolveProjectId,
    factGraphMap,
    factListPage,
    factGet,
    archivedProof,
    checkProofPins,
    factBatchGet,
    factSearch,
    graphNeighbors,
    glossary,
    projectDocs,
    listProjects,
    inspectProject,
    scope,
    dispose,
  });
}
