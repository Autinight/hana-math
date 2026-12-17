// Public cross-project read-only query layer for Paper Studio (and future cross-project Main reads).
// Strictly read-only: never mutates source projects, Fact Graph, Global Memory, or Goal records.
// Truth tiering: Fact Graph is canonical math authority; Global Memory is explicitly tagged
// authority: "non-canonical-memory" so no consumer mistakes findings/obstacles for proved theorems.
import { createContextStore, contextId } from '../context-service.mjs';
import { createProjectCoreAccess, PROJECT_CORE_STATE_PERSISTED } from '../project-core-access.mjs';
import { normalizeProjectLineage } from '../data-compat.mjs';

export const CANONICAL_GRAPH_AUTHORITY = 'canonical-fact-graph';
export const NON_CANONICAL_MEMORY_AUTHORITY = 'non-canonical-memory';
export const RESEARCH_NARRATIVE_FILENAME = 'RESEARCH_NARRATIVE.md';
export const MAX_NARRATIVE_BYTES = 64 * 1024;
const MAX_BATCH_FACTS = 64;
const FACT_ID_RE = /^[a-f0-9]{16}$/;
const SUBGOAL_ID_RE = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;

export const READ_ONLY_CORE_OPS = Object.freeze(new Set([
  'fact_graph_map',
  'fact_list_page',
  'fact_get',
  'fact_search',
  'graph_neighbors',
  'gm_recent',
  'gm_search',
  'gm_get',
  'subgoal_list',
  'subgoal_get',
  'subproject_provenance',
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
export function formatResearchNarrative({ projectId, goalId = null, completedAt = Date.now(), factIds = [], narrative = '', problemSummary = '', factStatements = {} } = {}) {
  check(typeof projectId === 'string' && projectId.length > 0, 'PAPER_QUERY_INVALID_INPUT', 'projectId is required');
  const ids = Array.isArray(factIds) ? factIds.filter(id => typeof id === 'string' && FACT_ID_RE.test(id)) : [];
  const iso = Number.isSafeInteger(completedAt) ? new Date(completedAt).toISOString() : new Date().toISOString();
  const lines = [
    `# Research Narrative: ${projectId}`,
    '',
    `- **Project**: \`${projectId}\``,
    ...(goalId ? [`- **Goal**: \`${goalId}\``] : []),
    `- **Completed At**: ${iso}`,
    `- **Headline Facts**: ${ids.length ? ids.map(id => `\`${id}\``).join(', ') : '(none recorded)'}`,
    '',
  ];
  const trimmed = typeof narrative === 'string' ? narrative.trim() : '';
  if (trimmed) {
    lines.push('## Main Handoff Narrative', '', narrative, '');
  } else {
    lines.push('## Overview (Auto-synthesized at Completion)', '');
    if (typeof problemSummary === 'string' && problemSummary.trim()) {
      const excerpt = problemSummary.trim().slice(0, 1600);
      lines.push('### Problem Context', '', excerpt, '');
    }
    if (ids.length) {
      lines.push('### Completed Headline Results', '');
      for (const id of ids) {
        const stmt = typeof factStatements[id] === 'string' && factStatements[id].trim()
          ? factStatements[id].trim()
          : '(statement unavailable, see canonical fact in Fact Graph)';
        lines.push(`- \`${id}\`: ${stmt}`);
      }
      lines.push('');
    }
    lines.push('_No custom Main narrative was provided at `complete`; this handoff summary was generated automatically from completion metadata._', '');
  }
  return `${lines.join('\n').trimEnd()}\n`;
}

