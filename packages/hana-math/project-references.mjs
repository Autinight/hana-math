import { readPages } from './read-pages.mjs';
import { isObjectiveProject } from './data-compat.mjs';
// Read-only cross-project reference mounting & query service for Hana Math research projects.
// Allows creating or mid-project attaching existing Hana Math projects as strictly read-only
// references visible to Main and Workers (strictly isolated from Verifier).
// Reference project facts are NEVER part of the current project's canonical Fact Graph.
import { createContextStore } from './context-service.mjs';
import { createProjectCoreAccess, PROJECT_CORE_STATE_PERSISTED } from './project-core-access.mjs';
import { objectiveInput, objectiveTools } from './objective-tools.mjs';

export const MAX_PROJECT_REFERENCES = 8;
export const MAX_REFERENCE_LABEL_BYTES = 128;
export const MAX_REFERENCE_NOTE_BYTES = 2048;
export const REFERENCE_READ_TOOL = 'math_reference_read';
export const REFERENCE_READ_ACTIONS = Object.freeze([...objectiveTools[REFERENCE_READ_TOOL].parameters.properties.action.enum]);

const PROJECT_ID_RE = /^project-[a-z0-9][a-z0-9-]{0,59}$/;

const isPlainObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));

function fail(code, message) {
  const err = new Error(message || code);
  err.code = code;
  return err;
}

function check(ok, code, message) {
  if (!ok) throw fail(code, message);
}

function cleanOptionalText(value, maxBytes, code, { singleLine = false, message } = {}) {
  if (value === undefined || value === null) return undefined;
  const forbidden = singleLine ? /[\x00-\x1f\x7f]/ : /\0/;
  check(typeof value === 'string' && !forbidden.test(value), code, message);
  const trimmed = value.trim();
  check(Buffer.byteLength(trimmed, 'utf8') <= maxBytes, code, message);
  return trimmed || undefined;
}

/** Validate and normalize an array of `{ projectId, label?, note? }` reference mounts. */
export function normalizeReferenceProjects(raw, { selfProjectId = null, now = Date.now(), errorCode = 'PROJECT_INVALID_INPUT' } = {}) {
  check(Array.isArray(raw) && raw.length >= 1 && raw.length <= MAX_PROJECT_REFERENCES, errorCode);
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    check(isPlainObject(item), errorCode);
    const keys = Object.keys(item);
    check(keys.every(k => ['projectId', 'label', 'note'].includes(k)) && Object.hasOwn(item, 'projectId'), errorCode);
    check(typeof item.projectId === 'string' && PROJECT_ID_RE.test(item.projectId), errorCode);
    check(!selfProjectId || item.projectId !== selfProjectId, errorCode);
    check(!seen.has(item.projectId), errorCode);
    seen.add(item.projectId);
    const label = cleanOptionalText(item.label, MAX_REFERENCE_LABEL_BYTES, errorCode, { singleLine: true });
    const note = cleanOptionalText(item.note, MAX_REFERENCE_NOTE_BYTES, errorCode);
    out.push({
      projectId: item.projectId,
      ...(label ? { label } : {}),
      ...(note ? { note } : {}),
      attachedAt: Number.isSafeInteger(now) ? now : Date.now(),
    });
  }
  return out;
}

