export const isResearcherId = id => typeof id === 'string' && /^person-[0-9a-f]{32}$/.test(id);
export const isResearcherName = name => typeof name === 'string'
  && /^[\p{Script=Latin} '’-]{1,32}$/u.test(name) && /\p{Script=Latin}/u.test(name);

export function assignmentMatchesRun(run) {
  const a = run.privateAssignment;
  return isResearcherId(a?.person) && a.person === run.workerId && a.projectId === run.projectId
    && a.attempt === run.runId && a.version === run.assignmentVersion && Number.isSafeInteger(a.version) && a.version > 0;
}

export function isPrivateWorkerRun(run) {
  return run?.schemaVersion === 2 && run.mode === 'project-worker' && assignmentMatchesRun(run);
}

export function hasValidRunIdentity(run) {
  return isPrivateWorkerRun(run) || run?.schemaVersion === 1 && !Object.hasOwn(run, 'privateAssignment')
    && !isResearcherId(run.workerId);
}

export function runResearcherName(run) {
  const name = run.privateAssignment?.romanName, worker = run.selections?.worker;
  return isPrivateWorkerRun(run) && isResearcherName(name) && worker?.source === 'private-pool'
    && worker.romanName === name ? name : null;
}

// Logical worker slots (1..7, expandable append-only via configure_workers), not a Host concurrency quota.
export const MIN_PROJECT_WORKERS = 1;
export const MAX_PROJECT_WORKERS = 7;
export const DEFAULT_PROJECT_WORKERS = 1;
export const MAX_WORKER_LABEL_CHARS = 48;

const WORKER_LABEL_CONTROL_RE = /[\x00-\x1f\x7f\x85\u2028\u2029]/;

export const PROJECT_WORKER_IDS = Object.freeze(Array.from({ length: MAX_PROJECT_WORKERS }, (_, i) => `worker-${i + 1}`));

export function isProjectWorkerCount(value) {
  return Number.isInteger(value) && value >= MIN_PROJECT_WORKERS && value <= MAX_PROJECT_WORKERS;
}

export function isProjectWorkerId(value) {
  return typeof value === 'string' && PROJECT_WORKER_IDS.includes(value);
}

export function isWorkerRoster(ids, count = MAX_PROJECT_WORKERS) {
  const slots = PROJECT_WORKER_IDS.slice(0, count);
  return Array.isArray(ids) && ids.length <= count && new Set(ids).size === ids.length
    && Array.from(ids).every(id => slots.includes(id));
}

export const DISPATCH_PAUSED = 'New dispatch paused. Ask an external operator to re-enable workers via math_legacy_workers configure_workers (enabledWorkerIds). Existing runs continue.';

export function workerRoster(workers) {
  const enabledWorkerIds = workers.filter(w => w.dispatchEnabled !== false).map(w => w.workerId);
  return { enabledWorkerIds, ...(!enabledWorkerIds.length ? { dispatchHint: DISPATCH_PAUSED } : {}) };
}

/**
 * Normalize one human-readable worker label.
 * - null or empty/whitespace-only string => null (clears label)
 * - single-line string without control chars, 1..48 Unicode code points => trimmed string
 * Throws Error('INVALID_WORKER_LABEL') otherwise.
 */
export function normalizeWorkerLabel(value) {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string') throw Object.assign(new Error('Worker label must be a string or null.'), { code: 'INVALID_WORKER_LABEL' });
  if (WORKER_LABEL_CONTROL_RE.test(value)) {
    throw Object.assign(new Error('Worker label must be a single line without control characters.'), { code: 'INVALID_WORKER_LABEL' });
  }
  const clean = value.replace(/\s+/g, ' ').trim();
  if (!clean) return null;
  if (Array.from(clean).length > MAX_WORKER_LABEL_CHARS) {
    throw Object.assign(new Error(`Worker label must be at most ${MAX_WORKER_LABEL_CHARS} characters.`), { code: 'INVALID_WORKER_LABEL' });
  }
  return clean;
}

/**
 * Normalize creator-supplied workerLabels (either array ["Main Prover", "Scout"] or map {"worker-1": "Main Prover"})
 * against a target worker count (1..7). Returns a plain object mapping workerId -> string | null.
 */
export function normalizeWorkerLabelsInput(raw, workerCount) {
  if (!isProjectWorkerCount(workerCount)) {
    throw Object.assign(new Error('Invalid worker count.'), { code: 'INVALID_WORKER_LABEL' });
  }
  const allowedIds = PROJECT_WORKER_IDS.slice(0, workerCount);
  const out = {};
  if (Array.isArray(raw)) {
    if (raw.length > workerCount) {
      throw Object.assign(new Error(`workerLabels array length (${raw.length}) exceeds worker count (${workerCount}).`), { code: 'INVALID_WORKER_LABEL' });
    }
    for (let i = 0; i < raw.length; i += 1) {
      out[allowedIds[i]] = normalizeWorkerLabel(raw[i]);
    }
    return out;
  }
  if (!raw || typeof raw !== 'object' || ![Object.prototype, null].includes(Object.getPrototypeOf(raw))) {
    throw Object.assign(new Error('workerLabels must be an array of strings or an object mapping worker-1..N to labels.'), { code: 'INVALID_WORKER_LABEL' });
  }
  for (const [key, val] of Object.entries(raw)) {
    if (!allowedIds.includes(key)) {
      throw Object.assign(new Error(`workerLabels key "${key}" is outside active slots (${allowedIds.join(', ')}).`), { code: 'INVALID_WORKER_LABEL' });
    }
    out[key] = normalizeWorkerLabel(val);
  }
  return out;
}

/** Format worker for prompts/logs: "worker-1 (主攻-GPT5.4)" when labeled, else "worker-1". */
export function formatWorkerDisplay(worker) {
  const id = typeof worker === 'string' ? worker : worker?.workerId;
  const label = typeof worker === 'object' && typeof worker?.label === 'string' && worker.label.trim() ? worker.label.trim() : '';
  return label ? `${id} (${label})` : String(id ?? '');
}
