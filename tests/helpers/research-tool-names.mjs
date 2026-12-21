// Expected public registrations, independent of the registrars under test.
const common = [
  'math_research', 'gm_add', 'math_worker_context', 'gm_search', 'gm_recent', 'gm_get',
  'fact_graph_map', 'graph_neighbors', 'math_subgoal_read', 'math_reference_read',
  'fact_submit', 'fact_search', 'fact_get', 'fact_revoke',
  'search_arxiv_theorems', 'math_worker_handoff', 'math_verification_report', 'math_material_read',
];
const scoped = [
  'math_coverage_report', 'math_timed_assign', 'math_timed_subgoal', 'math_timed_memory',
  'math_branch_context', 'math_branch_memory', 'branch_fact_submit', 'branch_fact_graph_map', 'branch_graph_neighbors',
];

export const standaloneResearchTools = [...common, ...scoped];
export const projectResearchTools = [
  'objective', 'team', 'goal', 'project_notes', 'main_objective_notes', 'main_objective_memory',
  'worker_objective', 'research_mode', 'worker_project_notes', 'objective_notes', 'leader_objective_notes',
  'objective_memory', 'objective_report', 'objective_fact_search', 'objective_fact_get', 'objective_reference_read',
  'fact_graph', 'objective_fact_prune', 'objective_fact_revoke', 'worker_fact_graph', 'objective_fact_submit',
  'main_material_read', 'worker_material_read', 'verifier_material_read', 'math_staffing', 'math_researcher',
  ...common,
  'math_project', 'math_goal', 'math_proof_refinement', 'math_team_refinement',
  ...scoped,
];