/** Validate an optional narrative string passed to math_goal_main complete. */
export function validateCompletionNarrative(value) {
  if (value === undefined) return undefined;
  check(typeof value === 'string' && value.trim().length > 0 && !value.includes('\0')
    && Buffer.byteLength(value, 'utf8') <= MAX_NARRATIVE_BYTES,
    'MAIN_CONTROL_INVALID_INPUT', 'narrative must be non-empty UTF-8 text (<= 64 KiB, no NUL)');
  return value.trim();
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

/**
 * Distinguish missing file (ENOENT), corrupt JSON syntax (SyntaxError), and real OS/storage I/O errors (e.g. EIO).
 * Real I/O failures are ALWAYS rethrown so callers never silently lose valid projects.
 */
async function readJsonStatus(store, relativePath) {
  try {
    const value = await store.readJson(relativePath);
    return { status: 'ok', value };
  } catch (error) {
    if (error?.code === 'ENOENT') return { status: 'missing', value: null };
    if (isCorruptJsonError(error)) return { status: 'corrupt', value: null };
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
 * - allowedProjectIds: optional string[] restricting which projects may be queried (empty/null = any valid projectId)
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

  function resolveProjectId(projectId, { allowUnlistedSubproject = false } = {}) {
    check(!disposed, 'PAPER_QUERY_DISPOSED', 'ProjectReadQuery has been disposed');
    const chosen = projectId === undefined || projectId === null || projectId === ''
      ? fallbackProjectId
      : contextId(projectId);
    check(typeof chosen === 'string' && chosen.length > 0, 'PAPER_QUERY_PROJECT_REQUIRED',
      'projectId is required when querying across multiple source projects');
    if (allowed && !allowUnlistedSubproject) {
      check(allowed.has(chosen), 'PAPER_QUERY_PROJECT_FORBIDDEN',
        `Project ${chosen} is not mounted as a readable source`);
    }
    return chosen;
  }

  async function callCoreRead(projectId, operation, args = {}, { allowUnlistedSubproject = false } = {}) {
    check(READ_ONLY_CORE_OPS.has(operation), 'PAPER_QUERY_FORBIDDEN_OPERATION',
      `Operation ${operation} is not permitted in read-only query layer`);
    const pid = resolveProjectId(projectId, { allowUnlistedSubproject });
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

  /** Return compact flat DAG minimap of the project's canonical Fact Graph + subgoals. */
  async function factGraphMap({ projectId, cursor, includeSolvedSubgoals = false } = {}) {
    const pid = resolveProjectId(projectId);
    const data = await callCoreRead(pid, 'fact_graph_map', {
      ...(cursor ? { cursor } : {}),
      include_solved_subgoals: Boolean(includeSolvedSubgoals),
    });
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  /** Paginate canonical verified facts in a source project. */
  async function factListPage({ projectId, cursor, limit } = {}) {
    const pid = resolveProjectId(projectId);
    const args = {};
    if (cursor !== undefined) args.cursor = cursor;
    if (limit !== undefined) args.limit = limit;
    const data = await callCoreRead(pid, 'fact_list_page', args);
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  /** Read subproject provenance metadata (seed facts + encapsulated/closure imports). */
  async function subprojectProvenance({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    const data = await callCoreRead(pid, 'subproject_provenance', {});
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  /**
   * Read one canonical verified fact.
   * When expandEncapsulated is true and the fact was imported from a subproject in `encapsulated` mode,
   * also returns provenance metadata and (when readable) the child project's internal closure facts.
   */
  async function factGet({ projectId, factId, expandEncapsulated = false } = {}) {
    const pid = resolveProjectId(projectId);
    check(typeof factId === 'string' && FACT_ID_RE.test(factId), 'PAPER_QUERY_INVALID_INPUT', 'factId must be 16-char lowercase hex');
    const fact = await callCoreRead(pid, 'fact_get', { fact_id: factId });
    const out = { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, fact };
    if (!expandEncapsulated) return out;

    let prov = null;
    try {
      prov = await callCoreRead(pid, 'subproject_provenance', {});
    } catch {
      prov = null;
    }
    const imports = Array.isArray(prov?.imports) ? prov.imports : [];
    const match = imports.find(imp => imp?.mode === 'encapsulated'
      && Array.isArray(imp.importedParentFactIds) && imp.importedParentFactIds.includes(factId));
    if (!match) return out;

    const childProjectId = match.childProjectId;
    const childClosureIds = Array.isArray(match.closure)
      ? match.closure.map(entry => (typeof entry === 'string' ? entry : entry?.fact_id || entry?.id)).filter(id => typeof id === 'string' && FACT_ID_RE.test(id))
      : [];
    const childFacts = [];
    const missingChildFactIds = [];
    if (typeof childProjectId === 'string' && childProjectId && childClosureIds.length > 0) {
      for (const cid of childClosureIds.slice(0, MAX_BATCH_FACTS)) {
        try {
          const cf = await callCoreRead(childProjectId, 'fact_get', { fact_id: cid }, { allowUnlistedSubproject: true });
          childFacts.push(cf);
        } catch {
          missingChildFactIds.push(cid);
        }
      }
    }
    out.encapsulatedProvenance = {
      importId: match.importId ?? null,
      subgoalId: match.subgoalId ?? null,
      childProjectId: childProjectId ?? null,
      mode: match.mode,
      seedFactIds: Array.isArray(match.seedFactIds) ? [...match.seedFactIds] : [],
      closureCount: Number.isSafeInteger(match.closureCount) ? match.closureCount : childClosureIds.length,
      closureFacts: childFacts,
      ...(missingChildFactIds.length ? { missingChildFactIds } : {}),
    };
    return out;
  }

  /** Batch read up to 64 canonical facts from a project. */
  async function factBatchGet({ projectId, factIds, expandEncapsulated = false, strict = false } = {}) {
    const pid = resolveProjectId(projectId);
    check(Array.isArray(factIds) && factIds.length > 0 && factIds.length <= MAX_BATCH_FACTS,
      'PAPER_QUERY_INVALID_INPUT', `factIds must be a non-empty array of at most ${MAX_BATCH_FACTS} IDs`);
    const uniqueIds = [...new Set(factIds)];
    for (const id of uniqueIds) {
      check(typeof id === 'string' && FACT_ID_RE.test(id), 'PAPER_QUERY_INVALID_INPUT', `Invalid factId: ${id}`);
    }
    const facts = [];
    const missing = [];
    for (const id of uniqueIds) {
      try {
        const res = await factGet({ projectId: pid, factId: id, expandEncapsulated });
        facts.push({
          ...res.fact,
          ...(res.encapsulatedProvenance ? { encapsulatedProvenance: res.encapsulatedProvenance } : {}),
        });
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

  /** Expand 1–2 hop neighborhood around a fact or subgoal anchor. */
  async function graphNeighbors({ projectId, cursor, anchorId, depth = 1, includeFolded = false, includeVerified = false } = {}) {
    const pid = resolveProjectId(projectId);
    check(typeof anchorId === 'string' && (FACT_ID_RE.test(anchorId) || SUBGOAL_ID_RE.test(anchorId)),
      'PAPER_QUERY_INVALID_INPUT', 'anchorId must be a valid fact_id or subgoalId');
    const data = await callCoreRead(pid, 'graph_neighbors', {
      ...(cursor ? { cursor } : {}),
      anchorId,
      depth,
      include_folded: Boolean(includeFolded),
      include_verified: Boolean(includeVerified),
    });
    return { authority: CANONICAL_GRAPH_AUTHORITY, projectId: pid, ...data };
  }

  /** Compact recent Global Memory summaries — explicitly marked non-canonical-memory. */
  async function gmRecent({ projectId, limit = 20, kinds, author: entryAuthor, subgoal, beforeId, includeVerified = false, includeFolded = false } = {}) {
    const pid = resolveProjectId(projectId);
    const args = {
      limit,
      include_verified: Boolean(includeVerified),
      include_folded: Boolean(includeFolded),
    };
    if (Array.isArray(kinds) && kinds.length) args.kinds = kinds;
    if (typeof entryAuthor === 'string' && entryAuthor) args.author = entryAuthor;
    if (typeof subgoal === 'string' && subgoal) args.subgoal = subgoal;
    if (typeof beforeId === 'string' && beforeId) args.before_id = beforeId;
    const data = await callCoreRead(pid, 'gm_recent', args);
    return { authority: NON_CANONICAL_MEMORY_AUTHORITY, projectId: pid, ...data };
  }

  /** Compact BM25 Global Memory search — explicitly marked non-canonical-memory. */
  async function gmSearch({ projectId, cursor, query, kinds, limitPerKind = 10, includeVerified = false, includeFolded = false } = {}) {
    const pid = resolveProjectId(projectId);
    check(typeof query === 'string' && query.trim().length > 0, 'PAPER_QUERY_INVALID_INPUT', 'query is required');
    const args = {
      query,
      limit_per_kind: limitPerKind,
      ...(cursor ? { cursor } : {}),
      include_verified: Boolean(includeVerified),
      include_folded: Boolean(includeFolded),
    };
    if (Array.isArray(kinds) && kinds.length) args.kinds = kinds;
    const data = await callCoreRead(pid, 'gm_search', args);
    return { authority: NON_CANONICAL_MEMORY_AUTHORITY, projectId: pid, ...data };
  }

  /** Single full Global Memory entry — explicitly marked non-canonical-memory. */
  async function gmGet({ projectId, cursor, id } = {}) {
    const pid = resolveProjectId(projectId);
    check(typeof id === 'string' && FACT_ID_RE.test(id), 'PAPER_QUERY_INVALID_INPUT', 'id must be 16-char lowercase hex');
    const result = await callCoreRead(pid, 'gm_get', { id, ...(cursor ? { cursor } : {}) });
    // Old readers returned the entry itself. Current Core wraps it or sends a fragment.
    const data = result?.entry || result?.fragment ? result : { entry: result };
    return { authority: NON_CANONICAL_MEMORY_AUTHORITY, projectId: pid, ...data };
  }

  /** Read source project glossary.json (strictly read-only). */
  async function glossary({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    if (!effectiveStore) return { projectId: pid, glossary: {}, count: 0 };
    const raw = await readOptionalJson(effectiveStore, `context/projects/${pid}/shared/fact_graph/glossary.json`);
    const map = isPlainObject(raw) ? raw : {};
    return { projectId: pid, glossary: map, count: Object.keys(map).length };
  }

  /** Read source project subgoals (list or single record). */
  async function subgoals({ projectId, status, subgoalId } = {}) {
    const pid = resolveProjectId(projectId);
    if (subgoalId !== undefined) {
      check(typeof subgoalId === 'string' && SUBGOAL_ID_RE.test(subgoalId), 'PAPER_QUERY_INVALID_INPUT', 'invalid subgoalId');
      const data = await callCoreRead(pid, 'subgoal_get', { subgoalId });
      return { projectId: pid, ...data };
    }
    const args = {};
    if (status !== undefined) args.status = status;
    const data = await callCoreRead(pid, 'subgoal_list', args);
    return { projectId: pid, ...data };
  }

  /** Read source project meta-documents: PROBLEM.md, OPERATOR.md, RESEARCH_NARRATIVE.md, latest master_guidance, completion info. */
  async function projectDocs({ projectId } = {}) {
    const pid = resolveProjectId(projectId);
    let problem = null;
    let operator = null;
    let researchNarrative = null;
    let completion = null;
    let goalState = null;

    if (effectiveStore) {
      problem = await readOptionalText(effectiveStore, `context/projects/${pid}/main/PROBLEM.md`);
      operator = await readOptionalText(effectiveStore, `context/projects/${pid}/main/OPERATOR.md`);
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

    let latestMasterGuidance = null;
    try {
      const recent = await callCoreRead(pid, 'gm_recent', { kinds: ['master_guidance'], limit: 1, include_verified: true, include_folded: true });
      const items = Array.isArray(recent?.entries) ? recent.entries : Array.isArray(recent?.results) ? recent.results : [];
      if (items.length > 0 && typeof items[0]?.id === 'string' && FACT_ID_RE.test(items[0].id)) {
        latestMasterGuidance = await callCoreRead(pid, 'gm_get', { id: items[0].id });
      } else if (items.length > 0) {
        latestMasterGuidance = items[0];
      }
    } catch {
      latestMasterGuidance = null;
    }

    return {
      authority: NON_CANONICAL_MEMORY_AUTHORITY,
      projectId: pid,
      problem,
      operator,
      researchNarrative,
      latestMasterGuidance,
      goalState,
      completion,
      completionFactIds: completion?.factIds ?? [],
    };
  }

  /**
   * List readable source research projects across the App dataDir (strictly read-only).
   * Never exposes creator/main session paths, tokens, or credentials so any Hana assistant
   * can safely discover mountable research projects for Paper Studio.
   */
  async function listProjects({ includeSubprojects = false } = {}) {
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
      .filter(pid => !allowed || allowed.has(pid))
      .sort();

    const rows = [];
    for (const pid of projectIds) {
      const metaRead = await readJsonStatus(effectiveStore, `research/projects/${pid}/project.json`);
      if (metaRead.status === 'corrupt') continue;
      // File exists on disk with JSON literal `null` or any non-plain-object root value -> corrupt, skip!
      // Only a genuinely missing file (`ENOENT`) preserves legacy bare-directory compatibility.
      if (metaRead.status === 'ok' && !isPlainObject(metaRead.value)) continue;
      const projMeta = metaRead.status === 'ok' ? metaRead.value : null;
      const parentProjectId = typeof projMeta?.parentProjectId === 'string' && projMeta.parentProjectId.length > 0
        ? projMeta.parentProjectId : null;
      let isSubproject = Boolean(parentProjectId) || (Number.isInteger(projMeta?.depth) && projMeta.depth >= 1)
        || projMeta?.projectKind === 'subproject';
      if (isPlainObject(projMeta)) {
        try {
          const norm = normalizeProjectLineage(projMeta, { projectId: pid });
          if (norm.lifecycle === 'staging') continue;
          isSubproject = norm.projectKind === 'subproject';
        } catch (err) {
          if (err?.code === 'PROJECT_RECORD_INVALID') continue;
          throw err;
        }
      }
      if (isSubproject && !includeSubprojects) continue;

      const problem = await readOptionalText(effectiveStore, `context/projects/${pid}/main/PROBLEM.md`);
      const narrative = await readOptionalText(effectiveStore, `research/projects/${pid}/${RESEARCH_NARRATIVE_FILENAME}`)
        ?? await readOptionalText(effectiveStore, `context/projects/${pid}/main/${RESEARCH_NARRATIVE_FILENAME}`);
      const goalRead = await readJsonStatus(effectiveStore, `research/main-controls/${pid}.json`);
      const goalRecord = goalRead.status === 'ok' && isPlainObject(goalRead.value) ? goalRead.value : null;
      const goalState = typeof goalRecord?.state === 'string' ? goalRecord.state : null;
      const completionFactIds = isPlainObject(goalRecord?.completion) && Array.isArray(goalRecord.completion.factIds)
        ? goalRecord.completion.factIds.filter(id => typeof id === 'string' && FACT_ID_RE.test(id))
        : [];
      const problemPreview = typeof problem === 'string'
        ? problem.trim().replace(/\s+/g, ' ').slice(0, 240)
        : '';

      rows.push({
        projectId: pid,
        state: typeof projMeta?.state === 'string' ? projMeta.state : 'unknown',
        goalState,
        completed: goalState === 'completed' || completionFactIds.length > 0,
        completionFactIds,
        hasResearchNarrative: Boolean(narrative && narrative.trim()),
        isSubproject,
        ...(parentProjectId ? { parentProjectId } : {}),
        problemPreview,
      });
    }
    return { count: rows.length, projects: rows };
  }

  /**
   * Read-only inspection of one source project for Paper Studio mounting:
   * problem text, goalState, completionFactIds, narrative preview, totalFacts,
   * and terminal (out-degree 0) verified facts as candidate headlineFactIds.
   */
  async function inspectProject({ projectId, maxTerminalFacts = 32 } = {}) {
    const pid = resolveProjectId(projectId);
    const docs = await projectDocs({ projectId: pid });
    const limit = Number.isInteger(maxTerminalFacts) && maxTerminalFacts > 0
      ? Math.min(maxTerminalFacts, 64)
      : 32;

    let totalFacts = 0;
    const terminalFacts = [];
    let graphAvailable = false;
    try {
      const map = await factGraphMap({ projectId: pid, includeSolvedSubgoals: true });
      const rawNodes = Array.isArray(map?.facts) ? map.facts
        : Array.isArray(map?.nodes) ? map.nodes
          : [];
      totalFacts = Number.isInteger(map?.total_facts) ? map.total_facts : rawNodes.length;
      graphAvailable = true;
      const referenced = new Set();
      for (const n of rawNodes) {
        const preds = Array.isArray(n?.predecessors) ? n.predecessors : [];
        for (const p of preds) referenced.add(p);
      }
      const candidates = rawNodes.filter(n => {
        const fid = n?.fact_id || n?.id;
        return typeof fid === 'string' && FACT_ID_RE.test(fid) && !referenced.has(fid);
      });
      for (const n of candidates.slice(0, limit)) {
        const fid = n.fact_id || n.id;
        const preview = typeof n.statement === 'string' ? n.statement
          : typeof n.statement_preview === 'string' ? n.statement_preview
            : typeof n.title === 'string' ? n.title
              : '';
        terminalFacts.push({
          factId: fid,
          statementPreview: preview.trim().replace(/\s+/g, ' ').slice(0, 280),
        });
      }
    } catch {
      // Fallback: inspect via fact_list_page if fact_graph_map is unavailable
      try {
        const page = await factListPage({ projectId: pid, limit });
        const items = Array.isArray(page?.facts) ? page.facts : Array.isArray(page?.items) ? page.items : [];
        totalFacts = Number.isInteger(page?.total) ? page.total : items.length;
        graphAvailable = true;
        for (const item of items.slice(0, limit)) {
          const fid = item?.fact_id || item?.id;
          if (typeof fid === 'string' && FACT_ID_RE.test(fid)) {
            const preview = typeof item.statement === 'string' ? item.statement : typeof item.statement_preview === 'string' ? item.statement_preview : '';
            terminalFacts.push({ factId: fid, statementPreview: preview.trim().replace(/\s+/g, ' ').slice(0, 280) });
          }
        }
      } catch {
        graphAvailable = false;
      }
    }

    const suggestedHeadlineFactIds = docs.completionFactIds.length > 0
      ? [...docs.completionFactIds]
      : terminalFacts.map(f => f.factId);

    return {
      projectId: pid,
      goalState: docs.goalState,
      completed: docs.goalState === 'completed' || docs.completionFactIds.length > 0,
      problemPreview: typeof docs.problem === 'string' ? docs.problem.trim().slice(0, 2000) : '',
      hasResearchNarrative: Boolean(docs.researchNarrative && docs.researchNarrative.trim()),
      researchNarrativePreview: typeof docs.researchNarrative === 'string' ? docs.researchNarrative.trim().slice(0, 1500) : '',
      completionFactIds: docs.completionFactIds,
      graphAvailable,
      totalFacts,
      terminalFacts,
      suggestedHeadlineFactIds,
    };
  }

  /** Create a scoped view restricted to a paper's mounted source projects (single project auto-defaults projectId). */
  function scope({ projectIds, defaultProjectId: scopedDefault = null } = {}) {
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
      readCore: (pid, op, args) => callCoreRead(pid, op, args, { allowUnlistedSubproject: !normalized.includes(pid) }),
      store: effectiveStore,
      allowedProjectIds: normalized,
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
    factBatchGet,
    factSearch,
    graphNeighbors,
    subprojectProvenance,
    gmRecent,
    gmSearch,
    gmGet,
    glossary,
    subgoals,
    projectDocs,
    listProjects,
    inspectProject,
    scope,
    dispose,
  });
}
