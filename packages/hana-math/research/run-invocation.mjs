import { objectiveEvent, objectiveOperation, objectiveWorkerTools } from '../objective-tools.mjs';
import { workerCall, recordWorkerFailure } from './worker-failures.mjs';
import { confirmAssignment } from './assignment.mjs';
import { readPages } from '../read-pages.mjs';
import { objectiveReadMatches } from './read-result.mjs';
import { MATERIAL_READ, readMaterial } from '../material-read.mjs';
import { randomUUID } from 'node:crypto';
import { runtimeFailureInfo, isObjectiveWorkerRead } from '../runtime/research-runtime.mjs';
import { researchOperations, researchAppToolNames } from '../research-bindings.mjs';
import { workerContextToolEnabled } from '../worker-context.mjs';
import { REFERENCE_READ_TOOL } from '../project-references.mjs';
import {
  trackOperation,
  taskIdValid,
  FID,
  object,
  failure,
  check,
  fields,
  text,
  coreTaskReceipt,
  encoded,
  workerObservationMatches,
  checkedWorkerLookup,
  bounded,
  signal,
  liveTeamWrites,
} from './primitives.mjs';

export function createResearchInvocation({
  sdk, store, bindings, literature, readReference, workerObjective,
  runs, persist, notifyWorkerEvent, step, coreCall, terminate, toolScope,
  workerToolStillEnabled, assertInvocation, assertProjectNotSupersededOnDisk,
  tryHandleCoverageReport, handleFactSubmit, handleVerificationReport, readReview,
}) {
  async function invoke(tool, args, hostContext) {
    const name = researchOperations[tool] ?? objectiveOperation(tool);
    const coverageAttempt = tryHandleCoverageReport(tool, args, hostContext);
    if (coverageAttempt.handled) return coverageAttempt.promise;
    const binding = await bindings.authorize(tool, hostContext);
    const r = runs.get(binding.runId);
    check(r, 'ROLE_DENIED');
    const scope = toolScope(r);
    // Live leader lease is enforced authoritatively in objective-records.mjs; do not reject mid-turn promotion on stale r.leader.
    const allowedTools = scope.objective && binding.role === 'worker' ? objectiveWorkerTools : researchAppToolNames(binding.role, scope);
    check(allowedTools.includes(tool), 'ROLE_DENIED');
    const privateWorker = binding.role === 'worker' && r.meta.privateAssignment;
    if (privateWorker && !binding.objectiveId && name === 'fact_submit' && r.roundSubmission && binding.assignmentVersion === r.meta.assignmentVersion) {
      const code = 'SUBMISSION_ALREADY_PENDING';
      recordWorkerFailure(r.meta, workerCall(r, binding, tool, args), code);
      throw failure(code);
    }
    const entry = assertInvocation(r, binding);
    const objectiveRead = binding.objectiveId && binding.role === 'worker' && ['fact_get', 'fact_search', 'fact_graph'].includes(name);
    const coreLookup = name === 'fact_get' || objectiveRead;
    const invocationLive = () => assertInvocation(r, binding, entry);
    async function currentAssignment() {
      if (privateWorker) await step(r, () => confirmAssignment(sdk, r.meta));
      invocationLive();
    }
    async function releaseAfterAuthority(retire, delivered = () => true) {
      invocationLive();
      check(await workerToolStillEnabled(r, tool), 'ROLE_DENIED');
      invocationLive();
      const current = await bindings.authorize(tool, hostContext); // Fresh Host session and role ownership.
      const currentLive = () => { invocationLive(); assertInvocation(r, current, entry); return true; };
      currentLive();
      await retire(() => currentLive() && delivered());
      currentLive();
    }
    async function observe(operation, input) {
      let retire;
      const value = await coreCall(r, binding, operation, input, undefined, { guard: invocationLive, offerRetirement: (release) => { retire = release; } });
      if (retire) {
        check(workerObservationMatches(operation, input, value), 'CORE_RESULT_INVALID');
        await releaseAfterAuthority(retire);
      }
      if (privateWorker) await currentAssignment();
      return value;
    }
    const call = workerCall(r, binding, tool, args);
    const job = (async () => {
      // Lookups confirm the assignment after the parallel checks, before Core and delivery.
      if (privateWorker && !coreLookup) await currentAssignment();
      if (name === 'fact_submit') {
        await assertProjectNotSupersededOnDisk(r.meta.projectId);
        invocationLive();
        return handleFactSubmit({ r, binding, entry, args, hostContext, invocationLive, releaseAfterAuthority });
      }
      encoded(args); check(object(args), 'INVALID_INPUT');
      if (binding.objectiveId && binding.role === 'worker') {
        const guard = () => { invocationLive(); check(!r.meta.stopRequested, 'POOL_STOP_REQUESTED'); };
        if (name === 'research_mode') {
          // Parallel calls must observe the outcome of the preceding mode change, including a failed write.
          const change = (r.modeChange ?? Promise.resolve()).then(async () => {
            guard();
            const standby = args.action === 'standby';
            if (standby === Boolean(r.meta.standbyReason)) return { autonomous: !standby };
            if (standby) {
              const { reason } = args;
              const content = objectiveEvent('standby', { researcher: privateWorker.romanName, reason });
              const { unconfirmed } = await writeTeam('objective_memory', { action: 'write', content }, m => { m.standbyReason = reason; });
              return { autonomous: false, ...(unconfirmed && { unconfirmed }) };
            }
            await persist(r, { commit: m => { m.standbyReason = null; } });
            r.progressTurn = entry.modelTurn;
            notifyWorkerEvent({ projectId: r.meta.projectId, kind: 'research_state_changed', resumedObjectiveId: binding.objectiveId });
            return { autonomous: true };
          });
          r.modeChange = change.catch(() => {});
          return change;
        }
        if (['objective', 'project_notes', 'objective_notes', 'objective_report', 'objective_memory'].includes(name)) {
          if (['write', 'edit'].includes(args.action)) return writeTeam(name, args);
          const result = await workerObjective(privateWorker, name, args, guard, observe);
          if (name === 'objective_report') r.progressTurn = entry.modelTurn;
          return result;
        }
        async function writeTeam(operation, input, onSaved) {
          // Clear the fence and commit any mode change together, after the write and before broadcast.
          const marker = { callTag: `mutation-${randomUUID()}`, operation, createdAt: Date.now() };
          let cleared = false;
          const clear = async commit => {
            if (cleared) return;
            cleared = true;
            await persist(r, { commit: m => {
              m.pendingMutations = m.pendingMutations.filter(item => item.callTag !== marker.callTag);
              commit?.(m);
            } });
          };
          liveTeamWrites.add(marker);
          try {
            await persist(r, { commit: m => m.pendingMutations.push(marker) });
            const result = await workerObjective(privateWorker, operation, input, guard, observe, () => clear(onSaved)).catch(async error => {
              // Only proven pre-write validation/auth refusals may clear the write fence.
              // Any OS/storage/uncertain error keeps pendingMutations intact.
              if (!cleared && ['ROLE_DENIED', 'PROJECT_INVALID_INPUT', 'POOL_ASSIGNMENT_STALE', 'POOL_ASSIGNMENT_INVALID',
                'POOL_STOP_REQUESTED', 'NOTES_MATCH_NOT_UNIQUE', 'OBJECTIVE_MEMBER_REQUIRED', 'OBJECTIVE_LEADER_REQUIRED',
                'MAIN_RESULT_UNCONFIRMED', 'OBJECTIVE_NOT_FOUND', 'OBJECTIVE_RECORD_INVALID', 'RUN_INACTIVE',
                'CALLER_UNBOUND', 'PHASE_DENIED', 'STOPPED', 'INVALID_INPUT', 'INVALID_FILE'].includes(error?.code)) {
                await clear().catch(() => {});
              }
              throw error;
            });
            await clear(onSaved);
            r.progressTurn = entry.modelTurn;
            return result;
          } finally { liveTeamWrites.delete(marker); }
        }
      }
      if (name === MATERIAL_READ) {
        if (binding.role === 'worker' && args.path.startsWith('reviews/')) {
          const match = /^reviews\/(submission-[a-f0-9-]{36})\.md$/.exec(args.path);
          check(match, 'WORKER_REVIEW_UNAVAILABLE');
          return readPages([name, binding.runId, binding.sessionId, match[1]], args, async () => {
            const review = await readReview(r, binding, match[1]);
            return { path: args.path, content: review.review };
          }, currentAssignment);
        }
        const predecessors = r.handles.find(item => item.entry === entry)?.predecessors;
        const planning = binding.role === 'main' && r.meta.phase === 'planning';
        return readMaterial(store, { ...binding, predecessors, planning }, args, currentAssignment);
      }
      if (name === 'search_arxiv_theorems') { fields(args, ['query', 'num_results'], ['query']); text(args.query, 16384); return literature.search(args.query, args.num_results ?? 10, { signal: signal(r) }); }
      if (name === REFERENCE_READ_TOOL) {
        check(binding.role === 'worker' || binding.role === 'main', 'ROLE_DENIED');
        return readReference(binding.projectId, args, {
          subject: [binding.role, binding.workerId, binding.sessionId, binding.runId],
          recheck: async () => {
            assertInvocation(r, await bindings.authorize(tool, hostContext), entry);
            await currentAssignment();
          },
        });
      }
      if (name === 'verifier_fact_get') {
        check(binding.role === 'verifier', 'ROLE_DENIED');
        const { projectId, sessionId, submissionId, objectiveId } = binding;
        const review = r.handles.find(item => item.entry === entry);
        const sub = r.meta.submissions.find(item => item.submissionId === submissionId);
        check(review?.readStatement && objectiveId && objectiveId === r.meta.privateAssignment?.objectiveId, 'ROLE_DENIED');
        fields(args, ['factId', 'cursor'], ['factId']);
        const { factId, cursor } = args;
        check(typeof factId === 'string' && FID.test(factId), 'VERIFIER_FACT_ID_INVALID');
        const live = () => {
          invocationLive();
          const snapshot = review.handle.snapshot();
          check(snapshot.sessionId === sessionId && snapshot.state === 'running' && !snapshot.roundEnded
            && submissionId === entry.submissionId
            && sub?.state === 'verifying' && sub.assignmentVersion === r.meta.assignmentVersion, 'SUBMISSION_NOT_ACTIVE');
        };
        live();
        return readPages([name, binding.role, projectId, binding.runId, sessionId, submissionId], { factId, section: 'statement', cursor },
          () => review.readStatement(factId), async () => {
            assertInvocation(r, await bindings.authorize(tool, hostContext), entry);
            live();
          });
      }
      if (coreLookup) {
        check(binding.role === 'worker' || binding.role === 'main', 'ROLE_DENIED');
        const operation = objectiveRead ? 'objective_' + name : name;
        if (objectiveRead) check(isObjectiveWorkerRead(operation, args), 'ROLE_DENIED');
        const request = objectiveRead ? { args } : { args: { fact_id: args.factId }, selection: args };
        async function lookup(options) {
          try { return await coreCall(r, binding, operation, request.args, undefined, options); }
          catch (error) {
            const code = error?.coreError?.code;
            if (error?.code !== 'RESEARCH_RUNTIME_REJECTED' || error.operation !== operation
              || (code !== 'not_found' && code !== 'revoked')) throw error;
            throw Object.assign(failure(code === 'revoked' ? 'FACT_REVOKED' : 'FACT_NOT_FOUND'),
              { cause: error, runtime: runtimeFailureInfo(error) });
          }
        }
        if (binding.role === 'main') {
          const value = await lookup();
          assertInvocation(r, await bindings.authorize(tool, hostContext), entry);
          invocationLive();
          return checkedWorkerLookup(value, binding.projectId, request);
        }
        const taskId = r.meta.coreTaskId, core = r.core;
        const lookupLive = () => {
          invocationLive();
          if (privateWorker) check(!r.meta.stopRequested, 'POOL_STOP_REQUESTED');
          check(taskIdValid(taskId) && r.meta.coreTaskId === taskId && core && r.core === core && !r.coreDisposed, 'CORE_TASK_RECEIPT_MISMATCH');
          return true;
        };
        const reauthorize = async () => {
          lookupLive();
          check(typeof sdk.capabilities?.get === 'function' && typeof sdk.sessions?.tools === 'function', 'ROLE_DENIED');
          const [enabled, capabilities, activeTools, task] = await Promise.all([
            workerToolStillEnabled(r, tool, binding),
            bounded(sdk.capabilities.get({ sessionId: binding.sessionId })),
            bounded(sdk.sessions.tools({ sessionId: binding.sessionId })),
            bounded(sdk.tasks.get(taskId)),
          ]);
          const bound = r.handles.find((item) => item.entry === entry)?.handle.snapshot();
          check(enabled && workerContextToolEnabled(tool, binding.sessionId, capabilities, activeTools, bound), 'ROLE_DENIED');
          coreTaskReceipt(task, binding.runId, taskId, true);
          assertInvocation(r, await bindings.authorize(tool, hostContext), entry);
          if (privateWorker) await currentAssignment();
          lookupLive();
        };
        await reauthorize();
        let retire;
        const value = await lookup({ guard: lookupLive, offerRetirement: release => { retire = release; } });
        // Delivery authority and validation are required even when the bridge has
        // no owned exchange to retire (timed runs, other platforms, or no proof).
        await reauthorize();
        if (objectiveRead) check(objectiveReadMatches(operation, args, value), 'CORE_RESULT_INVALID');
        const checked = objectiveRead ? value : await checkedWorkerLookup(value, binding.projectId, request);
        if (retire) {
          // reauthorize() already confirmed delivery authority immediately above; keep only a
          // synchronous live check inside the IPC lane while holding serialIpc.
          await retire(lookupLive, () => { lookupLive(); return true; });
        }
        lookupLive();
        return checked;
      }
      if (name === 'math_verification_report') {
        return handleVerificationReport({ r, binding, entry, args });
      }
      check(name === 'fact_search', 'TOOL_NOT_ALLOWED');
      return binding.role === 'worker' ? observe(name, args) : coreCall(r, binding, name, args);
    })();
    const finish = trackOperation(r, job, entry);
    try { return await job; }
    catch (e) {
      recordWorkerFailure(r.meta, call, e?.code);
      if (r.persistenceFailed || /^(EIO|EACCES|EPERM|ENOSPC|SYMLINK_REFUSED|UNSAFE_PATH|INVALID_FILE)$/.test(e.code || '')) void terminate(r, 'failed', e);
      throw e;
    } finally { finish(); }
  }

  return invoke;
}
