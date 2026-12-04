// Logical slots fixed at project creation, not a Host concurrency quota.
export const MIN_PROJECT_WORKERS = 1;
export const MAX_PROJECT_WORKERS = 7;
export const DEFAULT_PROJECT_WORKERS = 1;

export const PROJECT_WORKER_IDS = Object.freeze(Array.from({ length: MAX_PROJECT_WORKERS }, (_, i) => `worker-${i + 1}`));

export function isProjectWorkerCount(value) {
  return Number.isInteger(value) && value >= MIN_PROJECT_WORKERS && value <= MAX_PROJECT_WORKERS;
}

export function isProjectWorkerId(value) {
  return typeof value === 'string' && PROJECT_WORKER_IDS.includes(value);
}
