import { fileURLToPath } from 'node:url';
import { createContextStore } from './context-service.mjs';
import { readWorkerAssignment } from './worker-context.mjs';
import { readPages } from './read-pages.mjs';

export const MATERIAL_READ = 'math_material_read';
export const predecessorPath = factId => `facts/${factId}.md`;
const bundle = createContextStore(fileURLToPath(new URL('.', import.meta.url)));
const project = ['PROBLEM.md', 'OPERATOR.md'];
const workspace = [...project, 'CONTEXT.md', 'PATHS.json'];
const withTask = [...workspace, 'TASK.md'];
const review = ['STATEMENT.md', 'PROOF.md'];
const files = {
  main: workspace,
  planning: withTask,
  worker: withTask,
  branch: project,
  refiner: ['REFINEMENT_BRIEF.md'],
  verifier: review,
  coverage: [...review, 'DEFINITIONS.json'],
};

// The caller supplies a live binding. Model paths select an entry, never a root.
export function readMaterial(store, binding, args, recheck) {
  const { role, projectId, sessionId, cwd } = binding;
  const scope = binding.refinement ? 'branch' : binding.planning ? 'planning' : role;
  if (role === 'verifier' && binding.objectiveId) throw Object.assign(new Error('Use verifier_fact_get for verified statements.'), { code: 'ROLE_DENIED' });
  const allowedFiles = binding.objectiveId && role === 'worker' ? project : files[scope];
  const { path } = args;
  return readPages([MATERIAL_READ, projectId, sessionId, scope], args, async () => {
    let bytes;
    const workspaceFile = path.replace(/^\.\//, '');
    if (allowedFiles.includes(workspaceFile)) {
      if (role === 'worker' && workspaceFile === 'TASK.md') {
        const { task } = await readWorkerAssignment(store, binding);
        return { path, content: task };
      }
      bytes = await store.readWorkspace(cwd, workspaceFile);
    } else if (role === 'verifier' && (path === 'glossary.json'
      || binding.predecessors?.some(id => path === predecessorPath(id)))) {
      bytes = await store.read(`context/projects/${projectId}/shared/fact_graph/${path}`);
    } else if ((role === 'main' || role === 'worker') && (path === 'skills' || path.startsWith('skills/'))) {
      const root = `roles/${role}`;
      const card = await bundle.readJson(`${root}/card.json`);
      const skills = card.skills.bundles.flatMap(group => group.skills.map(folder => `${folder}/SKILL.md`));
      if (path === 'skills') return { path, skills };
      if (skills.includes(path)) bytes = await bundle.read(`${root}/${path}`);
    }
    if (!bytes) throw Object.assign(new Error('This file is outside the assigned materials.'), { code: 'ROLE_DENIED' });
    return { path, content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
  }, recheck);
}
