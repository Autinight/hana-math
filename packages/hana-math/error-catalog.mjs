// Five-category structured recoverable error catalog (Wave 1D — P0).
// Shared across research-tools.mjs and paper-tools.mjs.
//
// Security invariant:
// - NEVER forwards raw Error.message from unknown/Host exceptions, stack traces, local paths, or credentials.
// - Recovery arguments and diagnostic details are strictly allowlisted and regex-validated IDs/counts only.

import lines from './lines.generated.mjs';
import { isResearcherId } from './project-workers.mjs';
import { objectiveEvent, objectiveTools } from './objective-tools.mjs';

export const ERROR_CATEGORIES = Object.freeze([
  'invalid_input',
  'recoverable_state',
  'permission_denied',
  'user_decision_required',
  'internal_error',
]);

const SAFE_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,95}$/;
const SAFE_PROJECT_ID_RE = /^project-[a-z0-9][a-z0-9-]{0,59}$/;
const SAFE_FID_RE = /^[a-f0-9]{16}$/;
// Exact allowlist of caller-input *_INVALID codes reaching default; all other *_INVALID codes fall through to internal_error.
const CALLER_INVALID_CODES = new Set([
  'DASHBOARD_VIEW_INVALID_INPUT',
  'FACT_GET_CURSOR_INVALID',
  'FACT_PAGE_INVALID_INPUT',
  'HORIZONS_INVALID_BACKUP',
  'HORIZONS_INVALID_INPUT',
  'INVALID_AVATAR',
  'INVALID_FACT_ID',
  'INVALID_ID',
  'INVALID_INPUT',
  'INVALID_MODEL',
  'INVALID_REPORT',
  'INVALID_TEXT',
  'INVALID_THINKING_LEVEL',
  'INVALID_TIMEOUT',
  'LEGACY_WORKER_POLICY_INVALID_TIMEOUT',
  'LINEAGE_INVALID_ID',
  'LINEAGE_INVALID_INPUT',
  'MAIN_CONTROL_INVALID_ACTION',
  'MAIN_CONTROL_INVALID_INPUT',
  'MATH_CONTEXT_INVALID_INPUT',
  'PAPER_COMPILE_SOURCE_INVALID',
  'PAPER_DISPATCH_INVALID_INPUT',
  'PAPER_DISPATCH_INVALID_ROLE',
  'PAPER_EDITOR_INVALID_INPUT',
  'PAPER_INVALID_ID',
  'PAPER_INVALID_VERSION',
  'PAPER_LEDGER_INVALID_INPUT',
  'PAPER_QUERY_INVALID_INPUT',
  'PAPER_REVIEW_INVALID_INPUT',
  'PROJECT_CORE_INVALID_INPUT',
  'READ_RANGE_INVALID',
  'REFINER_INVALID_INPUT',
  'RESEARCH_RUNTIME_INVALID_REQUEST',
  'SETTINGS_INVALID_INPUT',
  'SUBGOAL_INVALID_STATE',
  'TOOL_METRICS_INVALID_INPUT',
  'WORKER_POLICY_INVALID_FIELD',
  'WORKER_POLICY_INVALID_INPUT',
  'WORKFLOW_INVALID_INPUT',
]);

export function sanitizeReason(raw, limit = 240) {
  if (typeof raw !== 'string') return null;
  return raw.replace(/(?:[A-Za-z]:[\\/]|\\\\|\/(?=[^/\s]+\/)|(?<!\w)\/(?=\S)).*/s, '<redacted-path>')
    .replace(/[\x00-\x1f\x7f\s]+/g, ' ').trim().slice(0, limit) || null;
}

function safeId(value) {
  return typeof value === 'string' && SAFE_ID_RE.test(value) ? value : null;
}

const validFid = value => typeof value === 'string' && SAFE_FID_RE.test(value);
function safeFidList(list, limit = 64) {
  if (!Array.isArray(list)) return null;
  const out = list.filter(validFid).slice(0, limit);
  return out.length > 0 ? out : null;
}

function graphRefusal(cause, action) {
  // Only the settled Core rejection for this project operation, not arbitrary Host details.
  const runtime = cause?.runtime, primary = cause?.cause;
  if (runtime?.indeterminate !== false || primary?.code !== 'RESEARCH_RUNTIME_REJECTED'
    || primary.operation !== runtime.operation || primary.requestId !== runtime.requestId) return null;
  const core = primary.coreError, source = core?.details;
  if (!source) return null;
  const details = { coreCode: core.code };
  // A graph may contain more than 64 premises; bound recovery lists by the Core inventory limit.
  const ids = list => safeFidList(list, 4096);
  if (runtime.operation === 'objective_fact_prune' && action === 'restore' && core.code === 'missing_predecessor') {
    details.missingFactIds = ids(source.missingFactIds);
    if (!details.missingFactIds) return null;
  } else if (runtime.operation === 'objective_fact_graph' && action === 'switch_proof'
    && ['cycle', 'missing_predecessor', 'seed_invalidated', 'revoked', 'not_found'].includes(core.code)) {
    details.proofIds = ids(source.proofIds) ?? [];
    if (validFid(source.activeProofId)) details.activeProofId = source.activeProofId;
    if (core.code === 'missing_predecessor') details.missingFactIds = ids(source.missingFactIds);
  } else if (runtime.operation === 'objective_fact_revoke' && ['revoke_fact', 'revoke_proof'].includes(action)
    && core.code === 'switch_required' && Array.isArray(source.alternatives)) {
    details.alternatives = source.alternatives.filter(item => validFid(item?.factId) && validFid(item.proofId))
      .slice(0, 4096).map(({ factId, proofId, restoreFactIds }) => {
        const restore = ids(restoreFactIds);
        return { factId, proofId, ...(restore && { restoreFactIds: restore }) };
      });
    details.proofIds = details.alternatives.map(item => item.proofId);
  } else return null;
  return { category: 'recoverable_state', retryable: false, message: core.code, details };
}

