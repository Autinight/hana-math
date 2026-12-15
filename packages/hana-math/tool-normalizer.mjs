// Deterministic, zero-side-effect input normalization and self-healing error helpers
// for Hana Math model tools. Runs before strict validation so harmless LLM formatting
// quirks (snake_case vs camelCase, "W1" vs "worker-1", "auto" thinkingLevel, numeric
// strings, oversized read limits, single-item arrays, omitted empty repair_hints)
// succeed cleanly while security/identity/mathematical invariants stay strictly enforced.

import { isProxy } from 'node:util/types';

const plain = (v) => v !== null && typeof v === 'object' && !isProxy(v) && !Array.isArray(v)
  && [null, Object.prototype].includes(Object.getPrototypeOf(v));

export const SPOOF_KEYS = new Set([
  'sessionId', 'sessionPath', 'agentId', 'callToken', 'ownerPluginId',
  'scope', 'role', 'cwd', 'readOnly', 'budget',
]);

export const MAIN_TOOLS = new Set([
  'gm_add', 'gm_search', 'gm_recent', 'gm_get',
  'fact_search', 'fact_get', 'fact_revoke', 'fact_prune', 'fact_unprune',
  'fact_graph_map', 'graph_neighbors', 'fact_closure', 'fact_diff', 'fact_prune_preview',
  'fact_frontier', 'fact_pruned_search', 'math_subgoal', 'math_subgoal_read',
  'math_reference_read', 'math_explore', 'search_arxiv_theorems',
]);

