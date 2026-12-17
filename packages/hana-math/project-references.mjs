import { readPages, readCursorSchema } from './read-pages.mjs';
// Read-only cross-project reference mounting & query service for Hana Math research projects.
// Allows creating or mid-project attaching existing Hana Math projects as strictly read-only
// references visible to Main and Workers (strictly isolated from Verifier).
// Reference project facts are NEVER part of the current project's canonical Fact Graph.
import { createContextStore } from './context-service.mjs';
import { createProjectReadQuery } from './paper-studio/project-read-query.mjs';

export const MAX_PROJECT_REFERENCES = 8;
export const MAX_REFERENCE_LABEL_BYTES = 128;
export const MAX_REFERENCE_NOTE_BYTES = 2048;
export const REFERENCE_READ_TOOL = 'math_reference_read';
export const REFERENCE_READ_ACTIONS = Object.freeze([
  'list',
  'docs',
  'fact_graph_map',
  'fact_search',
  'fact_get',
  'graph_neighbors',
  'gm_recent',
  'gm_search',
  'gm_get',
]);
export const REFERENCE_GRAPH_AUTHORITY = 'reference-project-fact-graph';
export const REFERENCE_MEMORY_AUTHORITY = 'reference-project-non-canonical-memory';
export const REFERENCE_READONLY_WARNING = 'Read-only reference project data. Not part of current project Fact Graph; never cite these fact_ids as predecessors in fact_submit.';

const PROJECT_ID_RE = /^project-[a-z0-9][a-z0-9-]{0,59}$/;
const FACT_ID_RE = /^[a-f0-9]{16}$/;
const SUBGOAL_ID_RE = /^sg-[a-z0-9][a-z0-9-]{0,60}$/;
const GM_KINDS = new Set(['finding', 'conclusion', 'example', 'counterexample', 'proof_attempt', 'direction', 'obstacle', 'dead_end', 'idea', 'master_guidance', 'elaboration']);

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

function cleanOptionalText(value, maxBytes, code, { singleLine = false, message } = {}) {
  if (value === undefined || value === null) return undefined;
  const forbidden = singleLine ? /[\x00-\x1f\x7f]/ : /\0/;
  check(typeof value === 'string' && !forbidden.test(value), code, message);
  const trimmed = value.trim();
  check(Buffer.byteLength(trimmed, 'utf8') <= maxBytes, code, message);
  return trimmed || undefined;
}

/** Validate and normalize an array of `{ projectId, label?, note? }` reference mounts. */
export function normalizeReferenceProjects(raw, { selfProjectId = null, now = Date.now(), errorCode = 'PROJECT_INVALID_INPUT' } = {}) {
  check(Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_PROJECT_REFERENCES, errorCode);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    check(isPlainObject(item), errorCode);
    const keys = Object.keys(item);
    check(keys.every(k => ['projectId', 'label', 'note'].includes(k)) && Object.hasOwn(item, 'projectId'), errorCode);
    check(typeof item.projectId === 'string' && PROJECT_ID_RE.test(item.projectId), errorCode);
    check(!selfProjectId || item.projectId !== selfProjectId, errorCode);
    check(!seen.has(item.projectId), errorCode);
    seen.add(item.projectId);
    const label = cleanOptionalText(item.label, MAX_REFERENCE_LABEL_BYTES, errorCode, { singleLine: true });
    const note = cleanOptionalText(item.note, MAX_REFERENCE_NOTE_BYTES, errorCode);
    out.push({
      projectId: item.projectId,
      ...(label ? { label } : {}),
      ...(note ? { note } : {}),
      attachedAt: Number.isSafeInteger(now) ? now : Date.now(),
    });
  }
  return out;
}

