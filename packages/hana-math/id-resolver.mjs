// Unified Short ID Resolver, Deterministic List Filtering/Projection/Paging,
// and Compact Write-Summary Helpers (Wave 2B — v1.1 P1).
//
// Safety invariants:
// - Zero fuzzy guessing: only exact match OR unique prefix match (>= minPrefixLength chars).
// - Ambiguous prefixes ALWAYS fail closed with ID_AMBIGUOUS and candidate list.
// - Write operations MUST resolve any short ID to its canonical full ID BEFORE persisting.
// - Opaque cursors are HMAC-SHA256 authenticated and bound to query + boundary item, rejecting
//   any forged, replayed, or offset-modified cursor with LIST_CURSOR_INVALID.
import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

const CURSOR_SECRET = randomBytes(32);
const KNOWN_PREFIX_RE = /^(?:project|rb|rt|pa|paper|prp|sg|run|goal)-/;
const SHORT_ID_SAFE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

/**
 * Resolve a full ID or unique short prefix/body fragment against a candidate list of canonical IDs.
 * Examples:
 *   resolveShortId('a01d', ['project-a01d4f2c-...']) -> { id: 'project-a01d4f2c-...', matchedBy: 'unique_prefix' }
 *   resolveShortId('rb-3148', ['rb-314843352764'])   -> { id: 'rb-314843352764', matchedBy: 'unique_prefix' }
 */
export function resolveShortId(rawInput, candidates = [], {
  entityType = 'entity',
  minPrefixLength = 4,
  exactOnly = false,
} = {}) {
  check(typeof rawInput === 'string' && rawInput.trim().length > 0 && SHORT_ID_SAFE_RE.test(rawInput.trim()),
    'ID_INVALID_FORMAT', `Invalid ${entityType} identifier format.`);
  const query = rawInput.trim();
  const uniqueIds = [...new Set(
    (Array.isArray(candidates) ? candidates : [])
      .filter((c) => typeof c === 'string' && c.length > 0),
  )];

  // 1. Exact match always wins deterministically
  if (uniqueIds.includes(query)) {
    return { ok: true, id: query, matchedBy: 'exact', input: query };
  }

  if (exactOnly) {
    throw fail('ID_NOT_FOUND', `No ${entityType} found matching "${query}".`, { entityType });
  }

  const normalizedQuery = query.toLowerCase();
  const strippedQuery = normalizedQuery.replace(KNOWN_PREFIX_RE, '');
  const effectiveLen = strippedQuery.length;
  if (strippedQuery.length < minPrefixLength) {
    throw fail('ID_NOT_FOUND',
      `Short ${entityType} prefix "${query}" is too short (minimum ${minPrefixLength} significant characters) and did not exactly match any ${entityType}.`,
      { entityType });
  }

  const matches = [];
  for (const id of uniqueIds) {
    const lowerId = id.toLowerCase();
    const lowerBody = lowerId.replace(KNOWN_PREFIX_RE, '');
    const fullPrefixMatch = lowerId.startsWith(normalizedQuery);
    const bodyPrefixMatch = !KNOWN_PREFIX_RE.test(normalizedQuery)
      && normalizedQuery.length >= minPrefixLength
      && lowerBody.startsWith(normalizedQuery);
    if (fullPrefixMatch || bodyPrefixMatch) {
      matches.push(id);
    }
  }

  if (matches.length === 1) {
    return {
      ok: true,
      id: matches[0],
      matchedBy: 'unique_prefix',
      input: query,
      prefixLength: effectiveLen,
    };
  }
  if (matches.length > 1) {
    throw fail(
      'ID_AMBIGUOUS',
      `Ambiguous ${entityType} prefix "${query}" matched ${matches.length} candidates; provide a longer prefix or full ID.`,
      { entityType, candidates: matches.slice(0, 16) },
    );
  }
  throw fail('ID_NOT_FOUND', `No ${entityType} found matching "${query}".`, { entityType });
}

