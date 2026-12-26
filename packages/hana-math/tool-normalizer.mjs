import { isProxy } from 'node:util/types';
import { researchOperations } from './research-bindings.mjs';

const plain = (v) => v !== null && typeof v === 'object' && !isProxy(v) && !Array.isArray(v)
  && [null, Object.prototype].includes(Object.getPrototypeOf(v));

export const SPOOF_KEYS = new Set([
  'sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId',
  'scope', 'role', 'cwd', 'readOnly', 'budget',
]);

// Canonical key aliases per tool (only applied when the target canonical key is valid for that tool).
const TOOL_ALIASES = Object.freeze({
  search_arxiv_theorems: Object.freeze({ numResults: 'num_results', limit: 'num_results' }),
  math_project: Object.freeze({
    project_id: 'projectId',
    run_id: 'runId',
    run_ids: 'runIds',
    fact_id: 'factId',
    fact_ids: 'factIds',
    submission_id: 'submissionId',
    report_id: 'reportId',
    paper_id: 'paperId',
    start_goal: 'startGoal',
    research_mode: 'researchMode',
    operator_profile: 'operatorProfile',
    reference_projects: 'referenceProjects',
    reference_project_ids: 'referenceProjectIds',
  }),
  math_goal: Object.freeze({
    project_id: 'projectId',
    new_main: 'newMain',
  }),
  math_proof_refinement: Object.freeze({
    project_id: 'projectId',
    plan_id: 'planId',
    content_hash: 'contentHash',
    base_artifact_id: 'baseArtifactId',
    artifact_id: 'baseArtifactId',
    branch_id: 'branchId',
    task_id: 'taskId',
    fact_ids: 'factIds',
    to_status: 'toStatus',
    worker_task: 'workerTask',
    run_id: 'runId',
    timeout_seconds: 'timeoutSeconds',
    task_budget: 'taskBudget',
    candidate_root_fact_ids: 'factIds',
    candidateRootFactIds: 'factIds',
    concluding_fact_id: 'concludingFactId',
    replacement_map: 'replacementMap',
    target_statement: 'targetStatement',
    suspect_fact_ids: 'factIds',
    suspectFactIds: 'factIds',
    confirm_revoke: 'confirmRevoke',
    idempotency_key: 'idempotencyKey',
  }),
  math_research: Object.freeze({
    run_id: 'runId',
    fact_id: 'factId',
    operator_profile: 'operatorProfile',
    worker_task: 'workerTask',
    timeout_seconds: 'timeoutSeconds',
    tool_mode: 'toolMode',
  }),
  math_verification_report: Object.freeze({
    verificationReport: 'verification_report',
    repairHints: 'repair_hints',
  }),
  math_paper: Object.freeze({
    paper_id: 'paperId',
    project_id: 'projectId',
    proposal_id: 'proposalId',
    base_artifact_id: 'baseArtifactId',
    branch_name: 'branchName',
    include_archived: 'includeArchived',
    auto_draft: 'autoDraft',
    revision_scope: 'revisionScope',
    waive_issues: 'waiveIssues',
    confirm_micro_edit: 'confirmMicroEdit',
    idempotency_key: 'idempotencyKey',
  }),
  paper_source_graph: Object.freeze({
    project_id: 'projectId',
    fact_id: 'factId',
    fact_ids: 'factIds',
    anchor_id: 'anchorId',
    artifact_id: 'artifactId', proof_id: 'proofId',
  }),
  paper_source_memory: Object.freeze({
    project_id: 'projectId',
  }),
  paper_file: Object.freeze({
    start_line: 'startLine',
    end_line: 'endLine',
    line_numbers: 'lineNumbers',
    old_text: 'oldText',
    new_text: 'newText',
  }),
  paper_dispatch: Object.freeze({
    run_id: 'runId',
    fact_ids: 'factIds',
    author_response: 'authorResponse',
    revision_scope: 'revisionScope',
    parallel_group: 'parallelGroup',
    source_project_id: 'sourceProjectId',
    source_artifact_id: 'sourceArtifactId',
    change_category: 'changeCategory',
    target_fact_ids: 'targetFactIds',
    candidate_argument: 'candidateArgument',
    affected_sections: 'affectedSections',
    suggested_scope: 'suggestedScope',
    idempotency_key: 'idempotencyKey',
  }),
  paper_deliver: Object.freeze({
    revision_scope: 'revisionScope',
    waive_issues: 'waiveIssues',
    confirm_micro_edit: 'confirmMicroEdit',
    stale_diff_summary: 'staleDiffSummary',
  }),
  paper_ledger_update: Object.freeze({
    no_external_refs_needed: 'noExternalRefsNeeded',
    audit_verdict: 'auditVerdict',
    audit_summary: 'auditSummary',
    audit_issues: 'auditIssues',
  }),
});

