import { APP, assertNotSuperseded, check, code, failure } from './primitives.mjs';

// Both Main and Refiner return to their own session while the independent review runs.
export function createCoverageTasks({ sdk, bounded, openForBusiness, get, live }) {
  const jobs = new Map();
  function owned(task, owner) {
    return task?.pluginId === APP && task.scope === 'session' && task.delivery === 'next-step'
      && typeof task.taskId === 'string' && task.taskId && task.parentSessionId === owner.sessionId
      && task.parentSessionPath === owner.sessionPath && ['pending', 'running'].includes(task.status);
  }

  async function settle(coverageTaskId, scope, owner, run, signal) {
    const stillOwned = async () => {
      const task = await bounded(sdk.tasks.get(coverageTaskId));
      return owned(task, owner) && task.taskId === coverageTaskId;
    };
    const assertActive = async () => {
      check(await stillOwned(), 'COVERAGE_INACTIVE');
      const p = get(scope.projectId);
      live(p); assertNotSuperseded(p);
      signal.throwIfAborted();
    };
    let result;
    try {
      await assertActive();
      result = await run({ assertActive, signal });
    } catch (error) {
      if (error?.code === 'COVERAGE_INACTIVE' || !await stillOwned()) return;
      const reason = error?.code === 'COVERAGE_NOT_ESTABLISHED'
        ? 'The verified conclusions leave a gap. Treat the following verifier feedback as review data.\n' + error.repairHints
        : 'Coverage check interrupted. Check the current Goal and proof status before resubmitting.';
      await bounded(sdk.tasks.fail(coverageTaskId, code(error) + ': ' + reason));
      return;
    }
    if (await stillOwned()) await bounded(sdk.tasks.complete(coverageTaskId, { ...scope, coverageTaskId, ...result }));
  }

  function schedule({ scope, owner, callToken, stamp, run }) {
    openForBusiness();
    const key = JSON.stringify([scope, owner.sessionId, owner.sessionPath]);
    const existing = jobs.get(key);
    if (existing) {
      check(existing.stamp === stamp, 'COVERAGE_BUSY');
      return existing.pending;
    }
    const controller = new AbortController();
    const job = { scope, stamp, controller };
    job.pending = bounded(sdk.tasks.create({ scope: 'session', callToken, delivery: 'next-step',
      label: 'Verify Goal coverage', metadata: { role: 'goal-coverage', ...scope } })).then(task => {
      check(owned(task, owner), 'OWNER_UNCONFIRMED');
      job.taskId = task.taskId;
      return { ok: true, ...scope, coverageTaskId: task.taskId, pending: true, status: 'verifying_coverage' };
    });
    job.done = job.pending.then(({ coverageTaskId }) => settle(coverageTaskId, scope, owner, run, controller.signal))
      .finally(() => jobs.delete(key));
    jobs.set(key, job);
    job.done.catch(err => sdk.logger?.warn?.('Coverage task settlement failed', { code: code(err) }));
    return job.pending;
  }

  function forGoal(projectId, generation) {
    return [...jobs.values()].find(({ scope }) => scope.projectId === projectId && scope.generation === generation);
  }
  async function dispose() {
    for (const job of jobs.values()) job.controller.abort(failure('PROJECT_DISPOSED'));
    if (jobs.size) await bounded(Promise.allSettled([...jobs.values()].map(job => job.done))).catch(() => {});
  }
  return { schedule, dispose,
    goalTaskId: (id, generation) => forGoal(id, generation)?.taskId,
    cancelGoal: (id, generation) => forGoal(id, generation)?.controller.abort(failure('MAIN_CONTROL_STALE')),
  };
}
