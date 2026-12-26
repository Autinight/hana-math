// Independent expectations for the public registration and selection contracts.
const facts = ['fact_submit', 'fact_search', 'fact_get', 'verifier_fact_get'];
const control = ['math_research', 'search_arxiv_theorems', 'math_verification_report'];
export const standaloneResearchTools = [...facts, 'math_material_read', ...control, 'math_coverage_report'];
export const projectResearchTools = [
  'main_objective', 'worker_objective', 'team', 'goal', 'research_mode', 'main_project_notes', 'worker_project_notes',
  'main_objective_notes', 'worker_objective_notes', 'leader_objective_notes', 'main_objective_memory',
  'worker_objective_memory', 'objective_report', ...facts, 'main_fact_graph', 'worker_fact_graph', 'refiner_fact_graph',
  'fact_prune', 'fact_revoke', 'math_material_read', 'math_reference_read', 'math_staffing', 'math_researcher',
  ...control, 'math_project', 'math_goal', 'math_proof_refinement', 'math_team_refinement', 'math_coverage_report',
];
