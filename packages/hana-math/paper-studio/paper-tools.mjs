// Paper Studio internal tools (paper_source_graph, paper_source_memory, paper_file,
// paper_dispatch, paper_compile, paper_review_submit, paper_ledger_update, paper_deliver)
// and external entry tool (math_paper).
// Authority comes strictly from Host-injected ctx.sessionPath matched against backend
// paper bindings; model arguments never select role, paperId (for internal tools), or paths outside sandbox.
import { toolDeclaration } from '../tool-text.mjs';
import path from 'node:path';
import { assertBlindText } from './paper-messages.mjs';
import { readCursorSchema, readPages } from '../read-pages.mjs';
import { isCitationSource } from './paper-citation-context.mjs';
import { hashRequestPayload } from '../idempotency-store.mjs';
import {
  PAPER_ROLE_APP_TOOLS,
  isPaperRole,
  checkPaperFileAccess,
} from './paper-roles.mjs';
import { normalizeToolInput } from '../tool-normalizer.mjs';
import { classifyToolError } from '../error-catalog.mjs';
import {
  strictifyJsonSchema,
  validateAgainstRawSchema,
  defineActionTool,
} from '../action-registry.mjs';
import {
  NON_CANONICAL_MEMORY_AUTHORITY,
} from './project-read-query.mjs';
import {
  normalizeRelativePaperPath,
  validatePaperId,
  validateVersion,
} from './paper-store.mjs';
import {
  REVIEW_VERDICTS,
  REVIEW_SEVERITIES,
  REVIEW_CATEGORIES,
  LEDGER_STATUSES,
  LEDGER_ROLES,
  REVISION_SCOPES,
  validateReviewSubmission,
  validateCitationAuditIssues,
  renderReviewMarkdown,
  computeOpenMustFixIssues,
  scanManuscriptTex,
  checkDeliveryCitations,
  applyLedgerUpdates,
  syncLedgerToRefsBib,
} from './paper-review-schema.mjs';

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

function reply(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    details: payload,
    ...(isError ? { isError: true } : {}),
  };
}