/** Idempotently merge new reference mounts into an existing mounted list (updating label/note on re-attach). */
export function mergeReferenceProjects(existing = [], additions = [], { selfProjectId = null, now = Date.now(), errorCode = 'PROJECT_INVALID_INPUT' } = {}) {
  const normalizedAdditions = normalizeReferenceProjects(additions, { selfProjectId, now, errorCode });
  const map = new Map();
  for (const prev of Array.isArray(existing) ? existing : []) {
    if (isPlainObject(prev) && typeof prev.projectId === 'string' && PROJECT_ID_RE.test(prev.projectId)) {
      map.set(prev.projectId, structuredClone(prev));
    }
  }
  const addedProjectIds = [];
  const updatedProjectIds = [];
  for (const item of normalizedAdditions) {
    const prev = map.get(item.projectId);
    if (prev) {
      map.set(item.projectId, {
        ...prev,
        ...(item.label !== undefined ? { label: item.label } : {}),
        ...(item.note !== undefined ? { note: item.note } : {}),
        updatedAt: item.attachedAt,
      });
      updatedProjectIds.push(item.projectId);
    } else {
      map.set(item.projectId, item);
      addedProjectIds.push(item.projectId);
    }
  }
  check(map.size <= MAX_PROJECT_REFERENCES, 'PROJECT_REFERENCE_LIMIT_EXCEEDED');
  return {
    referenceProjects: [...map.values()],
    addedProjectIds,
    updatedProjectIds,
  };
}

/** Remove one or more mounted reference project IDs from an existing list. */
export function detachReferenceProjects(existing = [], removeIds = [], { errorCode = 'PROJECT_INVALID_INPUT' } = {}) {
  check(Array.isArray(removeIds) && removeIds.length >= 1 && removeIds.length <= MAX_PROJECT_REFERENCES, errorCode);
  const toRemove = new Set();
  for (const id of removeIds) {
    check(typeof id === 'string' && PROJECT_ID_RE.test(id), errorCode);
    check(!toRemove.has(id), errorCode);
    toRemove.add(id);
  }
  const current = Array.isArray(existing) ? existing : [];
  const remaining = [];
  const removedProjectIds = [];
  for (const item of current) {
    if (toRemove.has(item?.projectId)) removedProjectIds.push(item.projectId);
    else remaining.push(structuredClone(item));
  }
  return { referenceProjects: remaining, removedProjectIds };
}

function mountInfo({ projectId, label, note, attachedAt }) {
  return { projectId, ...(label ? { label } : {}), ...(note ? { note } : {}), attachedAt: attachedAt ?? null };
}

/**
 * Strictly read-only reference project reader shared by Main (project-service) and Workers (research-service).
 * Enforces the current project's live mounted `referenceProjects` whitelist on every call.
 */