function safeDetails(cause) {
  if (!cause || typeof cause !== 'object') return null;
  const src = (cause.details && typeof cause.details === 'object') ? cause.details : cause;
  const out = {};
  if (Array.isArray(src.candidates)) {
    const safeCands = src.candidates
      .map((c) => {
        if (typeof c === 'string') return safeId(c);
        if (c && typeof c === 'object' && typeof c.factId === 'string' && SAFE_FID_RE.test(c.factId)) {
          return { factId: c.factId };
        }
        return null;
      })
      .filter(Boolean)
      .slice(0, 16);
    if (safeCands.length > 0) out.candidates = safeCands;
  }
  if (typeof src.entityType === 'string' && /^[a-z_]{1,32}$/.test(src.entityType)) {
    out.entityType = src.entityType;
  }
  if (Array.isArray(src.missingRoles)) {
    const roles = src.missingRoles.filter((r) => typeof r === 'string' && /^[a-z0-9_-]{1,40}$/.test(r)).slice(0, 16);
    if (roles.length > 0) out.missingRoles = roles;
  }
  const exactMatches = safeFidList(src.exactMatches);
  if (exactMatches) out.exactMatches = exactMatches;
  const activeTaskId = safeId(src.activeTaskId);
  if (activeTaskId) out.activeTaskId = activeTaskId;
  const currentReviewId = safeId(src.currentReviewId);
  if (currentReviewId) out.currentReviewId = currentReviewId;
  const currentHeadId = safeId(src.currentHeadId);
  if (currentHeadId) out.currentHeadId = currentHeadId;
  const outside = safeFidList(src.outsideHeadlineFactIds);
  if (outside) out.outsideHeadlineFactIds = outside;
  const prunedFactIds = safeFidList(src.prunedFactIds);
  if (prunedFactIds) out.prunedFactIds = prunedFactIds;
  if (typeof src.reason === 'string' && /^[a-z0-9_]{1,64}$/.test(src.reason)) {
    out.reasonCode = src.reason;
  }
  if (typeof src.coreCode === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(src.coreCode)) {
    out.coreCode = src.coreCode;
  }
  if (typeof src.coreOperation === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(src.coreOperation)) {
    out.coreOperation = src.coreOperation;
  }
  return Object.keys(out).length > 0 ? out : null;
}

const poolMessages = {
  POOL_ACCESS_DENIED: ['permission_denied', 'unauthorizedStaffing'],
  POOL_ROSTER_REQUIRED: ['invalid_input', 'noRoster'],
  POOL_NAME_UNAVAILABLE: ['recoverable_state', 'unmatched'],
  POOL_INVALID_CAPACITY: ['invalid_input', 'noCapacity'],
  POOL_CAPACITY_IN_USE: ['recoverable_state', 'inUse'],
  POOL_INVALID_ROSTER: ['invalid_input', 'invalidList'],
  POOL_UNAVAILABLE: ['recoverable_state', 'poolUnavailable'],
  POOL_STOP_REQUESTED: ['recoverable_state', 'poolStopping'],
  POOL_GUIDANCE_PENDING: ['recoverable_state', 'advicePending'],
  POOL_STEER_UNDELIVERED: ['recoverable_state', 'steerUndelivered'],
  POOL_RESEARCHER_REQUIRED: ['invalid_input', 'noResearcher'],
  POOL_TASK_REQUIRED: ['invalid_input', 'noTask'],
  POOL_GUIDANCE_REQUIRED: ['invalid_input', 'noGuidance'],
  POOL_INVALID_STOP: ['invalid_input', 'invalidStop'],
  POOL_CONFLICT: ['recoverable_state', 'conflict'],
  POOL_DECISION_REQUIRED: ['invalid_input', 'decisionRequired'],
  POOL_DECISION_CONFLICT: ['invalid_input', 'decisionConflict'],
  POOL_DECISION_STALE: ['recoverable_state', 'decisionRequired'],
};

const researcherInputs = {
  RESEARCH_TOOL_INVALID_INPUT: 'researcherInput', PROJECT_INVALID_INPUT: 'researcherInput',
  POOL_INVALID_INPUT: 'researcherInput', POOL_INVALID_COST: 'researcherInput',
  INVALID_AVATAR: 'researcherAvatar', SETTINGS_AVATAR_TOO_LARGE: 'researcherAvatar',
  SETTINGS_FILE_UNAVAILABLE: 'researcherFile', SETTINGS_FILE_CHANGED: 'researcherFile',
  POOL_INVALID_ROMAN_NAME: 'researcherName', POOL_DESCRIPTION_REQUIRED: 'researcherBrief',
  POOL_DUPLICATE_STANDARDS: 'researcherStandards', POOL_PERSONA_TOO_LARGE: 'researcherSize',
  POOL_PROFILE_TOO_LARGE: 'researcherProfileLimit', RESEARCH_TOOL_INPUT_LIMIT: 'researcherInputLimit',
  INVALID_MODEL: 'researcherModel', MODEL_NOT_AVAILABLE: 'researcherModel', INVALID_THINKING_LEVEL: 'researcherModel',
  MODEL_CATALOG_INVALID: 'researcherModel', INVALID_MODEL_CATALOG: 'researcherModel',
};

const goalRecovery = Object.freeze({
  MAIN_CONTROL_WORKER_STOP_UNCONFIRMED: 'Check math_goal status and the original workerStopReconciliation targets. External operators can use math_project reconcile_runs in inspect mode on those runIds. Do not create a replacement Main to retry recovery.',
  PROJECT_MAIN_HANDOFF_PENDING: 'Project already committed a new Main. Check math_goal status and use resume without newMain to finish that handoff.',
  MAIN_CONTROL_SEND_UNSETTLED: 'Check math_goal status and mainDelivery. Do not replay an unconfirmed delivery. Use plain resume for a committed handoff if its wake was not sent or was rejected. Retire an unsettled Main before requesting a replacement.',
  MAIN_CONTROL_SEND_COMPLETION_FAILED: 'A Main session reported an execution error. Check math_goal status. Do not replay the message.',
  MAIN_CONTROL_MAIN_NOT_IDLE: 'Main is busy, compacting, or has queued messages. Wait for the session to settle and check math_goal status before resuming.',
  MAIN_CONTROL_MAIN_IDLE_UNCONFIRMED: 'The Host did not confirm Main activity and queue depth. Check the old session and math_goal status; missing evidence cannot authorize a replacement.',
  MAIN_CONTROL_RECOVERY_NOT_READY: 'Check status before resuming.',
  MAIN_CONTROL_BINDING_MISMATCH: 'The saved Main handoff does not match this Goal. Inspect math_project status and math_goal status before making changes.',
  PROJECT_MAIN_REBIND_UNCONFIRMED: 'Main creation is unconfirmed. Check the current binding and candidate before requesting another replacement.',
  PROJECT_RECOVERY_UNSETTLED: 'Project work or cleanup remains unsettled. Check status before resuming.',
  PROJECT_RECOVERY_CHANGED: 'Project state changed during recovery. Read the current Goal and Main binding before continuing.',
});