const PAPER_HOST_ERROR_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const PAPER_HOST_OP_RE = /^(?:session|sessions|agent|agents|role|roles|model|models|tool|tools|task|tasks|bus|runtime|resources|storage|documents)[:.][A-Za-z][A-Za-z0-9_.-]{0,48}$/;
// R4: Exact, auditable allowlist of pure app-authored validation/business error codes whose
// concise message may be surfaced (still scrubbed). External/Host/Editor/Dispatch/Delivery/FS
// errors (such as PAPER_EDITOR_CREATE_FAILED, APP_HOST_ERROR, HOST_*) NEVER pass raw error.message.
const SAFE_PAPER_EXACT_CODES = new Set([
  'PAPER_INVALID_INPUT',
  'PAPER_INVALID_ID',
  'PAPER_TOOL_INVALID_INPUT',
  'PAPER_TOOL_FORBIDDEN',
  'PAPER_CALLER_UNBOUND',
  'PAPER_FILE_FORBIDDEN',
  'PAPER_FILE_NOT_FOUND',
  'PAPER_VERSION_FROZEN',
  'PAPER_VERSION_EXISTS',
  'PAPER_NOT_FOUND',
  'PAPER_ALREADY_EXISTS',
  'PAPER_META_INVALID',
  'PAPER_SOURCE_INVALID',
  'PAPER_SOURCE_NOT_FOUND',
  'PAPER_ARTIFACT_INVALID',
  'PAPER_ARTIFACT_HASH_MISMATCH',
  'PAPER_ARTIFACT_HEADLINE_OUT_OF_CLOSURE',
  'PAPER_ARTIFACT_SERVICE_REQUIRED',
  'PAPER_REVIEW_INVALID_INPUT',
  'PAPER_LEDGER_INVALID_INPUT',
  'PAPER_PROPOSALS_INVALID',
  'PAPER_PROPOSAL_INVALID',
  'PAPER_PROPOSAL_SOURCE_MISMATCH',
  'PAPER_PROPOSAL_AUTHORIZATION_REQUIRED',
  'PAPER_PROPOSAL_ALREADY_RESOLVED',
  'PAPER_PROPOSAL_NOT_FOUND',
  'IDEMPOTENCY_KEY_CONFLICT',
  'IDEMPOTENCY_INVALID_KEY',
  'IDEMPOTENCY_IN_PROGRESS',
]);
const SAFE_PAPER_DOMAIN_PREFIXES = ['PROOF_', 'REFINEMENT_'];
const ABSOLUTE_PATH_RE = /(?:(?:\/[A-Za-z0-9._-]+){2,}|[A-Za-z]:\\[^\s"'`<>]+)/g;

function extractSafePaperHostDiagnostics(error) {
  if (!error || typeof error !== 'object') return null;
  const op = Object.getOwnPropertyDescriptor(error, 'operation')?.value;
  const kind = Object.getOwnPropertyDescriptor(error, 'kind')?.value;
  const hostOperation = typeof op === 'string' && PAPER_HOST_OP_RE.test(op) ? op : null;
  const hostKind = typeof kind === 'string' && PAPER_HOST_ERROR_KINDS.has(kind) ? kind : null;
  if (!hostOperation && !hostKind) return null;
  return { ...(hostOperation ? { hostOperation } : {}), ...(hostKind ? { hostKind } : {}) };
}

function safePaperErrorMessage(code, error, classified, host) {
  const isHostOrFsError = Boolean(host)
    || code === 'APP_HOST_ERROR'
    || code.startsWith('HOST_')
    || Boolean(error && typeof error === 'object' && (Object.hasOwn(error, 'syscall') || Object.hasOwn(error, 'path') || Object.hasOwn(error, 'operation')));
  if (isHostOrFsError) {
    if (host?.hostOperation) {
      return `The Paper Studio request failed during Host operation ${host.hostOperation}; no raw Host error details were forwarded.`;
    }
    return classified.message || 'The Paper Studio request failed due to a Host or storage error.';
  }
  const allowAppMessage = SAFE_PAPER_EXACT_CODES.has(code)
    || SAFE_PAPER_DOMAIN_PREFIXES.some((prefix) => code.startsWith(prefix));
  if (allowAppMessage && typeof error?.message === 'string' && error.message.trim()) {
    const scrubbed = error.message
      .replace(ABSOLUTE_PATH_RE, '<redacted-path>')
      .replace(/[\r\n]+/g, ' ')
      .trim()
      .slice(0, 512);
    if (scrubbed) return scrubbed;
  }
  return classified.message || 'The Paper Studio tool request did not complete.';
}

function errorReply(error, fallbackCode = 'PAPER_TOOL_FAILED', rawArgs = null) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(error.code)
    ? error.code
    : fallbackCode;
  const classified = classifyToolError(code, { cause: error, args: rawArgs });
  const host = extractSafePaperHostDiagnostics(error);
  const message = safePaperErrorMessage(code, error, classified, host);
  return reply({
    ok: false,
    error: {
      code,
      category: classified.category,
      retryable: classified.retryable,
      message,
      ...(classified.recovery ? { recovery: classified.recovery } : {}),
      ...(classified.details ? { details: classified.details } : {}),
      ...(host || {}),
    },
  }, true);
}

/**
 * Unpack a Hana App v2 tool invocation.
 * Hana Host invokes `execute({ ...modelArgs, context: hostContext })` as a single object,
 * while unit tests may invoke `execute(args, ctx)` directly. Support both cleanly without
 * letting `context` leak into model arguments.
 */
function unpackInvocation(rawArgs, explicitCtx) {
  if (explicitCtx !== undefined) {
    if (isPlainObject(rawArgs) && Object.hasOwn(rawArgs, 'context')) {
      const { context: _ignored, ...input } = rawArgs;
      return { input, ctx: explicitCtx };
    }
    return { input: rawArgs === undefined ? {} : rawArgs, ctx: explicitCtx };
  }
  if (isPlainObject(rawArgs) && Object.hasOwn(rawArgs, 'context')) {
    const { context, ...input } = rawArgs;
    return { input, ctx: context ?? null };
  }
  return { input: rawArgs === undefined ? {} : rawArgs, ctx: null };
}

export const strictifyPaperSchema = strictifyJsonSchema;

// Single-source ActionRegistry definitions for all 5 multi-action Paper Studio tools.
// Derives rawSchema, recursive strictSchema, per-action allowed/required keys, and examples
// from one authoritative declaration so schema and runtime whitelist can never drift.
export const PAPER_ACTION_REGISTRIES = Object.freeze({
  paper_source_graph: defineActionTool({
    name: 'paper_source_graph',
    description: 'Read-only access to mounted source Fact Graphs (paper-editor, paper-writer, paper-citation only). Actions: skeleton, map, get, batch_get, search, neighbors.',
    properties: {
      cursor: readCursorSchema,
      projectId: { type: 'string' },
      factId: { type: 'string' },
      factIds: { type: 'array', items: { type: 'string' }, minItems: 1, maxItems: 64 },
      query: { type: 'string' },
      anchorId: { type: 'string' },
      depth: { type: 'integer', minimum: 1, maximum: 2 },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      includeSolvedSubgoals: { type: 'boolean' },
      includeFolded: { type: 'boolean' },
      includeVerified: { type: 'boolean' },
      expandEncapsulated: { type: 'boolean' },
    },
    actions: {
      skeleton: { optional: ['cursor', 'projectId'], sideEffects: false, example: { action: 'skeleton' } },
      map: { optional: ['cursor', 'projectId', 'includeSolvedSubgoals'], sideEffects: false, example: { action: 'map', projectId: 'project-1' } },
      get: { optional: ['cursor', 'projectId', 'factId', 'expandEncapsulated'], sideEffects: false, example: { action: 'get', projectId: 'project-1', factId: '0123456789abcdef' } },
      batch_get: { optional: ['cursor', 'projectId', 'factIds', 'expandEncapsulated'], sideEffects: false, example: { action: 'batch_get', projectId: 'project-1', factIds: ['0123456789abcdef'] } },
      search: { optional: ['cursor', 'projectId', 'query', 'limit'], sideEffects: false, example: { action: 'search', projectId: 'project-1', query: 'rigidity', limit: 10 } },
      neighbors: { optional: ['cursor', 'projectId', 'anchorId', 'depth', 'includeFolded', 'includeVerified'], sideEffects: false, example: { action: 'neighbors', projectId: 'project-1', anchorId: '0123456789abcdef', depth: 1 } },
    },
  }),
  paper_source_memory: defineActionTool({
    name: 'paper_source_memory',
    description: 'Read-only non-canonical source memory, glossary, subgoals, and docs (for motivation/notation only, never as proved theorems; denied to referee/reader).',
    properties: {
      cursor: readCursorSchema,
      projectId: { type: 'string' },
      query: { type: 'string' },
      id: { type: 'string' },
      kinds: { type: 'array', items: { type: 'string' } },
      author: { type: 'string' },
      subgoal: { type: 'string' },
      subgoalId: { type: 'string' },
      status: { type: 'string' },
      beforeId: { type: 'string' },
      limit: { type: 'integer', minimum: 1, maximum: 50 },
      limitPerKind: { type: 'integer', minimum: 1, maximum: 25 },
      includeVerified: { type: 'boolean' },
      includeFolded: { type: 'boolean' },
    },
    actions: {
      gm_recent: { optional: ['cursor', 'projectId', 'kinds', 'author', 'subgoal', 'beforeId', 'limit', 'includeVerified', 'includeFolded'], sideEffects: false, example: { action: 'gm_recent', projectId: 'project-1', limit: 10 } },
      gm_search: { optional: ['cursor', 'projectId', 'query', 'kinds', 'limitPerKind', 'includeVerified', 'includeFolded'], sideEffects: false, example: { action: 'gm_search', projectId: 'project-1', query: 'curvature' } },
      gm_get: { optional: ['cursor', 'projectId', 'id'], sideEffects: false, example: { action: 'gm_get', projectId: 'project-1', id: '0123456789abcdef' } },
      glossary: { optional: ['cursor', 'projectId'], sideEffects: false, example: { action: 'glossary', projectId: 'project-1' } },
      subgoals: { optional: ['cursor', 'projectId', 'status', 'subgoalId'], sideEffects: false, example: { action: 'subgoals', projectId: 'project-1' } },
      project_docs: { optional: ['cursor', 'projectId'], sideEffects: false, example: { action: 'project_docs', projectId: 'project-1' } },
    },
  }),
  paper_file: defineActionTool({
    name: 'paper_file',
    description: 'Sandboxed Paper Studio workspace files (papers/<paperId>/): list, read, write, patch. Enforces role and frozen READY version boundaries.',
    properties: {
      cursor: readCursorSchema,
      dir: { type: 'string' },
      path: { type: 'string' },
      content: { type: 'string' },
      oldText: { type: 'string' },
      newText: { type: 'string' },
      startLine: { type: 'integer', minimum: 1 },
      endLine: { type: 'integer', minimum: 1 },
      lineNumbers: { type: 'boolean' },
    },
    actions: {
      list: { optional: ['cursor', 'dir'], sideEffects: false, example: { action: 'list' } },
      read: { optional: ['cursor', 'path', 'startLine', 'endLine', 'lineNumbers'], sideEffects: false, example: { action: 'read', path: 'versions/v1/manuscript/main.tex' } },
      write: { optional: ['path', 'content'], sideEffects: true, example: { action: 'write', path: 'versions/v1/manuscript/sections/intro.tex', content: '% section' } },
      patch: { optional: ['path', 'oldText', 'newText'], sideEffects: true, example: { action: 'patch', path: 'versions/v1/manuscript/main.tex', oldText: 'old', newText: 'new' } },
    },
  }),
  paper_dispatch: defineActionTool({
    name: 'paper_dispatch',
    description: 'Paper Editor only: non-blocking subagent dispatcher (writer, referee, citation, reader), start_polish (v2+), and propose_refinement/list_proposals for substantive proof refinements. Results deliver asynchronously; do not poll.',
    defaultAction: 'dispatch',
    properties: {
      runId: { type: 'string' },
      theme: { type: 'string', enum: ['structure', 'prose', 'custom'] },
      revisionScope: { type: 'string', enum: REVISION_SCOPES },
      instructions: { type: 'string' },
      role: { type: 'string', enum: ['writer', 'referee', 'citation', 'reader'] },
      task: { type: 'string' },
      stage: { type: 'string', enum: ['pre_draft', 'audit', 'revision'] },
      mode: { type: 'string', enum: ['skeleton-check', 'delivery-checkup', 'post-revision-checkup'] },
      version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
      section: { type: 'string' },
      factIds: { type: 'array', items: { type: 'string' } },
      files: { type: 'array', items: { type: 'string' } },
      round: { type: 'integer', minimum: 1, maximum: 20 },
      authorResponse: { type: 'string' },
      parallelGroup: { type: 'string' },
      sourceProjectId: { type: 'string' },
      sourceArtifactId: { type: 'string' },
      changeCategory: { type: 'string' },
      targetFactIds: { type: 'array', items: { type: 'string' }, maxItems: 64 },
      motivation: { type: 'string' },
      candidateArgument: { type: 'string' },
      affectedSections: { type: 'array', items: { type: 'string' }, maxItems: 32 },
      idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$' },
      suggestedScope: {
        type: 'object',
        additionalProperties: false,
        properties: {
          taskType: { type: 'string', enum: ['replace', 'bypass', 'consolidate', 'rebuild'] },
          forbidFactIds: { type: 'array', items: { type: 'string' }, maxItems: 64 },
          preserveFactIds: { type: 'array', items: { type: 'string' }, maxItems: 64 },
          preferredMethods: { type: 'array', items: { type: 'string' }, maxItems: 16 },
          excludedMethods: { type: 'array', items: { type: 'string' }, maxItems: 16 },
          objective: { type: 'string' },
        },
      },
      items: {
        type: 'array',
        description: 'Optional batch of parallel subagent dispatches in the same turn.',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['role', 'task'],
          properties: {
            role: { type: 'string', enum: ['writer', 'referee', 'citation', 'reader'] },
            task: { type: 'string' },
            stage: { type: 'string', enum: ['pre_draft', 'audit', 'revision'] },
            mode: { type: 'string', enum: ['skeleton-check', 'delivery-checkup', 'post-revision-checkup'] },
            section: { type: 'string' },
            factIds: { type: 'array', items: { type: 'string' } },
            files: { type: 'array', items: { type: 'string' } },
            round: { type: 'integer', minimum: 1, maximum: 20 },
            authorResponse: { type: 'string' },
          },
        },
      },
    },
    actions: {
      dispatch: { optional: ['role', 'task', 'stage', 'mode', 'version', 'section', 'factIds', 'files', 'round', 'authorResponse', 'parallelGroup', 'items'], sideEffects: true, example: { action: 'dispatch', role: 'writer', task: 'Draft section 2' } },
      status: { optional: ['runId'], sideEffects: false, example: { action: 'status', runId: 'run-1' } },
      result: { optional: ['runId'], sideEffects: false, example: { action: 'result', runId: 'run-1' } },
      stop: { optional: ['runId'], sideEffects: true, example: { action: 'stop', runId: 'run-1' } },
      start_polish: { optional: ['theme', 'revisionScope', 'instructions'], sideEffects: true, example: { action: 'start_polish', theme: 'prose', instructions: 'Tighten introduction' } },
      propose_refinement: { optional: ['sourceProjectId', 'sourceArtifactId', 'changeCategory', 'targetFactIds', 'motivation', 'candidateArgument', 'affectedSections', 'suggestedScope', 'idempotencyKey'], sideEffects: true, example: { action: 'propose_refinement', sourceProjectId: 'project-1', changeCategory: 'eliminate_lemma', targetFactIds: ['0123456789abcdef'], motivation: 'Eliminate intermediate spectral lemma', candidateArgument: 'Prove directly from geometric barrier estimate.' } },
      list_proposals: { optional: [], sideEffects: false, example: { action: 'list_proposals' } },
    },
  }),
  math_paper: defineActionTool({
    name: 'math_paper',
    description: 'Paper Studio external entry (read-only on sources): role_status, list_sources/inspect_source, create({sources:[{projectId, artifactId?, label?, headlineFactIds?}], title?, brief?}), list/status/resume/polish/deliver/archive, and list_proposals/authorize_proposal/reject_proposal.',
    properties: {
      projectId: { type: 'string' },
      includeSubprojects: { type: 'boolean' },
      paperId: { type: 'string' },
      title: { type: 'string' },
      brief: { type: 'string' },
      autoDraft: { type: 'boolean' },
      idempotencyKey: { type: 'string', pattern: '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,127}$' },
      sources: {
        type: 'array',
        minItems: 1,
        maxItems: 16,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['projectId'],
          properties: {
            projectId: { type: 'string' },
            artifactId: { type: 'string' },
            artifactContentHash: { type: 'string' },
            label: { type: 'string' },
            headlineFactIds: { type: 'array', items: { type: 'string' }, maxItems: 64 },
          },
        },
      },
      proposalId: { type: 'string' },
      authorized: { type: 'boolean', description: 'True only for the initial user or Director decision. If launch fails, check list_proposals → refinementLink.launchStatus. Retry authorize_proposal with the same IDs and no new decision to resume; never resend an unconfirmed kickoff.' },
      baseArtifactId: { type: 'string' },
      branchName: { type: 'string' },
      reason: { type: 'string' },
      theme: { type: 'string', enum: ['structure', 'prose', 'custom'] },
      revisionScope: { type: 'string', enum: REVISION_SCOPES },
      instructions: { type: 'string' },
      version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
      includeArchived: { type: 'boolean' },
      archived: { type: 'boolean' },
      query: { type: 'string', maxLength: 256 },
      fields: { type: 'array', maxItems: 32, items: { type: 'string', pattern: '^[A-Za-z0-9_]{1,64}$' } },
      limit: { type: 'integer', minimum: 1, maximum: 100 },
      cursor: { type: 'string', maxLength: 128 },
      waiveIssues: {
        type: 'array',
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['issueId', 'reason'],
          properties: {
            issueId: { type: 'string' },
            reason: { type: 'string' },
          },
        },
      },
      confirmMicroEdit: { type: 'boolean' },
    },
    actions: {
      list_sources: { optional: ['includeSubprojects'], sideEffects: false, example: { action: 'list_sources' } },
      inspect_source: { optional: ['projectId'], sideEffects: false, example: { action: 'inspect_source', projectId: 'project-1' } },
      role_status: { optional: [], sideEffects: false, example: { action: 'role_status' } },
      create: { optional: ['sources', 'title', 'brief', 'paperId', 'autoDraft', 'idempotencyKey'], sideEffects: true, example: { action: 'create', sources: [{ projectId: 'project-1' }], title: 'Main Theorem' } },
      resume: { optional: ['paperId', 'instructions', 'autoDraft'], sideEffects: true, example: { action: 'resume', paperId: 'paper-1' } },
      polish: { optional: ['paperId', 'theme', 'revisionScope', 'instructions'], sideEffects: true, example: { action: 'polish', paperId: 'paper-1', theme: 'prose', instructions: 'Clarify notation' } },
      list: { optional: ['includeArchived', 'query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'list' } },
      status: { optional: ['paperId'], sideEffects: false, example: { action: 'status', paperId: 'paper-1' } },
      deliver: { optional: ['paperId', 'version', 'waiveIssues', 'confirmMicroEdit', 'revisionScope'], sideEffects: true, example: { action: 'deliver', paperId: 'paper-1' } },
      archive: { optional: ['paperId', 'archived'], sideEffects: true, example: { action: 'archive', paperId: 'paper-1', archived: true } },
      list_proposals: { optional: ['paperId', 'includeArchived', 'query', 'fields', 'limit', 'cursor'], sideEffects: false, example: { action: 'list_proposals', paperId: 'paper-1' } },
      authorize_proposal: { optional: ['paperId', 'proposalId', 'authorized', 'baseArtifactId', 'branchName'], sideEffects: true, example: { action: 'authorize_proposal', paperId: 'paper-1', proposalId: 'prp-1', authorized: true } },
      reject_proposal: { optional: ['paperId', 'proposalId', 'reason'], sideEffects: true, example: { action: 'reject_proposal', paperId: 'paper-1', proposalId: 'prp-1', reason: 'Keep current proof' } },
    },
  }),
});