export function createProjectReferenceReader({
  sdk = null,
  dataDir = sdk?.dataDir,
  store = null,
  createCore = null,
  readCore = null,
  resolveMounted = null,
} = {}) {
  const ctxStore = store || createContextStore(dataDir);

  // Schema 2 alone also covers pre-Objective private projects. Never consult
  // their documents or graph, even if a stale mount remains on disk.
  async function objectiveProject(projectId) {
    check(typeof projectId === 'string' && PROJECT_ID_RE.test(projectId), 'PROJECT_REFERENCE_INVALID');
    const meta = await ctxStore.readJson(`research/projects/${projectId}/project.json`).catch(error => {
      throw fail(error.code === 'ENOENT' ? 'PROJECT_REFERENCE_NOT_FOUND' : 'PROJECT_REFERENCE_UNAVAILABLE');
    });
    check(meta?.projectId === projectId, 'PROJECT_REFERENCE_UNAVAILABLE');
    if (!isObjectiveProject(meta)) return null;
    check(meta.state === 'ready', 'PROJECT_REFERENCE_UNAVAILABLE');
    return meta;
  }

  async function assertObjectiveReferences(refs) {
    for (const ref of refs) check(await objectiveProject(ref.projectId), 'PROJECT_REFERENCE_NOT_FOUND');
  }

  async function objectiveMounts(currentProjectId, reference) {
    const current = await objectiveProject(currentProjectId);
    check(current, 'ROLE_DENIED');
    const refs = current.referenceProjects ?? [];
    check(Array.isArray(refs) && refs.length <= MAX_PROJECT_REFERENCES, 'PROJECT_REFERENCE_UNAVAILABLE');
    const select = entries => reference === undefined ? entries : entries.filter(ref => ref.projectId === reference);
    const selected = select(refs).map(mountInfo);
    if (resolveMounted) {
      const currentMounts = await resolveMounted(currentProjectId);
      check(Array.isArray(currentMounts), 'PROJECT_REFERENCE_UNAVAILABLE');
      const live = select(currentMounts).map(mountInfo);
      check(JSON.stringify(live) === JSON.stringify(selected), 'PROJECT_REFERENCE_NOT_MOUNTED');
    }
    const mounts = await Promise.all(selected.map(async ref => {
      check(ref.projectId !== currentProjectId && Number.isSafeInteger(ref.attachedAt), 'PROJECT_REFERENCE_INVALID');
      const source = await objectiveProject(ref.projectId);
      return source && { entry: ref, sourceTask: source.taskId };
    }));
    const available = mounts.filter(Boolean);
    check(reference === undefined || available.length === 1, 'PROJECT_REFERENCE_NOT_MOUNTED');
    return available;
  }

  async function getObjectiveMounted(currentProjectId) {
    return (await objectiveMounts(currentProjectId)).map(item => item.entry);
  }

  // Use Project Core's task lifecycle without extending Paper Studio's allowlist
  // or writing a control record to the source. One access serializes each source.
  const sources = new Map();
  let disposed = false;
  function objectiveReadCore(projectId, operation, input, authorize) {
    if (readCore) return readCore(projectId, operation, input);
    if (!sources.has(projectId)) {
      const access = createProjectCoreAccess(sdk, { projectId, author: 'objective-reference-reader', createCore,
        onState: () => PROJECT_CORE_STATE_PERSISTED });
      sources.set(projectId, { access, tail: Promise.resolve() });
    }
    const source = sources.get(projectId);
    const job = source.tail.then(async () => {
      await authorize();
      return source.access.call(operation, input);
    });
    source.tail = job.catch(() => {});
    return job;
  }

  async function readObjective(currentProjectId, rawArgs, { subject, recheck } = {}) {
    check(Array.isArray(subject) && (subject[0] === 'main' && subject.length === 2 || subject[0] === 'worker' && subject.length === 4)
      && subject.every(id => typeof id === 'string' && id.length) && typeof recheck === 'function', 'ROLE_DENIED');
    const args = objectiveInput(REFERENCE_READ_TOOL, rawArgs);
    const { action, reference, cursor, ...selection } = args;
    check(!disposed && await recheck() !== false, 'ROLE_DENIED');
    const mounts = await objectiveMounts(currentProjectId, reference);
    async function confirm() {
      const current = await objectiveMounts(currentProjectId, reference);
      check(JSON.stringify(current) === JSON.stringify(mounts), 'PROJECT_REFERENCE_NOT_MOUNTED');
      check(await recheck() !== false && !disposed, 'ROLE_DENIED');
    }
    return readPages([REFERENCE_READ_TOOL, currentProjectId, subject, mounts], args, async source => {
      if (action === 'list') return { references: mounts.map(({ entry: { projectId, label, note } }) => ({
        reference: projectId, ...(label && { label }), ...(note && { note }),
      })) };
      const scope = { referenceProjectId: reference, readOnlyReference: true };
      if (action === 'problem') {
        const bytes = await ctxStore.read(`context/projects/${reference}/main/PROBLEM.md`);
        return { ...scope, problem: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
      }
      check(action === 'fact_get' || action === 'fact_search', 'ROLE_DENIED');
      const result = await objectiveReadCore(reference, 'objective_' + action, source ? { ...selection, cursor: source } : selection, confirm);
      return { ...result, ...scope };
    }, confirm);
  }

  async function dispose() {
    disposed = true;
    await Promise.allSettled([...sources.values()].map(({ access }) => access.dispose()));
    sources.clear();
  }

  return Object.freeze({ assertObjectiveReferences, getObjectiveMounted, readObjective, dispose });
}