function shortDigest(text) {
  return createHash('sha256').update(String(text)).digest('hex').slice(0, 8);
}

function boundaryDigest(item) {
  if (!item || typeof item !== 'object') return shortDigest(String(item));
  const idKey = detectPrimaryIdKey(item);
  if (idKey && typeof item[idKey] === 'string' && item[idKey].length > 0) {
    return shortDigest(`${idKey}:${item[idKey]}`);
  }
  return shortDigest(JSON.stringify(item));
}

function encodeCursor(offset, { needle = null, boundaryItem = null, scope = '' } = {}) {
  const payload = JSON.stringify({
    v: 1,
    o: offset,
    q: shortDigest(needle || ''),
    b: boundaryDigest(boundaryItem),
    s: shortDigest(scope || ''),
  });
  const bodyBuf = Buffer.from(payload, 'utf8');
  const tag = createHmac('sha256', CURSOR_SECRET).update(bodyBuf).digest().subarray(0, 16);
  return Buffer.concat([tag, bodyBuf]).toString('base64url');
}

function decodeCursor(raw, { needle = null, filtered = [], scope = '' } = {}) {
  if (raw === undefined || raw === null || raw === '') return 0;
  check(typeof raw === 'string' && raw.length >= 28 && raw.length <= 128 && /^[A-Za-z0-9_-]+$/.test(raw),
    'LIST_CURSOR_INVALID', 'Invalid pagination cursor format.');
  const bytes = Buffer.from(raw, 'base64url');
  check(bytes.toString('base64url') === raw && bytes.length > 16,
    'LIST_CURSOR_INVALID', 'Invalid pagination cursor encoding.');
  const tag = bytes.subarray(0, 16);
  const bodyBuf = bytes.subarray(16);
  const expectedTag = createHmac('sha256', CURSOR_SECRET).update(bodyBuf).digest().subarray(0, 16);
  check(tag.length === expectedTag.length && timingSafeEqual(tag, expectedTag),
    'LIST_CURSOR_INVALID', 'Pagination cursor failed integrity verification.');
  let parsed;
  try {
    parsed = JSON.parse(bodyBuf.toString('utf8'));
  } catch {
    throw fail('LIST_CURSOR_INVALID', 'Malformed pagination cursor.');
  }
  check(
    parsed && typeof parsed === 'object'
    && parsed.v === 1
    && Number.isInteger(parsed.o) && parsed.o >= 1 && parsed.o <= filtered.length
    && typeof parsed.q === 'string' && parsed.q === shortDigest(needle || '')
    && typeof parsed.b === 'string' && parsed.b === boundaryDigest(filtered[parsed.o - 1])
    && typeof parsed.s === 'string' && parsed.s === shortDigest(scope || ''),
    'LIST_CURSOR_INVALID',
    'Invalid or mismatched pagination cursor payload.',
  );
  return parsed.o;
}

function collectSearchText(item, searchKeys) {
  if (!item || typeof item !== 'object') return '';
  const parts = [];
  for (const key of searchKeys) {
    const val = item[key];
    if (typeof val === 'string') parts.push(val);
    else if (Array.isArray(val)) {
      for (const el of val) {
        if (typeof el === 'string') parts.push(el);
      }
    }
  }
  return parts.join(' ').toLowerCase();
}

function detectPrimaryIdKey(item) {
  if (Object.hasOwn(item, 'proposalId')) return 'proposalId';
  if (Object.hasOwn(item, 'paperId')) return 'paperId';
  if (Object.hasOwn(item, 'artifactId')) return 'artifactId';
  if (Object.hasOwn(item, 'branchId') && Object.hasOwn(item, 'taskId')) return 'taskId';
  if (Object.hasOwn(item, 'branchId')) return 'branchId';
  if (Object.hasOwn(item, 'projectId')) return 'projectId';
  if (Object.hasOwn(item, 'taskId')) return 'taskId';
  if (Object.hasOwn(item, 'id')) return 'id';
  return null;
}