function validateAndStripPaperArgs(toolName, rawInput, rawSchema) {
  const registry = PAPER_ACTION_REGISTRIES[toolName];
  if (registry) {
    return registry.validateAndStrip(rawInput, { errorCode: 'PAPER_INVALID_INPUT' });
  }
  return validateAgainstRawSchema(rawInput, rawSchema, { fieldPath: toolName, errorCode: 'PAPER_INVALID_INPUT' });
}

/**
 * Backend-owned Paper Studio session binding registry.
 * Maps active sessionPath -> { paperId, roleId, activeVersion, sessionId, runId, round, pipeline }.
 * Also supports resolving persisted paper-editor sessions on demand via optional lookupEditorSession(sessionPath).
 */
export function createPaperBindings({ lookupEditorSession = null } = {}) {
  const bySessionPath = new Map();
  const bySessionId = new Map();

  function register({ sessionPath, sessionId = null, paperId, roleId, activeVersion = null, runId = null, round = null, pipeline = 'draft',
    stage, mode, diagnosisPath, priorDiagnosisPath, reviewDigest, recheckDigest, parallelFiles, receipt }) {
    check(typeof sessionPath === 'string' && sessionPath.length > 0, 'PAPER_BINDING_INVALID', 'sessionPath required');
    check(isPaperRole(roleId), 'PAPER_BINDING_INVALID', `invalid paper role: ${roleId}`);
    const pid = validatePaperId(paperId);
    const ver = activeVersion ? validateVersion(activeVersion) : null;
    const record = {
      sessionPath,
      sessionId,
      paperId: pid,
      roleId,
      activeVersion: ver,
      runId,
      round,
      pipeline,
      stage, mode, diagnosisPath, priorDiagnosisPath, reviewDigest, recheckDigest, parallelFiles, receipt,
      active: true,
    };
    bySessionPath.set(sessionPath, record);
    if (sessionId) bySessionId.set(sessionId, record);
    return { ...record };
  }

  function updateVersion(sessionPath, activeVersion, pipeline = null) {
    const rec = bySessionPath.get(sessionPath);
    if (!rec) return null;
    rec.activeVersion = validateVersion(activeVersion);
    if (pipeline === 'draft' || pipeline === 'polish') rec.pipeline = pipeline;
    return { ...rec };
  }

  function unregister(sessionPath) {
    const rec = bySessionPath.get(sessionPath);
    if (!rec) return;
    rec.active = false;
    bySessionPath.delete(sessionPath);
    if (rec.sessionId) bySessionId.delete(rec.sessionId);
  }

  async function resolve(ctx) {
    check(isPlainObject(ctx) && typeof ctx.sessionPath === 'string' && ctx.sessionPath.length > 0,
      'PAPER_CALLER_UNBOUND', 'Tool requires a host-bound Paper Studio session context');
    const live = bySessionPath.get(ctx.sessionPath);
    if (live && live.active) return { ...live };
    if (typeof lookupEditorSession === 'function') {
      const persisted = await lookupEditorSession(ctx.sessionPath);
      if (persisted && isPaperRole(persisted.roleId)) {
        return { ...persisted, active: true };
      }
    }
    throw fail('PAPER_CALLER_UNBOUND', 'Caller session is not bound to an active Paper Studio role');
  }

  async function authorize(toolName, ctx) {
    const binding = await resolve(ctx);
    const allowed = PAPER_ROLE_APP_TOOLS[binding.roleId] || [];
    check(allowed.includes(toolName), 'PAPER_TOOL_FORBIDDEN',
      `Role ${binding.roleId} is not permitted to call ${toolName}`);
    return binding;
  }

  function snapshot() {
    return [...bySessionPath.values()].map(v => ({ ...v }));
  }

  return Object.freeze({ register, updateVersion, unregister, resolve, authorize, snapshot });
}