// Canonical key aliases per tool (only applied when the target canonical key is valid for that tool).
const TOOL_ALIASES = Object.freeze({
  fact_get: Object.freeze({ factId: 'fact_id', id: 'fact_id' }),
  fact_revoke: Object.freeze({ factId: 'fact_id', id: 'fact_id' }),
  fact_prune: Object.freeze({ factIds: 'fact_ids', replacedBy: 'replaced_by' }),
  fact_unprune: Object.freeze({ factIds: 'fact_ids' }),
  fact_closure: Object.freeze({ factIds: 'fact_ids', fact_id: 'fact_ids', factId: 'fact_ids' }),
  fact_diff: Object.freeze({ leftIds: 'left', left_ids: 'left', rightIds: 'right', right_ids: 'right' }),
  fact_prune_preview: Object.freeze({ factIds: 'fact_ids', fact_id: 'fact_ids', factId: 'fact_ids' }),
  fact_pruned_search: Object.freeze({ q: 'query' }),
  fact_submit: Object.freeze({
    sourceId: 'source_id',
    externalRefs: 'external_refs',
    glossaryIntroduces: 'glossary_introduces',
    glossary: 'glossary_introduces',
  }),
  search_arxiv_theorems: Object.freeze({ numResults: 'num_results', limit: 'num_results' }),
  fact_graph_map: Object.freeze({ includeSolvedSubgoals: 'include_solved_subgoals' }),
  graph_neighbors: Object.freeze({
    anchor_id: 'anchorId',
    subgoalId: 'anchorId',
    subgoal_id: 'anchorId',
    factId: 'anchorId',
    fact_id: 'anchorId',
    includeFolded: 'include_folded',
    includeVerified: 'include_verified',
  }),
  gm_search: Object.freeze({
    limitPerKind: 'limit_per_kind',
    limit: 'limit_per_kind',
    includeFolded: 'include_folded',
    includeVerified: 'include_verified',
  }),
  gm_recent: Object.freeze({
    beforeId: 'before_id',
    subgoalId: 'subgoal',
    subgoal_id: 'subgoal',
    includeFolded: 'include_folded',
    includeVerified: 'include_verified',
  }),
  gm_get: Object.freeze({ entryId: 'id', entry_id: 'id', findingId: 'id', finding_id: 'id' }),
  math_assign: Object.freeze({
    worker_id: 'workerId',
    subgoal_id: 'subgoalId',
    subgoal: 'subgoalId',
    thinking_level: 'thinkingLevel',
    display_title: 'displayTitle',
    idempotency_key: 'idempotencyKey',
  }),
  math_worker: Object.freeze({
    project_id: 'projectId',
    worker_id: 'workerId',
    subgoal_id: 'subgoalId',
    subgoal: 'subgoalId',
    thinking_level: 'thinkingLevel',
    display_title: 'displayTitle',
    timeout_seconds: 'timeoutSeconds',
  }),
  math_subgoal: Object.freeze({
    subgoal_id: 'subgoalId',
    fact_ids: 'factIds',
    depends_on_fact_ids: 'dependsOnFactIds',
    depends_on_subgoal_ids: 'dependsOnSubgoalIds',
    extra_seed_fact_ids: 'extraSeedFactIds',
    max_rounds: 'maxRounds',
    max_automatic_continues: 'maxAutomaticContinues',
    add_continues: 'addContinues',
    add_max_rounds: 'addMaxRounds',
  }),
  math_subproject: Object.freeze({
    subgoal_id: 'subgoalId',
    fact_ids: 'factIds',
    extra_seed_fact_ids: 'extraSeedFactIds',
    max_rounds: 'maxRounds',
    max_automatic_continues: 'maxAutomaticContinues',
    add_continues: 'addContinues',
    add_max_rounds: 'addMaxRounds',
  }),
  math_subgoal_read: Object.freeze({
    subgoal_id: 'subgoalId',
    id: 'subgoalId',
  }),
  math_project: Object.freeze({
    project_id: 'projectId',
    worker_id: 'workerId',
    run_id: 'runId',
    run_ids: 'runIds',
    fact_id: 'factId',
    fact_ids: 'factIds',
    submission_id: 'submissionId',
    report_id: 'reportId',
    paper_id: 'paperId',
    max_rounds: 'maxRounds',
    start_goal: 'startGoal',
    research_mode: 'researchMode',
    operator_profile: 'operatorProfile',
    worker_policy: 'workerPolicy',
    worker_labels: 'workerLabels',
    enabled_worker_ids: 'enabledWorkerIds',
    workerNames: 'workerLabels',
    worker_names: 'workerLabels',
    thinking_level: 'thinkingLevel',
    timeout_seconds: 'timeoutSeconds',
    reference_projects: 'referenceProjects',
    reference_project_ids: 'referenceProjectIds',
    idempotency_key: 'idempotencyKey',
  }),
  math_project_main: Object.freeze({
    project_id: 'projectId',
    worker_id: 'workerId',
    fact_id: 'factId',
    thinking_level: 'thinkingLevel',
    timeout_seconds: 'timeoutSeconds',
  }),
  math_worker_handoff: Object.freeze({
    factIds: 'fact_ids',
    fact_id: 'fact_ids',
    factId: 'fact_ids',
    reason: 'summary',
    note: 'summary',
  }),
  math_goal: Object.freeze({
    project_id: 'projectId',
    goal_id: 'goalId',
    fact_ids: 'factIds',
    control_at: 'controlAt',
    audit_at: 'auditAt',
    new_main: 'newMain',
    max_automatic_continues: 'maxAutomaticContinues',
    restart_authorization: 'restartAuthorization',
  }),
  math_goal_main: Object.freeze({
    project_id: 'projectId',
    goal_id: 'goalId',
    fact_ids: 'factIds',
    control_at: 'controlAt',
    audit_at: 'auditAt',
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
    search_kind: 'searchKind',
    worker_id: 'workerId',
    worker_task: 'workerTask',
    run_id: 'runId',
    timeout_seconds: 'timeoutSeconds',
    thinking_level: 'thinkingLevel',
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
  math_explore: Object.freeze({
    explore_id: 'exploreId',
    subgoal_id: 'subgoalId',
    thinking_level: 'thinkingLevel',
    timeout_seconds: 'timeoutSeconds',
  }),
  math_reference_read: Object.freeze({
    project_id: 'projectId',
    fact_id: 'factId',
    anchor_id: 'anchorId',
    before_id: 'beforeId',
    limit_per_kind: 'limitPerKind',
    subgoal_id: 'subgoal',
    subgoalId: 'subgoal',
    include_solved_subgoals: 'includeSolvedSubgoals',
    include_folded: 'includeFolded',
    include_verified: 'includeVerified',
  }),
  math_research: Object.freeze({
    run_id: 'runId',
    fact_id: 'factId',
    operator_profile: 'operatorProfile',
    worker_task: 'workerTask',
    timeout_seconds: 'timeoutSeconds',
    tool_mode: 'toolMode',
  }),
  math_worker_context: Object.freeze({
    max_symbols: 'maxSymbols',
  }),
  math_verification_report: Object.freeze({
    verificationReport: 'verification_report',
    repairHints: 'repair_hints',
  }),
  math_paper: Object.freeze({
    paper_id: 'paperId',
    project_id: 'projectId',
    fact_ids: 'factIds',
    proposal_id: 'proposalId',
    base_artifact_id: 'baseArtifactId',
    branch_name: 'branchName',
    include_archived: 'includeArchived',
    include_subprojects: 'includeSubprojects',
    auto_draft: 'autoDraft',
    revision_scope: 'revisionScope',
    waive_issues: 'waiveIssues',
    confirm_micro_edit: 'confirmMicroEdit',
    idempotency_key: 'idempotencyKey',
  }),
  paper_source_graph: Object.freeze({
    paper_id: 'paperId',
    project_id: 'projectId',
    fact_id: 'factId',
    fact_ids: 'factIds',
    anchor_id: 'anchorId',
    include_solved_subgoals: 'includeSolvedSubgoals',
    include_folded: 'includeFolded',
    include_verified: 'includeVerified',
    expand_encapsulated: 'expandEncapsulated',
  }),
  paper_source_memory: Object.freeze({
    paper_id: 'paperId',
    project_id: 'projectId',
    before_id: 'beforeId',
    limit_per_kind: 'limitPerKind',
    subgoal_id: 'subgoalId',
    include_folded: 'includeFolded',
    include_verified: 'includeVerified',
  }),
  paper_file: Object.freeze({
    start_line: 'startLine',
    end_line: 'endLine',
    line_numbers: 'lineNumbers',
    old_text: 'oldText',
    new_text: 'newText',
  }),
  paper_dispatch: Object.freeze({
    paper_id: 'paperId',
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
  fact_search: Object.freeze({ limit: [1, 128] }),
  gm_search: Object.freeze({ limit_per_kind: [1, 128] }),
  gm_recent: Object.freeze({ limit: [1, 50] }),
  graph_neighbors: Object.freeze({ depth: [1, 2] }),
  search_arxiv_theorems: Object.freeze({ num_results: [1, 100] }),
  math_local_memory: Object.freeze({ limit: [1, 100] }),
  math_worker_context: Object.freeze({ maxSymbols: [1, 200] }),
  math_reference_read: Object.freeze({ limit: [1, 50], limitPerKind: [1, 25], depth: [1, 2] }),
});

const STRING_ARRAY_FIELDS = new Set([
  'predecessors', 'factIds', 'fact_ids', 'left', 'right', 'dependsOnFactIds', 'dependsOnSubgoalIds',
  'extraSeedFactIds', 'kinds', 'runIds', 'referenceProjectIds',
]);

const INT_FIELDS = new Set([
  'limit', 'limitPerKind', 'limit_per_kind', 'offset', 'depth', 'num_results', 'maxSymbols',
  'timeoutSeconds', 'maxRounds', 'workers', 'generation', 'controlAt', 'auditAt',
  'maxAutomaticContinues', 'addContinues', 'addMaxRounds', 'round', 'startLine', 'endLine',
]);

/** Coerce compact worker aliases ("W1".."W7", "worker_1".."worker_7") into "worker-1".."worker-7". */
export function normalizeWorkerIdValue(value) {
  if (typeof value !== 'string') return value;
  const trimmed = value.trim();
  const short = /^(?:w|worker_)([1-7])$/i.exec(trimmed);
  if (short) return `worker-${short[1]}`;
  return value;
}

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
export function normalizeToolInput(toolName, raw, { allowNativeProjectFields = true, coerceTypes = true } = {}) {
  if (!plain(raw)) return raw;
  const aliases = TOOL_ALIASES[toolName] || null;
  const out = {};

  for (const [rawKey, rawVal] of Object.entries(raw)) {
    if (rawVal === undefined) continue;
    // Never rewrite spoof/identity keys except legitimate tool-owned fields
    if (SPOOF_KEYS.has(rawKey) && !(toolName === 'math_research' && rawKey === 'role')) {
      out[rawKey] = rawVal;
      continue;
    }
    let key = aliases && Object.hasOwn(aliases, rawKey) ? aliases[rawKey] : rawKey;
    // Do not alias workerId/thinkingLevel into legacy non-project math_assign
    if (toolName === 'math_assign' && !allowNativeProjectFields && (key === 'workerId' || key === 'thinkingLevel' || key === 'subgoalId' || key === 'displayTitle')) {
      key = rawKey;
    }
    if (key !== rawKey && Object.hasOwn(raw, key) && raw[key] !== undefined && raw[key] !== null) {
      // Explicit canonical key wins if both were supplied with equal values; keep both if conflicting so validator rejects.
      if (JSON.stringify(raw[key]) !== JSON.stringify(rawVal)) out[rawKey] = rawVal;
      continue;
    }
    out[key] = rawVal;
  }

  // Normalize workerId aliases ("W1" -> "worker-1", "worker_2" -> "worker-2")
  if (Object.hasOwn(out, 'workerId') && (toolName !== 'math_assign' || allowNativeProjectFields)) {
    out.workerId = normalizeWorkerIdValue(out.workerId);
  }
  if (toolName === 'math_project' && Array.isArray(out.enabledWorkerIds)) {
    out.enabledWorkerIds = out.enabledWorkerIds.map(normalizeWorkerIdValue);
  }

  // Normalize thinkingLevel harmless defaults ("auto" | "default" | "" | null -> omit)
  if (Object.hasOwn(out, 'thinkingLevel') && ['math_assign', 'math_worker', 'math_project', 'math_explore'].includes(toolName)) {
    if (out.thinkingLevel === null || (typeof out.thinkingLevel === 'string' && /^(?:|auto|default)$/i.test(out.thinkingLevel.trim()))) {
      delete out.thinkingLevel;
    }
  }

  // Normalize fact_submit harmless optionals
  if (toolName === 'fact_submit') {
    if (out.intuition === null) delete out.intuition;
    if (typeof out.predecessors === 'string' && out.predecessors.trim()) out.predecessors = [out.predecessors.trim()];
    if (Array.isArray(out.predecessors)) out.predecessors = dedupeStrings(out.predecessors);
  }

  // Normalize math_subgoal_read harmless null optionals
  if (toolName === 'math_subgoal_read') {
    if (out.status === null) delete out.status;
    if (out.subgoalId === null) delete out.subgoalId;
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
  fact_get: { fact_id: '0123456789abcdef' },
  fact_search: { query: 'compactness lemma', limit: 10 },
  fact_submit: { statement: '...', proof: '...', predecessors: ['0123456789abcdef'] },
  fact_revoke: { fact_id: '0123456789abcdef', reason: 'Counterexample found' },
  fact_prune: { fact_ids: ['0123456789abcdef'], reason: 'Superseded by shorter direct proof', replaced_by: null },
  fact_unprune: { fact_ids: ['0123456789abcdef'], reason: 'Reusing pruned lemma on new branch' },
  fact_closure: { fact_ids: ['0123456789abcdef'] },
  fact_diff: { left: ['0123456789abcdef'], right: ['fedcba9876543210'] },
  fact_prune_preview: { fact_ids: ['0123456789abcdef'] },
  fact_frontier: {},
  fact_pruned_search: { query: 'curvature estimate', limit: 10 },
  gm_add: { kind: 'direction', claim: '...', links: { subgoal: 'sg-01' } },
  gm_recent: { limit: 10, kinds: ['direction', 'obstacle'] },
  gm_search: { query: 'curvature bound', limit_per_kind: 5 },
  gm_get: { id: '0123456789abcdef' },
  fact_graph_map: { include_solved_subgoals: false },
  graph_neighbors: { anchorId: 'sg-01', depth: 1 },
  math_assign: { task: 'Prove Lemma 2.1', workerId: 'worker-1', subgoalId: 'sg-01' },
  math_worker: { action: 'start', workerId: 'worker-1' },
  math_subgoal: { action: 'create', title: 'Lemma 2.1', description: '...' },
  math_subproject: { action: 'delegate', subgoalId: 'sg-01', brief: '...' },
  math_subgoal_read: { action: 'list' },
  math_explore: { action: 'spawn', task: 'Check counterexample for n=3', subgoalId: 'sg-01' },
  math_reference_read: { action: 'list' },
  math_local_memory: { action: 'read', limit: 20 },
  math_worker_context: { section: 'assignment' },
  math_worker_handoff: { status: 'completed', summary: 'Proved target lemma.', fact_ids: ['0123456789abcdef'] },
  math_verification_report: {
    verification_report: { summary: 'Valid.', critical_errors: [], gaps: [] },
    verdict: 'correct',
    repair_hints: '',
  },
  search_arxiv_theorems: { query: 'Green-Griffiths jet differentials', num_results: 10 },
  math_goal_main: { action: 'status', projectId: 'project-...' },
  math_goal: { action: 'status', projectId: 'project-...' },
  math_project_main: { action: 'status', projectId: 'project-...' },
  math_project: { action: 'status', projectId: 'project-...' },
});

const ACTION_EXAMPLES = Object.freeze({
  math_project_main: Object.freeze({
    worker_models: { action: 'worker_models', projectId: 'project-...', offset: 0, limit: 50 },
    start: { action: 'start', projectId: 'project-...', workerId: 'worker-1', model: { provider: 'openai', id: 'gpt-5.4' }, thinkingLevel: 'high' },
    stop: { action: 'stop', projectId: 'project-...', workerId: 'worker-1' },
    status: { action: 'status', projectId: 'project-...' },
    doctor: { action: 'doctor', projectId: 'project-...' },
    result: { action: 'result', projectId: 'project-...', limit: 20 },
  }),
  math_project: Object.freeze({
    create: {
      action: 'create',
      title: 'Project Title',
      problem: 'Full mathematical problem statement...',
      workers: 2,
      operatorProfile: 'Worker-1: deep proving (prefer gpt-5.4, xhigh). Worker-2: formal checks.',
    },
    worker_models: { action: 'worker_models', projectId: 'project-...', offset: 0, limit: 50 },
    start: { action: 'start', projectId: 'project-...', workerId: 'worker-1', model: { provider: 'openai', id: 'gpt-5.4' }, thinkingLevel: 'high' },
    stop: { action: 'stop', projectId: 'project-...', workerId: 'worker-1' },
    status: { action: 'status', projectId: 'project-...' },
    list: { action: 'list' },
    doctor: { action: 'doctor', projectId: 'project-...' },
    result: { action: 'result', projectId: 'project-...', limit: 20 },
    graph: { action: 'graph', projectId: 'project-...' },
    recheck: { action: 'recheck', projectId: 'project-...', workerId: 'worker-1', runId: 'run-...' },
    reconcile_runs: { action: 'reconcile_runs', projectId: 'project-...', mode: 'inspect' },
    verification_reads: { action: 'verification_reads', projectId: 'project-...', runId: 'run-...', submissionId: 'sub-...' },
    resume_setup: { action: 'resume_setup', projectId: 'project-...' },
    dashboard_snapshot: { action: 'dashboard_snapshot', projectId: 'project-...' },
    dashboard_overview: { action: 'dashboard_overview', projectId: 'project-...' },
    dashboard_follow: { action: 'dashboard_follow', projectId: 'project-...' },
    dashboard_unfollow: { action: 'dashboard_unfollow', projectId: 'project-...' },
    ipc_usage: { action: 'ipc_usage', projectId: 'project-...' },
    set_max_rounds: { action: 'set_max_rounds', projectId: 'project-...', maxRounds: 0 },
    set_research_mode: { action: 'set_research_mode', projectId: 'project-...', researchMode: 'focused' },
    configure_workers: { action: 'configure_workers', projectId: 'project-...', workers: 3, workerLabels: { 'worker-1': 'Main Prover', 'worker-3': 'Counterexample Scout' } },
    attach_reference: { action: 'attach_reference', projectId: 'project-...', referenceProjects: ['project-ref'] },
    detach_reference: { action: 'detach_reference', projectId: 'project-...', referenceProjectIds: ['project-ref'] },
    finalize: { action: 'finalize', projectId: 'project-...', factIds: ['0123456789abcdef'] },
    summary: { action: 'summary', projectId: 'project-...' },
    summary_status: { action: 'summary_status', projectId: 'project-...', reportId: 'report-00000000-0000-0000-0000-000000000000' },
    summary_result: { action: 'summary_result', projectId: 'project-...', reportId: 'report-00000000-0000-0000-0000-000000000000' },
    summary_stop: { action: 'summary_stop', projectId: 'project-...', reportId: 'report-00000000-0000-0000-0000-000000000000' },
    operator_read: { action: 'operator_read' },
    operator_save: { action: 'operator_save', answers: { worker_models: 'Worker-1: gpt-5.4 high' } },
  }),
  math_subgoal: Object.freeze({
    list: { action: 'list' },
    get: { action: 'get', subgoalId: 'sg-01' },
    create: { action: 'create', title: 'Lemma 2.1', description: '...' },
    update: { action: 'update', subgoalId: 'sg-01', description: '...' },
    solve: { action: 'solve', subgoalId: 'sg-01', factIds: ['0123456789abcdef'] },
    abandon: { action: 'abandon', subgoalId: 'sg-01', reason: 'Superseded by simpler route' },
    reopen: { action: 'reopen', subgoalId: 'sg-01', reason: 'Gap found in upstream fact' },
    delegate: { action: 'delegate', subgoalId: 'sg-01', brief: '...' },
    subproject_status: { action: 'subproject_status', subgoalId: 'sg-01' },
    subproject_message: { action: 'subproject_message', subgoalId: 'sg-01', message: '...' },
    subproject_merge: { action: 'subproject_merge', subgoalId: 'sg-01', factIds: ['0123456789abcdef'] },
    subproject_abort: { action: 'subproject_abort', subgoalId: 'sg-01', reason: '...' },
  }),
  math_subgoal_read: Object.freeze({
    list: { action: 'list' },
    get: { action: 'get', subgoalId: 'sg-01' },
  }),
  math_goal_main: Object.freeze({
    status: { action: 'status', projectId: 'project-...' },
    resume: { action: 'resume', projectId: 'project-...' },
    acknowledge: { action: 'acknowledge', projectId: 'project-...', goalId: 'goal-...', generation: 1, controlAt: 1 },
    wait: { action: 'wait', projectId: 'project-...', goalId: 'goal-...', generation: 1 },
    continue_work: { action: 'continue_work', projectId: 'project-...', goalId: 'goal-...', generation: 1 },
    pause: { action: 'pause', projectId: 'project-...' },
    stop: { action: 'stop', projectId: 'project-...' },
    complete: { action: 'complete', projectId: 'project-...', goalId: 'goal-...', generation: 1, factIds: ['0123456789abcdef'] },
  }),
  math_goal: Object.freeze({
    status: { action: 'status', projectId: 'project-...' },
    start: { action: 'start', projectId: 'project-...', authorized: true },
    resume: { action: 'resume', projectId: 'project-...' },
    pause: { action: 'pause', projectId: 'project-...' },
    stop: { action: 'stop', projectId: 'project-...' },
    complete: { action: 'complete', projectId: 'project-...', goalId: 'goal-...', generation: 1, factIds: ['0123456789abcdef'] },
  }),
  math_explore: Object.freeze({
    spawn: { action: 'spawn', task: 'Check counterexample for n=3', subgoalId: 'sg-01' },
    reply: { action: 'reply', exploreId: 'exp-01', task: 'Now test n=4' },
    status: { action: 'status', exploreId: 'exp-01' },
    list: { action: 'list' },
    result: { action: 'result', exploreId: 'exp-01' },
    stop: { action: 'stop', exploreId: 'exp-01' },
  }),
  math_local_memory: Object.freeze({
    read: { action: 'read', limit: 20 },
    search: { action: 'search', query: 'counterexample', limit: 10 },
    append: { action: 'append', text: 'Dead end: ...' },
  }),
  math_proof_refinement: Object.freeze({
    branch_create: { action: 'branch_create', projectId: 'project-...', baseArtifactId: 'pa-...', name: 'Direct proof', objective: 'Eliminate heavy intermediate lemma' },
    branch_list: { action: 'branch_list', projectId: 'project-...' },
    branch_get: { action: 'branch_get', projectId: 'project-...', branchId: 'rb-...' },
    import_facts: { action: 'import_facts', projectId: 'project-...', branchId: 'rb-...', factIds: ['0123456789abcdef'] },
    task_create: { action: 'task_create', projectId: 'project-...', branchId: 'rb-...', type: 'bypass', objective: 'Bypass intermediate lemma', constraints: { forbidFactIds: ['0123456789abcdef'] } },
    task_list: { action: 'task_list', projectId: 'project-...', branchId: 'rb-...' },
    task_get: { action: 'task_get', projectId: 'project-...', taskId: 'rt-...' },
    task_transition: { action: 'task_transition', projectId: 'project-...', taskId: 'rt-...', toStatus: 'running', reason: 'Start refinement' },
    context_layer: { action: 'context_layer', projectId: 'project-...', branchId: 'rb-...', layer: 'L0' },
    branch_memory_add: { action: 'branch_memory_add', projectId: 'project-...', branchId: 'rb-...', kind: 'insight', claim: 'Direct bound avoids spectral lemma' },
    run_worker: { action: 'run_worker', projectId: 'project-...', branchId: 'rb-...', taskId: 'rt-...', workerTask: 'Prove target directly from base lemma.' },
    stop_worker: { action: 'stop_worker', projectId: 'project-...', taskId: 'rt-...' },
    prepare_review: { action: 'prepare_review', projectId: 'project-...', branchId: 'rb-...', taskId: 'rt-...', factIds: ['0123456789abcdef'], commentary: 'Eliminates heavy intermediate lemma.' },
    report_error: { action: 'report_error', projectId: 'project-...', branchId: 'rb-...', factIds: ['0123456789abcdef'], reason: 'Suspected sign gap in lemma 2.' },
    resolve_error: { action: 'resolve_error', projectId: 'project-...', branchId: 'rb-...', outcome: 'no_error', reason: 'Independent re-check confirmed original step.' },
  }),
});

/** Attach concise self-healing example to invalid-input tool errors so the model recovers in 1 step. */
export function exampleForTool(toolName, action = null) {
  const byAction = action && ACTION_EXAMPLES[toolName]?.[action];
  const example = byAction || TOOL_EXAMPLES[toolName] || null;
  return example ? structuredClone(example) : null;
}
