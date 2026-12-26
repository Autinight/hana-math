import { MAX_TARGET_STATEMENT_BYTES } from './tool-contracts.mjs';
import { MODEL_TOOL_TEXT_BYTES } from './fact-page.mjs';
import { readCursorSchema, readPages } from './read-pages.mjs';
import { actionFields, toolDeclaration } from './tool-text.mjs';
import { strictifyJsonSchema, validateAgainstRawSchema, validateStrictJsonSchemaValue } from './action-registry.mjs';
import { classifyToolError, sanitizeReason } from './error-catalog.mjs';
import { resolveShortId, summarizeWorkflowResult, REFINEMENT_REVIEW_DELIVERY } from './id-resolver.mjs';
import { SPOOF_KEYS } from './tool-normalizer.mjs';
import { ARTIFACT_ID_RE } from './proof/records.mjs';
import { publicProofResult } from './refinement/public-view.mjs';
import { BRANCH_ID_RE, TASK_ID_RE } from './refinement/primitives.mjs';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

const WORKFLOW_HOST_ERROR_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const WORKFLOW_HOST_OP_RE = /^(?:session|sessions|agent|agents|role|roles|model|models|tool|tools|task|tasks|bus|runtime|resources|storage|documents)[:.][A-Za-z][A-Za-z0-9_.-]{0,48}$/;
const SAFE_CORE_IDENT_RE = /^[a-z][a-z0-9_]{0,63}$/;
const SAFE_CORE_REASON_CODES = new Set([
  'invalid_request', 'size_limit', 'busy', 'not_found', 'revoked',
  'already_mounted', 'missing_root', 'dangling_predecessor', 'dependency_cycle',
  'unreachable_fact', 'fact_tampered', 'digest_mismatch', 'invalid_fact',
  'invalid_glossary', 'conflict', 'forbidden', 'seed_invalidated', 'seed_readonly',
  'not_a_seed', 'already_invalidated', 'unsupported_seed_mode',
  'fact_pruned', 'fact_revoked', 'fact_missing', 'closure_too_large',
]);

const SAFE_WORKFLOW_EXACT_CODES = new Set([
  'WORKFLOW_INVALID_INPUT',
  'REFINEMENT_NO_CANONICAL_ARTIFACT',
  'PAPER_ROLES_NOT_READY',
  'PAPER_ARTIFACT_INVALID',
  'PAPER_ARTIFACT_HASH_MISMATCH',
  'PAPER_INVALID_INPUT',
  'ID_AMBIGUOUS',
  'ID_NOT_FOUND',
  'ID_INVALID_FORMAT',
  'IDEMPOTENCY_KEY_CONFLICT',
  'IDEMPOTENCY_INVALID_KEY',
  'IDEMPOTENCY_IN_PROGRESS',
  'PROJECT_OWNER_DENIED',
  'PROJECT_MAIN_DENIED',
  'PROJECT_ALREADY_SUPERSEDED',
  'PROJECT_SUPERSEDED_READONLY',
  'PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED',
]);
const SAFE_WORKFLOW_PREFIXES = ['PROOF_', 'REFINEMENT_', 'REFINER_', 'PROJECT_SUCCESSION_', 'PROJECT_LINEAGE_', 'PROJECT_ROLLBACK_', 'FORK_', 'SEED_'];

function fail(code, message, details = null) {
  const err = new Error(message || code);
  err.code = code;
  if (details) err.details = details;
  return err;
}

function check(ok, code, message, details = null) {
  if (!ok) throw fail(code, message, details);
}

function reply(payload, isError = false) {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload) }],
    details: payload,
    ...(isError ? { isError: true } : {}),
  };
}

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

function extractSafeHostDiagnostics(error) {
  if (!error || typeof error !== 'object') return null;
  const op = Object.getOwnPropertyDescriptor(error, 'operation')?.value;
  const kind = Object.getOwnPropertyDescriptor(error, 'kind')?.value;
  const hostOperation = typeof op === 'string' && WORKFLOW_HOST_OP_RE.test(op) ? op : null;
  const hostKind = typeof kind === 'string' && WORKFLOW_HOST_ERROR_KINDS.has(kind) ? kind : null;
  if (!hostOperation && !hostKind) return null;
  return { ...(hostOperation ? { hostOperation } : {}), ...(hostKind ? { hostKind } : {}) };
}