/** Format UTF-8 file text with optional 1-based line slicing and line numbers. */
function sliceLines(text, startLine, endLine, withLineNumbers = false) {
  const lines = text.split('\n');
  check(endLine == null || endLine >= (startLine ?? 1), 'PAPER_TOOL_INVALID_INPUT', 'endLine precedes startLine');
  const totalLines = lines.length;
  const start = Number.isInteger(startLine) && startLine >= 1 ? startLine : 1;
  const end = Number.isInteger(endLine) && endLine >= start ? Math.min(endLine, totalLines) : totalLines;
  const slice = lines.slice(start - 1, end);
  const content = withLineNumbers
    ? slice.map((l, idx) => `${start + idx}: ${l}`).join('\n')
    : slice.join('\n');
  return { content, startLine: start, endLine: Math.min(end, totalLines), totalLines };
}

/** Load all review JSONs for a role prefix ('audit' | 'referee') in a version directory. */
export async function loadVersionReviews(paperStore, paperId, version, prefix) {
  const files = await paperStore.listFiles(paperId, `versions/${version}/reviews`);
  const re = new RegExp(`^versions/${version}/reviews/${prefix}-round-(\\d+)\\.json$`);
  const items = [];
  for (const file of files) {
    if (!re.test(file)) continue;
    const review = await paperStore.readJson(paperId, file);
    check(review?.round === Number(file.match(re)[1]), 'PAPER_REVIEW_INVALID_INPUT', 'The review round does not match its file.');
    items.push(review);
  }
  items.sort((a, b) => (a.round || 0) - (b.round || 0));
  return items;
}

/** Load all reader diagnosis files (`diagnosis-*.json`) in a version reviews directory. */
export async function loadVersionDiagnoses(paperStore, paperId, version) {
  const files = await paperStore.listFiles(paperId, `versions/${version}/reviews`);
  const re = new RegExp(`^versions/${version}/reviews/diagnosis-[A-Za-z0-9._-]+\\.json$`);
  const items = [];
  for (const file of files) {
    if (!re.test(file)) continue;
    try {
      const data = await paperStore.readJson(paperId, file);
      items.push({ file, data });
    } catch {
      // Skip unreadable diagnosis file
    }
  }
  items.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : 0));
  return items;
}

/** Classify Reader diagnosis files into skeleton-check vs post-delivery/post-revision checkups. */
export function classifyVersionDiagnoses(diagnoses = []) {
  const skeletonChecks = [];
  const deliveryCheckups = [];
  for (const item of Array.isArray(diagnoses) ? diagnoses : []) {
    const mode = typeof item?.data?.mode === 'string' ? item.data.mode : '';
    const base = path.posix.basename(item?.file || '');
    if (mode === 'skeleton-check' || /^diagnosis-skeleton-/i.test(base)) {
      skeletonChecks.push(item);
    } else {
      deliveryCheckups.push(item);
    }
  }
  const latestSkeleton = skeletonChecks.at(-1) || null;
  const latestDelivery = deliveryCheckups.at(-1) || null;
  const latestAny = latestDelivery || latestSkeleton || null;
  return { skeletonChecks, deliveryCheckups, latestSkeleton, latestDelivery, latestAny };
}

/** Read all .tex files under versions/<version>/manuscript/ for scanning. */
export async function readManuscriptTexFiles(paperStore, paperId, version) {
  const dir = `versions/${version}/manuscript`;
  const files = await paperStore.listFiles(paperId, dir);
  const out = [];
  for (const file of files) {
    if (!file.endsWith('.tex')) continue;
    const text = await paperStore.readText(paperId, file);
    out.push({ path: file.slice(`${dir}/`.length), fullRelPath: file, text });
  }
  return out;
}

/** compileDirectory can leave a previous main.bbl on disk. Never repackage it as a current output. */
export async function readBuildBibliography(paperStore, paperId, version, digest) {
  const build = `versions/${version}/builds/latest`;
  const compileSummary = await paperStore.readJson(paperId, `${build}/summary.json`).catch(() => null);
  if (compileSummary?.bblGenerated === false || (compileSummary?.manuscriptDigest && compileSummary.manuscriptDigest !== digest)) {
    return { compileSummary, bblBytes: null };
  }
  const bblBytes = await paperStore.readFileRaw(paperId, `${build}/main.bbl`).catch(error => {
    if (error.code === 'ENOENT') return null;
    throw error;
  });
  return { compileSummary, bblBytes };
}

/** Scan the source manifest used by the digest plus the exact build bytes passed to packageArxivSource. */
export async function readDeliveryCitations(paperStore, paperId, version, digestInfo) {
  const files = [];
  for (const { path: file } of digestInfo.files) {
    if (!isCitationSource(file)) continue;
    const text = digestInfo.citationSources?.[file] ?? await paperStore.readText(paperId, `versions/${version}/manuscript/${file}`);
    files.push({ path: file, text });
  }
  const { compileSummary, bblBytes } = await readBuildBibliography(paperStore, paperId, version, digestInfo.digest);
  const bblFile = 'builds/latest/main.bbl';
  if (bblBytes?.length) files.push({ path: bblFile, text: bblBytes.toString('utf8') });
  const texScan = scanManuscriptTex(files);
  if (compileSummary?.bblGenerated && compileSummary.manuscriptDigest === digestInfo.digest && !bblBytes?.length) {
    texScan.unresolvedCitations.push({ file: bblFile, line: 1, problem: 'Compiled bibliography is missing; recompile' });
  }
  return { texScan, compileSummary, bblBytes };
}