// Read-only integer limit clamping (prevents harmless "limit: 200" errors on read queries).
const READ_LIMIT_CLAMPS = Object.freeze({
  search_arxiv_theorems: Object.freeze({ num_results: [1, 100] }),
});

const STRING_ARRAY_FIELDS = new Set([
  'factIds', 'runIds', 'referenceProjectIds',
]);

const INT_FIELDS = new Set([
  'limit', 'offset', 'depth', 'num_results',
  'timeoutSeconds', 'round', 'startLine', 'endLine',
]);

function coerceNumericString(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  if (/^\d+$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isSafeInteger(num)) return num;
  }
  return value;
}

function dedupeStrings(arr) {
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    if (typeof item === 'string') {
      if (!seen.has(item)) { seen.add(item); out.push(item); }
    } else {
      out.push(item);
    }
  }
  return out;
}

/**
 * Normalize a model tool input into a fresh shallow copy.
 * Never mutates the original input; preserves all security/spoof keys so downstream
 * validation still rejects them cleanly.
 */
export function normalizeToolInput(toolName, raw, { properties, coerceTypes = true } = {}) {
  if (!plain(raw)) return raw;
  if (Object.hasOwn(researchOperations, toolName)) toolName = researchOperations[toolName];
  const aliases = TOOL_ALIASES[toolName];
  const declared = key => !properties || Object.hasOwn(properties, key);
  const out = {};

  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (rawVal === undefined) continue;
    // Never rewrite spoof/identity keys except legitimate tool-owned fields
    if (SPOOF_KEYS.has(rawKey) && !(toolName === 'math_research' && rawKey === 'role')) {
      out[rawKey] = rawVal;
      continue;
    }
    const key = aliases && Object.hasOwn(aliases, rawKey) && declared(aliases[rawKey]) ? aliases[rawKey] : rawKey;
    if (key !== rawKey && Object.hasOwn(raw, key) && raw[key] !== undefined && raw[key] !== null) {
      // Explicit canonical key wins if both were supplied with equal values; keep both if conflicting so validator rejects.
      if (rawVal != null && JSON.stringify(raw[key]) !== JSON.stringify(rawVal)) out[rawKey] = rawVal;
      continue;
    }
    if (Object.hasOwn(out, key) && out[key] != null) {
      if (rawVal == null || JSON.stringify(rawVal) === JSON.stringify(out[key])) continue;
      out[rawKey] = rawVal;
      continue;
    }
    out[key] = rawVal;
  }

  // Normalize math_verification_report harmless quirks (auto-fill empty repair_hints on correct; strip reportPath/filePath)
  if (toolName === 'math_verification_report') {
    if (out.verdict === 'correct' && (out.repair_hints === undefined || out.repair_hints === null)) {
      out.repair_hints = '';
    }
    // Strict providers fill optional fields with null. Keep the stored issue shape canonical.
    if (plain(out.verification_report)) {
      const report = { ...out.verification_report };
      out.verification_report = report;
      for (const key of ['critical_errors', 'gaps']) if (Array.isArray(report[key])) {
        report[key] = report[key].map(item => {
          if (!plain(item) || item.reason !== null) return item;
          const { reason, ...issue } = item;
          return issue;
        });
      }
    }
    if (Object.hasOwn(out, 'reportPath') && typeof out.reportPath === 'string') delete out.reportPath;
    if (Object.hasOwn(out, 'filePath') && typeof out.filePath === 'string') delete out.filePath;
  }

  // Normalize string-array fields (single string -> [string], dedupe)
  for (const field of STRING_ARRAY_FIELDS) {
    if (coerceTypes && typeof out[field] === 'string' && out[field].trim()) {
      out[field] = [out[field].trim()];
    } else if (Array.isArray(out[field])) {
      out[field] = dedupeStrings(out[field]);
    }
  }

  // Coerce numeric strings & clamp read-only limits
  const clamps = READ_LIMIT_CLAMPS[toolName] || null;
  for (const field of INT_FIELDS) {
    if (!Object.hasOwn(out, field)) continue;
    if (coerceTypes) out[field] = coerceNumericString(out[field]);
    if (clamps && Object.hasOwn(clamps, field) && Number.isInteger(out[field])) {
      const [min, max] = clamps[field];
      if (out[field] > max) out[field] = max;
      else if (out[field] < min && out[field] > 0) out[field] = min;
    }
  }

  return out;
}