/** Idempotently merge new reference mounts into an existing mounted list (updating label/note on re-attach). */
export function mergeReferenceProjects(existing = [], additions = [], { selfProjectId = null, now = Date.now(), errorCode = 'PROJECT_INVALID_INPUT' } = {}) {
  const normalizedAdditions = normalizeReferenceProjects(additions, { selfProjectId, now, errorCode });
  const map = new Map();
  for (const prev of Array.isArray(existing) ? existing : []) {
    if (isPlainObject(prev) && typeof prev.projectId === 'string' && PROJECT_ID_RE.test(prev.projectId)) {
      map.set(prev.projectId, structuredClone(prev));
    }
  }
  const addedProjectIds = [];
  const updatedProjectIds = [];
  for (const item of normalizedAdditions) {
    const prev = map.get(item.projectId);
    if (prev) {
      map.set(item.projectId, {
        ...prev,
        ...(item.label !== undefined ? { label: item.label } : {}),
        ...(item.note !== undefined ? { note: item.note } : {}),
        updatedAt: item.attachedAt,
      });
      updatedProjectIds.push(item.projectId);
    } else {
      map.set(item.projectId, item);
      addedProjectIds.push(item.projectId);
    }
  }
  check(map.size <= MAX_PROJECT_REFERENCES, 'PROJECT_REFERENCE_LIMIT_EXCEEDED');
  return {
    referenceProjects: [...map.values()],
    addedProjectIds,
    updatedProjectIds,
  };
}

/** Remove one or more mounted reference project IDs from an existing list. */
export function detachReferenceProjects(existing = [], removeIds = [], { errorCode = 'PROJECT_INVALID_INPUT' } = {}) {
  check(Array.isArray(removeIds) && removeIds.length >= 1 && removeIds.length <= MAX_PROJECT_REFERENCES, errorCode);
  const toRemove = new Set();
  for (const id of removeIds) {
    check(typeof id === 'string' && PROJECT_ID_RE.test(id), errorCode);
    check(!toRemove.has(id), errorCode);
    toRemove.add(id);
  }
  const current = Array.isArray(existing) ? existing : [];
  const remaining = [];
  const removedProjectIds = [];
  for (const item of current) {
    if (toRemove.has(item?.projectId)) removedProjectIds.push(item.projectId);
    else remaining.push(structuredClone(item));
  }
  return { referenceProjects: remaining, removedProjectIds };
}

const REFERENCE_READ_ALLOWED_BY_ACTION = Object.freeze({
  list: Object.freeze(['action']),
  docs: Object.freeze(['action', 'projectId']),
  fact_graph_map: Object.freeze(['action', 'projectId', 'includeSolvedSubgoals']),
  fact_search: Object.freeze(['action', 'projectId', 'query', 'limit']),
  fact_get: Object.freeze(['action', 'projectId', 'factId']),
  graph_neighbors: Object.freeze(['action', 'projectId', 'anchorId', 'depth', 'includeFolded', 'includeVerified']),
  gm_recent: Object.freeze(['action', 'projectId', 'limit', 'kinds', 'author', 'subgoal', 'beforeId', 'includeVerified', 'includeFolded']),
  gm_search: Object.freeze(['action', 'projectId', 'query', 'kinds', 'limitPerKind', 'includeVerified', 'includeFolded']),
  gm_get: Object.freeze(['action', 'projectId', 'id']),
});

const REFERENCE_READ_ALIASES = Object.freeze({
  project_id: 'projectId',
  label: 'projectId',
  fact_id: 'factId',
  anchor_id: 'anchorId',
  before_id: 'beforeId',
  limit_per_kind: 'limitPerKind',
  include_solved_subgoals: 'includeSolvedSubgoals',
  include_verified: 'includeVerified',
  include_folded: 'includeFolded',
});

function actionUsageHint(action) {
  switch (action) {
    case 'list':
      return 'Use {action:"list"} (no query/path needed) to list mounted reference projectIds.';
    case 'docs':
      return 'Use {action:"docs", projectId?} with a full project ID or unique label. Omit projectId for a single mount.';
    case 'fact_graph_map':
      return 'Use {action:"fact_graph_map", projectId?, includeSolvedSubgoals?}.';
    case 'fact_search':
      return 'Use {action:"fact_search", query, projectId?, limit?} (limit 1..50; query non-empty string).';
    case 'fact_get':
      return 'Use {action:"fact_get", factId, projectId?} where factId is a 16-char lowercase hex ID.';
    case 'graph_neighbors':
      return 'Use {action:"graph_neighbors", anchorId, projectId?, depth?, includeFolded?, includeVerified?} where anchorId is a 16-hex fact ID or sg-* subgoalId and depth is 1 or 2.';
    case 'gm_recent':
      return 'Use {action:"gm_recent", projectId?, limit?, kinds?, author?, subgoal?, beforeId?, includeVerified?, includeFolded?}.';
    case 'gm_search':
      return 'Use {action:"gm_search", query, projectId?, kinds?, limitPerKind?, includeVerified?, includeFolded?} (limitPerKind 1..25; query non-empty string).';
    case 'gm_get':
      return 'Use {action:"gm_get", id, projectId?} where id is a 16-char lowercase hex global-memory ID.';
    default:
      return `Valid actions: ${REFERENCE_READ_ACTIONS.join(', ')}.`;
  }
}