/**
 * Create executable handlers for all 8 Paper Studio internal tools.
 * Dependencies are injected cleanly so both the live service and unit tests share identical logic.
 */
export function createPaperToolHandlers({
  paperStore,
  readQuery,
  sourceReader,
  texCompiler,
  bindings,
  onDispatch = null,
  onDeliver = null,
  onProposeRefinement = null,
  onListProposals = null,
} = {}) {
  async function scopedQueryFor(paperId) {
    const meta = await paperStore.readPaperMeta(paperId);
    const projectIds = meta.sources.map(s => s.projectId);
    return {
      meta,
      query: readQuery.scope({ projectIds }),
    };
  }

  async function resolveActiveVersion(binding) {
    if (binding.activeVersion) return binding.activeVersion;
    const meta = await paperStore.readPaperMeta(binding.paperId);
    return meta.latestVersion || 'v1';
  }

  async function pagedSource(tool, args, ctx, load) {
    const binding = await bindings.authorize(tool, ctx);
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_TOOL_INVALID_INPUT', 'action is required');
    const { meta, query } = await scopedQueryFor(binding.paperId);
    const scope = [tool, binding.paperId, binding.activeVersion, binding.roleId, binding.sessionId ?? ctx.sessionPath, meta.sources];
    return readPages(scope, args, cursor => load({ ...args, cursor }, query, meta), async () => {
      const current = await bindings.authorize(tool, ctx);
      const updated = await paperStore.readPaperMeta(current.paperId);
      check(hashRequestPayload(scope) === hashRequestPayload(
        [tool, current.paperId, current.activeVersion, current.roleId, current.sessionId ?? ctx.sessionPath, updated.sources]),
      'PAPER_TOOL_FORBIDDEN', 'The mounted sources or role changed during this read.');
    });
  }

  async function handleSourceGraph(args, ctx) {
    return pagedSource('paper_source_graph', args, ctx, sourceGraph);
  }

  async function sourceGraph(args, query, meta) {
    if (args.action === 'skeleton') {
      const closure = await sourceReader.computeClosure(meta.sources, { allowInvalidPinned: true });
      return { ok: true, skeleton: sourceReader.buildSkeleton(closure) };
    }
    if (args.action === 'map') {
      const res = await query.factGraphMap({
        ...(args.cursor ? { cursor: args.cursor } : {}),
        projectId: args.projectId,
        includeSolvedSubgoals: Boolean(args.includeSolvedSubgoals),
      });
      return { ok: true, ...res };
    }
    if (args.action === 'get') {
      const res = await query.factGet({
        projectId: args.projectId,
        factId: args.factId,
        expandEncapsulated: Boolean(args.expandEncapsulated),
      });
      return { ok: true, ...res };
    }
    if (args.action === 'batch_get') {
      const res = await query.factBatchGet({
        projectId: args.projectId,
        factIds: args.factIds,
        expandEncapsulated: Boolean(args.expandEncapsulated),
      });
      return { ok: true, ...res };
    }
    if (args.action === 'search') {
      const res = await query.factSearch({
        ...(args.cursor ? { cursor: args.cursor } : {}),
        projectId: args.projectId,
        query: args.query,
        limit: args.limit,
      });
      return { ok: true, ...res };
    }
    if (args.action === 'neighbors') {
      const res = await query.graphNeighbors({
        ...(args.cursor ? { cursor: args.cursor } : {}),
        projectId: args.projectId,
        anchorId: args.anchorId,
        depth: args.depth,
        includeFolded: Boolean(args.includeFolded),
        includeVerified: Boolean(args.includeVerified),
      });
      return { ok: true, ...res };
    }
    throw fail('PAPER_TOOL_INVALID_INPUT', `Unsupported paper_source_graph action: ${args.action}`);
  }

  async function handleSourceMemory(args, ctx) {
    return pagedSource('paper_source_memory', args, ctx, sourceMemory);
  }

  async function sourceMemory(args, query) {
    let result;
    if (args.action === 'gm_recent') {
      result = await query.gmRecent({
        projectId: args.projectId,
        limit: args.limit,
        kinds: args.kinds,
        author: args.author,
        subgoal: args.subgoal,
        beforeId: args.beforeId,
        includeVerified: Boolean(args.includeVerified),
        includeFolded: Boolean(args.includeFolded),
      });
    } else if (args.action === 'gm_search') {
      result = await query.gmSearch({
        ...(args.cursor ? { cursor: args.cursor } : {}),
        projectId: args.projectId,
        query: args.query,
        kinds: args.kinds,
        limitPerKind: args.limitPerKind,
        includeVerified: Boolean(args.includeVerified),
        includeFolded: Boolean(args.includeFolded),
      });
    } else if (args.action === 'gm_get') {
      result = await query.gmGet({ projectId: args.projectId, id: args.id, ...(args.cursor ? { cursor: args.cursor } : {}) });
    } else if (args.action === 'glossary') {
      result = await query.glossary({ projectId: args.projectId });
    } else if (args.action === 'subgoals') {
      result = await query.subgoals({ projectId: args.projectId, status: args.status, subgoalId: args.subgoalId });
    } else if (args.action === 'project_docs') {
      result = await query.projectDocs({ projectId: args.projectId });
    } else {
      throw fail('PAPER_TOOL_INVALID_INPUT', `Unsupported paper_source_memory action: ${args.action}`);
    }
    // Always enforce explicit non-canonical-memory authority tag on every response
    return { ok: true, ...result, authority: NON_CANONICAL_MEMORY_AUTHORITY };
  }

  const writing = new Set();
  async function write(binding, file, commit) {
    const key = binding.paperId + '/' + file;
    check(!writing.has(key), 'PAPER_WRITE_BUSY', 'Another edit is in progress. Read the result before editing again.');
    writing.add(key);
    try { return await commit(); }
    finally { writing.delete(key); }
  }

  async function handlePaperFile(args, ctx) {
    const binding = await bindings.authorize('paper_file', ctx);
    check(isPlainObject(args) && typeof args.action === 'string', 'PAPER_TOOL_INVALID_INPUT', 'action is required');
    const activeVersion = await resolveActiveVersion(binding);
    const { paperId, roleId } = binding;
    const blind = roleId === 'paper-referee' || roleId === 'paper-reader';
    const access = (action, file) => checkPaperFileAccess(roleId, action, file, activeVersion, binding);
    const readFile = (result, revision) => readPages(['paper_file', paperId, roleId, activeVersion, revision,
      binding.runId, binding.sessionId ?? ctx.sessionPath], args, () => result, async () => {
      const current = await bindings.authorize('paper_file', ctx);
      check(current.paperId === paperId && current.roleId === roleId && current.sessionId === binding.sessionId
        && current.runId === binding.runId && await resolveActiveVersion(current) === activeVersion, 'PAPER_TOOL_FORBIDDEN', 'The active paper binding changed.');
    });

    if (args.action === 'list') {
      const dir = typeof args.dir === 'string' && args.dir.trim()
        ? normalizeRelativePaperPath(args.dir.trim(), { allowEmpty: true })
        : '';
      const all = await paperStore.listFiles(paperId, blind ? '' : dir);
      const visible = all.filter(path => (!dir || path.startsWith(dir + '/')) && access('read', path).ok);
      if (blind) assertBlindText(await paperStore.readPaperMeta(paperId), visible.join('\n'));
      return readFile({ ok: true, paperId, activeVersion, files: visible });
    }

    check(typeof args.path === 'string' && args.path.trim().length > 0, 'PAPER_TOOL_INVALID_INPUT', 'path is required');
    const relPath = normalizeRelativePaperPath(args.path.trim());
    const perm = access(args.action, relPath);
    check(perm.ok, 'PAPER_FILE_FORBIDDEN', perm.reason);

    if (args.action === 'read') {
      let text;
      try {
        text = await paperStore.readText(paperId, relPath);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw fail('PAPER_FILE_NOT_FOUND', `File not found in paper workspace: ${relPath}. Call paper_file({action:"list"}) to see available files.`);
        }
        throw err;
      }
      if (blind) assertBlindText(await paperStore.readPaperMeta(paperId), relPath + '\n' + text);
      const sliced = sliceLines(text, args.startLine, args.endLine, Boolean(args.lineNumbers));
      return readFile({ ok: true, path: relPath, ...sliced }, hashRequestPayload(text));
    }
    return write(binding, relPath, () => editFile(binding, relPath, args));
  }

  async function editFile(binding, relPath, args) {
    const { roleId, paperId, activeVersion } = binding;
    if (binding.parallelFiles) {
      const { parallelFiles } = binding;
      const section = relPath.startsWith(`versions/${activeVersion}/manuscript/sections/`);
      check(parallelFiles.has(relPath) || (!parallelFiles.size && section), 'PAPER_FILE_FORBIDDEN', 'Edit only your assigned files.');
      check(!bindings.snapshot().some(other => other.paperId === paperId && other.activeVersion === activeVersion
        && other.sessionPath !== binding.sessionPath && other.parallelFiles
        && (other.parallelFiles.has(relPath) || other.receipt.files.has(relPath))),
      'PAPER_FILE_FORBIDDEN', 'Another writer is editing this file.');
    }
    if (args.action === 'write') {
      check(typeof args.content === 'string', 'PAPER_TOOL_INVALID_INPUT', 'content string is required');
      const written = await paperStore.writeText(paperId, relPath, args.content, { allowReviewArchive: roleId === 'paper-reader' });
      binding.receipt?.files.add(relPath);
      return { ok: true, ...written };
    }
    if (args.action === 'patch') {
      let patched;
      try {
        patched = await paperStore.patchText(paperId, relPath, args.oldText, args.newText);
      } catch (err) {
        if (err?.code === 'ENOENT') {
          throw fail('PAPER_FILE_NOT_FOUND', `File not found in paper workspace: ${relPath}. Call paper_file({action:"list"}) to see available files.`);
        }
        throw err;
      }
      binding.receipt?.files.add(relPath);
      return { ok: true, ...patched };
    }
    throw fail('PAPER_TOOL_INVALID_INPUT', `Unsupported paper_file action: ${args.action}`);
  }

  async function handlePaperCompile(args, ctx) {
    const binding = await bindings.authorize('paper_compile', ctx);
    check(!binding.parallelFiles, 'PAPER_TOOL_FORBIDDEN', 'The Editor handles the combined build.');
    const activeVersion = args?.version ? validateVersion(args.version) : await resolveActiveVersion(binding);
    check(binding.roleId === 'paper-editor' || activeVersion === binding.activeVersion,
      'PAPER_TOOL_FORBIDDEN', 'Compile only the assigned version.');
    const { paperId } = binding;
    const manuscriptDir = paperStore.absolutePath(paperId, `versions/${activeVersion}/manuscript`);
    const buildDir = paperStore.absolutePath(paperId, `versions/${activeVersion}/builds/latest`);
    const digestInfo = await paperStore.computeManuscriptDigest(paperId, activeVersion);
    const result = await texCompiler.compileDirectory({
      manuscriptDir,
      buildDir,
      manuscriptDigest: digestInfo.digest,
    });
    return {
      ok: result.ok,
      paperId,
      version: activeVersion,
      summary: result.summary,
      logExcerpt: result.logExcerpt,
    };
  }

  async function handleReviewSubmit(args, ctx) {
    const binding = await bindings.authorize('paper_review_submit', ctx);
    return write(binding, `versions/${binding.activeVersion}/reviews/referee-round-${binding.round}.json`,
      () => submitReview(binding, args));
  }

  async function submitReview(binding, args) {
    const { activeVersion } = binding;
    const { paperId, roleId } = binding;
    const prefix = 'referee';

    const existingReviews = await loadVersionReviews(paperStore, paperId, activeVersion, prefix);
    check(binding.runId && args?.round === binding.round && binding.round === existingReviews.length + 1
      && !existingReviews.some(r => r.round === binding.round), 'PAPER_REVIEW_INVALID_INPUT', 'Use the next assigned review round.');
    const priorOpenIssueIds = computeOpenMustFixIssues(existingReviews).map(i => i.id);

    const validated = validateReviewSubmission(roleId, args, { priorOpenIssueIds });
    const used = new Set(existingReviews.flatMap(r => r.issues.map(issue => issue.id)));
    check(validated.issues.every(issue => !used.has(issue.id)), 'PAPER_REVIEW_INVALID_INPUT',
      'Use a new REF identifier for each new issue.');
    const digestInfo = await paperStore.computeManuscriptDigest(paperId, activeVersion);
    check(binding.reviewDigest === digestInfo.texDigest, 'PAPER_DIGEST_MISMATCH',
      'The reviewed manuscript and current files differ. Report the change to the Editor before submitting a verdict.');
    const record = {
      schemaVersion: 1,
      paperId,
      version: activeVersion,
      runId: binding.runId,
      manuscriptDigest: digestInfo.digest,
      texDigest: digestInfo.texDigest,
      submittedAt: Date.now(),
      ...validated,
    };

    const jsonPath = `versions/${activeVersion}/reviews/${prefix}-round-${record.round}.json`;
    const mdPath = `versions/${activeVersion}/reviews/${prefix}-round-${record.round}.md`;
    await paperStore.writeJson(paperId, jsonPath, record, { allowReviewArchive: true });
    await paperStore.writeText(paperId, mdPath, renderReviewMarkdown(record), { allowReviewArchive: true });

    if (binding.receipt) binding.receipt.review = record;
    const openMustFix = computeOpenMustFixIssues([...existingReviews, record]);
    const sourceGraphGaps = record.issues.filter(i => i.isSourceGraphGap === true);

    return {
      ok: true,
      paperId,
      version: activeVersion,
      role: roleId,
      round: record.round,
      verdict: record.verdict,
      manuscriptDigest: digestInfo.digest,
      mustFixCount: openMustFix.length,
      openMustFixIds: openMustFix.map(i => i.id),
      sourceGraphGapDetected: sourceGraphGaps.length > 0,
      sourceGraphGapIds: sourceGraphGaps.map(i => i.id),
      jsonPath,
      mdPath,
    };
  }

  async function handleLedgerUpdate(args, ctx) {
    const binding = await bindings.authorize('paper_ledger_update', ctx);
    return write(binding, 'REFERENCE_LEDGER.json', () => updateLedger(binding, args));
  }

  async function updateLedger(binding, args) {
    const { paperId, roleId, activeVersion, stage, round, runId } = binding;
    check(runId && ['pre_draft', 'revision', 'audit'].includes(stage) && args?.stage === stage,
      'PAPER_LEDGER_INVALID_INPUT', 'Use the citation stage assigned to this run.');
    const rawEntries = args.entries ?? [];
    const noExternalRefsNeeded = args.noExternalRefsNeeded === true;
    check(!noExternalRefsNeeded || (stage === 'pre_draft' && rawEntries.length === 0),
      'PAPER_LEDGER_INVALID_INPUT', 'Only an empty pre-draft selection may declare that no references are needed.');
    const allowEmpty = stage === 'audit' || noExternalRefsNeeded;
    const readSources = () => paperStore.computeManuscriptDigest(paperId, activeVersion, { includeCitationSources: true });
    let reviewed, auditIssues;
    if (stage === 'audit') {
      const previous = await loadVersionReviews(paperStore, paperId, activeVersion, 'citation');
      check((args.round == null || args.round === round) && round === previous.length + 1 && !previous.some(r => r.round === round),
        'PAPER_LEDGER_INVALID_INPUT', 'Use the next assigned citation round.');
      check(['pass', 'issues-found'].includes(args.auditVerdict) && typeof args.auditSummary === 'string' && args.auditSummary.trim(),
        'PAPER_LEDGER_INVALID_INPUT', 'Submit an explicit verdict and summarize the passages and sources checked.');
      auditIssues = validateCitationAuditIssues(args.auditIssues);
      reviewed = await readSources();
      check(reviewed.citationDigest === binding.recheckDigest, 'PAPER_DIGEST_MISMATCH',
        'Citation context changed during the audit. Dispatch a fresh audit.');
    } else {
      check(args.round == null && args.auditVerdict == null && args.auditSummary == null && args.auditIssues == null,
        'PAPER_LEDGER_INVALID_INPUT', 'Leave the round and audit fields null for a source update.');
    }
    const currentLedger = await paperStore.readJson(paperId, 'REFERENCE_LEDGER.json');
    const { ledger, countsByStatus } = applyLedgerUpdates(currentLedger, rawEntries, {
      roleId,
      allowEmpty,
      stage,
      noExternalRefsNeeded,
    });
    let syncedBibKeys = [];
    const verStatus = await paperStore.readVersionStatus(paperId, activeVersion);
    await paperStore.writeJson(paperId, 'REFERENCE_LEDGER.json', ledger);
    if (!verStatus.frozen && rawEntries.length > 0) {
      const bibRelPath = `versions/${activeVersion}/manuscript/refs.bib`;
      const existingBib = await paperStore.readText(paperId, bibRelPath);
      if (reviewed) check(existingBib === (reviewed.citationSources['refs.bib'] ?? ''),
        'PAPER_DIGEST_MISMATCH', 'Bibliography changed since local recheck; dispatch a fresh audit.');
      const syncRes = syncLedgerToRefsBib(existingBib, ledger.entries);
      if (syncRes.syncedKeys.length > 0) {
        await paperStore.writeText(paperId, bibRelPath, syncRes.bibText);
        syncedBibKeys = syncRes.syncedKeys;
        if (reviewed) reviewed.citationSources['refs.bib'] = syncRes.bibText;
      }
    }

    let roundPath, audit;
    if (stage === 'pre_draft') {
      roundPath = `versions/${activeVersion}/reviews/citation-pre-draft.json`;
      await paperStore.writeJson(paperId, roundPath, {
        schemaVersion: 1,
        paperId,
        version: activeVersion,
        stage, runId,
        noExternalRefsNeeded,
        updatedAt: ledger.updatedAt,
        countsByStatus,
        entriesCount: ledger.entries.length,
        entries: ledger.entries,
      }, { allowReviewArchive: true });
    } else if (stage === 'audit') {
      // Bind the receipt to what was reviewed, plus only this submission's own BibTeX sync.
      const digestInfo = !syncedBibKeys.length ? reviewed : await readSources();
      if (syncedBibKeys.length) {
        check(hashRequestPayload(reviewed.citationSources) === hashRequestPayload(digestInfo.citationSources),
          'PAPER_DIGEST_MISMATCH', 'Citation sources changed during BibTeX sync; dispatch a fresh audit.');
      }
      const { texScan: scan } = await readDeliveryCitations(paperStore, paperId, activeVersion, digestInfo);
      const { deliveryKeys, missingFromLedgerKeys, blockers, warnings } = checkDeliveryCitations(scan, ledger);
      const coverage = { deliveryKeys, missingFromLedgerKeys, citationBlockers: blockers, citationWarnings: warnings };
      const openMustFixCount = auditIssues.filter(i => i.severity === 'must-fix').length;
      const auditVerdict = openMustFixCount > 0 || blockers.length > 0 ? 'issues-found' : args.auditVerdict;
      // A single replaceable snapshot supports the next diff. Only the bound audit is evidence.
      let snapshotHash = null;
      if (auditVerdict === 'pass') {
        try {
          await paperStore.writeJson(paperId, `versions/${activeVersion}/reviews/snapshot-citation.json`,
            digestInfo.citationSources, { allowReviewArchive: true });
          snapshotHash = hashRequestPayload(digestInfo.citationSources);
        } catch (error) {
          if (error.code !== 'PAPER_FILE_TOO_LARGE') throw error;
        }
      }
      roundPath = `versions/${activeVersion}/reviews/citation-round-${round}.json`;
      audit = {
        schemaVersion: 1,
        paperId,
        version: activeVersion,
        round, stage, runId,
        manuscriptDigest: digestInfo.digest,
        texDigest: digestInfo.texDigest,
        citationDigest: digestInfo.citationDigest,
        snapshotHash,
        verdict: auditVerdict,
        summary: args.auditSummary,
        issues: auditIssues,
        openMustFixCount,
        updatedAt: ledger.updatedAt,
        countsByStatus,
        citedKeys: scan.citeKeys,
        ...coverage,
        entries: ledger.entries,
      };
      await paperStore.writeJson(paperId, roundPath, audit, { allowReviewArchive: true });
    }
    if (binding.receipt) binding.receipt.ledger = { stage, runId, countsByStatus, audit };
    return {
      ok: true, paperId, version: activeVersion, stage, totalEntries: ledger.entries.length, countsByStatus,
      refsBibSynced: syncedBibKeys.length > 0, syncedBibKeys, frozen: verStatus.frozen,
      ...(audit && { round, auditVerdict: audit.verdict, auditIssueCount: audit.issues.length,
        citedKeyCount: audit.citedKeys.length, deliveryKeys: audit.deliveryKeys, missingFromLedgerKeys: audit.missingFromLedgerKeys,
        citationBlockers: audit.citationBlockers, citationWarnings: audit.citationWarnings }),
      ...(roundPath && { roundPath }),
    };
  }

  async function handleDispatch(args, ctx) {
    const binding = await bindings.authorize('paper_dispatch', ctx);
    if (args?.action === 'propose_refinement') {
      check(typeof onProposeRefinement === 'function', 'PAPER_PROPOSAL_UNAVAILABLE', 'Refinement proposal handler is not configured');
      const activeVersion = await resolveActiveVersion(binding);
      return onProposeRefinement({ ...binding, activeVersion }, args, ctx);
    }
    if (args?.action === 'list_proposals') {
      check(typeof onListProposals === 'function', 'PAPER_PROPOSAL_UNAVAILABLE', 'Refinement proposal handler is not configured');
      return onListProposals(binding, args, ctx);
    }
    check(typeof onDispatch === 'function', 'PAPER_DISPATCH_UNAVAILABLE', 'Paper dispatch service is not configured');
    return onDispatch(binding, args, ctx);
  }

  async function handleDeliver(args, ctx) {
    const binding = await bindings.authorize('paper_deliver', ctx);
    check(typeof onDeliver === 'function', 'PAPER_DELIVER_UNAVAILABLE', 'Paper delivery service is not configured');
    const version = args?.version ? validateVersion(args.version) : await resolveActiveVersion(binding);
    return onDeliver({
      paperId: binding.paperId,
      version,
      waiveIssues: args?.waiveIssues,
      confirmMicroEdit: Boolean(args?.confirmMicroEdit),
      staleDiffSummary: typeof args?.staleDiffSummary === 'string' ? args.staleDiffSummary : null,
      revisionScope: typeof args?.revisionScope === 'string' ? args.revisionScope : undefined,
      ctx,
    });
  }

  return Object.freeze({
    paper_source_graph: handleSourceGraph,
    paper_source_memory: handleSourceMemory,
    paper_file: handlePaperFile,
    paper_compile: handlePaperCompile,
    paper_review_submit: handleReviewSubmit,
    paper_ledger_update: handleLedgerUpdate,
    paper_dispatch: handleDispatch,
    paper_deliver: handleDeliver,
  });
}

