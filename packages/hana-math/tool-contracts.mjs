export const sessionFileId = { type: 'string', minLength: 1, maxLength: 256, pattern: '^[A-Za-z0-9_-][A-Za-z0-9_.:-]*$' };

export const localMemoryActions = Object.freeze(['read', 'append', 'search']);
export const subgoalReadActions = Object.freeze(['list', 'get']);

export const memoryKinds = Object.freeze([
  'conclusion', 'example', 'counterexample', 'proof_attempt',
  'dead_end', 'direction', 'obstacle', 'master_guidance', 'elaboration',
]);

export const teamBase = Object.freeze({
  math_team_main: 'math_project_main', math_team_goal: 'math_goal_main',
  math_team_subgoal: 'math_subgoal', math_child_subgoal: 'math_subgoal', math_team_explore: 'math_explore',
});
