import { ARTIFACT_ID_RE, FAMILY_ID_RE } from '../proof/records.mjs';
import { check, fields, isProjectSuperseded, json, object, text } from './primitives.mjs';
import { originalProblem } from './succession.mjs';

const preview = value => value.replace(/\s+/g, ' ').trim().slice(0, 160).replace(/[\uD800-\uDBFF]$/, '');
const matches = (query, ...values) => !query || values.some(v => v?.toLowerCase().includes(query));
const familyKey = artifact => artifact?.artifactFamilyId ?? 'project';

function rootsOf(artifact) {
  const facts = new Map(artifact.facts.map(fact => [fact.factId, fact]));
  return artifact.rootFactIds.map(id => {
    const fact = facts.get(id);
    check(fact && typeof fact.statement === 'string' && typeof fact.proof === 'string', 'PROOF_ARTIFACT_INVALID_RECORD');
    const { factId, title, statement, proof } = fact;
    return { factId, title: title ?? null, statement, proof };
  });
}

// Visibility follows the family through refinement. Display text describes one
// pinned proof, so moving the pointer cannot attach it to a different theorem.
export function createResearchLibrary({
  projects, store, location, get, track, proofArtifacts, getGoals, openForBusiness,
  authorize, externalCaller, directorAccess,
}) {
  const records = new Map();
  const file = p => location(p, 'library.json');
  async function load() {
    for (const p of projects.values()) {
      try {
        const entries = await store.readJson(file(p));
        check(object(entries) && Object.entries(entries).every(([key, value]) =>
          (key === 'project' || FAMILY_ID_RE.test(key) || ARTIFACT_ID_RE.test(key)) && object(value)
          && (value.archived === undefined || typeof value.archived === 'boolean')
          && ['title', 'description', 'dossier'].every(field => value[field] === undefined || typeof value[field] === 'string')),
        'PROJECT_RECORD_INVALID');
        records.set(p.meta.projectId, entries);
      } catch (error) {
        if (error.code !== 'ENOENT') records.set(p.meta.projectId, null);
      }
    }
  }
  function entries(id) {
    const rows = records.get(id);
    check(rows !== null, 'PROJECT_RECORD_INVALID');
    return rows ?? {};
  }
  // An unreadable visibility record excludes just this project from discovery.
  // The library reports it as unavailable without interrupting running research.
  const isArchived = (id, key = 'project') => records.get(id) === null || records.get(id)?.[key]?.archived === true;
  const titleOf = p => entries(p.meta.projectId).project?.title || p.meta.title || p.meta.projectId;
  const eligible = p => p.meta.state === 'ready' && p.meta.lifecycle !== 'staging' && !p.meta.creatorRejected;
  function artifactRow(p, artifact, archive) {
    const { projectId, artifactId, artifactKind, artifactFamilyId, createdAt } = artifact;
    const sourceArchived = isArchived(projectId);
    const entry = entries(projectId)[artifactId];
    return {
      projectId, artifactId, artifactKind, archived: isArchived(projectId, artifactFamilyId),
      title: entry?.title || artifact.title || artifactId, createdAt,
      sourceArchived, ...(!sourceArchived || archive ? { sourceTitle: titleOf(p) } : {}),
    };
  }
  async function projectRow(p, detail = false) {
    const { projectId } = p.meta;
    const entry = entries(projectId).project;
    const goals = getGoals();
    if (goals.peekState(projectId)?.historicalDeferred) await goals.prepareProject(projectId);
    const goal = goals.peekState(projectId);
    const state = isProjectSuperseded(p.meta) ? 'superseded' : goal?.state ?? 'unmanaged';
    const original = originalProblem(await store.readJson(location(p, 'input.json')));
    const description = entry?.description || original;
    return {
      projectId, title: titleOf(p), archived: isArchived(projectId), state,
      updatedAt: goal?.updatedAt ?? p.meta.updatedAt ?? p.meta.createdAt ?? null,
      brief: preview(description),
      ...(detail && { description, ...(entry?.description && { original }), dossier: entry?.dossier ?? '' }),
    };
  }

  async function list({ archived = false, query = '' }, allow) {
    const q = query.trim().toLowerCase();
    const rows = [], artifacts = [], guards = [];
    let unavailable = false;
    for (const p of projects.values()) {
      if (!eligible(p)) continue;
      const guard = await allow(p);
      if (!guard) continue;
      guards.push(guard);
      const { projectId } = p.meta;
      let found = false;
      try {
        const edits = entries(projectId);
        for (const artifact of await proofArtifacts.libraryEntries(projectId)) {
          if (isArchived(projectId, artifact.artifactFamilyId) !== archived) continue;
          const row = artifactRow(p, artifact, archived);
          if (!matches(q, projectId, row.artifactId, row.title, row.sourceTitle,
            row.artifactKind === 'goal_proof' ? '原题证明' : '独立成果', edits[row.artifactId]?.description)) {
            const roots = rootsOf(await artifact.read());
            if (!roots.some(root => matches(q, root.title, root.statement, root.proof))) continue;
          }
          found = true;
          artifacts.push(row);
        }
        if (isArchived(projectId) === archived) {
          const { description, original, dossier, ...row } = await projectRow(p, !!q);
          if (found || matches(q, projectId, row.title, description, original, dossier)) rows.push(row);
        }
      } catch { unavailable = true; }
    }
    for (const guard of guards) guard();
    rows.sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
    artifacts.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    return { projects: rows, artifacts, ...(unavailable && { unavailable }) };
  }

  async function selected(p, { artifactId, archived = false }) {
    const { projectId } = p.meta;
    let artifact;
    if (artifactId !== undefined) {
      check(ARTIFACT_ID_RE.test(artifactId), 'PROJECT_INVALID_INPUT');
      artifact = (await proofArtifacts.libraryEntries(projectId)).find(row => row.artifactId === artifactId);
      check(artifact, 'PROOF_ARTIFACT_NOT_FOUND');
    }
    check(isArchived(projectId, familyKey(artifact)) === archived, 'PROJECT_NOT_FOUND');
    return artifact;
  }

  async function read(p, input) {
    const { projectId, artifactId, archived = false } = input;
    const summary = await selected(p, input);
    if (!summary) {
      const project = await projectRow(p, true);
      const artifacts = (await proofArtifacts.libraryEntries(projectId))
        .filter(a => archived || !isArchived(projectId, a.artifactFamilyId))
        .map(a => artifactRow(p, a, archived));
      return { ...project, artifacts };
    }
    const { artifact } = await proofArtifacts.get({ projectId, artifactId });
    const roots = rootsOf(artifact);
    const description = entries(projectId)[artifactId]?.description ?? null;
    return { ...artifactRow(p, artifact, archived), roots, description,
      validity: artifact.currentValidity.status };
  }

  // Serialize with other library writes only. Never enter the Goal or Worker queues.
  let writing = Promise.resolve();
  function change(p, input, guard, recheck) {
    const job = writing.then(async () => {
      const { projectId, action } = input;
      const family = familyKey(await selected(p, input));
      const key = action === 'archive' || action === 'restore' ? family : input.artifactId ?? 'project';
      const next = { ...entries(projectId) };
      const entry = { ...next[key] };
      if (action === 'archive') entry.archived = true;
      else if (action === 'restore') delete entry.archived;
      else if (action === 'reset_description') delete entry.description;
      else {
        const edits = ['title', 'description', 'dossier'].filter(k => input[k] !== undefined);
        check(edits.length && (key === 'project' || !edits.includes('dossier')), 'PROJECT_INVALID_INPUT');
        for (const field of edits) {
          if (input[field] === '') delete entry[field];
          else { text(input[field]); entry[field] = input[field].trim(); }
        }
      }
      if (Object.keys(entry).length) next[key] = entry;
      else delete next[key];
      if (!records.has(projectId)) {
        guard();
        await store.write(file(p), json({}));
        records.set(projectId, {});
      }
      await store.writeGuarded(file(p), json(next), { guard, recheck });
      records.set(projectId, next);
      return { projectId, ...(input.artifactId && { artifactId: input.artifactId }), archived: isArchived(projectId, family) };
    });
    writing = job.catch(() => {});
    return track(p, job);
  }

  async function request(input, allow, recheck) {
    openForBusiness();
    const { action, archived = false, query = '' } = input;
    check(typeof archived === 'boolean' && typeof query === 'string', 'PROJECT_INVALID_INPUT');
    if (action === 'list') {
      fields(input, ['action', 'archived', 'query'], ['action']);
      return list(input, allow);
    }
    const keys = ['action', 'projectId', 'artifactId', 'archived'];
    fields(input, action === 'update' ? [...keys, 'title', 'description', 'dossier'] : keys, ['action', 'projectId']);
    const p = get(input.projectId);
    check(eligible(p), 'PROJECT_NOT_FOUND');
    const guard = await allow(p);
    check(guard, 'PROJECT_OWNER_DENIED');
    const result = action === 'read' ? await read(p, input) : await change(p, input, guard, recheck);
    guard();
    return result;
  }

  async function tool(input, ctx) {
    check(['list', 'read', 'update'].includes(input.action), 'PROJECT_INVALID_INPUT');
    const caller = await externalCaller(ctx, 'PROJECT_OPERATOR_DENIED');
    async function allow(p) {
      check(await authorize(p, ctx, false, undefined, { readOnly: true, caller }) === 'creator', 'PROJECT_OWNER_DENIED');
      return () => {
        openForBusiness();
        check(caller.isCurrent() && eligible(p), 'PROJECT_OWNER_DENIED');
      };
    }
    if (input.action !== 'update') return request(input, allow);
    check(directorAccess?.withDirector, 'PROJECT_OWNER_DENIED');
    return directorAccess.withDirector(ctx, (_actor, recheck) => request(input, allow, recheck));
  }

  return { load, isArchived, request, tool, selected };
}