/** Build JSON schemas for all 8 internal Paper Studio tools + external math_paper tool. */
export function buildPaperToolDefinitions({ handlers, paperService }) {
  const internalDefs = [
    {
      name: PAPER_ACTION_REGISTRIES.paper_source_graph.name,
      description: PAPER_ACTION_REGISTRIES.paper_source_graph.description,
      parameters: PAPER_ACTION_REGISTRIES.paper_source_graph.rawSchema,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_source_graph(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: PAPER_ACTION_REGISTRIES.paper_source_memory.name,
      description: PAPER_ACTION_REGISTRIES.paper_source_memory.description,
      parameters: PAPER_ACTION_REGISTRIES.paper_source_memory.rawSchema,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_source_memory(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: PAPER_ACTION_REGISTRIES.paper_file.name,
      description: PAPER_ACTION_REGISTRIES.paper_file.description,
      parameters: PAPER_ACTION_REGISTRIES.paper_file.rawSchema,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_file(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: 'paper_compile',
      description: 'Compile active LaTeX manuscript (pdflatex -> bibtex -> pdflatex x2) in isolated sandbox; returns errors, warnings, page count, buildDigest.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_compile(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: 'paper_review_submit',
      description: 'Paper Referee only: submit schema-validated blind review (REF-* IDs). Round >= 2 must account for every prior open issue in resolutions.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['round', 'verdict', 'summary', 'issues'],
        properties: {
          round: { type: 'integer', minimum: 1, maximum: 20 },
          verdict: { type: 'string', enum: REVIEW_VERDICTS },
          summary: { type: 'string' },
          issues: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['id', 'severity', 'category', 'location', 'problem', 'suggestion'],
              properties: {
                id: { type: 'string' },
                severity: { type: 'string', enum: REVIEW_SEVERITIES },
                category: { type: 'string', enum: REVIEW_CATEGORIES },
                location: {
                  type: 'object',
                  additionalProperties: false,
                  required: ['file', 'quote'],
                  properties: {
                    file: { type: 'string' },
                    startLine: { type: 'integer', minimum: 1 },
                    endLine: { type: 'integer', minimum: 1 },
                    label: { type: 'string' },
                    quote: { type: 'string' },
                  },
                },
                problem: { type: 'string' },
                suggestion: { type: 'string' },
                isSourceGraphGap: { type: 'boolean' },
              },
            },
          },
          resolutions: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['issueId', 'status', 'note'],
              properties: {
                issueId: { type: 'string' },
                status: { type: 'string', enum: ['resolved', 'still-open'] },
                note: { type: 'string' },
              },
            },
          },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_review_submit(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: 'paper_ledger_update',
      description: 'Update REFERENCE_LEDGER.json (stage:"pre_draft"|"audit"|"revision"), auto-sync verified BibTeX to refs.bib, and record citation-round-N.json audit proof.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          round: { type: 'integer', minimum: 1, maximum: 20 },
          stage: { type: 'string', enum: ['pre_draft', 'audit', 'revision'] },
          noExternalRefsNeeded: { type: 'boolean' },
          auditVerdict: { type: 'string', enum: ['pass', 'issues-found'] },
          auditSummary: { type: 'string' },
          auditIssues: {
            type: 'array',
            maxItems: 200,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['key', 'problem'],
              properties: {
                key: { type: 'string' },
                severity: { type: 'string', enum: ['must-fix', 'minor'] },
                file: { type: 'string' },
                quote: { type: 'string' },
                problem: { type: 'string' },
                suggestion: { type: 'string' },
              },
            },
          },
          entries: {
            type: 'array',
            minItems: 0,
            maxItems: 200,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['key', 'status'],
              properties: {
                key: { type: 'string' },
                status: { type: 'string', enum: LEDGER_STATUSES },
                role: { type: 'string', enum: LEDGER_ROLES },
                motivation: { type: 'string' },
                verifiedNote: { type: 'string' },
                title: { type: 'string' },
                authors: { type: 'array', items: { type: 'string' } },
                year: { type: 'string' },
                venue: { type: 'string' },
                arxiv: { type: 'string' },
                doi: { type: 'string' },
                verificationNote: { type: 'string' },
                sourceUrl: { type: 'string' },
                correctedBibtex: { type: 'string' },
              },
            },
          },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_ledger_update(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: PAPER_ACTION_REGISTRIES.paper_dispatch.name,
      description: PAPER_ACTION_REGISTRIES.paper_dispatch.description,
      parameters: PAPER_ACTION_REGISTRIES.paper_dispatch.rawSchema,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_dispatch(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
    {
      name: 'paper_deliver',
      description: 'Paper Editor only: evaluate release gates (compile, headline facts, citation audit, blind referee / revisionScope; omitting revisionScope defaults to math), stamp READY or DRAFT-vN, and stage main.pdf + arxiv-source.zip + DELIVERY_MANIFEST.md.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          version: { type: 'string', pattern: '^v[1-9][0-9]*$' },
          revisionScope: { type: 'string', enum: REVISION_SCOPES },
          waiveIssues: {
            type: 'array',
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['issueId', 'reason'],
              properties: {
                issueId: { type: 'string' },
                reason: { type: 'string' },
              },
            },
          },
          confirmMicroEdit: { type: 'boolean' },
          staleDiffSummary: { type: 'string' },
        },
      },
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        try { return reply(await handlers.paper_deliver(input, ctx)); }
        catch (err) { return errorReply(err, 'PAPER_TOOL_FAILED', input); }
      },
    },
  ];

  const externalDef = {
    name: PAPER_ACTION_REGISTRIES.math_paper.name,
    description: PAPER_ACTION_REGISTRIES.math_paper.description,
    parameters: PAPER_ACTION_REGISTRIES.math_paper.rawSchema,
    execute: async (rawArgs, explicitCtx) => {
      const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
      try {
        check(paperService && typeof paperService.invoke === 'function', 'PAPER_SERVICE_UNAVAILABLE', 'Paper Studio service is not available');
        return reply(await paperService.invoke(input, ctx));
      } catch (err) {
        return errorReply(err, 'PAPER_TOOL_FAILED', input);
      }
    },
  };

  return [externalDef, ...internalDefs].map(def => {
    const rawSchema = def.parameters;
    const strictParameters = strictifyPaperSchema(rawSchema);
    const baseExecute = def.execute;
    return {
      ...def,
      ...toolDeclaration(def.name, strictParameters),
      async execute(rawArgs, explicitCtx) {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let validated;
        try {
          validated = validateAndStripPaperArgs(def.name, input, rawSchema);
        } catch (err) {
          return errorReply(err, 'PAPER_TOOL_FAILED', input);
        }
        return baseExecute(validated, ctx);
      },
    };
  });
}