function projectItem(item, fields, primaryIdKey = null) {
  if (!Array.isArray(fields) || fields.length === 0) return item;
  if (!item || typeof item !== 'object') return item;
  const out = {};
  const wanted = new Set(fields.filter((f) => typeof f === 'string' && f.length > 0));
  const idKey = (primaryIdKey && Object.hasOwn(item, primaryIdKey)) ? primaryIdKey : detectPrimaryIdKey(item);
  if (idKey) out[idKey] = item[idKey];
  for (const key of wanted) {
    if (Object.hasOwn(item, key)) out[key] = item[key];
  }
  return out;
}

/**
 * Filter, paginate, and project any list of domain records deterministically.
 * When none of query/fields/limit/cursor are supplied, preserves all items unchanged.
 */
export function queryListItems(items = [], {
  query = null,
  fields = null,
  limit = null,
  cursor = null,
  scope = '',
  searchKeys = ['projectId', 'branchId', 'taskId', 'artifactId', 'paperId', 'proposalId', 'id', 'title', 'name', 'objective', 'status', 'targetStatement', 'motivation'],
} = {}) {
  const list = Array.isArray(items) ? items : [];
  if (query !== undefined && query !== null) {
    check(typeof query === 'string' && query.length <= 256, 'LIST_QUERY_INVALID', 'query must be a string (<=256 chars)');
  }
  if (fields !== undefined && fields !== null) {
    check(Array.isArray(fields) && fields.length <= 32 && fields.every((f) => typeof f === 'string' && /^[A-Za-z0-9_]{1,64}$/.test(f)),
      'LIST_FIELDS_INVALID', 'fields must be an array of valid field names');
  }
  if (limit !== undefined && limit !== null) {
    check(Number.isInteger(limit) && limit >= 1 && limit <= 100, 'LIST_LIMIT_INVALID', 'limit must be an integer between 1 and 100');
  }

  const needle = typeof query === 'string' && query.trim() ? query.trim().toLowerCase() : null;
  const filtered = needle
    ? list.filter((item) => collectSearchText(item, searchKeys).includes(needle))
    : list;

  const total = filtered.length;
  const offset = decodeCursor(cursor, { needle, filtered, scope });
  const hasPaging = (limit !== undefined && limit !== null) || (cursor !== undefined && cursor !== null && cursor !== '');
  const pageSize = hasPaging ? (limit ?? 50) : total;
  const sliced = hasPaging ? filtered.slice(offset, offset + pageSize) : filtered;
  const nextOffset = offset + sliced.length;
  const hasMore = hasPaging && nextOffset < total;
  const projected = Array.isArray(fields) && fields.length > 0
    ? sliced.map((item) => projectItem(item, fields))
    : sliced;

  return {
    items: projected,
    total,
    count: projected.length,
    hasMore,
    nextCursor: hasMore ? encodeCursor(nextOffset, { needle, boundaryItem: filtered[nextOffset - 1], scope }) : null,
  };
}

export const REFINEMENT_REVIEW_DELIVERY = Object.freeze({
  requiresUserApproval: false,
  mergeRequiresExplicitDecision: true,
  nextStep: 'Report the reviewId, Proof Diff metrics and pruned count, then stop. Do not request confirmation, merge or switch versions.',
});

/**
 * Format compact default business summaries for high-level write operations (`detail: "summary"`),
 * or return the full diagnostic payload when `detail: "full"`.
 */