/** Validate and normalize arguments to `math_reference_read` (accepts null optionals & snake_case aliases). */
export function validateReferenceReadInput(input, { errorCode = 'RESEARCH_TOOL_INVALID_INPUT' } = {}) {
  check(
    isPlainObject(input) && typeof input.action === 'string' && REFERENCE_READ_ACTIONS.includes(input.action),
    errorCode,
    `Invalid math_reference_read input: action must be one of ${REFERENCE_READ_ACTIONS.join(', ')}.`,
  );
  const action = input.action;
  const usage = actionUsageHint(action);
  const allowed = [...REFERENCE_READ_ALLOWED_BY_ACTION[action], 'cursor'];

  // Normalize null/undefined optionals and snake_case aliases so models accustomed to
  // fact_get(fact_id) / gm_search(limit_per_kind, include_verified) do not trip blindly.
  const normalized = { action };
  const unknownKeys = [];
  for (const [rawKey, rawVal] of Object.entries(input)) {
    if (rawKey === 'action') continue;
    let key = REFERENCE_READ_ALIASES[rawKey] ?? rawKey;
    if (action === 'gm_search' && key === 'limit' && input.limitPerKind == null && input.limit_per_kind == null) {
      key = 'limitPerKind';
    } else if (action === 'fact_get' && key === 'id' && input.factId == null && input.fact_id == null) {
      key = 'factId';
    }
    if (!allowed.includes(key)) {
      if (rawVal === null || rawVal === undefined) continue;
      unknownKeys.push(rawKey);
      continue;
    }
    if (rawVal === null || rawVal === undefined) continue;
    if (Object.hasOwn(normalized, key) && normalized[key] !== rawVal) {
      throw fail(errorCode, `Invalid math_reference_read(${action}) input: conflicting values for ${key}. ${usage}`);
    }
    normalized[key] = rawVal;
  }
  if (unknownKeys.length > 0) {
    throw fail(
      errorCode,
      `Invalid math_reference_read(${action}) input: unsupported field(s) [${unknownKeys.join(', ')}]. Allowed fields: ${allowed.join(', ')}. ${usage}`,
    );
  }
  if (normalized.cursor != null) {
    check(typeof normalized.cursor === 'string' && normalized.cursor.length <= readCursorSchema.maxLength
      && new RegExp(readCursorSchema.pattern).test(normalized.cursor), errorCode, 'Use the cursor from this mount or omit it to restart.');
  }
  if (action === 'list') {
    return normalized;
  }

  if (normalized.projectId !== undefined) {
    const message = 'projectId must be a mounted project-... ID or a unique label. Use {action:"list"} to check the mounts.';
    normalized.projectId = cleanOptionalText(normalized.projectId, MAX_REFERENCE_LABEL_BYTES, errorCode, { singleLine: true, message });
    check(normalized.projectId, errorCode, message);
  }
  if (action === 'fact_graph_map' && normalized.includeSolvedSubgoals !== undefined) {
    check(typeof normalized.includeSolvedSubgoals === 'boolean', errorCode,
      `Invalid math_reference_read(fact_graph_map) input: includeSolvedSubgoals must be a boolean. ${usage}`);
  }
  if (action === 'fact_search') {
    check(typeof normalized.query === 'string' && normalized.query.trim().length > 0 && !normalized.query.includes('\0') && Buffer.byteLength(normalized.query, 'utf8') <= 4096,
      errorCode, `Invalid math_reference_read(fact_search) input: query must be a non-empty string (<=4096 bytes). ${usage}`);
    if (normalized.limit !== undefined) {
      check(Number.isInteger(normalized.limit) && normalized.limit >= 1 && normalized.limit <= 50,
        errorCode, `Invalid math_reference_read(fact_search) input: limit must be an integer 1..50. ${usage}`);
    }
  }
  if (action === 'fact_get') {
    check(typeof normalized.factId === 'string' && FACT_ID_RE.test(normalized.factId),
      errorCode, `Invalid math_reference_read(fact_get) input: factId must be a 16-character lowercase hex fact ID. ${usage}`);
  }
  if (action === 'graph_neighbors') {
    check(typeof normalized.anchorId === 'string' && (FACT_ID_RE.test(normalized.anchorId) || SUBGOAL_ID_RE.test(normalized.anchorId)),
      errorCode, `Invalid math_reference_read(graph_neighbors) input: anchorId must be a 16-hex fact ID or sg-* subgoalId. ${usage}`);
    if (normalized.depth !== undefined) {
      check(Number.isInteger(normalized.depth) && normalized.depth >= 1 && normalized.depth <= 2,
        errorCode, `Invalid math_reference_read(graph_neighbors) input: depth must be 1 or 2. ${usage}`);
    }
    if (normalized.includeFolded !== undefined) {
      check(typeof normalized.includeFolded === 'boolean', errorCode,
        `Invalid math_reference_read(graph_neighbors) input: includeFolded must be a boolean. ${usage}`);
    }
    if (normalized.includeVerified !== undefined) {
      check(typeof normalized.includeVerified === 'boolean', errorCode,
        `Invalid math_reference_read(graph_neighbors) input: includeVerified must be a boolean. ${usage}`);
    }
  }
  if (action === 'gm_recent') {
    if (normalized.limit !== undefined) {
      check(Number.isInteger(normalized.limit) && normalized.limit >= 1 && normalized.limit <= 50,
        errorCode, `Invalid math_reference_read(gm_recent) input: limit must be an integer 1..50. ${usage}`);
    }
    if (normalized.kinds !== undefined) {
      check(Array.isArray(normalized.kinds) && normalized.kinds.length > 0 && normalized.kinds.length <= 16
        && normalized.kinds.every(k => typeof k === 'string' && GM_KINDS.has(k)),
        errorCode, `Invalid math_reference_read(gm_recent) input: kinds must be a non-empty array of ${[...GM_KINDS].join(', ')}. ${usage}`);
    }
    if (normalized.author !== undefined) {
      check(typeof normalized.author === 'string' && normalized.author.trim().length > 0 && normalized.author.length <= 128,
        errorCode, `Invalid math_reference_read(gm_recent) input: author must be a non-empty string (<=128 chars). ${usage}`);
    }
    if (normalized.subgoal !== undefined) {
      check(typeof normalized.subgoal === 'string' && SUBGOAL_ID_RE.test(normalized.subgoal),
        errorCode, `Invalid math_reference_read(gm_recent) input: subgoal must be a valid sg-* subgoalId. ${usage}`);
    }
    if (normalized.beforeId !== undefined) {
      check(typeof normalized.beforeId === 'string' && FACT_ID_RE.test(normalized.beforeId),
        errorCode, `Invalid math_reference_read(gm_recent) input: beforeId must be a 16-character lowercase hex ID. ${usage}`);
    }
    if (normalized.includeVerified !== undefined) {
      check(typeof normalized.includeVerified === 'boolean', errorCode,
        `Invalid math_reference_read(gm_recent) input: includeVerified must be a boolean. ${usage}`);
    }
    if (normalized.includeFolded !== undefined) {
      check(typeof normalized.includeFolded === 'boolean', errorCode,
        `Invalid math_reference_read(gm_recent) input: includeFolded must be a boolean. ${usage}`);
    }
  }
  if (action === 'gm_search') {
    check(typeof normalized.query === 'string' && normalized.query.trim().length > 0 && !normalized.query.includes('\0') && Buffer.byteLength(normalized.query, 'utf8') <= 4096,
      errorCode, `Invalid math_reference_read(gm_search) input: query must be a non-empty string (<=4096 bytes). ${usage}`);
    if (normalized.kinds !== undefined) {
      check(Array.isArray(normalized.kinds) && normalized.kinds.length > 0 && normalized.kinds.length <= 16
        && normalized.kinds.every(k => typeof k === 'string' && GM_KINDS.has(k)),
        errorCode, `Invalid math_reference_read(gm_search) input: kinds must be a non-empty array of ${[...GM_KINDS].join(', ')}. ${usage}`);
    }
    if (normalized.limitPerKind !== undefined) {
      check(Number.isInteger(normalized.limitPerKind) && normalized.limitPerKind >= 1 && normalized.limitPerKind <= 25,
        errorCode, `Invalid math_reference_read(gm_search) input: limitPerKind must be an integer 1..25. ${usage}`);
    }
    if (normalized.includeVerified !== undefined) {
      check(typeof normalized.includeVerified === 'boolean', errorCode,
        `Invalid math_reference_read(gm_search) input: includeVerified must be a boolean. ${usage}`);
    }
    if (normalized.includeFolded !== undefined) {
      check(typeof normalized.includeFolded === 'boolean', errorCode,
        `Invalid math_reference_read(gm_search) input: includeFolded must be a boolean. ${usage}`);
    }
  }
  if (action === 'gm_get') {
    check(typeof normalized.id === 'string' && FACT_ID_RE.test(normalized.id),
      errorCode, `Invalid math_reference_read(gm_get) input: id must be a 16-character lowercase hex global-memory ID. ${usage}`);
  }
  return normalized;
}

