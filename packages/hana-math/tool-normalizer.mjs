// Deterministic, zero-side-effect input normalization and self-healing error helpers
// for Hana Math model tools. Runs before strict validation so harmless LLM formatting
// quirks (numeric strings, oversized read limits, single-item arrays) succeed
// while security/identity/mathematical invariants stay strictly enforced.

import { isProxy } from 'node:util/types';
import { researchOperations } from './research-bindings.mjs';

const plain = (v) => v !== null && typeof v === 'object' && !isProxy(v) && !Array.isArray(v)
  && [null, Object.prototype].includes(Object.getPrototypeOf(v));

export const SPOOF_KEYS = new Set([
  'sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId',
  'scope', 'role', 'cwd', 'readOnly', 'budget',
]);

export const MAIN_TOOLS = new Set(['search_arxiv_theorems']);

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
    restart_authorization: 'restartAuthorization',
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
 * Normalize a model tool input object in place (returns a fresh shallow clone).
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
    if (field === 'predecessors') continue;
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

const TOOL_EXAMPLES = Object.freeze({
  fact_get: { factId: '0123456789abcdef' },
  fact_search: { query: 'compactness lemma', limit: 10 },
  fact_submit: { title: 'Lemma', statement: '...', proof: '...', predecessors: ['0123456789abcdef'] },
  fact_revoke: { action: 'preview', factId: '0123456789abcdef' },
  fact_graph: { action: 'map' },
  math_reference_read: { action: 'list' },
  math_material_read: { path: 'PROBLEM.md' },
  math_verification_report: {
    verification_report: { summary: 'Valid.', critical_errors: [], gaps: [] },
    verdict: 'correct',
    repair_hints: '',
  },
  search_arxiv_theorems: { query: 'Green-Griffiths jet differentials', num_results: 10 },
  math_goal: { action: 'status', projectId: 'project-...' },
  math_project: { action: 'status', projectId: 'project-...' },
});

const ACTION_EXAMPLES = Object.freeze({
  math_project: Object.freeze({
    create: {
      action: 'create',
      title: 'Project Title',
      problem: 'Full mathematical problem statement...', startGoal: false,
      operatorProfile: 'Keep the notation used in the original problem.',
    },
    stop: { action: 'stop', projectId: 'project-...', researcher: 'Iris' },
    recheck: { action: 'recheck', projectId: 'project-...', researcher: 'Iris', runId: 'run-...' },
    status: { action: 'status', projectId: 'project-...' },
    list: { action: 'list' },
    doctor: { action: 'doctor', projectId: 'project-...' },
    result: { action: 'result', projectId: 'project-...', limit: 20 },
    graph: { action: 'graph', projectId: 'project-...' },
    reconcile_runs: { action: 'reconcile_runs', projectId: 'project-...', mode: 'inspect' },
    verification_reads: { action: 'verification_reads', projectId: 'project-...', runId: 'run-...', submissionId: 'sub-...' },
    resume_setup: { action: 'resume_setup', projectId: 'project-...' },
    dashboard_snapshot: { action: 'dashboard_snapshot', projectId: 'project-...' },
    dashboard_overview: { action: 'dashboard_overview', projectId: 'project-...' },
    dashboard_follow: { action: 'dashboard_follow', projectId: 'project-...' },
    dashboard_unfollow: { action: 'dashboard_unfollow', projectId: 'project-...' },
    ipc_usage: { action: 'ipc_usage', projectId: 'project-...' },
    set_research_mode: { action: 'set_research_mode', projectId: 'project-...', researchMode: 'focused' },
    attach_reference: { action: 'attach_reference', projectId: 'project-...', referenceProjects: ['project-ref'] },
    detach_reference: { action: 'detach_reference', projectId: 'project-...', referenceProjectIds: ['project-ref'] },
    finalize: { action: 'finalize', projectId: 'project-...', factIds: ['0123456789abcdef'] },
    summary: { action: 'summary', projectId: 'project-...' },
    summary_status: { action: 'summary_status', projectId: 'project-...', reportId: 'report-00000000-0000-0000-0000-000000000000' },
    summary_result: { action: 'summary_result', projectId: 'project-...', reportId: 'report-00000000-0000-0000-0000-000000000000' },
    summary_stop: { action: 'summary_stop', projectId: 'project-...', reportId: 'report-00000000-0000-0000-0000-000000000000' },
    operator_read: { action: 'operator_read' },
    operator_save: { action: 'operator_save', answers: { language: 'English' } },
  }),
  math_goal: Object.freeze({
    status: { action: 'status', projectId: 'project-...' },
    start: { action: 'start', projectId: 'project-...', authorized: true },
    resume: { action: 'resume', projectId: 'project-...' },
    pause: { action: 'pause', projectId: 'project-...' },
    stop: { action: 'stop', projectId: 'project-...' },
  }),
  math_proof_refinement: Object.freeze({
    branch_list: { action: 'branch_list', projectId: 'project-...' },
    branch_get: { action: 'branch_get', projectId: 'project-...', branchId: 'rb-...' },
    task_list: { action: 'task_list', projectId: 'project-...', branchId: 'rb-...' },
    task_get: { action: 'task_get', projectId: 'project-...', taskId: 'rt-...' },
    context_layer: { action: 'context_layer', projectId: 'project-...', branchId: 'rb-...', layer: 'L0' },
    stop_worker: { action: 'stop_worker', projectId: 'project-...', taskId: 'rt-...' },
    resolve_error: { action: 'resolve_error', projectId: 'project-...', branchId: 'rb-...', outcome: 'no_error', reason: 'Independent re-check confirmed original step.' },
  }),
});

/** Attach concise self-healing example to invalid-input tool errors so the model recovers in 1 step. */
export function exampleForTool(toolName, action = null) {
  const name = toolName;
  const byAction = action && ACTION_EXAMPLES[name]?.[action];
  const example = byAction || TOOL_EXAMPLES[name] || null;
  return example ? structuredClone(example) : null;
}