export function summarizeWorkflowResult(kind, payload, detail = 'summary') {
  if (kind === 'decide_refinement_review' && payload.decision === 'continue' && payload.orchestratorWoken !== true) {
    payload = {
      ...payload,
      ok: false,
      error: payload.error ?? {
        code: 'REFINEMENT_WAKE_UNCONFIRMED', category: 'recoverable_state', retryable: false,
        message: 'Orchestrator wake was not confirmed. Check task_get and the orchestrator session for progress. Only retry decide_refinement_review(decision:"continue") explicitly if the task is paused and delivery did not occur.',
        recovery: {
          tool: 'math_proof_refinement', action: 'task_get', requiresUserApproval: false,
          arguments: { projectId: payload.projectId, taskId: payload.taskId ?? payload.task?.taskId },
        },
      },
    };
  }
  if (detail === 'full') return payload;
  if (kind === 'start_refinement') {
    return {
      ok: true,
      projectId: payload.projectId,
      baseArtifactId: payload.baseArtifactId,
      branchId: payload.branchId,
      taskId: payload.taskId,
      orchestratorRole: payload.orchestratorRole ?? 'refiner',
      ...(payload.refinerSessionId && { refinerSessionId: payload.refinerSessionId }),
      refinerTitle: payload.refinerTitle ?? null,
      status: payload.status ?? 'started',
      ...(payload.reconciledHistory ? { reconciledHistory: true } : {}),
      ...(payload.idempotentReplay ? { idempotentReplay: true } : {}),
      ...(payload.recoveredFromCrash ? { recoveredFromCrash: true } : {}),
      ...REFINEMENT_REVIEW_DELIVERY,
      nextStep: 'The Refiner will submit the candidate automatically and report the result. No confirmation, merge or version switch is part of this task.',
    };
  }
  if (kind === 'submit_refinement_review') {
    return {
      ok: true,
      projectId: payload.projectId,
      branchId: payload.branchId,
      taskId: payload.taskId,
      status: payload.status,
      reviewId: payload.reviewId,
      reviewDigest: payload.reviewDigest,
      concludingFactId: payload.concludingFactId ?? null,
      metrics: payload.metrics ?? null,
      prunedCount: payload.prunedCount ?? 0,
      ...REFINEMENT_REVIEW_DELIVERY,
    };
  }
  if (kind === 'manage_proof_artifact') {
    if (payload.action === 'list') {
      return {
        ok: true,
        action: 'list',
        projectId: payload.projectId,
        canonicalArtifactId: payload.canonicalArtifactId ?? null,
        count: Array.isArray(payload.artifacts) ? payload.artifacts.length : 0,
        artifacts: (payload.artifacts || []).map((a) => ({
          artifactId: a.artifactId,
          displayVersion: a.displayVersion ?? null,
          artifactKind: a.artifactKind,
          title: a.title ?? null,
          isCanonical: a.isCanonical === true,
          coversOriginalGoal: a.coversOriginalGoal === true,
          factCount: a.factCount ?? 0,
          validity: a.currentValidity?.status ?? 'unknown',
          contentHash: a.contentHash ?? null,
        })),
      };
    }
    if (payload.action === 'restore') {
      const artifactId = payload.restoredArtifactId ?? payload.artifactId;
      return {
        ok: payload.ok !== false,
        action: 'restore',
        projectId: payload.projectId,
        target: payload.target,
        artifactId,
        restoredArtifactId: payload.restoredArtifactId,
        artifactKind: payload.artifactKind,
        artifactFamilyId: payload.artifactFamilyId,
        coversOriginalGoal: payload.coversOriginalGoal,
        validity: payload.currentValidity?.status,
        previousCanonicalId: payload.previousCanonicalId,
        canonicalArtifactId: payload.canonicalArtifactId,
        previousFamilyCurrentId: payload.previousFamilyCurrentId,
        familyCurrentArtifactId: payload.familyCurrentArtifactId,
        ...(artifactId && payload.canonicalArtifactId !== undefined ? { isCanonical: payload.canonicalArtifactId === artifactId } : {}),
        ...(Array.isArray(payload.prunedDependencyFactIds) && payload.prunedDependencyFactIds.length > 0
          ? { prunedDependencyFactIds: payload.prunedDependencyFactIds }
          : {}),
      };
    }
    const art = payload.artifact || {};
    return {
      ok: true,
      action: payload.action,
      projectId: payload.projectId,
      artifactId: art.artifactId ?? payload.artifactId ?? null,
      displayVersion: art.displayVersion ?? null,
      artifactKind: art.artifactKind ?? null,
      title: art.title ?? null,
      isCanonical: art.isCanonical === true,
      coversOriginalGoal: art.coversOriginalGoal === true,
      factCount: art.factCount ?? null,
      validity: art.currentValidity?.status ?? null,
      contentHash: art.contentHash ?? null,
      canonicalArtifactId: payload.canonicalArtifactId ?? null,
    };
  }
  if (kind === 'decide_refinement_review') {
    const pub = payload.artifact || payload.publishedArtifact || null;
    return {
      ok: payload.ok !== false,
      ...(payload.error ? { error: payload.error } : {}),
      ...(typeof payload.orchestratorWoken === 'boolean' ? { orchestratorWoken: payload.orchestratorWoken } : {}),
      projectId: payload.projectId,
      branchId: payload.branch?.branchId ?? payload.branchId ?? payload.task?.branchId ?? null,
      taskId: payload.taskId ?? payload.task?.taskId ?? null,
      decision: payload.decision,
      taskStatus: payload.task?.status ?? null,
      ...(pub ? {
        publishedArtifactId: pub.artifactId,
        publishedVersion: pub.displayVersion ?? null,
        isCanonical: pub.isCanonical === true,
        contentHash: pub.contentHash ?? null,
      } : {}),
      ...(payload.canonicalArtifactId ? { canonicalArtifactId: payload.canonicalArtifactId } : {}),
    };
  }
  if (kind === 'create_paper_from_artifact') {
    return {
      ok: true,
      paperId: payload.paperId,
      title: payload.title,
      projectId: payload.projectId,
      artifactId: payload.artifactId,
      artifactDisplayVersion: payload.artifactDisplayVersion ?? null,
      closureSize: payload.closureSize ?? 0,
      latestVersion: payload.latestVersion ?? 'v1',
      autoDraft: payload.autoDraft !== false,
      editorSessionId: payload.editorSession?.sessionId ?? null,
      ...(payload.idempotentReplay ? { idempotentReplay: true } : {}),
      ...(payload.recoveredFromCrash ? { recoveredFromCrash: true } : {}),
      nextStep: payload.editorSession?.sessionId
        ? 'Paper workspace and paper-editor session are ready; monitor progress via math_paper(action:"status") or the Research Dashboard Papers tab.'
        : 'Paper workspace created; call math_paper(action:"resume") when ready to launch the paper-editor session.',
    };
  }
  if (kind === 'fork_project_from_proof') {
    return {
      ok: true,
      mode: payload.mode,
      projectId: payload.projectId,
      sourceProjectId: payload.sourceProjectId,
      sourceArtifactId: payload.sourceArtifactId,
      goalLineageId: payload.goalLineageId,
      workspaceGeneration: payload.workspaceGeneration,
      ...(payload.supersedesProjectId ? { supersedesProjectId: payload.supersedesProjectId } : {}),
      ...(payload.snapshotCreatedFromBranch ? { snapshotCreatedFromBranch: true } : {}),
      mountedSeedCount: payload.mountedSeedCount ?? null,
      mountedEdgeCount: payload.mountedEdgeCount ?? null,
      ...(Array.isArray(payload.prunedDependencyFactIds) && payload.prunedDependencyFactIds.length > 0
        ? { prunedDependencyFactIds: payload.prunedDependencyFactIds }
        : {}),
      ...(payload.idempotentReplay ? { idempotentReplay: true } : {}),
      ...(payload.recoveredFromCrash ? { recoveredFromCrash: true } : {}),
      nextStep: payload.mode === 'supersede_goal'
        ? 'New workspace generation is active with the mounted full-DAG read-only seed closure; previous generation is now superseded read-only.'
        : 'New independent project is ready with the mounted full-DAG read-only seed closure; source project remains untouched.',
    };
  }
  return payload;
}