/**
 * Look up structured error metadata (`category`, `retryable`, actionable `message`,
 * optional machine-readable `recovery`, and safe allowlisted `details`).
 */
export function classifyToolError(code, { cause = null, args = null, toolName = null, action = args?.action } = {}) {
  if (toolName === 'math_evaluation') {
    if (code === 'HORIZONS_ACCESS_DENIED')
      return { category: 'permission_denied', retryable: false, message: 'Only the bound Director can manage evaluations.' };
    if (code === 'ROLE_NOT_CONFIGURED' || code === 'MODEL_NOT_CONFIGURED')
      return { category: 'recoverable_state', retryable: false, message: 'Select and save an Evaluator model in Math settings.' };
    if (code === 'PROJECT_REPORT_NOT_READY')
      return { category: 'recoverable_state', retryable: false, message: 'Use status with this reportId to check the evaluation.' };
  }
  if (toolName === 'math_researcher') {
    if (Object.hasOwn(researcherInputs, code))
      return { category: 'invalid_input', retryable: false, message: lines[researcherInputs[code]] };
    const state = { POOL_NAME_TAKEN: 'researcherTaken', POOL_CONFLICT: 'researcherConflict',
      POOL_UNKNOWN_PROFILE: 'researcherMissing', POOL_PROFILE_RETIRED: 'researcherInactive', POOL_PROFILE_BUSY: 'researcherBusy' };
    if (Object.hasOwn(state, code))
      return { category: 'recoverable_state', retryable: false, message: lines[state[code]] };
    if (['HORIZONS_ACCESS_DENIED', 'POOL_ACCESS_DENIED', 'PROJECT_OPERATOR_DENIED', 'CALLER_UNBOUND', 'HOST_CONTEXT_REQUIRED'].includes(code))
      return { category: 'permission_denied', retryable: false, message: lines.researcherDenied };
    if (action) return { category: 'recoverable_state', retryable: false,
      message: action === 'check' ? lines.researcherReadFailed : lines.researcherUnknown };
  }
  if (Object.hasOwn(poolMessages, code)) {
    const [category, key] = poolMessages[code];
    const message = code === 'POOL_DECISION_STALE' && action === 'stop' ? lines.staleStop
      : code === 'POOL_DECISION_STALE' && action === 'steer' ? lines.staleSteer
      : lines[key];
    return { category, message, retryable: false };
  }
  if (code === 'RESEARCH_RUNTIME_REJECTED') {
    const refusal = graphRefusal(cause, action);
    if (refusal) return refusal;
  }
  const team = Object.hasOwn(objectiveTools, toolName);
  const paperRole = toolName?.startsWith('paper_');
  const submission = toolName === 'submit_refinement_review';
  const refiner = submission || toolName === 'math_team_refinement';
  const refinementTool = refiner ? toolName : 'math_proof_refinement';
  const mainGoal = team ? 'goal' : 'math_goal';
  const projectId = safeId(args?.projectId) || safeId(args?.sourceProjectId);
  const branchId = safeId(args?.branchId) || safeId(args?.sourceBranchId);
  const artifactId = safeId(args?.artifactId) || safeId(args?.sourceArtifactId);
  const taskId = safeId(args?.taskId);
  const paperId = safeId(args?.paperId);
  const proposalId = safeId(args?.proposalId);
  const details = safeDetails(cause);
  if (refiner && (code === 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL' || code === 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED')) {
    return { category: 'user_decision_required', retryable: false,
      message: 'Leave publication and abandonment to the authorized external decision maker.' };
  }
  if (toolName === 'math_proof_refinement' && ['plan_save', 'plan_get', 'plan_start'].includes(args?.action)) {
    switch (code) {
      case 'REFINEMENT_PLAN_NOT_FOUND':
        return { category: 'invalid_input', retryable: false, message: 'No such plan in this project. Check the full projectId and planId from plan_save.' };
      case 'REFINEMENT_PLAN_CORRUPT':
        return { category: 'internal_error', retryable: false, message: 'Stored plan integrity check failed. Do not start this plan.' };
      case 'REFINEMENT_PLAN_REQUIRES_INDEPENDENT_RESULT':
        return { category: 'invalid_input', retryable: false, message: 'Only an independent_result can be planned. For a goal_proof, use start_refinement when idle.' };
      case 'REFINEMENT_PLAN_STALE':
      case 'PROOF_ARTIFACT_NOT_FOUND':
      case 'PROOF_ARTIFACT_INTEGRITY':
      case 'REFINEMENT_BASELINE_INVALID':
        return { category: 'recoverable_state', retryable: false, message: 'The baseline is invalid, unavailable or no longer matches this generation, family head or content hash. Check the current independent_result and save a new plan; no version was substituted.' };
    }
  }
  if (Object.hasOwn(goalRecovery, code)) {
    return {
      category: 'recoverable_state', retryable: false, message: team
        ? 'Inspect goal status for the current Goal and team status for work in progress.'
        : goalRecovery[code],
      recovery: {
        tool: mainGoal, action: 'status',
        arguments: projectId ? { projectId } : {}, requiresUserApproval: false,
      },
    };
  }

  switch (code) {
    case 'EVALUATION_NO_REGISTRATIONS':
      return { category: 'recoverable_state', retryable: false, message: 'This generation has only a baseline. Assessments begin with the first newly registered Fact.' };
    case 'EVALUATION_RANGE_INVALID':
      return { category: 'invalid_input', retryable: false, message: toolName === 'math_evaluation'
        ? 'Choose an inclusive interval from 1 to latestSeq returned by list.'
        : 'Choose an interval within the available history, up to the assigned endSeq.' };
    case 'EVALUATION_SCORE_INVALID':
      return { category: 'invalid_input', retryable: false, message: 'Give an integer GHI from 0 to 100 for a 30-Fact window. Omit it for other lengths.' };
    case 'EVALUATION_FACT_OUTSIDE_INTERVAL':
      return { category: 'invalid_input', retryable: false, message: 'Choose representative Facts from the assigned interval.' };
    // --- Recoverable State Errors (machine-readable recovery path) ---
    case 'SUBMISSION_ALREADY_PENDING':
      return { category: 'recoverable_state', retryable: false, message: objectiveEvent('submitted') };
    case 'POOL_INSUFFICIENT_CAPACITY':
      return { category: 'recoverable_state', retryable: false,
        message: 'There are not enough available points. Nothing was queued. Wait for capacity or choose a lower-cost researcher.' };
    case 'POOL_NOT_STARTED':
      return { category: 'recoverable_state', retryable: false,
        message: 'The worker did not start. The reservation was released. Check the current assignment before dispatching again.' };
    case 'SAVE_NOT_CONFIRMED':
      return { category: 'recoverable_state', retryable: false,
        message: 'The tool mode save was not confirmed. Check math_research setup_status before making another change.' };
    case 'FACT_EXPORT_FAILED':
      return cause?.requiredCapability === 'app/session.stage-file'
        ? { category: 'permission_denied', retryable: false,
          message: 'The complete fact was not modified. Attachment delivery failed because permission was denied. Ask the user to authorize app/session.stage-file for Hana Math on the App Capabilities page in Hana settings, then retry result.' }
        : { category: 'recoverable_state', retryable: true,
          message: 'The complete fact was not modified. Attachment delivery is unconfirmed; retry result.' };
    case 'READ_POSITION_INVALID':
      return { category: 'recoverable_state', retryable: false, message: 'Discard the earlier pages and restart this read with the current selection.' };
    case 'PROJECT_REFERENCE_NONE':
      return { category: 'recoverable_state', retryable: false, message: lines.noReferences };
    case 'PROJECT_REFERENCE_LIMIT_EXCEEDED':
      return { category: 'recoverable_state', retryable: false, message: lines.mountLimit };
    case 'PROJECT_REFERENCE_NOT_FOUND':
      return { category: 'invalid_input', retryable: false, message: lines.referenceMissing };
    case 'PROJECT_REFERENCE_AMBIGUOUS':
    case 'PROJECT_REFERENCE_NOT_MOUNTED': {
      const ambiguous = code === 'PROJECT_REFERENCE_AMBIGUOUS';
      return {
        category: ambiguous ? 'invalid_input' : 'recoverable_state',
        retryable: false,
        message: ambiguous ? lines.chooseReference : lines.referenceChanged,
        recovery: { tool: 'math_reference_read',
          action: 'list', arguments: {}, requiresUserApproval: false },
      };
    }
    case 'PROJECT_HISTORY_UNCONFIRMED':
    case 'PROJECT_RUN_HISTORY_UNCONFIRMED':
    case 'PROJECT_RECOVERY_RUN_UNKNOWN':
    case 'PROJECT_WORKER_UNSETTLED': {
      if (refiner) return {
        category: 'recoverable_state', retryable: false,
        message: 'Worker settlement or run history is unconfirmed. Check the bound task and wait. Ask the project operator for help if the blocker persists.',
        ...(!submission && { recovery: {
          tool: refinementTool, action: taskId ? 'task_get' : 'task_list',
          arguments: { ...(projectId && { projectId }), ...(taskId && { taskId }) }, requiresUserApproval: false,
        } }),
      };
      const showRun = ['PROJECT_WORKER_UNSETTLED', 'PROJECT_RECOVERY_RUN_UNKNOWN'].includes(code);
      const workerId = safeId(cause?.workerId), runId = safeId(cause?.runId);
      const blocker = showRun
        ? (isResearcherId(workerId) && /^run-[a-zA-Z0-9]/.test(runId) ? { workerId, runId } : null)
        : details;
      return {
        category: 'recoverable_state',
        retryable: false,
        message: team ? 'Check team status and wait for the pending runs to settle.' : code === 'PROJECT_WORKER_UNSETTLED'
          ? 'A worker run is still pending. Finished runs settle automatically with sufficient evidence. Check status or doctor if the blocker persists.'
          : 'Historical run evidence is incomplete. Recovery checks records as needed without changing them. Check status or doctor for the remaining blocker.',
        recovery: {
          tool: team ? 'team' : 'math_project',
          action: 'status',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        },
        ...(blocker ? { details: blocker } : {}),
      };
    }
    case 'MAIN_CONTROL_INACTIVE':
    case 'MAIN_CONTROL_WORK_DENIED':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: team ? lines.mainGoalInactive : lines.externalGoalInactive,
        recovery: {
          tool: mainGoal,
          action: team ? 'status' : 'resume',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        },
      };
    case 'PROJECT_SUCCESSION_GOAL_ACTIVE':
    case 'PROJECT_ROLLBACK_GOAL_ACTIVE':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Cannot supersede or roll back a project while its Goal is actively running. Pause the Goal first.',
        recovery: {
          tool: 'math_goal',
          action: 'pause',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        },
      };
    case 'PROJECT_SUCCESSION_SOURCE_BUSY':
    case 'PROJECT_SUCCESSION_REFINEMENT_ACTIVE':
    case 'PROJECT_ROLLBACK_BUSY':
      return {
        category: 'recoverable_state',
        retryable: true,
        message: 'Source project has running or unsettled Worker/Refinement tasks. Wait for them to finish. Check project status if the blocker persists.',
        recovery: {
          tool: 'math_project',
          action: 'status',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        },
      };
    case 'PROJECT_ALREADY_SUPERSEDED':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'This project has already been superseded by a newer workspace generation. Use mode="derive_new_goal" to start a new Goal from its valid Proof Artifact, or supersede from the active generation instead.',
        ...(details ? { details } : {}),
      };
    case 'PROJECT_LINEAGE_CONFLICT':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Project lineage pointer changed concurrently or no longer points to this generation. Inspect project status and retry against the active generation.',
        ...(details ? { details } : {}),
      };
    case 'FORK_ARTIFACT_INVALID':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Source Proof Artifact is not currently valid (currentValidity.status !== "valid"). Select another valid Proof Artifact or re-extract from verified facts.',
        ...(details ? { details } : {}),
      };
    case 'FORK_ARTIFACT_SOURCE_UNAVAILABLE':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Source project or upstream fact_graph is unavailable on disk, so live Proof Artifact validity cannot be verified for forking.',
        ...(details ? { details } : {}),
      };
    case 'FORK_SEED_MOUNT_BUSY':
      return {
        category: 'recoverable_state',
        retryable: true,
        message: 'Target project lock is busy during closure seed mounting. Retry once the project is idle.',
        ...(details ? { details } : {}),
      };
    case 'FORK_SEED_MOUNT_SIZE_LIMIT':
    case 'FORK_SEED_MOUNT_CAPACITY_EXCEEDED':
    case 'FORK_SEED_MOUNT_ALREADY_MOUNTED':
    case 'FORK_SEED_MOUNT_CONFLICT':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Project state or storage limits blocked the closure seed. Check the target and available space before retrying.',
        ...(details ? { details } : {}),
      };
    case 'FORK_SEED_MOUNT_INVALID_REQUEST':
    case 'FORK_SEED_MOUNT_MISSING_ROOT':
    case 'FORK_SEED_MOUNT_DANGLING_PREDECESSOR':
    case 'FORK_SEED_MOUNT_DEPENDENCY_CYCLE':
    case 'FORK_SEED_MOUNT_UNREACHABLE_FACT':
    case 'FORK_SEED_MOUNT_FACT_TAMPERED':
    case 'FORK_SEED_MOUNT_DIGEST_MISMATCH':
    case 'FORK_SEED_MOUNT_INVALID_FACT':
    case 'FORK_SEED_MOUNT_INVALID_GLOSSARY':
      return {
        category: 'invalid_input',
        retryable: false,
        message: 'The closure seed failed validation. Check the selected proof version and its dependencies.',
        ...(details ? { details } : {}),
      };
    case 'FORK_SEED_MOUNT_IO_ERROR':
    case 'FORK_SEED_MOUNT_UNSAFE_PATH':
    case 'FORK_SEED_MOUNT_INTERNAL_ERROR':
    case 'FORK_SEED_MOUNT_REJECTED':
      return {
        category: 'internal_error',
        retryable: false,
        message: 'Core could not mount the closure seed. Check project status and staging cleanup before retrying.',
        ...(details ? { details } : {}),
      };
    case 'PROJECT_ROLLBACK_HAS_NEW_FACTS':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Cannot roll back this workspace generation because it already contains newly verified non-seed facts.',
        ...(details ? { details } : {}),
      };
    case 'REFINEMENT_ORCHESTRATOR_ONLY':
      return {
        category: 'permission_denied',
        retryable: false,
        message: 'Only the bound refiner session can execute Proof Refinement tasks or dispatch refinement workers. Call start_refinement or authorize a Paper Studio proposal to summon the refiner.',
        recovery: {
          tool: 'start_refinement',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        },
      };
    case 'REFINEMENT_BRANCH_SCOPE_DENIED':
      return {
        category: 'permission_denied',
        retryable: false,
        message: 'This refiner session is strictly scoped to its bound refinement branch and cannot inspect or modify other branches or tasks.',
      };
    case 'REFINER_TOOL_DENIED':
    case 'REFINER_SESSION_DENIED':
    case 'REFINER_SESSION_INACTIVE':
      return {
        category: 'permission_denied',
        retryable: false,
        message: 'Refiner session is not authorized for this tool or is no longer active.',
      };
    case 'REFINER_MODEL_REQUIRED':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'The refiner role (or main role fallback) does not have a saved model in Math Settings. Configure a model in Math Settings before starting refinement.',
      };
    case 'REFINEMENT_PROJECT_GOAL_ACTIVE':
      if (refiner || paperRole) return { category: 'recoverable_state', retryable: false,
        message: 'The original Goal is active. Refinement must wait for an inactive Goal and settled work.' };
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Cannot start or run Proof Refinement while the original project Goal is actively running. Pause the original Goal first. Pausing does not stop running workers.',
        recovery: {
          tool: 'math_goal',
          action: 'pause',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        },
      };
    case 'REFINEMENT_KICKOFF_REJECTED':
    case 'REFINEMENT_KICKOFF_UNCONFIRMED': {
      const rejected = code === 'REFINEMENT_KICKOFF_REJECTED';
      const retryable = rejected && Boolean(args?.idempotencyKey || args?.planId || proposalId);
      const project = safeId(cause?.details?.projectId) || projectId;
      const task = safeId(cause?.details?.taskId);
      const reason = rejected ? 'Refiner rejected the kickoff.' : 'Refiner kickoff was not confirmed.';
      const next = retryable ? 'Retry the same request with the original IDs.' : 'Check the bound Refiner session; do not resend or create another task.';
      return {
        category: 'recoverable_state', retryable,
        message: `${task ? `Task ${task}: ` : ''}${reason} ${next}`,
        ...(task ? { details: { taskId: task } } : {}),
        ...(project && task ? { recovery: {
          tool: 'math_proof_refinement', action: 'task_get', arguments: { projectId: project, taskId: task }, requiresUserApproval: false,
        } } : {}),
      };
    }
    case 'REFINEMENT_WORKER_BUDGET_BUSY': {
      return {
        category: 'recoverable_state', retryable: false,
        message: 'This task has reached budget.maxWorkers. Inspect activeWorkerRuns and pendingResearchers with task_get. Wait for capacity.',
      };
    }
    case 'REFINEMENT_WORKER_RUN_ID_REQUIRED':
      return { category: 'invalid_input', retryable: false, message: 'Select a runId from task_get (task.activeWorkerRuns) to stop one worker.' };
    case 'REFINEMENT_WORKER_MISMATCH':
      return { category: 'invalid_input', retryable: false, message: 'The worker and runId must identify an active run owned by this refinement task.' };
    case 'PAPER_PROPOSAL_NOT_PENDING':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'This refinement proposal is no longer pending. Check list_proposals for its current status.',
        ...(details ? { details } : {}),
      };
    case 'REFINEMENT_CONCURRENCY_LIMIT':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Another refinement task is active. Check the tasks visible to you before continuing.',
        ...(!submission && { recovery: {
          tool: refinementTool,
          action: 'task_list',
          arguments: { ...(projectId ? { projectId } : {}) },
          requiresUserApproval: false,
        } }),
        ...(!refiner && details ? { details } : {}),
      };
    case 'REFINEMENT_COVERAGE_EXPIRED':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Coverage credential expired. Have the Refiner resubmit the same candidate with submit_refinement_review; no need to rerun refinement. Report the new review without merging.',
      };
    case 'REFINEMENT_REVIEW_STALE':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Candidate review snapshot changed before confirmation. Fetch the latest task review snapshot and re-review before confirming.',
        ...(!submission && { recovery: {
          tool: refinementTool,
          action: 'task_get',
          arguments: { ...(projectId ? { projectId } : {}), ...(taskId ? { taskId } : {}) },
          requiresUserApproval: false,
        } }),
        ...(details ? { details } : {}),
      };
    case 'REFINEMENT_BASELINE_CONFLICT':
    case 'REFINEMENT_FROZEN_ORIGINAL_ERROR':
      if (submission) return { category: 'recoverable_state', retryable: false,
        message: code === 'REFINEMENT_FROZEN_ORIGINAL_ERROR'
          ? 'The branch is frozen. Use branch_get to inspect the outstanding defect report.'
          : 'The baseline changed. Use branch_get to check this branch and compare the proofs again.' };
      return {
        category: 'recoverable_state',
        retryable: false,
        message: code === 'REFINEMENT_FROZEN_ORIGINAL_ERROR' ? 'The branch is frozen. Check the outstanding defect report.'
          : 'The baseline is behind the current proof version. Check the branch and compare the proofs again.',
        recovery: {
          tool: refinementTool,
          action: branchId ? 'branch_get' : 'branch_list',
          arguments: { ...(projectId ? { projectId } : {}), ...(branchId ? { branchId } : {}) },
          requiresUserApproval: false,
        },
        ...(details ? { details } : {}),
      };
    case 'REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE':
      if (submission) return { category: 'recoverable_state', retryable: false,
        message: 'Check the branch closure and import any missing verified Facts before submitting the review again.' };
      return {
        category: 'recoverable_state',
        retryable: false,
        message: refiner
          ? 'Check the branch closure. Use import_facts for any verified Facts the task still needs.'
          : 'A selected Fact is outside the closure. Select Facts in the baseline or have the bound Refiner import them into the branch.',
        ...(!paperRole && (projectId || refiner) ? { recovery: {
          tool: refinementTool, action: branchId ? 'branch_get' : 'branch_list',
          arguments: { ...(projectId && { projectId }), ...(branchId && { branchId }) },
          requiresUserApproval: false,
        } } : {}),
      };
    case 'WORKER_REVIEW_UNAVAILABLE':
      return { category: 'recoverable_state', retryable: false, message: lines.reviewUnavailable };
    case 'WORKER_REVIEW_INTEGRITY':
      return { category: 'internal_error', retryable: false, message: lines.reviewIntegrity };
    case 'PROJECT_CONTROL_BUSY':
    case 'SUBMISSION_CORE_BUSY':
    case 'PROJECT_DOCTOR_CHANGED':
      return {
        category: 'recoverable_state',
        retryable: true,
        message: null,
      };
    case 'IDEMPOTENCY_IN_PROGRESS':
      return {
        category: 'recoverable_state',
        retryable: true,
        message: 'A write operation with the same idempotencyKey is currently in progress; wait briefly or inspect state before retrying.',
      };
    case 'PAPER_EDITOR_MODEL_REQUIRED':
    case 'PAPER_ROLES_NOT_READY':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'One or more required Paper Studio roles do not have a saved model in Math Settings. Configure the missing roles before starting Paper Studio drafting.',
        recovery: {
          tool: 'math_paper',
          action: 'role_status',
          arguments: {},
          requiresUserApproval: false,
        },
        ...(details ? { details } : {}),
      };
    case 'WORKFLOW_USER_DECISION_REQUIRED':
    case 'REFINEMENT_NO_CANONICAL_ARTIFACT':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'The user or Director must select the next step before continuing this workflow (e.g. select or extract a Proof Artifact).',
        ...(details ? { details } : {}),
      };
    case 'ID_AMBIGUOUS':
      return {
        category: 'invalid_input',
        retryable: false,
        message: 'The provided short ID prefix matched multiple records. Provide a longer prefix or full canonical ID from details.candidates.',
        ...(details ? { details } : {}),
      };
    case 'ID_NOT_FOUND':
    case 'ID_INVALID_FORMAT':
    case 'LIST_CURSOR_INVALID':
    case 'LIST_QUERY_INVALID':
    case 'LIST_FIELDS_INVALID':
    case 'LIST_LIMIT_INVALID':
      return {
        category: 'invalid_input',
        retryable: false,
        message: null,
        ...(details ? { details } : {}),
      };
    case 'RESEARCH_RUNTIME_UNREGISTERED_OPERATION':
      return {
        category: 'internal_error',
        retryable: false,
        message: 'The App and runtime operation registries disagree. Report this mismatch to the App maintainer. Changing model arguments or retrying will not help.',
      };
    case 'PAPER_EDITOR_CREATE_FAILED':
    case 'PAPER_EDITOR_TOOLS_FAILED':
    case 'PAPER_EDITOR_UNAVAILABLE':
      return {
        category: 'internal_error',
        retryable: true,
        message: 'Failed to initialize the Paper Studio editor session in Host; no raw Host error details were forwarded.',
      };
    case 'PAPER_DISPATCH_FAILED':
    case 'PAPER_DISPATCH_UNAVAILABLE':
      return {
        category: 'internal_error',
        retryable: true,
        message: 'Paper Studio subagent dispatch did not complete; no raw Host error details were forwarded.',
      };
    case 'PAPER_DELIVER_FAILED':
    case 'PAPER_DELIVER_UNAVAILABLE':
      return {
        category: 'internal_error',
        retryable: false,
        message: 'Paper Studio delivery did not complete; check readiness status and retry.',
      };

    // --- User Decision Required ---
    case 'PROJECT_SUCCESSION_CONFIRMATION_REQUIRED': {
      const rawProject = args?.sourceProjectId !== undefined ? args.sourceProjectId : args?.projectId;
      const sourceProjectId = typeof rawProject === 'string' && SAFE_PROJECT_ID_RE.test(rawProject) ? rawProject : null;
      const rawArtifact = args?.sourceArtifactId !== undefined ? args.sourceArtifactId : args?.artifactId;
      const rawBranch = args?.sourceBranchId;
      const rawSeeds = args?.seedRootFactIds;
      const present = (v) => v !== undefined && v !== null && v !== '';
      const hasRawArtifact = present(rawArtifact);
      const hasRawBranch = present(rawBranch);
      const hasRawSeeds = rawSeeds !== undefined && rawSeeds !== null && !(Array.isArray(rawSeeds) && rawSeeds.length === 0);
      const validArtifact = hasRawArtifact ? safeId(rawArtifact) : null;
      const validBranch = hasRawBranch ? safeId(rawBranch) : null;
      const validSeeds = Array.isArray(rawSeeds) && rawSeeds.length >= 1 && rawSeeds.length <= 64
        && rawSeeds.every((x) => typeof x === 'string' && SAFE_FID_RE.test(x))
        && new Set(rawSeeds).size === rawSeeds.length
        ? [...rawSeeds] : null;
      const sourceValid = Boolean(sourceProjectId)
        && !(hasRawArtifact && (hasRawBranch || hasRawSeeds))
        && (!hasRawArtifact || Boolean(validArtifact))
        && (!hasRawBranch || (Boolean(validBranch) && Boolean(validSeeds)))
        && (!hasRawSeeds || hasRawBranch);
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'mode="supersede_goal" freezes the source project as read-only superseded and switches the active generation. Retry with confirmSupersede: true only after an explicit decision by the user or Director.',
        ...(sourceValid ? {
          recovery: {
            tool: 'fork_project_from_proof',
            arguments: {
              sourceProjectId,
              mode: 'supersede_goal',
              sourceArtifactId: validArtifact ?? null,
              sourceBranchId: validBranch ?? null,
              seedRootFactIds: validBranch ? validSeeds : null,
              title: null,
              newProblem: null,
              confirmSupersede: true,
              startGoal: null,
              idempotencyKey: null,
              detail: null,
            },
            requiresExplicitDecision: true,
          },
        } : {}),
      };
    }
    case 'REFINEMENT_CONFIRMATION_REQUIRED':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'Confirming an original proof error revokes suspect facts. Retry resolve_error with confirmRevoke: true only after an explicit decision by the user or Director.',
        recovery: {
          tool: 'math_proof_refinement',
          action: 'resolve_error',
          arguments: {
            ...(projectId ? { projectId } : {}),
            ...(branchId ? { branchId } : {}),
            outcome: 'confirmed_error',
            confirmRevoke: true,
          },
          requiresExplicitDecision: true,
        },
      };
    case 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'After the user or Director decides, call decide_refinement_review with the exact reviewId, decision and confirm:true. Review submission alone does not publish a proof.',
        recovery: {
          tool: 'decide_refinement_review',
          arguments: { ...(projectId ? { projectId } : {}), ...(taskId ? { taskId } : {}),
            ...(safeId(args?.reviewId) ? { reviewId: args.reviewId } : {}) },
          requiresExplicitDecision: true,
        },
      };
    case 'PAPER_PROPOSAL_AUTHORIZATION_REQUIRED':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'Use authorized: true only after the user or Director decides to start a refinement task for this proposal.',
        recovery: {
          tool: 'math_paper',
          action: 'authorize_proposal',
          arguments: { ...(paperId ? { paperId } : {}), ...(proposalId ? { proposalId } : {}), authorized: true },
          requiresExplicitDecision: true,
        },
      };
    case 'COVERAGE_BUSY':
      return { category: 'recoverable_state', retryable: false,
        message: 'An independent coverage check is already running. Await its result before submitting another candidate.' };
    case 'PROOF_TARGET_COVERAGE_INCOMPLETE':
    case 'PROOF_TARGET_COVERAGE_UNVERIFIED':
      return {
        category: 'recoverable_state', retryable: false,
        message: 'Goal proofs require independent coverage of the original problem. For extraction, use the complete set of Facts and proof versions verified at completion.',
        ...(details ? { details } : {}),
      };
    case 'PROOF_RESTORE_CONFIRMATION_REQUIRED':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: 'Switching the Canonical or family Proof Artifact pointer requires an explicit decision by the user or Director. Retry with confirm: true once confirmed.',
        ...(details ? { details } : {}),
      };
    case 'REFINEMENT_DECISION_CONFIRMATION_REQUIRED':
      return {
        category: 'user_decision_required',
        retryable: false,
        message: args?.decision === 'abandon' ? 'Obtain explicit authorization to abandon this task.'
          : 'Merging or saving a proof requires an explicit decision by the user or Director. Once confirmed, use confirm: true and the exact reviewId.',
        ...(details ? { details } : {}),
      };

    // --- Permission Denied ---
    case 'PROJECT_SUPERSEDED_READONLY':
      return {
        category: 'permission_denied',
        retryable: false,
        message: 'This project has been superseded by a newer workspace generation and is read-only. You may inspect history, export existing Proof Artifacts, maintain or create Papers from valid Artifacts, derive a new goal, or execute formal fact_revoke after review; continue active research in the active generation instead.',
        ...(details ? { details } : {}),
      };
    case 'PROJECT_COMPLETION_BLOCKED_SEED_INVALIDATED':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Goal completion is blocked because one or more completion facts depend on a locally invalidated or upstream-revoked mounted seed fact. Inspect seed status and rebuild the proof without invalid seeds.',
        ...(details ? { details } : {}),
      };
    case 'REFINEMENT_BASELINE_INVALID':
    case 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID':
    case 'PROOF_SEED_INVALIDATED':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: null,
        ...(details ? { details } : {}),
      };
    case 'PROOF_FACT_PRUNED':
      return {
        category: 'recoverable_state',
        retryable: false,
        message: 'Have the project Main restore the archived Facts with fact_prune before retrying proof extraction.',
        recovery: {
          tool: 'fact_prune', action: 'restore',
          actor: 'project_main',
          arguments: {
            ...(details?.prunedFactIds ? { factIds: details.prunedFactIds } : {}),
          },
          requiresUserApproval: false,
        },
        ...(details ? { details } : {}),
      };
    case 'PROJECT_OWNER_DENIED':
    case 'PROJECT_MAIN_DENIED':
    case 'PROJECT_WORKER_DENIED':
    case 'CALLER_UNBOUND':
    case 'ROLE_DENIED':
    case 'PAPER_TOOL_FORBIDDEN':
    case 'PAPER_FILE_FORBIDDEN':
    case 'PAPER_BINDING_UNAUTHORIZED':
      return {
        category: 'permission_denied',
        retryable: false,
        message: null,
      };

    // --- Invalid Input ---
    case 'PROOF_ARTIFACT_NOT_FOUND':
      return {
        category: 'invalid_input',
        retryable: false,
        message: 'No matching Proof Artifact was found in this project. Check the exact artifactId.',
        ...(details ? { details } : {}),
      };
    case 'RESEARCH_TOOL_INPUT_LIMIT':
      return { category: 'invalid_input', retryable: false, message: 'Shorten the input, reduce nesting or send fewer items in one request.' };
    case 'VERIFIER_FACT_ID_INVALID':
      return {
        category: 'invalid_input',
        retryable: false,
        message: 'factId must be a 16-character lowercase hexadecimal verified Fact ID from the listed premises.',
      };
    case 'FORK_BRANCH_FACT_OUT_OF_SCOPE':
    case 'PROJECT_ROLLBACK_INVALID':
    case 'SEED_NOT_FOUND':
    case 'SEED_ALREADY_INVALIDATED':
    case 'SEED_INVALIDATION_UNSUPPORTED':
    case 'RESEARCH_TOOL_INVALID_INPUT':
    case 'PAPER_INVALID_INPUT':
    case 'PAPER_TOOL_INVALID_INPUT':
    case 'PAPER_PROPOSAL_INVALID':
    case 'PAPER_ARTIFACT_INVALID':
    case 'PAPER_ROLE_INVALID':
    case 'PAPER_SOURCE_INVALID':
    case 'PAPER_PROPOSAL_NOT_SUBSTANTIVE':
    case 'PAPER_PROPOSAL_INVALID_ID':
    case 'PAPER_HEADLINE_OUT_OF_ARTIFACT':
    case 'PAPER_ARTIFACT_HASH_MISMATCH':
    case 'REFINEMENT_INVALID_INPUT':
    case 'REFINEMENT_CANDIDATE_INVALID':
    case 'REFINEMENT_SCOPE_CONFLICT':
    case 'REFINEMENT_DEPENDENCY_CYCLE':
    case 'REFINEMENT_INVALID_TRANSITION':
    case 'PROOF_ARTIFACT_INVALID_INPUT':
    case 'POOL_INVALID_INPUT':
    case 'POOL_INVALID_COST':
    case 'POOL_INVALID_ROMAN_NAME':
    case 'PROJECT_INVALID_INPUT':
    case 'PROJECT_OPERATOR_PROFILE_INVALID':
    case 'IDEMPOTENCY_INVALID_KEY':
    case 'IDEMPOTENCY_KEY_CONFLICT':
    case 'REPORT_CONTRADICTION':
      return {
        category: 'invalid_input',
        retryable: false,
        message: code === 'IDEMPOTENCY_KEY_CONFLICT'
          ? 'This idempotencyKey was already used with a different request payload. Generate a fresh idempotencyKey for a different request.'
          : (code === 'REFINEMENT_DEPENDENCY_CYCLE'
            ? 'Candidate replacement introduces a dependency cycle in the union proof graph. Revise the replacementMap or rebuild downstream facts.'
            : (code === 'PAPER_HEADLINE_OUT_OF_ARTIFACT'
              ? 'One or more headlineFactIds do not belong to the pinned Proof Artifact closure. Select headlineFactIds strictly from artifact.proofManifest.closureFactIds.'
              : (code === 'PAPER_PROPOSAL_NOT_SUBSTANTIVE'
                ? 'This proposal does not justify a mathematical proof refinement. Handle formatting or exposition edits directly in the paper manuscript.'
                : null))),
        ...(details ? { details } : {}),
      };

    default:
      if (typeof code === 'string') {
        if (code.endsWith('_DENIED') || code.endsWith('_FORBIDDEN') || code.includes('UNAUTHORIZED')) {
          return { category: 'permission_denied', retryable: false, message: null };
        }
        if (CALLER_INVALID_CODES.has(code) || code.endsWith('_REQUIRED') || code.endsWith('_MISMATCH') || code.endsWith('_CONFLICT')) {
          return { category: 'invalid_input', retryable: false, message: null, ...(details ? { details } : {}) };
        }
        if (code.endsWith('_NOT_PENDING') || code.endsWith('_FROZEN') || code.endsWith('_REVOKED') || code.endsWith('_BUSY') || code.endsWith('_UNCONFIRMED')) {
          return { category: 'recoverable_state', retryable: false, message: null, ...(details ? { details } : {}) };
        }
      }
      return {
        category: 'internal_error',
        retryable: false,
        message: null,
      };
  }
}