/** Register math_paper and all 8 internal paper_* tools on sdk.tools, returning an async disposer. */
export async function registerPaperStudioTools(sdk, { handlers, paperService }) {
  const defs = buildPaperToolDefinitions({ handlers, paperService });
  const receipts = [];
  try {
    for (const def of defs) {
      const originalExecute = def.execute;
      const wrapped = {
        ...def,
        async execute(raw, explicitCtx) {
          if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
            const { context, ...rest } = raw;
            const normalized = normalizeToolInput(def.name, rest, { coerceTypes: false });
            return originalExecute(
              Object.hasOwn(raw, 'context') ? { ...normalized, context } : normalized,
              explicitCtx,
            );
          }
          return originalExecute(raw, explicitCtx);
        },
      };
      receipts.push(await sdk.tools.register(wrapped));
    }
  } catch (error) {
    for (const r of receipts.reverse()) {
      await Promise.resolve().then(() => (typeof r?.disposeAsync === 'function' ? r.disposeAsync() : r?.())).catch(() => {});
    }
    throw error;
  }
  return async function dispose() {
    for (const r of receipts.splice(0).reverse()) {
      await Promise.resolve().then(() => (typeof r?.disposeAsync === 'function' ? r.disposeAsync() : r?.())).catch(() => {});
    }
  };
}
