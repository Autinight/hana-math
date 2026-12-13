// Narrow-Parameter High-Level Business Workflow Tools (Wave 2A — v1.1 P1).
// Sits cleanly atop existing ProjectService, ProofArtifactService, ProofRefinementService,
// and PaperService WITHOUT altering or breaking legacy low-level tools or historical Main sessions.
//
// Each tool exposes only 7 focused parameters and is natively recursive OpenAI Strict Schema
// compliant (zero 25-null mega-tool bloat). All writes resolve short IDs -> canonical full IDs
// before persisting, reuse Wave 1 crash-safe idempotency, and obey Wave 1 R4 error redaction.

import { strictifyJsonSchema, validateAgainstRawSchema, validateStrictJsonSchemaValue } from './action-registry.mjs';
import { classifyToolError } from './error-catalog.mjs';
import { resolveShortId, summarizeWorkflowResult } from './id-resolver.mjs';

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
  && [Object.prototype, null].includes(Object.getPrototypeOf(v));

const SPOOF_KEYS = new Set([
  'sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId',
  'scope', 'role', 'cwd', 'readOnly', 'budget',
]);

const WORKFLOW_HOST_ERROR_KINDS = new Set(['permission', 'context', 'unavailable', 'unsupported', 'timeout', 'aborted', 'invalid', 'conflict', 'host']);
const WORKFLOW_HOST_OP_RE = /^(?:session|sessions|agent|agents|role|roles|model|models|tool|tools|task|tasks|bus|runtime|resources|storage|documents)[:.][A-Za-z][A-Za-z0-9_.-]{0,48}$/;
const ABSOLUTE_PATH_RE = /(?:(?:\/[A-Za-z0-9._-]+){2,}|[A-Za-z]:\\[^\s"'`<>]+)/g;

const SAFE_WORKFLOW_EXACT_CODES = new Set([
  'WORKFLOW_INVALID_INPUT',
  'WORKFLOW_USER_DECISION_REQUIRED',
  'REFINEMENT_NO_CANONICAL_ARTIFACT',
  'PAPER_ROLES_NOT_READY',
  'PAPER_ARTIFACT_INVALID',
  'PAPER_ARTIFACT_HASH_MISMATCH',
  'PAPER_ARTIFACT_HEADLINE_OUT_OF_CLOSURE',
  'PAPER_INVALID_INPUT',
  'ID_AMBIGUOUS',
  'ID_NOT_FOUND',
  'ID_INVALID_FORMAT',
  'IDEMPOTENCY_KEY_CONFLICT',
  'IDEMPOTENCY_INVALID_KEY',
  'IDEMPOTENCY_IN_PROGRESS',
  'PROJECT_OWNER_DENIED',
  'PROJECT_MAIN_DENIED',
  'PROJECT_HISTORY_UNCONFIRMED',
  'PROJECT_WORKER_UNSETTLED',
  'PROJECT_ALREADY_SUPERSEDED',
  'PROJECT_SUPERSEDED_READONLY',
  'PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED',
]);
const SAFE_WORKFLOW_PREFIXES = ['PROOF_', 'REFINEMENT_', 'PROJECT_SUCCESSION_', 'PROJECT_LINEAGE_', 'PROJECT_ROLLBACK_', 'FORK_', 'SEED_'];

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

function workflowErrorReply(error, rawArgs = null) {
  const code = typeof error?.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(error.code)
    ? error.code
    : 'WORKFLOW_FAILED';
  const classified = classifyToolError(code, { cause: error, args: rawArgs });
  const host = extractSafeHostDiagnostics(error);
  const isHostOrFsError = Boolean(host)
    || code === 'APP_HOST_ERROR'
    || code.startsWith('HOST_')
    || Boolean(error && typeof error === 'object' && (Object.hasOwn(error, 'syscall') || Object.hasOwn(error, 'path') || Object.hasOwn(error, 'operation')));
  let message;
  if (isHostOrFsError) {
    message = host?.hostOperation
      ? `The workflow request failed during Host operation ${host.hostOperation}; no raw Host error details were forwarded.`
      : (classified.message || 'The workflow request failed due to a Host or storage error.');
  } else if (
    (SAFE_WORKFLOW_EXACT_CODES.has(code) || SAFE_WORKFLOW_PREFIXES.some((p) => code.startsWith(p)))
    && typeof error?.message === 'string' && error.message.trim()
  ) {
    message = error.message.replace(ABSOLUTE_PATH_RE, '<redacted-path>').replace(/[\r\n]+/g, ' ').trim().slice(0, 512);
  } else {
    message = classified.message || 'The workflow request did not complete.';
  }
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

const FID_PATTERN = '^[a-f0-9]{16}$';
const SHORT_ID_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$';
const WORKFLOW_IDEM_PATTERN = '^[A-Za-z0-9][A-Za-z0-9._:@/-]{0,95}$';

const START_REFINEMENT_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['projectId', 'objective'],
  properties: {
    projectId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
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
  required: ['projectId', 'branchId', 'taskId', 'candidateRootFactIds'],
  properties: {
    projectId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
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
    projectId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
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
    sourceProjectId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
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

const MANAGE_PROOF_ARTIFACT_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['action', 'projectId'],
  properties: {
    action: { type: 'string', enum: ['list', 'get', 'extract', 'restore'] },
    projectId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    artifactId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    rootFactIds: { type: 'array', minItems: 1, maxItems: 64, items: { type: 'string', pattern: FID_PATTERN } },
    artifactKind: { type: 'string', enum: ['independent_result', 'goal_proof'] },
    targetStatement: { type: 'string', minLength: 1, maxLength: 16384 },
    title: { type: 'string', minLength: 1, maxLength: 160 },
    concludingFactId: { type: 'string', pattern: FID_PATTERN },
    artifactFamilyId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
    setCanonical: { type: 'boolean' },
    target: { type: 'string', enum: ['canonical', 'family'] },
    confirm: { type: 'boolean' },
    detail: { type: 'string', enum: ['summary', 'full'] },
  },
};

const MANAGE_PROOF_ARTIFACT_STRICT_SCHEMA = strictifyJsonSchema(MANAGE_PROOF_ARTIFACT_RAW_SCHEMA);

const DECIDE_REFINEMENT_REVIEW_RAW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['projectId', 'taskId', 'decision'],
  properties: {
    projectId: { type: 'string', minLength: 1, maxLength: 96, pattern: SHORT_ID_PATTERN },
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

async function resolveProjectIdFromService(projects, rawProjectId, ctx) {
  let listed = null;
  if (typeof projects?.list === 'function') {
    try {
      listed = await projects.list(ctx);
    } catch {
      listed = null;
    }
  }
  if (/^project-[a-z0-9][a-z0-9-]{0,59}$/.test(rawProjectId)) {
    if (listed) {
      const ids = (listed?.projects || []).map((p) => p?.projectId).filter(Boolean);
      if (ids.includes(rawProjectId)) return rawProjectId;
      if (ids.length > 0) {
        return resolveShortId(rawProjectId, ids, { entityType: 'project' }).id;
      }
    }
    return rawProjectId;
  }
  check(listed !== null, 'WORKFLOW_INVALID_INPUT', 'Cannot resolve short projectId without project listing');
  const ids = (listed?.projects || []).map((p) => p?.projectId).filter(Boolean);
  return resolveShortId(rawProjectId, ids, { entityType: 'project' }).id;
}

async function resolveArtifactFromProject(proofArtifacts, projectId, rawArtifactId) {
  check(proofArtifacts && typeof proofArtifacts.list === 'function',
    'PROOF_ARTIFACT_UNAVAILABLE', 'ProofArtifactService is not available');
  const listed = await proofArtifacts.list({ projectId, refreshValidity: true });
  const artifacts = Array.isArray(listed?.artifacts) ? listed.artifacts : [];
  if (rawArtifactId) {
    const resolvedId = resolveShortId(rawArtifactId, artifacts.map((a) => a.artifactId), { entityType: 'artifact' }).id;
    const full = await proofArtifacts.get({ projectId, artifactId: resolvedId, refreshValidity: true });
    return full.artifact;
  }
  if (!listed?.canonicalArtifactId) {
    const validIds = artifacts
      .filter((a) => a.currentValidity?.status === 'valid')
      .map((a) => a.artifactId);
    throw fail(
      'REFINEMENT_NO_CANONICAL_ARTIFACT',
      'Project has no Canonical Proof Artifact yet. Extract a Proof Artifact or specify baseArtifactId/artifactId explicitly.',
      { candidates: validIds, reason: 'canonical_artifact_missing' },
    );
  }
  const full = await proofArtifacts.get({ projectId, artifactId: listed.canonicalArtifactId, refreshValidity: true });
  return full.artifact;
}

/**
 * Safely settle purely terminal historical runs after an App restart on a non-active project.
 * Runs read-only `reconcile_runs(mode:"inspect")` FIRST and ONLY calls `apply` when inspect
 * confirms every historical run is already cleanly settled (zero active/ambiguous runs).
 */
async function trySafeHistoryReconcile(projects, projectId, ctx) {
  if (typeof projects?.reconcileRuns !== 'function') return false;
  const inspected = await projects.reconcileRuns({ projectId, mode: 'inspect' }, ctx);
  const runs = Array.isArray(inspected?.runs) ? inspected.runs : [];
  if (runs.length === 0) return false;
  const allSafeToApply = inspected?.allSettled === true
    && runs.every((r) => r?.settled === true);
  if (!allSafeToApply) {
    throw fail(
      'WORKFLOW_USER_DECISION_REQUIRED',
      'Project has active or unsettled historical runs that require explicit user inspection via math_project(reconcile_runs, mode:"inspect") before starting refinement.',
      { reason: 'unsettled_historical_runs' },
    );
  }
  await projects.reconcileRuns({ projectId, mode: 'apply' }, ctx);
  return true;
}

function assertNoSpoofKeys(input) {
  if (!isPlainObject(input)) return;
  for (const key of Object.keys(input)) {
    check(!SPOOF_KEYS.has(key), 'WORKFLOW_INVALID_INPUT', `Forbidden identity/authority parameter "${key}"`);
  }
}

/** Build the 4 narrow, recursive Strict Schema high-level workflow tool definitions. */
export function buildWorkflowToolDefinitions({ projects, proofArtifacts = projects?.proofArtifacts, papers } = {}) {
  const defs = [
    {
      name: 'start_refinement',
      description: 'Prepare project, create/reuse refinement branch+task, and start worker.',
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
          check(projects && typeof projects.refinement === 'function', 'WORKFLOW_UNAVAILABLE', 'Project refinement service unavailable');

          const projectId = await resolveProjectIdFromService(projects, cleaned.projectId, ctx);
          resolvedArgs.projectId = projectId;
          const baseArtifact = await resolveArtifactFromProject(proofArtifacts, projectId, cleaned.baseArtifactId ?? null);
          resolvedArgs.baseArtifactId = baseArtifact.artifactId;
          check(baseArtifact?.currentValidity?.status === 'valid',
            'REFINEMENT_BASELINE_INVALID',
            `Selected baseline artifact ${baseArtifact?.artifactId || ''} is not currently valid.`);

          const idemBase = cleaned.idempotencyKey ?? null;
          const branchName = `Refinement: ${cleaned.objective.slice(0, 72)}`;
          const taskType = cleaned.type || 'bypass';
          const workerTask = cleaned.workerTask || cleaned.objective;

          let reconciledHistory = false;
          const runStepWithSafeReconcile = async (fn) => {
            try {
              return await fn();
            } catch (err) {
              if ((err?.code === 'PROJECT_HISTORY_UNCONFIRMED' || err?.code === 'PROJECT_WORKER_UNSETTLED') && !reconciledHistory) {
                reconciledHistory = await trySafeHistoryReconcile(projects, projectId, ctx);
                if (reconciledHistory) return await fn();
              }
              throw err;
            }
          };

          const branchRes = await runStepWithSafeReconcile(() => projects.refinement({
            action: 'branch_create',
            projectId,
            baseArtifactId: baseArtifact.artifactId,
            name: branchName,
            objective: cleaned.objective,
            ...(idemBase ? { idempotencyKey: `${idemBase}:branch` } : {}),
          }, ctx));
          resolvedArgs.branchId = branchRes.branch.branchId;

          const taskRes = await runStepWithSafeReconcile(() => projects.refinement({
            action: 'task_create',
            projectId,
            branchId: branchRes.branch.branchId,
            type: taskType,
            objective: cleaned.objective,
            ...(idemBase ? { idempotencyKey: `${idemBase}:task` } : {}),
          }, ctx));
          resolvedArgs.taskId = taskRes.task.taskId;

          const workerRes = await runStepWithSafeReconcile(() => projects.refinement({
            action: 'run_worker',
            projectId,
            branchId: branchRes.branch.branchId,
            taskId: taskRes.task.taskId,
            workerTask,
            ...(idemBase ? { idempotencyKey: `${idemBase}:worker` } : {}),
          }, ctx));

          const fullResult = {
            ok: true,
            projectId,
            baseArtifactId: baseArtifact.artifactId,
            branchId: branchRes.branch.branchId,
            taskId: taskRes.task.taskId,
            workerId: workerRes.workerId,
            runId: workerRes.run?.runId ?? null,
            runState: workerRes.run?.state ?? null,
            reconciledHistory,
            idempotentReplay: Boolean(branchRes.idempotentReplay || taskRes.idempotentReplay || workerRes.idempotentReplay),
            recoveredFromCrash: Boolean(branchRes.recoveredFromCrash || taskRes.recoveredFromCrash || workerRes.recoveredFromCrash),
            branch: branchRes.branch,
            task: taskRes.task,
            run: workerRes.run,
          };
          return reply(summarizeWorkflowResult('start_refinement', fullResult, cleaned.detail || 'summary'));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'submit_refinement_review',
      description: 'Preflight candidate proof closure and prepare review for creator approval.',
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

          const projectId = await resolveProjectIdFromService(projects, cleaned.projectId, ctx);
          resolvedArgs.projectId = projectId;
          const branchesRes = await projects.refinement({ action: 'branch_list', projectId }, ctx);
          const branchId = resolveShortId(
            cleaned.branchId,
            (branchesRes?.branches || []).map((b) => b.branchId),
            { entityType: 'branch' },
          ).id;
          resolvedArgs.branchId = branchId;
          const tasksRes = await projects.refinement({ action: 'task_list', projectId, branchId }, ctx);
          const taskId = resolveShortId(
            cleaned.taskId,
            (tasksRes?.tasks || []).map((t) => t.taskId),
            { entityType: 'task' },
          ).id;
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

          const fullResult = {
            ok: true,
            projectId,
            branchId,
            taskId,
            status: prep.task?.status || 'review_ready',
            reviewId: prep.reviewId,
            reviewDigest: prep.reviewDigest,
            concludingFactId: prep.candidateReview?.concludingFactId ?? null,
            metrics: prep.diff?.metrics ?? null,
            prunedCount: prep.diff?.prunePreview?.prunedFactIds?.length ?? 0,
            requiresUserApproval: true,
            diff: prep.diff,
            candidateReview: prep.candidateReview,
          };
          return reply(summarizeWorkflowResult('submit_refinement_review', fullResult, cleaned.detail || 'summary'));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'create_paper_from_artifact',
      description: 'Verify pinned Proof Artifact and create Paper Studio workspace.',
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

          const projectId = await resolveProjectIdFromService(projects, cleaned.projectId, ctx);
          resolvedArgs.projectId = projectId;
          const artifact = await resolveArtifactFromProject(proofArtifacts, projectId, cleaned.artifactId ?? null);
          resolvedArgs.artifactId = artifact.artifactId;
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
          return reply(summarizeWorkflowResult('create_paper_from_artifact', fullResult, cleaned.detail || 'summary'));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'fork_project_from_proof',
      description: 'Fork a clean project from a verified Proof Artifact (supersede or derive).',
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
          if (cleaned.mode === 'derive_new_goal') {
            check(typeof cleaned.newProblem === 'string' && cleaned.newProblem.trim().length > 0,
              'WORKFLOW_INVALID_INPUT', 'newProblem is required when mode is "derive_new_goal".');
          }

          const sourceProjectId = await resolveProjectIdFromService(projects, cleaned.sourceProjectId, ctx);
          resolvedArgs.sourceProjectId = sourceProjectId;
          resolvedArgs.projectId = sourceProjectId;

          let resolvedArtifactId = null;
          let resolvedBranchId = null;
          if (hasBranch) {
            check(typeof projects.refinement === 'function', 'WORKFLOW_UNAVAILABLE', 'Project refinement service unavailable');
            const branchesRes = await projects.refinement({ action: 'branch_list', projectId: sourceProjectId }, ctx);
            resolvedBranchId = resolveShortId(
              cleaned.sourceBranchId,
              (branchesRes?.branches || []).map((b) => b.branchId),
              { entityType: 'branch' },
            ).id;
            resolvedArgs.sourceBranchId = resolvedBranchId;
          } else {
            const artifact = await resolveArtifactFromProject(proofArtifacts, sourceProjectId, hasArtifact ? cleaned.sourceArtifactId : null);
            resolvedArtifactId = artifact.artifactId;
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
          return reply(summarizeWorkflowResult('fork_project_from_proof', fullResult, cleaned.detail || 'summary'));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'manage_proof_artifact',
      description: 'List, get, extract, or switch Canonical/family Proof Artifacts.',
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

          const projectId = await resolveProjectIdFromService(projects, cleaned.projectId, ctx);
          resolvedArgs.projectId = projectId;

          let resolvedArtifactId = null;
          if (cleaned.action === 'get' || cleaned.action === 'restore') {
            check(typeof cleaned.artifactId === 'string' && cleaned.artifactId.length > 0,
              'WORKFLOW_INVALID_INPUT', `artifactId is required for action "${cleaned.action}".`);
            const listed = await projects.manageProofArtifact({ action: 'list', projectId }, ctx);
            resolvedArtifactId = resolveShortId(
              cleaned.artifactId,
              (listed?.artifacts || []).map((a) => a.artifactId),
              { entityType: 'artifact' },
            ).id;
            resolvedArgs.artifactId = resolvedArtifactId;
          }
          if (cleaned.action === 'extract') {
            check(Array.isArray(cleaned.rootFactIds) && cleaned.rootFactIds.length > 0,
              'WORKFLOW_INVALID_INPUT', 'rootFactIds is required for action "extract".');
            check(typeof cleaned.artifactKind === 'string' && cleaned.artifactKind.length > 0,
              'WORKFLOW_INVALID_INPUT', 'artifactKind is required for action "extract".');
            check(typeof cleaned.targetStatement === 'string' && cleaned.targetStatement.trim().length > 0,
              'WORKFLOW_INVALID_INPUT', 'targetStatement is required for action "extract".');
          }
          if (cleaned.action === 'restore') {
            check(cleaned.confirm === true, 'PROOF_RESTORE_CONFIRMATION_REQUIRED',
              'Switching Proof Artifact pointers requires explicit user confirmation (confirm: true).');
          }

          const res = await projects.manageProofArtifact({
            action: cleaned.action,
            projectId,
            ...(resolvedArtifactId ? { artifactId: resolvedArtifactId } : {}),
            ...(cleaned.rootFactIds ? { rootFactIds: cleaned.rootFactIds } : {}),
            ...(cleaned.artifactKind ? { artifactKind: cleaned.artifactKind } : {}),
            ...(cleaned.targetStatement ? { targetStatement: cleaned.targetStatement } : {}),
            ...(cleaned.title ? { title: cleaned.title } : {}),
            ...(cleaned.concludingFactId ? { concludingFactId: cleaned.concludingFactId } : {}),
            ...(cleaned.artifactFamilyId ? { artifactFamilyId: cleaned.artifactFamilyId } : {}),
            ...(cleaned.setCanonical !== undefined ? { setCanonical: cleaned.setCanonical } : {}),
            ...(cleaned.target ? { target: cleaned.target } : {}),
            ...(cleaned.confirm !== undefined ? { confirm: cleaned.confirm } : {}),
          }, ctx);

          const fullResult = {
            ok: true,
            action: cleaned.action,
            projectId,
            ...res,
          };
          return reply(summarizeWorkflowResult('manage_proof_artifact', fullResult, cleaned.detail || 'summary'));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
    {
      name: 'decide_refinement_review',
      description: 'Creator-only decision on a refinement review (merge_promote, save_alternative, continue, pause, abandon).',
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

          const projectId = await resolveProjectIdFromService(projects, cleaned.projectId, ctx);
          resolvedArgs.projectId = projectId;

          let resolvedTaskId = cleaned.taskId;
          if (typeof projects.refinement === 'function') {
            const tasksRes = await projects.refinement({ action: 'task_list', projectId }, ctx);
            resolvedTaskId = resolveShortId(
              cleaned.taskId,
              (tasksRes?.tasks || []).map((t) => t.taskId),
              { entityType: 'task' },
            ).id;
          }
          resolvedArgs.taskId = resolvedTaskId;

          if (['merge_promote', 'save_alternative', 'abandon'].includes(cleaned.decision)) {
            check(cleaned.confirm === true, 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED',
              `decision="${cleaned.decision}" requires explicit user confirmation (confirm: true).`);
          }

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
          return reply(summarizeWorkflowResult('decide_refinement_review', fullResult, cleaned.detail || 'summary'));
        } catch (err) {
          return workflowErrorReply(err, resolvedArgs || cleaned || input);
        }
      },
    },
  ];
  return defs.map(({ rawSchema: _raw, ...pub }) => pub);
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
