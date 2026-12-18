import { factSections } from '../fact-sections.mjs';
import { line } from '../messages.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { formatVerifierSessionTitle } from '../session-naming.mjs';
import { submissionProjection } from '../submission-diagnostics.mjs';
import { runtimeFailureInfo } from '../runtime/research-runtime.mjs';
import { contextId } from '../context-service.mjs';
import { createResearchBindings } from '../research-bindings.mjs';
import { MATERIAL_READ, predecessorPath, readMaterial } from '../material-read.mjs';
import { auditVerificationReads } from '../verification-read-audit.mjs';
import { workerSubmission, hasReview, workerVerificationFeedback, verificationPrompt, reviewText } from '../verification-report.mjs';
import {
  FID,
  SHA,
  verifierReportPath,
  copy,
  object,
  failure,
  check,
  fields,
  text,
  encoded,
  canonical,
  passedPreparationMatches,
  canonicalLookupMatches,
  report,
  errorInfo,
  bounded,
  coreBinding,
  candidatePending,
  candidateProjection,
  confirmedCoreBusy,
  pathOf,
  submissionHistory,
  diagnosticCode,
  precheckDiagnostic,
  candidateOwner,
  candidateFencesClear,
} from './primitives.mjs';

export function createResearchVerification({
  sdk,
  store,
  contexts,
  profiles,
  sessions,
  bindings,
  sessionCleanup,
  deferHistoricalWork,
  isDisposed,
  coverageShutdownSignal,
  runStore,
  runRuntime,
}) {
  const {
    runs,
    persist,
    assertRound,
    readPriorRun,
    notifyWorkerEvent,
  } = runStore;

  const {
    terminate,
    phase,
    coreCall,
    round,
    workspace,
    workerToolStillEnabled,
    assertInvocation,
    authorizedInvocation,
  } = runRuntime;

  const operationalFailures = new WeakMap();
  const coverageReports = new Map();

  function beginSubmissionAttempt(r, binding, source, outcome = 'processing', code = 'SUBMISSION_PROCESSING') {
    const projected = submissionProjection(r.meta.submissionDiagnostics, r.meta.executionPolicy);
    check(r.meta.submissionDiagnostics === undefined || projected.available && projected.total < Number.MAX_SAFE_INTEGER, 'SUBMISSION_DIAGNOSTICS_INVALID');
    const history = r.meta.submissionDiagnostics ||= submissionHistory('since-instrumentation');
    const attempt = {
      attemptId: `attempt-${randomUUID()}`, at: Date.now(), round: r.meta.round,
      workerSessionId: binding.sessionId, source, outcome, code,
    };
    history.total++; history.attempts.push(attempt);
    if (history.attempts.length > 256) history.attempts.splice(0, history.attempts.length - 256);
    history.omitted = history.total - history.attempts.length;
    return attempt;
  }

  function verifierPrompt(args) {
    const predecessors = args.predecessors ?? [];
    check(Array.isArray(predecessors) && predecessors.every((id) => typeof id === 'string' && FID.test(id)), 'INVALID_INPUT');
    const paths = predecessors.map((fact_id) => ({ fact_id, path: predecessorPath(fact_id) }));
    return verificationPrompt('V1', { glossaryLocation: 'glossary.json', factIdAndLocationList: JSON.stringify(paths),
      statementBytes: Buffer.byteLength(args.statement), statement: args.statement,
      proofBytes: Buffer.byteLength(args.proof), proof: args.proof });
  }

  function operationalFailure(r, scope, job, error) {
    const proof = error && operationalFailures.get(error);
    return !!(proof && proof.r === r && proof.scope === scope && proof.job === job && proof.round === r.meta.round
      && r.meta.submissions.includes(proof.sub) && proof.sub.state === 'not-recorded' && !candidatePending(r.meta));
  }

  function assertCandidate(owner, marker = true) {
    const { r, sub } = owner; assertRound(owner);
    check(r.roundSubmission === sub.submissionId && r.meta.submissions.includes(sub), 'CANDIDATE_SCOPE_CHANGED');
    if (marker) check(r.candidateOwner === owner && r.meta.candidateSettlement === owner.marker
      && candidateProjection(r.meta)?.valid === true, 'CANDIDATE_SETTLEMENT_INVALID');
  }

  async function waitCanonicalRetry(owner, delayMs = 1000) {
    assertCandidate(owner);
    await new Promise((resolve, reject) => {
      const signals = [owner.controller.signal, ...(owner.scope ? [owner.roundController.signal] : [])];
      let timer, expiry;
      const clear = () => { clearTimeout(timer); clearTimeout(expiry); for (const sig of signals) sig.removeEventListener('abort', wake); };
      const wake = () => { clear(); try { assertCandidate(owner); resolve(); } catch (error) { reject(error); } };
      timer = setTimeout(wake, delayMs);
      const until = Math.min(owner.runDeadline ?? Infinity, owner.roundDeadline ?? Infinity);
      if (until - Date.now() <= delayMs) expiry = setTimeout(() => { clear(); reject(failure(owner.runDeadline === until ? 'DEADLINE_EXCEEDED' : 'ROUND_DEADLINE_EXCEEDED')); }, Math.max(1, until - Date.now()));
      for (const sig of signals) sig.addEventListener('abort', wake, { once: true });
      if (signals.some((sig) => sig.aborted)) wake();
    });
    assertCandidate(owner);
  }

  async function readCanonical(owner, binding, factId, offerRetirement) {
    const { r } = owner;
    const read = () => coreCall(r, binding, 'fact_get', { fact_id: factId }, undefined, { guard: () => assertCandidate(owner), offerRetirement });
    assertCandidate(owner);
    for (let attempt = 0; ; attempt++) {
      try { return await read(); }
      catch (error) {
        if (!confirmedCoreBusy(error, 'fact_get') || attempt >= 4) throw error;
        assertCandidate(owner); candidateFencesClear(r);
        owner.marker.readbackRetry = { reserved: true, code: 'RESEARCH_RUNTIME_REJECTED', requestId: error.requestId };
        await persist(r); assertCandidate(owner);
        await waitCanonicalRetry(owner, 1000); assertCandidate(owner);
      }
    }
  }

  async function closeCandidate(owner, patch, factId) {
    const { r, sub } = owner;
    // Prepare the one atomic metadata packet only when its serialized write starts.
    // Memory retains the durable fence until acknowledgement; a valid issued
    // commit may finish after cancellation without reopening its old scope.
    const job = r.writes.catch(() => {}).then(async () => {
      assertCandidate(owner); candidateFencesClear(r);
      const packet = copy(r.meta), target = packet.submissions.find((s) => s.submissionId === sub.submissionId);
      Object.assign(target, patch); packet.candidateSettlement = null;
      if (factId && !packet.verifiedFactIds.includes(factId)) packet.verifiedFactIds.push(factId);
      await store.write(pathOf(r), encoded(packet), true);
      Object.assign(sub, patch);
      if (factId && !r.meta.verifiedFactIds.includes(factId)) r.meta.verifiedFactIds.push(factId);
      if (r.candidateOwner === owner && r.meta.candidateSettlement === owner.marker && r.meta.submissions.includes(sub)) {
        r.meta.candidateSettlement = null; r.candidateOwner = null; r.unsettledMutation = false;
      }
    });
    r.writes = job;
    job.catch((error) => {
      r.persistenceFailed = true; r.meta.cleanupPending = true;
      if (r.meta.submissionDiagnostics) r.meta.submissionDiagnostics.recordingComplete = false;
      r.meta.error ||= errorInfo(error);
    });
    await job;
  }

  async function verifySubmission(r, submissionId) {
    const sub = r.meta.submissions.find((s) => s.submissionId === submissionId);
    check(sub?.state === 'pending' && (!r.meta.privateAssignment || sub.assignmentVersion === r.meta.assignmentVersion),
      'SUBMISSION_NOT_ACTIVE');
    const owner = candidateOwner(r, sub);
    await phase(r, 'verifying');
    const payload = await store.readJson(sub.candidateFile);
    const verify = await workspace(r, 'verifier', sub.submissionId);
    sub.reportFile = verifierReportPath(r, sub.submissionId);
    await store.write(`${verify.relative}/STATEMENT.md`, payload.arguments.statement);
    await store.write(`${verify.relative}/PROOF.md`, payload.arguments.proof);
    await store.mkdir(`${verify.relative}/results/${sub.submissionId}`);
    sub.state = 'verifying'; await persist(r);
    const verifierTitle = formatVerifierSessionTitle({ projectId: r.meta.projectId, workerId: r.meta.workerId, statement: payload.arguments.statement, submissionId: sub.submissionId });
    verify.predecessors = payload.arguments.predecessors;
    const verdict = await round(r, 'verifier', verify, verifierPrompt(payload.arguments), sub.submissionId, verifierTitle);
    check(sub.reportWritten === true, 'VERIFICATION_REPORT_MISSING');
    const actualReport = report(await store.readJson(sub.reportFile));
    check(sub.reportDigest === reportDigest(actualReport), 'VERIFICATION_REPORT_CHANGED');
    await phase(r, 'submitting');
    assertCandidate(owner, false); candidateFencesClear(r);
    check(!candidatePending(r.meta) && !r.unsettledMutation, 'CANDIDATE_SETTLEMENT_PENDING');
    r.unsettledMutation = true; r.candidateOwner = owner;
    r.meta.candidateSettlement = owner.marker = { schemaVersion: 1, submissionId, stage: 'submitting', round: r.meta.round };
    await persist(r); assertCandidate(owner);
    let outcome, retireExchange, retireLookup, statement;
    for (let attempt = 0; ; attempt++) {
      try {
        outcome = await coreCall(r, payload.binding, 'fact_submit', payload.arguments, { candidateDigest: payload.prepared.candidateDigest, predecessorDigests: payload.prepared.predecessorDigests, verifierSessionId: verdict.sessionId, report: actualReport }, {
          guard: () => assertCandidate(owner), offerRetirement: (retire) => { retireExchange = retire; },
        });
        break;
      } catch (error) {
        if (!confirmedCoreBusy(error, 'fact_submit')) throw error;
        if (attempt < 4) {
          assertCandidate(owner); candidateFencesClear(r);
          await waitCanonicalRetry(owner, 1000); assertCandidate(owner);
          continue;
        }
        assertCandidate(owner); candidateFencesClear(r);
        const feedback = workerVerificationFeedback({ kind: 'operational_failure', submissionId, accepted: false,
          verification_verdict: actualReport.verdict, code: 'CANDIDATE_CORE_BUSY', repair_hints: actualReport.repair_hints },
        actualReport.verification_report, sub.assignmentVersion);
        await closeCandidate(owner, { state: 'not-recorded', operationalFailure: { kind: feedback.kind, code: feedback.code, verification_verdict: actualReport.verdict } });
        assertCandidate(owner, false);
        r.roundFeedback = feedback;
        const rejected = Object.assign(failure('CANDIDATE_CORE_BUSY'), { runtime: runtimeFailureInfo(error) });
        operationalFailures.set(rejected, owner); throw rejected;
      }
    }
    assertCandidate(owner);
    check(object(outcome) && typeof outcome.accepted === 'boolean', 'CORE_RESULT_INVALID');
    check(outcome.accepted === (actualReport.verdict === 'correct'), 'CORE_VERDICT_MISMATCH');
    sub.resultFile = pathOf(r, `submissions/${sub.submissionId}/result.json`); await store.write(sub.resultFile, encoded(outcome));
    if (outcome.write_error || outcome.accepted && !FID.test(outcome.fact_id || '')) throw Object.assign(failure('FACT_WRITE_FAILED', 'Verifier acceptance did not confirm fact persistence'), { indeterminate: true });
    if (outcome.accepted) {
      assertCandidate(owner);
      // Include newly accepted fact_id in the Worker's active refinementScope BEFORE canonical readback
      // so Core's fact_get readback accepts the just-persisted branch fact cleanly.
      if (r.meta.refinementScope) {
        const forbiddenSet = new Set(r.meta.refinementScope.forbiddenFactIds ?? []);
        if (!forbiddenSet.has(outcome.fact_id) && !r.meta.refinementScope.allowedFactIds.includes(outcome.fact_id)) {
          r.meta.refinementScope.allowedFactIds.push(outcome.fact_id);
        }
      }
      r.meta.candidateSettlement = owner.marker = { ...r.meta.candidateSettlement, stage: 'canonical-readback', factId: outcome.fact_id, resultFile: sub.resultFile };
      await persist(r); assertCandidate(owner);
      const stored = await readCanonical(owner, payload.binding, outcome.fact_id, (retire) => { retireLookup = retire; });
      const canonicalFact = canonicalLookupMatches(stored, outcome.fact_id);
      check(r.meta.privateAssignment ? canonicalFact : stored.fact_id === outcome.fact_id && typeof stored.markdown === 'string',
        'FACT_PERSISTENCE_UNCONFIRMED');
      if (r.meta.privateAssignment && !r.meta.refinementScope) {
        try { statement = factSections(stored.markdown, outcome.fact_id).statement; }
        catch { /* No reliable statement available. Preserve the confirmed ID. */ }
      }
      if (!canonicalFact) retireExchange = retireLookup = null;
      assertCandidate(owner);
    } else { check(outcome.verdict === 'wrong' && actualReport.verdict === 'wrong', 'VERIFICATION_REJECTED_WITH_ERROR'); }
    await closeCandidate(owner, outcome.accepted ? { state: 'accepted', factId: outcome.fact_id } : { state: 'rejected' }, outcome.accepted ? outcome.fact_id : undefined);
    const feedback = workerVerificationFeedback({
      submissionId: sub.submissionId, accepted: outcome.accepted,
      verdict: actualReport.verdict, fact_id: sub.factId || null, repair_hints: actualReport.repair_hints,
    }, actualReport.verification_report, sub.assignmentVersion);
    if (r.meta.privateAssignment) r.roundFeedback = feedback;
    if (outcome.accepted && r.meta.mode === 'project-worker' && sub.factId) {
      notifyWorkerEvent({
        kind: 'fact_accepted', ...(statement && { statement }),
        projectId: r.meta.projectId,
        workerId: r.meta.workerId ?? 'worker-1',
        ...(r.meta.workerLabel ? { workerLabel: r.meta.workerLabel } : {}),
        ...(r.meta.refinementScope ? { refinementBranchId: r.meta.refinementScope.branchId, refinementTaskId: r.meta.refinementScope.taskId ?? null } : {}),
        runId: r.meta.runId,
        subgoalId: sub.subgoalId ?? r.meta.subgoalId ?? null,
        ...(sub.assignmentVersion && { assignmentVersion: sub.assignmentVersion }),
        factId: sub.factId,
        at: Date.now(),
      });
    }
    assertCandidate(owner, false);
    const accepted = () => {
      assertCandidate(owner, false);
      return r.meta.candidateSettlement === null && sub.state === 'accepted' && sub.factId === outcome.fact_id && r.meta.verifiedFactIds.includes(sub.factId);
    };
    if (retireLookup && await workerToolStillEnabled(r, 'fact_submit').catch(() => false)) await retireLookup(accepted);
    if (retireExchange) await retireExchange(accepted);
    return feedback;
  }

  async function projectVerificationReads(identity, options) {
    fields(identity, ['projectId', 'runId', 'workerId', 'submissionId']);
    for (const id of Object.values(identity)) contextId(id);
    check(typeof options?.recheck === 'function', 'DEPENDENCY_MISSING');
    const ids = { ...identity };
    let observed;
    const recheck = !deferHistoricalWork ? options.recheck : async () => {
      await options.recheck();
      if (!runs.has(ids.runId) && !observed) {
        const r = await readPriorRun(ids.runId, (m) => check(m?.mode === 'project-worker' && m.projectId === ids.projectId
          && m.workerId === ids.workerId && m.runId === ids.runId, 'PROJECT_WORKER_MISMATCH'));
        await options.recheck();
        observed = r.meta;
      }
    };
    return auditVerificationReads(sdk, {
      identity: ids, getMeta: () => runs.get(ids.runId)?.meta ?? observed,
      store, recheck, budget: options.budget,
    });
  }

  async function recordSubmissionInputRejection(hostContext, safeCode) {
    let authorized;
    try { authorized = await authorizedInvocation('fact_submit', hostContext); assertInvocation(authorized.r, authorized.binding, authorized.entry); check(authorized.binding.role === 'worker', 'ROLE_DENIED'); }
    catch { return false; }
    const { r, binding } = authorized;
    if (r.meta.privateAssignment && r.roundSubmission && binding.assignmentVersion === r.meta.assignmentVersion) return false;
    beginSubmissionAttempt(r, binding, 'tool-validation', 'input-rejected', diagnosticCode(safeCode, 'SUBMISSION_INPUT_REJECTED'));
    const job = persist(r); r.operations.add(job);
    try { await job; return true; } finally { r.operations.delete(job); }
  }

  async function releaseSubmissionSlot(r, binding, entry, hostContext, validateOutcome = () => true) {
    // Drain any concurrent diagnostic write admitted while our own receipt saved.
    // The final check/clear has no await; failed or still-pending writes cannot reopen admission.
    let writing;
    do {
      writing = r.writes; await writing; assertInvocation(r, binding, entry);
      const current = await bindings.authorize('fact_submit', hostContext);
      assertInvocation(r, binding, entry); assertInvocation(r, current, entry);
    } while (writing !== r.writes);
    check(validateOutcome(), 'SUBMISSION_RELEASE_UNCONFIRMED');
    check(!candidatePending(r.meta) && !r.roundSubmission && !r.unsettledMutation && !r.meta.indeterminate && !r.meta.cleanupPending
      && !r.recoveryUnsettled && r.meta.pendingMutations.length === 0
      && !r.meta.submissions.some((sub) => ['pending', 'verifying'].includes(sub.state)), 'SUBMISSION_ALREADY_PENDING');
    entry.submitted = false;
  }

  async function verifyGoalCoverage({ projectId, baseArtifact, candidateExtracted, concludingFactId, concludingFactSha256, signal }) {
    const role = 'verifier', runId = 'coverage-' + randomUUID(), verificationId = 'check-' + randomUUID();
    const relative = `context/projects/${projectId}/research/${runId}/verifiers/${verificationId}`;
    const cwd = store.absolute(relative);
    const fact = candidateExtracted.facts.find((f) => f.factId === concludingFactId);
    check(fact?.sha256 === concludingFactSha256 && fact.statement?.trim(), 'COVERAGE_FACT_MISMATCH');
    const abort = AbortSignal.any([coverageShutdownSignal, ...(signal ? [signal] : []), AbortSignal.timeout(10 * 60_000)]);
    abort.throwIfAborted();
    const selection = await bounded(profiles.getRoleModel(role));
    check(selection?.role === role && selection.source === 'saved-role' && selection.agentId && selection.model?.provider && selection.model.id, 'SAVED_ROLE_INVALID');
    abort.throwIfAborted();
    const ws = await bounded(contexts.prepareResearchWorkspace({ projectId, runId, role, verificationId }));
    check(ws?.state === 'ready' && ws.projectId === projectId && ws.role === role
      && ws.runId === runId && ws.verificationId === verificationId && ws.cwd === cwd, 'WORKSPACE_MISMATCH');
    const glossary = (artifact) => ({
      definitions: artifact.definitions ?? {},
      facts: artifact.facts.map(({ factId, statement }) => ({ factId, statement })),
    });
    await bounded(Promise.all([
      store.write(relative + '/STATEMENT.md', baseArtifact.targetStatement),
      store.write(relative + '/PROOF.md', fact.statement),
      store.write(relative + '/DEFINITIONS.json', JSON.stringify({ base: glossary(baseArtifact), candidate: glossary(candidateExtracted) }, null, 2)),
    ]));
    const prompt = verificationPrompt('V2', { factId: concludingFactId });
    let active = true, binding, handle, result, submitted, attempted = false, invalid = false;
    const live = () => active && !abort.aborted && !isDisposed();
    const authority = createResearchBindings(sdk, { isRunActive: (id) => id === runId && live() });
    async function accept(name, args, context) {
      if (name === MATERIAL_READ) {
        const caller = await authority.authorize(name, context);
        return readMaterial(store, { ...caller, role: 'coverage' }, args, () => check(live(), 'COVERAGE_INTERRUPTED'));
      }
      try {
        check(name === 'math_coverage_report' && live(), 'ROLE_DENIED');
        check(!attempted, 'REPORT_CONFLICT'); attempted = true;
        const caller = await authority.authorize('math_verification_report', context);
        check(live() && caller.sessionId === binding.sessionId && caller.sessionPath === binding.sessionPath
          && caller.submissionId === verificationId, 'SESSION_BINDING_MISMATCH');
        submitted = copy(report(args));
        text(submitted.verification_report.summary, 256 * 1024);
        return { written: true };
      } catch (error) { invalid = true; throw error; }
    }
    const stopped = Promise.withResolvers();
    const onAbort = () => stopped.reject(failure('COVERAGE_INTERRUPTED'));
    abort.throwIfAborted();
    try {
      handle = sessions.start({
        role, selection: copy(selection), cwd, prompt, kind: 'math-coverage:' + runId,
        deadlineAt: Date.now() + 10 * 60_000, toolNames: [MATERIAL_READ, 'math_coverage_report'],
        onBound: async (actual) => {
          check(live() && !binding && actual.role === role && actual.agentId === selection.agentId && actual.cwd === cwd
            && !coverageReports.has(actual.sessionPath) && !bindings.hasActivePath(actual.sessionPath), 'SESSION_BINDING_MISMATCH');
          check(canonical(actual.model) === canonical(selection.model) && actual.thinkingLevel === selection.thinkingLevel, 'SESSION_MODEL_MISMATCH');
          binding = authority.register({
            role, cwd, runId, projectId, author: selection.agentId, agentId: selection.agentId,
            sessionId: actual.sessionId, sessionPath: actual.sessionPath, submissionId: verificationId,
          });
          coverageReports.set(binding.sessionPath, accept);
        },
        onUpdate: async (snapshot) => {
          if (!['preparing', 'running'].includes(snapshot.state)) active = false;
        },
      });
      check(handle?.done && typeof handle.stop === 'function' && typeof handle.snapshot === 'function', 'SESSION_HANDLE_INVALID');
      abort.addEventListener('abort', onAbort, { once: true });
      result = await Promise.race([handle.done, stopped.promise]);
      check(!isDisposed() && !abort.aborted && binding && result.sessionId === binding.sessionId && result.state === 'completed'
        && (!result.sessionPath || result.sessionPath === binding.sessionPath)
        && (!result.actualModel || canonical(result.actualModel) === canonical(selection.model))
        && result.modelStopReason === 'stop' && result.roundEnded === true && !result.error && !result.finalizing
        && !result.cleanupPending && !result.setupPending && !result.sendPending && !result.updateFailed, 'VERIFIER_NOT_NORMALLY_COMPLETED');
      check(!invalid && submitted, 'COVERAGE_REPORT_INVALID');
      if (submitted.verdict !== 'correct') throw Object.assign(failure('COVERAGE_NOT_ESTABLISHED'), {
        repairHints: submitted.repair_hints.replace(/\s+/g, ' ').trim().slice(0, 512),
      });
      return { verdict: 'correct', verifierSessionId: binding.sessionId, summary: submitted.verification_report.summary };
    } finally {
      active = false;
      abort.removeEventListener('abort', onAbort);
      if (binding) { coverageReports.delete(binding.sessionPath); authority.close(binding.sessionId); }
      if (!result && handle) result = await bounded(Promise.resolve().then(() => handle.stop())).catch(() => null);
      if (binding && result) sessionCleanup.retireEntries([{ ...result, role, sessionId: binding.sessionId, active: false }]);
    }
  }

  async function handleFactSubmit({ r, binding, entry, args, hostContext, invocationLive, releaseAfterAuthority, attempt, setSubmissionStage, setPrepareBusyError }) {
    setSubmissionStage('slot');
    check(binding.role === 'worker' && !entry.submitted, 'SUBMISSION_ALREADY_PENDING');
    setSubmissionStage('input');
    fields(args, ['statement', 'proof', 'predecessors', 'glossary_introduces', 'intuition', 'source_id', 'external_refs'], ['statement', 'proof']);
    text(args.statement, 256 * 1024); text(args.proof, 256 * 1024);
    const submissionId = `submission-${randomUUID()}`;
    verifierPrompt(args); // Reject before consuming this worker's submission slot.
    entry.submitted = true;
    setSubmissionStage('prepare');
    await persist(r); runStore.ensure(r); // The synchronous slot check/set above stays ahead of every await.
    let prepared, retirePreparation;
    try { prepared = await coreCall(r, binding, 'prepare_submission', args, undefined, { guard: invocationLive, offerRetirement: (retire) => { retirePreparation = retire; } }); }
    catch (error) { if (confirmedCoreBusy(error, 'prepare_submission')) setPrepareBusyError(error); throw error; }
    check(object(prepared) && SHA.test(prepared.candidateDigest || '') && object(prepared.predecessorDigests) && Object.entries(prepared.predecessorDigests).every(([k, v]) => FID.test(k) && typeof v === 'string' && SHA.test(v)) && object(prepared.precheck) && typeof prepared.precheck.passed === 'boolean', 'PREPARATION_INVALID');
    if (!prepared.precheck.passed) {
      attempt.outcome = 'precheck-rejected'; attempt.code = 'SUBMISSION_PRECHECK_REJECTED'; attempt.precheck = precheckDiagnostic(prepared.precheck);
      r.roundFeedback = { accepted: false, pending: false, precheck: prepared.precheck };
      await persist(r);
      await releaseSubmissionSlot(r, binding, entry, hostContext);
      return r.roundFeedback;
    }
    const candidateFile = pathOf(r, `submissions/${submissionId}/candidate.json`);
    await store.write(candidateFile, encoded({ binding: coreBinding(binding), arguments: args, prepared,
      ...(binding.assignmentVersion && { assignmentVersion: binding.assignmentVersion }) })); runStore.ensure(r);
    const submission = { submissionId, state: 'pending', candidateFile, workerSessionId: binding.sessionId,
      attemptId: attempt.attemptId, workerAgentId: binding.agentId,
      ...(r.meta.privateAssignment && { assignmentVersion: binding.assignmentVersion, subgoalId: binding.subgoalId ?? null }) };
    r.meta.submissions.push(submission); r.roundSubmission = submissionId;
    attempt.outcome = 'registered'; attempt.code = 'SUBMISSION_REGISTERED'; attempt.submissionId = submissionId;
    await persist(r); runStore.ensure(r);
    r.submissionReady?.();
    if (retirePreparation && passedPreparationMatches(args, prepared)) await releaseAfterAuthority(retirePreparation, () =>
      entry.submitted && r.roundSubmission === submissionId && submission.state === 'pending' && r.meta.submissions.includes(submission));
    return { pending: true, submissionId, accepted: false,
      nextAction: line(r.meta.mode === 'project-worker' ? 'submissionPending' : 'timedSubmissionPending') };
  }

  function reportDigest(value) { return createHash('sha256').update(encoded(value)).digest('hex'); }

  async function readReview(r, binding, id) {
    const meta = r.meta;
    const sub = workerSubmission(meta, id);
    check(hasReview(meta, sub) && sub.workerAgentId === binding.agentId
      && binding.runId === meta.runId && binding.projectId === meta.projectId && binding.workerId === meta.workerId
      && sub.assignmentVersion === binding.assignmentVersion, 'WORKER_REVIEW_UNAVAILABLE');
    check(sub.reportFile === verifierReportPath(r, id) && SHA.test(sub.reportDigest), 'WORKER_REVIEW_INTEGRITY');
    let original;
    try { original = await store.readJson(sub.reportFile); }
    catch (error) {
      if (error.code === 'ENOENT' || error instanceof SyntaxError) throw failure('WORKER_REVIEW_INTEGRITY');
      throw error;
    }
    try { report(original); } catch { throw failure('WORKER_REVIEW_INTEGRITY'); }
    check(reportDigest(original) === sub.reportDigest, 'WORKER_REVIEW_INTEGRITY');
    check(original.verdict === 'wrong', 'WORKER_REVIEW_UNAVAILABLE');
    const f = workerVerificationFeedback({ verdict: original.verdict, repair_hints: original.repair_hints,
      ...(sub.operationalFailure ?? {}) }, original.verification_report, sub.assignmentVersion);
    return { section: 'review', submissionId: id, review: reviewText(f) };
  }

  async function handleVerificationReport({ r, binding, entry, args }) {
    check(binding.role === 'verifier' && binding.submissionId === entry.submissionId, 'ROLE_DENIED');
    const sub = r.meta.submissions.find((s) => s.submissionId === binding.submissionId);
    check(sub?.state === 'verifying' && sub.reportFile, 'SUBMISSION_NOT_ACTIVE');
    report(args);
    if (sub.reportWritten) { check(canonical(await store.readJson(sub.reportFile)) === canonical(args), 'REPORT_CONFLICT'); return { written: true }; }
    check(!sub.reportWriting, 'REPORT_BUSY'); sub.reportWriting = true;
    try {
      await store.write(sub.reportFile, encoded(args)); sub.reportDigest = reportDigest(args); sub.reportWritten = true; await persist(r); runStore.ensure(r); return { written: true };
    } catch (e) {
      sub.reportWriting = false;
      void terminate(r, 'failed', e); throw e;
    }
  }

  async function handleSubmissionAttemptError({ r, binding, entry, hostContext, attempt, submissionStage, prepareBusyError, error }) {
    if (attempt && attempt.outcome === 'processing') {
      attempt.outcome = submissionStage === 'slot' ? 'slot-rejected' : submissionStage === 'input' ? 'input-rejected' : 'prepare-error';
      attempt.code = diagnosticCode(error?.code, 'SUBMISSION_FAILED');
      if (['revoked_candidate', 'revoked'].includes(error?.coreError?.code)) attempt.coreCode = error.coreError.code;
      if (prepareBusyError === error) {
        await persist(r); // No retry permission until this attempt's diagnostic is durable.
        await releaseSubmissionSlot(r, binding, entry, hostContext, () => confirmedCoreBusy(error, 'prepare_submission'));
        throw Object.assign(failure('SUBMISSION_CORE_BUSY'), { runtime: runtimeFailureInfo(error) });
      }
      if (submissionStage === 'prepare' && error?.code === 'RESEARCH_RUNTIME_REJECTED'
        && ['predecessor_forbidden_in_refinement', 'predecessor_out_of_refinement_scope'].includes(error?.coreError?.code)
        && error?.indeterminate === false) {
        await persist(r);
        await releaseSubmissionSlot(r, binding, entry, hostContext);
        throw error;
      }
      await persist(r).catch(() => {}); // persist latches storage uncertainty; preserve the original submission error.
    }
    throw error;
  }

  return Object.freeze({
    beginSubmissionAttempt,
    operationalFailure,
    verifySubmission,
    projectVerificationReads,
    recordSubmissionInputRejection,
    verifyGoalCoverage,
    hasCoverageSession: (sessionPath) => coverageReports.has(sessionPath),
    tryHandleCoverageReport: (name, args, hostContext) => {
      const handler = coverageReports.get(hostContext?.sessionPath);
      return handler ? { handled: true, promise: handler(name, args, hostContext) } : { handled: false };
    },
    handleFactSubmit,
    handleVerificationReport,
    readReview,
    handleSubmissionAttemptError,
  });
}