function mountInfo({ projectId, label, note, attachedAt }) {
  return { projectId, ...(label ? { label } : {}), ...(note ? { note } : {}), attachedAt: attachedAt ?? null };
}

function selectReference(mounted, selector) {
  check(mounted.length, 'PROJECT_REFERENCE_NONE');
  if (selector !== undefined) {
    const exact = mounted.find(ref => ref.projectId === selector);
    if (exact) return exact;
    const label = selector.toLowerCase();
    mounted = mounted.filter(ref => typeof ref.label === 'string' && ref.label.trim().toLowerCase() === label);
    check(mounted.length, 'PROJECT_REFERENCE_NOT_MOUNTED');
  }
  check(mounted.length === 1, 'PROJECT_REFERENCE_AMBIGUOUS');
  return mounted[0];
}

/**
 * Strictly read-only reference project reader shared by Main (project-service) and Workers (research-service).
 * Enforces the current project's live mounted `referenceProjects` whitelist on every call.
 */
export function createProjectReferenceReader({
  sdk = null,
  dataDir = sdk?.dataDir,
  store = null,
  createCore = null,
  readCore = null,
  resolveMounted = null,
} = {}) {
  const ctxStore = store || createContextStore(dataDir);
  const readQuery = createProjectReadQuery({ sdk, dataDir, store: ctxStore, createCore, readCore });

  async function getMounted(currentProjectId, { allowUnregistered = false } = {}) {
    if (typeof resolveMounted === 'function') {
      const list = await resolveMounted(currentProjectId);
      check(Array.isArray(list), 'PROJECT_REFERENCE_UNAVAILABLE', 'Could not confirm mounted projects.');
      return list;
    }
    try {
      const meta = await ctxStore.readJson(`research/projects/${currentProjectId}/project.json`);
      return Array.isArray(meta?.referenceProjects) ? meta.referenceProjects : [];
    } catch (error) {
      // Standalone legacy run workspaces can predate the project registry.
      if (allowUnregistered && error?.code === 'ENOENT') return [];
      throw fail('PROJECT_REFERENCE_UNAVAILABLE', 'Could not confirm mounted projects.');
    }
  }

  async function read(currentProjectId, rawArgs, { subject, recheck = () => {} } = {}) {
    const args = validateReferenceReadInput(rawArgs);
    const mounted = await getMounted(currentProjectId);

    if (args.action === 'list') {
      const entries = mounted.map(mountInfo);
      const enriched = await Promise.all(entries.map(async ref => {
        try {
          const info = await readQuery.inspectProject({ projectId: ref.projectId, maxTerminalFacts: 0 });
          return {
            ...ref,
            problemPreview: info.problemPreview ?? '',
            goalState: info.goalState ?? 'unknown',
            completed: Boolean(info.completed),
            completionFactIds: Array.isArray(info.completionFactIds) ? info.completionFactIds : [],
            totalFacts: info.totalFacts,
            hasResearchNarrative: Boolean(info.hasResearchNarrative),
          };
        } catch {
          return { ...ref, unavailable: true };
        }
      }));
      return readPages(['reference', currentProjectId, subject, entries], args, () => ({
        ok: true,
        count: enriched.length,
        referenceProjects: enriched,
        readOnlyReference: true,
        authority: REFERENCE_MEMORY_AUTHORITY,
        warning: REFERENCE_READONLY_WARNING,
      }), async () => {
        const current = await getMounted(currentProjectId);
        check(JSON.stringify(current.map(mountInfo)) === JSON.stringify(entries), 'PROJECT_REFERENCE_NOT_MOUNTED');
        await recheck();
      });
    }

    const { projectId, attachedAt } = selectReference(mounted, args.projectId);
    const scoped = readQuery.scope({ projectIds: [projectId] });

    const wrapResult = (payload, authority) => ({
      ...payload,
      ok: true,
      referenceProjectId: projectId,
      readOnlyReference: true,
      authority,
      warning: REFERENCE_READONLY_WARNING,
    });

    return readPages(['reference', currentProjectId, subject, attachedAt], { ...args, projectId }, load, async () => {
      const current = await getMounted(currentProjectId);
      check(current.some(ref => ref.projectId === projectId && ref.attachedAt === attachedAt), 'PROJECT_REFERENCE_NOT_MOUNTED');
      await recheck();
    });

    async function load(cursor) {
      if (args.action === 'docs') {
        const [docs, glossary, goals] = await Promise.allSettled([
          scoped.projectDocs(),
          scoped.glossary(),
          scoped.subgoals(),
        ]);
        const available = goals.status === 'fulfilled' && Array.isArray(goals.value?.subgoals);
        const subgoals = available ? goals.value.subgoals : null;
        const counts = available ? goals.value.counts ?? null : null;
        const incomplete = available && (goals.value.truncated === true || counts?.total > subgoals.length);
        const subgoalStatus = !available ? 'unavailable' : incomplete ? 'partial' : 'complete';
        return wrapResult({
          problemMd: docs.value?.problem ?? null,
          researchNarrativeMd: docs.value?.researchNarrative ?? null,
          goalState: docs.value?.goalState ?? null,
          completion: docs.value?.completion ?? null,
          glossary: glossary.value?.glossary ?? null,
          documentsAvailable: docs.status === 'fulfilled', glossaryAvailable: glossary.status === 'fulfilled',
          subgoals, subgoalStatus, subgoalCounts: counts, subgoalsReturned: subgoals?.length ?? null,
          partial: subgoalStatus !== 'complete' || docs.status !== 'fulfilled' || glossary.status !== 'fulfilled',
        }, REFERENCE_MEMORY_AUTHORITY);
      }
      if (args.action === 'fact_graph_map') {
        const res = await scoped.factGraphMap({
          cursor,
          includeSolvedSubgoals: Boolean(args.includeSolvedSubgoals),
        });
        return wrapResult(res, REFERENCE_GRAPH_AUTHORITY);
      }
      if (args.action === 'fact_search') {
        const res = await scoped.factSearch({
          cursor,
          query: args.query,
          limit: args.limit,
        });
        return wrapResult(res, REFERENCE_GRAPH_AUTHORITY);
      }
      if (args.action === 'fact_get') {
        const res = await scoped.factGet({ factId: args.factId });
        return wrapResult(res, REFERENCE_GRAPH_AUTHORITY);
      }
      if (args.action === 'graph_neighbors') {
        const res = await scoped.graphNeighbors({
          cursor,
          anchorId: args.anchorId,
          depth: args.depth,
          includeFolded: Boolean(args.includeFolded),
          includeVerified: Boolean(args.includeVerified),
        });
        return wrapResult(res, REFERENCE_GRAPH_AUTHORITY);
      }
      if (args.action === 'gm_recent') {
        const res = await scoped.gmRecent({
          limit: args.limit,
          kinds: args.kinds,
          author: args.author,
          subgoal: args.subgoal,
          beforeId: args.beforeId,
          includeVerified: Boolean(args.includeVerified),
          includeFolded: Boolean(args.includeFolded),
        });
        return wrapResult(res, REFERENCE_MEMORY_AUTHORITY);
      }
      if (args.action === 'gm_search') {
        const res = await scoped.gmSearch({
          cursor,
          query: args.query,
          kinds: args.kinds,
          limitPerKind: args.limitPerKind,
          includeVerified: Boolean(args.includeVerified),
          includeFolded: Boolean(args.includeFolded),
        });
        return wrapResult(res, REFERENCE_MEMORY_AUTHORITY);
      }
      if (args.action === 'gm_get') {
        const res = await scoped.gmGet({ cursor, id: args.id });
        return wrapResult(res, REFERENCE_MEMORY_AUTHORITY);
      }
      throw fail('RESEARCH_TOOL_INVALID_INPUT', `Unsupported math_reference_read action: ${args.action}`);
    }
  }

  async function dispose() {
    await readQuery.dispose?.();
  }

  return Object.freeze({ getMounted, read, dispose });
}
