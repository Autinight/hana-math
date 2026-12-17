// Expected public registrations, independent of the registrars under test.
export const graphWrites = ['fact_prune', 'fact_unprune'];
export const graphReads = ['fact_closure', 'fact_diff', 'fact_prune_preview', 'fact_frontier', 'fact_pruned_search'];

const common = [
  'math_research', 'gm_add', 'math_worker_context', 'gm_search', 'gm_recent', 'gm_get',
  'fact_graph_map', 'graph_neighbors', 'math_subgoal_read', 'math_subgoal', 'math_reference_read',
  'math_explore', 'fact_submit', 'fact_search', 'fact_get', 'fact_revoke', ...graphWrites, ...graphReads,
  'search_arxiv_theorems', 'math_assign', 'math_local_memory', 'math_worker_handoff', 'math_verification_report', 'math_material_read',
];
const scoped = [
  'math_coverage_report', 'math_timed_assign', 'math_timed_subgoal', 'math_timed_memory',
  'math_branch_context', 'math_branch_memory', 'branch_fact_submit', 'branch_fact_graph_map', 'branch_graph_neighbors',
];

export const standaloneResearchTools = [...common, ...scoped];
export const projectResearchTools = [
  'math_team_main', 'math_team_goal', 'math_team_subgoal', 'math_child_subgoal', 'math_team_explore', 'math_staffing', 'math_researcher',
  ...common,
  'math_project', 'math_legacy_workers', 'math_project_main', 'math_goal', 'math_goal_main',
  'math_proof_refinement', 'math_refiner', 'math_team_refinement',
  ...scoped,
];