function extractSafeCoreRejection(error) {
  if (!error || typeof error !== 'object') return null;
  const nested = error?.cause?.code === 'RESEARCH_RUNTIME_REJECTED' ? error.cause : null;
  const core = nested || (error.code === 'RESEARCH_RUNTIME_REJECTED' ? error : null);
  if (!core) return null;
  const rawOp = core.operation ?? core.runtime?.operation ?? error.runtime?.operation ?? error.operation ?? null;
  const coreOperation = typeof rawOp === 'string' && SAFE_CORE_IDENT_RE.test(rawOp) ? rawOp : null;
  const rawCode = core.coreError?.code ?? core.coreCode ?? error.coreError?.code ?? error.coreCode ?? null;
  const coreCode = typeof rawCode === 'string' && SAFE_CORE_IDENT_RE.test(rawCode) ? rawCode : null;
  const rawMsg = core.coreError?.message ?? error.coreError?.message ?? null;
  const safeReason = SAFE_CORE_REASON_CODES.has(coreCode) ? sanitizeReason(rawMsg) : null;
  if (!coreOperation && !coreCode) return null;
  return { coreOperation, coreCode, safeReason: safeReason || null };
}

function workflowErrorReply(error, rawArgs = null, toolName = null) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(error.code)
    ? error.code
    : 'WORKFLOW_FAILED';
  const classified = classifyToolError(code, { cause: error, args: rawArgs, toolName });
  const direct = code === 'RESEARCH_RUNTIME_REJECTED';
  const mount = code.startsWith('FORK_SEED_MOUNT_');
  const coreRejection = direct ? extractSafeCoreRejection(error) : mount ? extractSafeCoreRejection(error.cause) : null;
  const host = coreRejection ? null : extractSafeHostDiagnostics(error);
  const isHostOrFsError = !coreRejection && (
    Boolean(host)
    || code === 'APP_HOST_ERROR'
    || code.startsWith('HOST_')
    || Boolean(error && typeof error === 'object' && (Object.hasOwn(error, 'syscall') || Object.hasOwn(error, 'path') || Object.hasOwn(error, 'operation')))
  );
  let message;
  if (mount) {
    message = classified.message;
    if (coreRejection?.coreCode) {
      const reason = code === 'FORK_SEED_MOUNT_REJECTED' ? null : coreRejection.safeReason;
      message += ` Core (${coreRejection.coreCode})${reason ? ' ' + reason : '.'}`;
    }
  } else if (coreRejection) {
    const opLabel = coreRejection.coreOperation ? `Core operation ${coreRejection.coreOperation}` : 'Core operation';
    const codeLabel = coreRejection.coreCode ? ` (${coreRejection.coreCode})` : '';
    message = coreRejection.safeReason
      ? `${opLabel} rejected${codeLabel}: ${coreRejection.safeReason}`
      : `${opLabel} rejected${codeLabel}.`;
  } else if ((toolName === 'submit_refinement_review' && classified.message)
    || (code === 'PROOF_TARGET_COVERAGE_INCOMPLETE' && rawArgs?.taskId)
    || code === 'REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE') {
    message = classified.message;
  } else if (isHostOrFsError) {
    message = host?.hostOperation
      ? `The workflow request failed during Host operation ${host.hostOperation}; no raw Host error details were forwarded.`
      : (classified.message || 'The workflow request failed due to a Host or storage error.');
  } else if (
    (SAFE_WORKFLOW_EXACT_CODES.has(code) || SAFE_WORKFLOW_PREFIXES.some((p) => code.startsWith(p)))
    && typeof error?.message === 'string' && error.message.trim() && (error.message !== code || !classified.message)
  ) {
    message = sanitizeReason(error.message, 512) || classified.message;
  } else {
    message = classified.message || 'The workflow request did not complete.';
  }
  const mergedDetails = {
    ...(classified.details || {}),
    ...(coreRejection?.coreOperation ? { coreOperation: coreRejection.coreOperation } : {}),
    ...(coreRejection?.coreCode ? { coreCode: coreRejection.coreCode } : {}),
  };
  return reply({
    ok: false,
    error: {
      code,
      category: direct && coreRejection?.coreCode === 'invalid_request'
        ? 'invalid_input'
        : (direct && coreRejection?.coreCode === 'busy' ? 'recoverable_state' : classified.category),
      retryable: direct && coreRejection?.coreCode === 'busy' || classified.retryable,
      message,
      ...(classified.recovery ? { recovery: classified.recovery } : {}),
      ...(Object.keys(mergedDetails).length > 0 ? { details: mergedDetails } : {}),
      ...(host || {}),
    },
  }, true);
}

const FID_PATTERN = '^[a-f0-9]{16}$';
const projectIdField = { type: 'string', pattern: '^project-[a-z0-9][a-z0-9-]{0,59}$' };
const SHORT_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$';
const WORKFLOW_IDEM_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,95}$';

const START_REFINEMENT_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['projectId', 'objective'],
  properties: {
    projectId: projectIdField,
    baseArtifactId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    objective: { type: 'string', minLength: 1, maxLength: 4096 },
    workerTask: { type: 'string', minLength: 1, maxLength: 65536 },
    type: { type: 'string', enum: ['replace', 'bypass', 'consolidate', 'rebuild'] },
    idempotencyKey: { type: 'string', pattern: WORKFLOW_IDEM_PATTERN },
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const SUBMIT_REFINEMENT_REVIEW_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['branchId', 'taskId', 'candidateRootFactIds'],
  properties: {
    projectId: projectIdField,
    branchId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    taskId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    candidateRootFactIds: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string', pattern: FID_PATTERN } },
    concludingFactId: { type: 'string', pattern: FID_PATTERN },
    replacementMap: {
      type: 'array',
      maxItems: 128,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['oldFactId', 'newFactId'],
        properties: {
          oldFactId: { type: 'string', pattern: FID_PATTERN },
          newFactId: { type: 'string', pattern: FID_PATTERN },
          relation: { type: 'string', enum: ['exact', 'stronger', 'contextual', 'incompatible'] },
          newAssumptions: { type: 'array', maxItems: 32, items: { type: 'string', minLength: 1, maxLength: 1024 } },
          assumptionsConfirmed: { type: 'boolean' },
          downstreamRebuiltFactIds: { type: 'array', maxItems: 64, items: { type: 'string', pattern: FID_PATTERN } },
          note: { type: 'string', maxLength: 2048 },
        },
      },
    },
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const CREATE_PAPER_FROM_ARTIFACT_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['projectId'],
  properties: {
    projectId: projectIdField,
    artifactId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    title: { type: 'string', minLength: 1, maxLength: 256 },
    brief: { type: 'string', maxLength: 32768 },
    autoDraft: { type: 'boolean' },
    idempotencyKey: { type: 'string', pattern: WORKFLOW_IDEM_PATTERN },
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const FORK_PROJECT_FROM_PROOF_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['sourceProjectId', 'mode'],
  properties: {
    sourceProjectId: projectIdField,
    mode: { type: 'string', enum: ['supersede_goal', 'derive_new_goal'] },
    sourceArtifactId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    sourceBranchId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    seedRootFactIds: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string', pattern: FID_PATTERN } },
    title: { type: 'string', minLength: 1, maxLength: 160 },
    newProblem: { type: 'string', minLength: 1, maxLength: 16384 },
    confirmSupersede: { type: 'boolean' },
    startGoal: { type: 'boolean' },
    idempotencyKey: { type: 'string', pattern: WORKFLOW_IDEM_PATTERN },
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const FORK_PROJECT_FROM_PROOF_STRICT_SCHEMA = strictifyJsonSchema(FORK_PROJECT_FROM_PROOF_RAW_SCHEMA);

const artifactActions = {
  list: actionFields(['projectId'], ['detail', 'cursor']),
  get: actionFields(['projectId', 'artifactId'], ['detail', 'cursor']),
  extract: actionFields(['projectId', 'rootFactIds', 'artifactKind'],
    ['detail', 'targetStatement', 'title', 'concludingFactId', 'artifactFamilyId', 'setCanonical']),
  restore: actionFields(['projectId', 'artifactId', 'confirm'], ['detail', 'target']),
};
const MANAGE_PROOF_ARTIFACT_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'projectId'],
  properties: {
    action: { type: 'string', enum: Object.keys(artifactActions) },
    projectId: projectIdField,
    artifactId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    rootFactIds: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string', pattern: FID_PATTERN } },
    artifactKind: { type: 'string', enum: ['independent_result', 'goal_proof'] },
    targetStatement: { type: 'string', minLength: 1, maxLength: MAX_TARGET_STATEMENT_BYTES },
    title: { type: 'string', minLength: 1, maxLength: 160 },
    concludingFactId: { type: 'string', pattern: FID_PATTERN },
    artifactFamilyId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    setCanonical: { type: 'boolean' },
    target: { type: 'string', enum: ['canonical', 'family'] },
    confirm: { type: 'boolean' },
    cursor: readCursorSchema,
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const MANAGE_PROOF_ARTIFACT_STRICT_SCHEMA = strictifyJsonSchema(MANAGE_PROOF_ARTIFACT_RAW_SCHEMA);

const DECIDE_REFINEMENT_REVIEW_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['projectId', 'taskId', 'decision'],
  properties: {
    projectId: projectIdField,
    taskId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    decision: { type: 'string', enum: ['merge_promote', 'save_alternative', 'continue', 'pause', 'abandon'] },
    reviewId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    reviewDigest: { type: 'string', pattern: '^[a-f0-9]{64}$' },
    promoteCanonical: { type: 'boolean' },
    confirm: { type: 'boolean' },
    reason: { type: 'string', minLength: 1, maxLength: 2048 },
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const DECIDE_REFINEMENT_REVIEW_STRICT_SCHEMA = strictifyJsonSchema(DECIDE_REFINEMENT_REVIEW_RAW_SCHEMA);

async function resolveBranchId(projects, projectId, branchId, ctx) {
  if (BRANCH_ID_RE.test(branchId)) return branchId;
  const { branches } = await projects.refinement({ action: 'branch_list', projectId }, ctx);
  return resolveShortId(branchId, branches.map(b => b.branchId), { entityType: 'branch' }).id;
}

async function resolveTaskId(projects, projectId, taskId, ctx, branchId) {
  if (TASK_ID_RE.test(taskId)) return taskId;
  const { tasks } = await projects.refinement({ action: 'task_list', projectId, ...(branchId && { branchId }) }, ctx);
  return resolveShortId(taskId, tasks.map(t => t.taskId), { entityType: 'task' }).id;
}

function assertNoSpoofKeys(input) {
  if (!isPlainObject(input)) return;
  for (const key of Object.keys(input)) {
    check(!SPOOF_KEYS.has(key), 'WORKFLOW_INVALID_INPUT', `Forbidden identity/authority parameter "${key}"`);
  }
}

const fits = result => Buffer.byteLength(JSON.stringify(result)) <= MODEL_TOOL_TEXT_BYTES;

function writeReceipt(name, result, detail) {
  const payload = summarizeWorkflowResult(name, result, detail);
  if (detail !== 'full' || fits(payload)) return payload;
  const receipt = summarizeWorkflowResult(name, result);
  const { projectId, taskId, paperId, artifactId } = receipt;
  const nextRead = taskId ? { action: 'task_get', projectId, taskId }
    : paperId ? { action: 'status', paperId }
    : artifactId ? { action: 'get', projectId, artifactId, detail: 'full' }
    : { action: 'status', projectId };
  return { ...receipt, complete: false, nextRead };
}

function proofReply(raw, input, ctx) {
  const result = publicProofResult(raw);
  if (input.action === 'extract' || input.action === 'restore') {
    return writeReceipt('manage_proof_artifact', result, input.detail);
  }
  const payload = summarizeWorkflowResult('manage_proof_artifact', result, input.detail);
  if (!input.cursor && fits(payload)) return payload;
  // Re-evaluate validity on each read. Only the time of that check varies independently of the evidence.
  function entry(record) {
    if (!record.currentValidity) return record;
    const { checkedAt, ...currentValidity } = record.currentValidity;
    return { ...record, currentValidity };
  }
  let page = payload;
  if (payload.artifact) {
    const { facts, ...artifact } = entry(payload.artifact);
    page = { ...payload, artifactId: artifact.artifactId, artifact, facts };
  } else if (payload.artifacts) {
    page = { ...payload, artifacts: payload.artifacts.map(entry) };
  }
  return readPages(['manage_proof_artifact', ctx.sessionPath], input, () => page);
}

export function buildWorkflowToolDefinitions({ projects, proofArtifacts = projects?.proofArtifacts, papers } = {}) {
  async function resolveArtifactId(ctx, projectId, rawArtifactId, { allowAutoBaseline, readArtifact } = {}) {
    const exact = ARTIFACT_ID_RE.test(rawArtifactId);
    if (!exact || readArtifact) await projects.authorizeProofSource(projectId, ctx);
    if (exact) return rawArtifactId;
    if (!rawArtifactId) {
      const canonical = await proofArtifacts.canonicalSummary(projectId);
      if (canonical) return canonical.artifactId;
    }
    // A short ID only needs the index. A missing baseline needs valid alternatives.
    const listed = await proofArtifacts.list({ projectId, refreshValidity: !rawArtifactId });
    const { artifacts, permissions } = listed;
    if (rawArtifactId) return resolveShortId(rawArtifactId, artifacts.map(a => a.artifactId), { entityType: 'artifact' }).id;
    if (allowAutoBaseline && permissions.isCompleted && permissions.completionFactIds?.length === 1
      && (listed.total === 0 || (listed.total === 1 && artifacts[0]?.createdBy === 'refinement-auto'))) return null;
    throw fail(
      'REFINEMENT_NO_CANONICAL_ARTIFACT',
      'Project has no Canonical Proof Artifact yet. Extract a Proof Artifact or specify baseArtifactId/artifactId explicitly.',
      { candidates: artifacts.filter(a => a.currentValidity?.status === 'valid').map(a => a.artifactId), reason: 'canonical_artifact_missing' },
    );
  }

  const defs = [
    {
      name: 'start_refinement',
      rawSchema: START_REFINEMENT_RAW_SCHEMA,
      parameters: strictifyJsonSchema(START_REFINEMENT_RAW_SCHEMA),
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let cleaned = null;
        let resolvedArgs = null;
        try {
          assertNoSpoofKeys(input);
          cleaned = validateAgainstRawSchema(input, START_REFINEMENT_RAW_SCHEMA, {
            fieldPath: 'start_refinement',
            errorCode: 'WORKFLOW_INVALID_INPUT',
          });
          resolvedArgs = { ...cleaned };
          check(projects && typeof projects.startRefinement === 'function', 'WORKFLOW_UNAVAILABLE', 'Project refinement service unavailable');

          const { projectId } = cleaned;
          resolvedArgs.baseArtifactId = await resolveArtifactId(ctx, projectId, cleaned.baseArtifactId,
            { allowAutoBaseline: input.baseArtifactId === null });

          const idemBase = cleaned.idempotencyKey ?? null;
          const branchName = `Refinement: ${cleaned.objective.slice(0, 72)}`;
          const taskType = cleaned.type || 'bypass';
          const workerTask = cleaned.workerTask || cleaned.objective;

          const started = await projects.startRefinement({
            projectId,
            baseArtifactId: resolvedArgs.baseArtifactId,
            branchName,
            objective: cleaned.objective,
            taskType,
            workerTask,
            ...(idemBase ? { idempotencyKey: idemBase } : {}),
          }, ctx);
          resolvedArgs.baseArtifactId = started.baseArtifactId;
          resolvedArgs.branchId = started.branchId;
          resolvedArgs.taskId = started.taskId;

          const fullResult = {
            ok: true,
            projectId,
            baseArtifactId: started.baseArtifactId,
            branchId: started.branchId,
            taskId: started.taskId,
            orchestratorRole: started.orchestratorRole || 'refiner',
            ...(started.refinerSessionId && { refinerSessionId: started.refinerSessionId,
              refinerSessionPath: started.refinerSessionPath ?? null }),
            refinerTitle: started.refinerTitle ?? null,
            status: started.status || 'started',
            idempotentReplay: Boolean(started.idempotentReplay),
            recoveredFromCrash: Boolean(started.recoveredFromCrash),
            branch: started.branch,
            task: started.task,
          };
          return reply(writeReceipt('start_refinement', fullResult, cleaned.detail));
        } catch (err) {
          if (err?.code === 'PROOF_ARTIFACT_NOT_FOUND') err = fail('ID_NOT_FOUND', 'The selected baseline was not found.');
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'submit_refinement_review',
      rawSchema: SUBMIT_REFINEMENT_REVIEW_RAW_SCHEMA,
      parameters: strictifyJsonSchema(SUBMIT_REFINEMENT_REVIEW_RAW_SCHEMA),
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let cleaned = null;
        let resolvedArgs = null;
        try {
          assertNoSpoofKeys(input);
          cleaned = validateAgainstRawSchema(input, SUBMIT_REFINEMENT_REVIEW_RAW_SCHEMA, {
            fieldPath: 'submit_refinement_review',
            errorCode: 'WORKFLOW_INVALID_INPUT',
          });
          resolvedArgs = { ...cleaned };
          check(projects && typeof projects.refinement === 'function', 'WORKFLOW_UNAVAILABLE', 'Project refinement service unavailable');

          const { projectId } = cleaned;
          const branchId = await resolveBranchId(projects, projectId, cleaned.branchId, ctx);
          resolvedArgs.branchId = branchId;
          const taskId = await resolveTaskId(projects, projectId, cleaned.taskId, ctx, branchId);
          resolvedArgs.taskId = taskId;

          const prep = await projects.refinement({
            action: 'prepare_review',
            projectId,
            branchId,
            taskId,
            factIds: cleaned.candidateRootFactIds,
            ...(cleaned.concludingFactId ? { concludingFactId: cleaned.concludingFactId } : {}),
            ...(cleaned.replacementMap ? { replacementMap: cleaned.replacementMap } : {}),
          }, ctx);

          if (prep.pending) return reply(prep);
          const fullResult = {
            ok: true,
            projectId: prep.task.projectId,
            branchId,
            taskId,
            status: prep.task.status || 'review_ready',
            reviewId: prep.reviewId,
            reviewDigest: prep.reviewDigest,
            concludingFactId: prep.candidateReview?.concludingFactId ?? null,
            metrics: prep.diff?.metrics ?? null,
            prunedCount: prep.diff?.prunePreview?.prunedFactIds?.length ?? 0,
            ...REFINEMENT_REVIEW_DELIVERY,
            diff: prep.diff,
            candidateReview: prep.candidateReview,
          };
          return reply(writeReceipt('submit_refinement_review', fullResult, cleaned.detail));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input, 'submit_refinement_review');
        }
      },
    },
    {
      name: 'create_paper_from_artifact',
      rawSchema: CREATE_PAPER_FROM_ARTIFACT_RAW_SCHEMA,
      parameters: strictifyJsonSchema(CREATE_PAPER_FROM_ARTIFACT_RAW_SCHEMA),
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let cleaned = null;
        let resolvedArgs = null;
        try {
          assertNoSpoofKeys(input);
          cleaned = validateAgainstRawSchema(input, CREATE_PAPER_FROM_ARTIFACT_RAW_SCHEMA, {
            fieldPath: 'create_paper_from_artifact',
            errorCode: 'WORKFLOW_INVALID_INPUT',
          });
          resolvedArgs = { ...cleaned };
          check(papers && typeof papers.create === 'function', 'WORKFLOW_UNAVAILABLE', 'Paper Studio service unavailable');

          const { projectId } = cleaned;
          const artifactId = await resolveArtifactId(ctx, projectId, cleaned.artifactId, { readArtifact: true });
          resolvedArgs.artifactId = artifactId;
          const { artifact } = await proofArtifacts.get({ projectId, artifactId, refreshValidity: true });
          check(artifact?.currentValidity?.status === 'valid',
            'PAPER_ARTIFACT_INVALID',
            `Pinned Proof Artifact ${artifact?.artifactId || ''} is not currently valid (${artifact?.currentValidity?.status || 'unknown'}).`);

          const autoDraft = cleaned.autoDraft !== false;
          if (autoDraft && typeof papers.roleStatus === 'function') {
            const roles = await papers.roleStatus();
            if (roles && roles.ready === false) {
              throw fail(
                'PAPER_ROLES_NOT_READY',
                `Cannot auto-start Paper Studio drafting; missing configured roles: ${(roles.missingRoles || []).join(', ')}.`,
                { missingRoles: roles.missingRoles || [] },
              );
            }
          }

          const created = await papers.create({
            sources: [{
              projectId,
              artifactId: artifact.artifactId,
              artifactContentHash: artifact.contentHash,
              headlineFactIds: [...(artifact.rootFactIds || [])],
              ...(artifact.title ? { label: artifact.title.slice(0, 48) } : {}),
            }],
            ...(cleaned.title ? { title: cleaned.title } : (artifact.title ? { title: artifact.title } : {})),
            ...(cleaned.brief !== undefined ? { brief: cleaned.brief } : {}),
            autoDraft,
            ...(cleaned.idempotencyKey ? { idempotencyKey: cleaned.idempotencyKey } : {}),
          }, ctx);

          const fullResult = {
            ...created,
            projectId,
            artifactId: artifact.artifactId,
            artifactDisplayVersion: artifact.displayVersion ?? null,
          };
          return reply(writeReceipt('create_paper_from_artifact', fullResult, cleaned.detail));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'fork_project_from_proof',
      rawSchema: FORK_PROJECT_FROM_PROOF_RAW_SCHEMA,
      parameters: FORK_PROJECT_FROM_PROOF_STRICT_SCHEMA,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let cleaned = null;
        let resolvedArgs = null;
        try {
          assertNoSpoofKeys(input);
          const strictRes = validateStrictJsonSchemaValue(input, FORK_PROJECT_FROM_PROOF_STRICT_SCHEMA, 'fork_project_from_proof');
          check(strictRes.ok, 'WORKFLOW_INVALID_INPUT', strictRes.error || 'Arguments failed strict schema validation.');
          cleaned = validateAgainstRawSchema(input, FORK_PROJECT_FROM_PROOF_RAW_SCHEMA, {
            fieldPath: 'fork_project_from_proof',
            errorCode: 'WORKFLOW_INVALID_INPUT',
          });
          resolvedArgs = { ...cleaned };
          check(projects && typeof projects.forkFromProof === 'function',
            'WORKFLOW_UNAVAILABLE', 'Project succession service unavailable');

          const hasArtifact = typeof cleaned.sourceArtifactId === 'string' && cleaned.sourceArtifactId.length > 0;
          const hasBranch = typeof cleaned.sourceBranchId === 'string' && cleaned.sourceBranchId.length > 0;
          const hasSeedRoots = Array.isArray(cleaned.seedRootFactIds) && cleaned.seedRootFactIds.length > 0;
          check(!(hasArtifact && hasBranch), 'WORKFLOW_INVALID_INPUT',
            'Provide either sourceArtifactId or sourceBranchId (+ seedRootFactIds), not both.');
          check(!hasBranch || hasSeedRoots, 'WORKFLOW_INVALID_INPUT',
            'sourceBranchId requires explicit seedRootFactIds to materialize an immutable snapshot Proof Artifact.');
          check(!hasSeedRoots || hasBranch, 'WORKFLOW_INVALID_INPUT',
            'seedRootFactIds may only be supplied together with sourceBranchId.');
          if (hasSeedRoots) {
            check(new Set(cleaned.seedRootFactIds).size === cleaned.seedRootFactIds.length, 'WORKFLOW_INVALID_INPUT',
              'seedRootFactIds must not contain duplicate Fact IDs.');
          }
          if (cleaned.mode === 'derive_new_goal') {
            check(typeof cleaned.newProblem === 'string' && cleaned.newProblem.trim().length > 0,
              'WORKFLOW_INVALID_INPUT', 'newProblem is required when mode is "derive_new_goal".');
          } else check(!cleaned.newProblem, 'WORKFLOW_INVALID_INPUT', 'Leave newProblem null to continue the original question.');

          const { sourceProjectId } = cleaned;
          resolvedArgs.projectId = sourceProjectId;

          let resolvedArtifactId = null;
          let resolvedBranchId = null;
          if (hasBranch) {
            check(typeof projects.refinement === 'function', 'WORKFLOW_UNAVAILABLE', 'Project refinement service unavailable');
            resolvedBranchId = await resolveBranchId(projects, sourceProjectId, cleaned.sourceBranchId, ctx);
            resolvedArgs.sourceBranchId = resolvedBranchId;
          } else if (hasArtifact) {
            resolvedArtifactId = await resolveArtifactId(ctx, sourceProjectId, cleaned.sourceArtifactId);
            resolvedArgs.sourceArtifactId = resolvedArtifactId;
          }

          if (cleaned.mode === 'supersede_goal') {
            check(cleaned.confirmSupersede === true, 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED',
              'mode="supersede_goal" freezes the source project as read-only superseded; confirm explicitly with confirmSupersede: true.');
          }

          const forked = await projects.forkFromProof({
            sourceProjectId,
            mode: cleaned.mode,
            ...(resolvedArtifactId ? { sourceArtifactId: resolvedArtifactId } : {}),
            ...(resolvedBranchId ? { sourceBranchId: resolvedBranchId, seedRootFactIds: cleaned.seedRootFactIds } : {}),
            ...(cleaned.title ? { title: cleaned.title } : {}),
            ...(cleaned.newProblem ? { newProblem: cleaned.newProblem } : {}),
            ...(cleaned.confirmSupersede !== undefined ? { confirmSupersede: cleaned.confirmSupersede } : {}),
            ...(cleaned.startGoal !== undefined ? { startGoal: cleaned.startGoal } : {}),
            ...(cleaned.idempotencyKey ? { idempotencyKey: cleaned.idempotencyKey } : {}),
          }, ctx);

          const fullResult = {
            ok: true,
            ...forked,
          };
          const result = writeReceipt('fork_project_from_proof', fullResult, cleaned.detail);
          if (forked.generationStatus) {
            result.generationStatus = forked.generationStatus;
            delete result.nextStep;
          }
          return reply(result);
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'manage_proof_artifact',
      actions: artifactActions,
      rawSchema: MANAGE_PROOF_ARTIFACT_RAW_SCHEMA,
      parameters: MANAGE_PROOF_ARTIFACT_STRICT_SCHEMA,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let cleaned = null;
        let resolvedArgs = null;
        try {
          assertNoSpoofKeys(input);
          const strictRes = validateStrictJsonSchemaValue(input, MANAGE_PROOF_ARTIFACT_STRICT_SCHEMA, 'manage_proof_artifact');
          check(strictRes.ok, 'WORKFLOW_INVALID_INPUT', strictRes.error || 'Arguments failed strict schema validation.');
          cleaned = validateAgainstRawSchema(input, MANAGE_PROOF_ARTIFACT_RAW_SCHEMA, {
            fieldPath: 'manage_proof_artifact',
            errorCode: 'WORKFLOW_INVALID_INPUT',
          });
          resolvedArgs = { ...cleaned };
          check(projects && typeof projects.manageProofArtifact === 'function',
            'WORKFLOW_UNAVAILABLE', 'Proof Artifact management service unavailable');

          const { projectId, action, detail = 'summary', cursor, ...options } = cleaned;
          const { fields } = artifactActions[action];
          for (const key of Object.keys(cleaned)) {
            check(key === 'action' || fields.includes(key),
              'WORKFLOW_INVALID_INPUT', `Leave ${key} null for ${action}.`);
          }
          if (cleaned.action === 'get' || cleaned.action === 'restore') {
            check(cleaned.artifactId, 'WORKFLOW_INVALID_INPUT', `artifactId is required for action "${cleaned.action}".`);
          }
          if (cleaned.action === 'extract') {
            check(Array.isArray(cleaned.rootFactIds) && cleaned.rootFactIds.length > 0,
              'WORKFLOW_INVALID_INPUT', 'rootFactIds is required for action "extract".');
            check(typeof cleaned.artifactKind === 'string' && cleaned.artifactKind.length > 0,
              'WORKFLOW_INVALID_INPUT', 'artifactKind is required for action "extract".');
            const deriveTarget = input.targetStatement === null && cleaned.artifactKind === 'goal_proof' && cleaned.rootFactIds.length === 1;
            check(deriveTarget || cleaned.targetStatement?.trim(),
              'WORKFLOW_INVALID_INPUT', 'targetStatement is required except for single-root goal_proof extraction.');
          }

          if (action === 'extract') options.targetStatement ??= null;
          const res = await projects.manageProofArtifact({ action, projectId, ...options }, ctx);
          const query = { action, projectId, ...options, cursor, detail };
          return reply(await proofReply({ ok: true, action, projectId, ...res }, query, ctx));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'decide_refinement_review',
      rawSchema: DECIDE_REFINEMENT_REVIEW_RAW_SCHEMA,
      parameters: DECIDE_REFINEMENT_REVIEW_STRICT_SCHEMA,
      execute: async (rawArgs, explicitCtx) => {
        const { input, ctx } = unpackInvocation(rawArgs, explicitCtx);
        let cleaned = null;
        let resolvedArgs = null;
        try {
          assertNoSpoofKeys(input);
          const strictRes = validateStrictJsonSchemaValue(input, DECIDE_REFINEMENT_REVIEW_STRICT_SCHEMA, 'decide_refinement_review');
          check(strictRes.ok, 'WORKFLOW_INVALID_INPUT', strictRes.error || 'Arguments failed strict schema validation.');
          cleaned = validateAgainstRawSchema(input, DECIDE_REFINEMENT_REVIEW_RAW_SCHEMA, {
            fieldPath: 'decide_refinement_review',
            errorCode: 'WORKFLOW_INVALID_INPUT',
          });
          resolvedArgs = { ...cleaned };
          check(projects && typeof projects.decideRefinementReview === 'function',
            'WORKFLOW_UNAVAILABLE', 'Refinement review decision service unavailable');

          const { projectId } = cleaned;

          const resolvedTaskId = await resolveTaskId(projects, projectId, cleaned.taskId, ctx);
          resolvedArgs.taskId = resolvedTaskId;

          const res = await projects.decideRefinementReview({
            projectId,
            taskId: resolvedTaskId,
            decision: cleaned.decision,
            ...(cleaned.reviewId ? { reviewId: cleaned.reviewId } : {}),
            ...(cleaned.reviewDigest ? { reviewDigest: cleaned.reviewDigest } : {}),
            ...(cleaned.promoteCanonical !== undefined ? { promoteCanonical: cleaned.promoteCanonical } : {}),
            ...(cleaned.confirm !== undefined ? { confirm: cleaned.confirm } : {}),
            ...(cleaned.reason ? { reason: cleaned.reason } : {}),
          }, ctx);

          const fullResult = {
            ok: true,
            projectId,
            taskId: resolvedTaskId,
            decision: cleaned.decision,
            ...res,
          };
          const result = writeReceipt('decide_refinement_review', fullResult, cleaned.detail);
          return reply(result, result.ok === false);
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
  ];
  return defs.map(({ rawSchema: _raw, actions, ...pub }) => ({ ...pub, ...toolDeclaration(pub.name, pub.parameters, actions) }));
}

/** Register the 6 narrow workflow tools on sdk.tools, returning an async disposer. */
export async function registerWorkflowTools(sdk, { projects, proofArtifacts = projects?.proofArtifacts, papers } = {}) {
  const defs = buildWorkflowToolDefinitions({ projects, proofArtifacts, papers });
  const receipts = [];
  try {
    for (const def of defs) {
      receipts.push(await sdk.tools.register(def));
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
