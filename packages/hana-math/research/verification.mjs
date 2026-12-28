import { factSections } from '../fact-sections.mjs';
import { selectedProofId } from '../proof-artifact-pins.mjs';
import { evaluateSeedInvalidationImpact } from '../seed-provenance.mjs';
import { line } from '../messages.mjs';
import { objectiveEvent } from '../objective-tools.mjs';
import { createHash, randomUUID } from 'node:crypto';
import { formatVerifierSessionTitle } from '../session-naming.mjs';
import { submissionProjection } from '../submission-diagnostics.mjs';
import { runtimeFailureInfo } from '../runtime/research-runtime.mjs';
import { contextId } from '../context-service.mjs';
import { createResearchBindings } from '../research-bindings.mjs';
import { MATERIAL_READ, predecessorPath, readMaterial } from '../material-read.mjs';
import { auditVerificationReads } from '../verification-read-audit.mjs';
import { workerSubmission, hasReview, workerVerificationFeedback, verificationPrompt, reviewText, SESSION_PROMPT_BYTES } from '../verification-report.mjs';
import {
  FID,
  trackOperation,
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
  preparationMatches,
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
  isDisposed,
  coverageShutdownSignal,
  runs, persist, ensure, assertRound, readPriorRun, notifyWorkerEvent,
  terminate, phase, coreCall, round, workspace, workerToolStillEnabled, assertInvocation, authorizedInvocation,
}) {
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

  function verifierPrompt(args, objective = false) {
    const predecessors = args.predecessors ?? [];
    check(Array.isArray(predecessors) && predecessors.every((id) => typeof id === 'string' && FID.test(id)), 'INVALID_INPUT');
    const parts = { statementBytes: Buffer.byteLength(args.statement), statement: args.statement,
      proofBytes: Buffer.byteLength(args.proof), proof: args.proof };
    if (!objective) {
      const paths = predecessors.map((fact_id) => ({ fact_id, path: predecessorPath(fact_id) }));
      return verificationPrompt('V1', { ...parts, glossaryLocation: 'glossary.json', factIdAndLocationList: JSON.stringify(paths) });
    }
    const prompt = objectiveEvent('verification', { ...parts, factIds: JSON.stringify(predecessors) });
    check(Buffer.byteLength(prompt) <= SESSION_PROMPT_BYTES, 'VERIFIER_INPUT_TOO_LARGE');
    return prompt;
  }

  function objectiveRejectedText(feedback, submissionId) {
    const review = reviewText(feedback, { includeVerdict: false });
    const full = objectiveEvent('rejected', { review });
    return Buffer.byteLength(`${submissionId}\n\n${full}`) <= SESSION_PROMPT_BYTES ? full
      : objectiveEvent('rejected', { review: objectiveEvent('reviewContinues', {
        reviewPath: `reviews/${submissionId}.md`,
      }) });
  }

  function coreSubmission(args, objectiveId) {
    if (!objectiveId) return args;
    const { factId, title, statement, ...proof } = args;
    return { objective_id: objectiveId, ...proof, ...(factId ? { fact_id: factId } : { title, statement }) };
  }

  function operationalFailure(r, scope, job, error) {
    const proof = error && operationalFailures.get(error);
    return !!(proof && proof.r === r && proof.scope === scope && proof.job === job && proof.round === r.meta.round
      && r.meta.submissions.includes(proof.sub) && proof.sub.state === 'not-recorded' && !candidatePending(r.meta));
  }

  function assertCandidate(owner, marker = true) {
    const { r, sub } = owner; assertRound(owner);
    check(r.meta.submissions.includes(sub) && (r.meta.privateAssignment?.objectiveId
      ? sub.assignmentVersion === r.meta.assignmentVersion && sub.workerSessionId === r.meta.sessions.findLast(s => s.role === 'worker')?.sessionId
      : r.roundSubmission === sub.submissionId), 'CANDIDATE_SCOPE_CHANGED');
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

  async function readCanonical(owner, binding, factId, proofId, offerRetirement) {
    const { r } = owner;
    const read = () => coreCall(r, binding, 'fact_get', { fact_id: factId, ...(proofId ? { proof_id: proofId } : {}) }, undefined, { guard: () => assertCandidate(owner), offerRetirement });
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

  // The App resolves the active projection in the submitted candidate's
  // project. No proof, title or author enters the independent review.
  async function readStatement(owner, binding, factId) {
    const stored = await coreCall(owner.r, binding, 'fact_get', { fact_id: factId }, undefined,
      { guard: () => assertCandidate(owner, false) });
    check(canonicalLookupMatches(stored, factId) && selectedProofId(stored.markdown), 'INVALID_FACT_SECTION');
    const impact = await evaluateSeedInvalidationImpact(sdk.dataDir, binding.projectId);
    check(!impact.affectedFactIds.includes(factId), 'PROOF_SEED_INVALIDATED');
    return { factId, statement: factSections(stored.markdown, factId).statement };
  }

  async function verifySubmission(r, submissionId) {
    const sub = r.meta.submissions.find((s) => s.submissionId === submissionId);
    const objective = r.meta.privateAssignment?.objectiveId;
    check(sub?.state === 'pending' && (!r.meta.privateAssignment || sub.assignmentVersion === r.meta.assignmentVersion),
      'SUBMISSION_NOT_ACTIVE');
    const owner = candidateOwner(r, sub);
    if (!objective || r.meta.phase === 'working') await phase(r, 'verifying');
    const payload = await store.readJson(sub.candidateFile);
    if (objective) check(recordDigest(payload) === sub.candidateSha256 && payload.assignmentVersion === sub.assignmentVersion,
      'CANDIDATE_SCOPE_CHANGED');
    const verify = await workspace(r, 'verifier', sub.submissionId);
    sub.reportFile = verifierReportPath(r, sub.submissionId);
    if (objective) {
      verify.readStatement = readStatement.bind(null, owner, payload.binding);
    } else {
      verify.predecessors = payload.arguments.predecessors;
      await store.write(`${verify.relative}/STATEMENT.md`, payload.arguments.statement);
      await store.write(`${verify.relative}/PROOF.md`, payload.arguments.proof);
    }
    await store.mkdir(`${verify.relative}/results/${sub.submissionId}`);
    sub.state = 'verifying'; await persist(r);
    const verifierTitle = formatVerifierSessionTitle({ projectId: r.meta.projectId, workerId: r.meta.workerId, statement: payload.arguments.statement, submissionId: sub.submissionId });
    const verdict = await round(r, 'verifier', verify, verifierPrompt(payload.arguments, objective), sub.submissionId, verifierTitle);
    const commit = () => registerReview(owner, payload, verdict);
    if (!objective) return commit();
    // Judgments run independently. Only publishing to the shared graph and
    // reading back the selected proof use the run's single settlement journal.
    const job = (r.registration ?? Promise.resolve()).catch(() => {}).then(commit);
    r.registration = job;
    try { return await job; }
    finally { if (r.registration === job) delete r.registration; }
  }

  async function registerReview(owner, payload, verdict) {
    const { r, sub } = owner, { submissionId } = sub;
    const objective = r.meta.privateAssignment?.objectiveId;
    assertCandidate(owner, false);
    if (objective && (verdict.interrupted || !sub.reportWritten)) {
      assertCandidate(owner, false); candidateFencesClear(r);
      check(!candidatePending(r.meta) && !r.unsettledMutation && (!sub.reportWriting || sub.reportWritten), 'SUBMISSION_UNSETTLED');
      const code = verdict.interrupted ?? 'VERIFICATION_REPORT_MISSING';
      await persist(r, { commit: meta => {
        const item = meta.submissions.find(s => s.submissionId === submissionId);
        item.state = 'interrupted'; item.interruption = code;
      } });
      return { submissionId, interrupted: code, text: objectiveEvent('reviewInterrupted') };
    }
    check(sub.reportWritten === true, 'VERIFICATION_REPORT_MISSING');
    const actualReport = await store.readJson(sub.reportFile);
    check(sub.reportDigest === recordDigest(actualReport), 'VERIFICATION_REPORT_CHANGED');
    await phase(r, 'submitting');
    assertCandidate(owner, false); candidateFencesClear(r);
    check(!candidatePending(r.meta) && !r.unsettledMutation, 'CANDIDATE_SETTLEMENT_PENDING');
    r.unsettledMutation = true; r.candidateOwner = owner;
    r.meta.candidateSettlement = owner.marker = { schemaVersion: 1, submissionId, stage: 'submitting', round: r.meta.round };
    await persist(r); assertCandidate(owner);
    let outcome, retireExchange, retireLookup, statement;
    for (let attempt = 0; ; attempt++) {
      try {
        outcome = await coreCall(r, payload.binding, 'fact_submit', coreSubmission(payload.arguments, objective), { candidateDigest: payload.prepared.candidateDigest, predecessorDigests: payload.prepared.predecessorDigests, verifierSessionId: verdict.sessionId, report: actualReport }, {
          guard: () => assertCandidate(owner), offerRetirement: (retire) => { retireExchange = retire; },
        });
        break;
      } catch (error) {
        const busy = confirmedCoreBusy(error, 'fact_submit');
        if (objective && error.code === 'RESEARCH_RUNTIME_REJECTED' && error.indeterminate === false
          && (!busy || attempt >= 4 || actualReport.verdict === 'wrong')) {
          const code = busy ? 'CANDIDATE_CORE_BUSY' : diagnosticCode(error.coreError?.code, error.code);
          const operationalFailure = { kind: 'operational_failure', code, verification_verdict: actualReport.verdict };
          await closeCandidate(owner, { state: actualReport.verdict === 'wrong' ? 'rejected' : 'not-recorded', operationalFailure });
          if (actualReport.verdict === 'wrong') {
            // The audit copy failed, not the independent judgment.
            return { submissionId, accepted: false, verdict: 'wrong', text: objectiveRejectedText(actualReport, submissionId) };
          }
          return { submissionId, registrationFailed: code.toUpperCase(), text: objectiveEvent('registrationFailed', { reason: code }) };
        }
        if (!busy) throw error;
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
    if (outcome.write_error || outcome.accepted && (!FID.test(outcome.fact_id || '')
      || objective && (!FID.test(outcome.proof_id || '') || typeof outcome.alternative !== 'boolean'))) throw Object.assign(failure('FACT_WRITE_FAILED', 'Verifier acceptance did not confirm fact persistence'), { indeterminate: true });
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
      const stored = await readCanonical(owner, payload.binding, outcome.fact_id, outcome.proof_id, (retire) => { retireLookup = retire; });
      const canonicalFact = canonicalLookupMatches(stored, outcome.fact_id);
      check(r.meta.privateAssignment ? canonicalFact : stored.fact_id === outcome.fact_id && typeof stored.markdown === 'string',
        'FACT_PERSISTENCE_UNCONFIRMED');
      if (objective) {
        statement = factSections(stored.markdown, outcome.fact_id).statement;
        check(selectedProofId(stored.markdown) === outcome.proof_id && statement.trim() === payload.arguments.statement.trim()
          && (!payload.arguments.factId || payload.arguments.factId === outcome.fact_id), 'FACT_PERSISTENCE_UNCONFIRMED');
      }
      if (!canonicalFact) retireExchange = retireLookup = null;
      assertCandidate(owner);
    } else { check(outcome.verdict === 'wrong' && actualReport.verdict === 'wrong', 'VERIFICATION_REJECTED_WITH_ERROR'); }
    await closeCandidate(owner, outcome.accepted ? { state: 'accepted', factId: outcome.fact_id,
      ...(outcome.proof_id ? { proofId: outcome.proof_id } : {}), ...(outcome.alternative !== undefined ? { alternative: outcome.alternative } : {}) } : { state: 'rejected' }, outcome.accepted ? outcome.fact_id : undefined);
    const feedback = workerVerificationFeedback({
      submissionId: sub.submissionId, accepted: outcome.accepted,
      verdict: actualReport.verdict, fact_id: outcome.fact_id || sub.factId || null, repair_hints: actualReport.repair_hints,
    }, actualReport.verification_report, sub.assignmentVersion);
    if (objective && outcome.accepted) {
      Object.assign(feedback, {
        factId: outcome.fact_id, proofId: outcome.proof_id, alternative: outcome.alternative,
        title: payload.prepared.title, statement,
      });
      feedback.text = objectiveEvent(outcome.alternative ? 'alternativeRegistered' : 'registered', feedback);
    } else if (objective) feedback.text = objectiveRejectedText(feedback, sub.submissionId);
    if (r.meta.privateAssignment && !objective) r.roundFeedback = feedback;
    if (outcome.accepted && r.meta.refinementScope && sub.factId) {
      notifyWorkerEvent({
        kind: 'fact_accepted', ...(statement && { statement }),
        projectId: r.meta.projectId,
        workerId: r.meta.workerId, runId: r.meta.runId,
        refinementBranchId: r.meta.refinementScope.branchId, refinementTaskId: r.meta.refinementScope.taskId,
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
    const recheck = async () => {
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
    const job = persist(r), finish = trackOperation(r, job);
    try { await job; return true; } finally { finish(); }
  }

  async function notSubmitted(r, reason) {
    await persist(r);
    return { pending: false, accepted: false, text: objectiveEvent('notSubmitted', { reason }) };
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

  async function verifyGoalCoverage({ projectId, baseArtifact, candidateExtracted, narrative, signal }) {
    const role = 'verifier', runId = 'coverage-' + randomUUID(), verificationId = 'check-' + randomUUID();
    const relative = `context/projects/${projectId}/research/${runId}/verifiers/${verificationId}`;
    const cwd = store.absolute(relative);
    const conclusions = candidateExtracted.rootFactIds.map(factId => {
      const fact = candidateExtracted.facts.find(f => f.factId === factId);
      check(fact?.statement?.trim() && fact.sha256 === candidateExtracted.proofManifest.factDigests[factId], 'COVERAGE_FACT_MISMATCH');
      return { factId, statement: fact.statement };
    });
    const abort = AbortSignal.any([coverageShutdownSignal, ...(signal ? [signal] : []), AbortSignal.timeout(10 * 60_000)]);
    abort.throwIfAborted();
    const selection = await bounded(profiles.getRoleModel(role));
    check(selection?.role === role && selection.source === 'saved-role' && selection.agentId && selection.model?.provider && selection.model.id, 'SAVED_ROLE_INVALID');
    abort.throwIfAborted();
    const ws = await bounded(contexts.prepareResearchWorkspace({ projectId, runId, role, verificationId }));
    check(ws?.state === 'ready' && ws.projectId === projectId && ws.role === role
      && ws.runId === runId && ws.verificationId === verificationId && ws.cwd === cwd, 'WORKSPACE_MISMATCH');
    const glossary = artifact => ({
      definitions: artifact.definitions ?? {},
      facts: artifact.facts.map(({ factId, statement }) => ({ factId, statement })),
    });
    await bounded(Promise.all([
      store.write(relative + '/STATEMENT.md', candidateExtracted.targetStatement),
      store.write(relative + '/PROOF.md', JSON.stringify({ conclusions, narrative }, null, 2)),
      store.write(relative + '/DEFINITIONS.json', JSON.stringify({
        base: baseArtifact && glossary(baseArtifact), candidate: glossary(candidateExtracted),
      }, null, 2)),
    ]));
    const prompt = verificationPrompt('V2');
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
        repairHints: reviewText(submitted, { includeVerdict: false }).slice(0, 2048),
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

  async function handleFactSubmit({ r, binding, entry, args, hostContext, invocationLive, releaseAfterAuthority }) {
    check(binding.role === 'worker', 'ROLE_DENIED');
    const objective = r.meta.privateAssignment?.objectiveId;
    const attempt = beginSubmissionAttempt(r, binding, 'backend');
    let failureOutcome = 'input-rejected', busy = false;
    try {
      encoded(args); check(object(args), 'INVALID_INPUT');
      if (!objective) {
        if (entry.submitted) {
          failureOutcome = 'slot-rejected';
          throw failure('SUBMISSION_ALREADY_PENDING');
        }
        const { title, ...submission } = args;
        args = submission;
        fields(args, ['statement', 'proof', 'predecessors', 'glossary_introduces', 'intuition', 'source_id', 'external_refs'], ['statement', 'proof']);
      } else {
        const claim = args.factId === undefined ? ['title', 'statement'] : ['factId'];
        fields(args, [...claim, 'proof', 'predecessors', 'intuition', 'external_refs'], [...claim, 'proof']);
        if (args.factId !== undefined) check(typeof args.factId === 'string' && FID.test(args.factId), 'INVALID_INPUT');
        else text(args.title, 4096);
      }
      text(args.proof, 256 * 1024);
      if (!args.factId) { text(args.statement, 256 * 1024); verifierPrompt(args, objective); }
      const input = coreSubmission(args, objective);
      const submissionId = `submission-${randomUUID()}`;
      if (!objective) entry.submitted = true;
      failureOutcome = 'prepare-error';
      await persist(r); ensure(r);
      let prepared, retirePreparation;
      try { prepared = await coreCall(r, binding, 'prepare_submission', input, undefined, { guard: invocationLive, offerRetirement: (retire) => { retirePreparation = retire; } }); }
      catch (error) { busy = confirmedCoreBusy(error, 'prepare_submission'); throw error; }
      check(preparationMatches(input, prepared), 'PREPARATION_INVALID');
      if (!prepared.precheck.passed) {
        attempt.outcome = 'precheck-rejected'; attempt.code = 'SUBMISSION_PRECHECK_REJECTED'; attempt.precheck = precheckDiagnostic(prepared.precheck);
        if (objective) return notSubmitted(r, prepared.precheck.detail || prepared.precheck.status || attempt.code);
        r.roundFeedback = { accepted: false, pending: false, precheck: prepared.precheck };
        await persist(r);
        await releaseSubmissionSlot(r, binding, entry, hostContext);
        return r.roundFeedback;
      }
      const candidateArgs = { ...args };
      if (args.factId) {
        check(prepared.statement && prepared.title, 'PREPARATION_INVALID');
        candidateArgs.statement = prepared.statement; candidateArgs.title = prepared.title;
        verifierPrompt(candidateArgs, objective);
      }
      const candidateFile = pathOf(r, `submissions/${submissionId}/candidate.json`);
      const { candidateDigest, predecessorDigests, precheck } = prepared;
      const candidate = encoded({ binding: coreBinding(binding), arguments: candidateArgs,
        prepared: { candidateDigest, predecessorDigests, precheck, ...(objective && { title: prepared.title ?? args.title }) },
        ...(binding.assignmentVersion && { assignmentVersion: binding.assignmentVersion }) });
      await store.write(candidateFile, candidate); ensure(r);
      const submission = { submissionId, state: 'pending', candidateFile, workerSessionId: binding.sessionId,
        ...(objective && { candidateSha256: createHash('sha256').update(candidate).digest('hex') }),
        workerAgentId: binding.agentId,
        attemptId: attempt.attemptId,
        ...(r.meta.privateAssignment && { assignmentVersion: binding.assignmentVersion }) };
      r.meta.submissions.push(submission);
      if (objective) entry.submitted = true; // Recovery evidence, never an admission check.
      else r.roundSubmission = submissionId;
      attempt.outcome = 'registered'; attempt.code = 'SUBMISSION_REGISTERED'; attempt.submissionId = submissionId;
      await persist(r); ensure(r);
      if (objective) r.submissionReady(submissionId);
      if (retirePreparation) {
        const saved = () => r.meta.submissions.includes(submission) && (!!objective || entry.submitted && submission.state === 'pending');
        try { await releaseAfterAuthority(retirePreparation, saved); }
        catch (error) {
          // Leave the exchange intact on a lookup timeout. An explicit denial or codeless error still fails the call, not the review.
          if (!objective || !error?.code || !['RPC_TIMEOUT', 'CONTROL_TIMEOUT', 'AUTHORITY_TIMEOUT', 'APP_RUNTIME_IPC_TIMEOUT'].includes(error.code)) throw error;
          invocationLive();
        }
      }
      if (!objective) r.submissionReady?.(submissionId);
      return { pending: true, submissionId, accepted: false,
        ...(objective ? { text: objectiveEvent('submitted') }
          : { nextAction: line(r.meta.mode === 'project-worker' ? 'submissionPending' : 'timedSubmissionPending') }) };
    } catch (error) {
      if (attempt.outcome !== 'processing') throw error;
      attempt.outcome = failureOutcome;
      attempt.code = diagnosticCode(error?.code, 'SUBMISSION_FAILED');
      if (['revoked_candidate', 'revoked'].includes(error?.coreError?.code)) attempt.coreCode = error.coreError.code;
      if (objective && failureOutcome === 'input-rejected') return notSubmitted(r, attempt.code);
      if (objective && !busy && failureOutcome === 'prepare-error'
        && (error.code === 'VERIFIER_INPUT_TOO_LARGE' || error.code === 'RESEARCH_RUNTIME_REJECTED'
          && error.indeterminate === false && error.cleanup?.confirmed !== false)) {
        ensure(r);
        return notSubmitted(r, diagnosticCode(error.coreError?.code, attempt.code));
      }
      if (busy) {
        await persist(r); // No retry permission until this attempt's diagnostic is durable.
        if (objective) invocationLive();
        else await releaseSubmissionSlot(r, binding, entry, hostContext, () => confirmedCoreBusy(error, 'prepare_submission'));
        throw Object.assign(failure('SUBMISSION_CORE_BUSY'), { runtime: runtimeFailureInfo(error) });
      }
      if (failureOutcome === 'prepare-error' && error?.code === 'RESEARCH_RUNTIME_REJECTED'
        && ['predecessor_forbidden_in_refinement', 'predecessor_out_of_refinement_scope'].includes(error?.coreError?.code)
        && error?.indeterminate === false) {
        await persist(r);
        await releaseSubmissionSlot(r, binding, entry, hostContext);
        throw error;
      }
      await persist(r).catch(() => {}); // persist latches storage uncertainty; preserve the original submission error.
      throw error;
    }
  }

  function recordDigest(value) { return createHash('sha256').update(encoded(value)).digest('hex'); }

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
    check(recordDigest(original) === sub.reportDigest, 'WORKER_REVIEW_INTEGRITY');
    check(original.verdict === 'wrong', 'WORKER_REVIEW_UNAVAILABLE');
    const review = reviewText({ ...original, ...sub.operationalFailure }, { includeVerdict: !binding.objectiveId });
    return { section: 'review', submissionId: id, review };
  }

  async function handleVerificationReport({ r, binding, entry, args }) {
    check(binding.role === 'verifier' && binding.submissionId === entry.submissionId, 'ROLE_DENIED');
    const sub = r.meta.submissions.find((s) => s.submissionId === binding.submissionId);
    check(sub?.state === 'verifying' && sub.reportFile, 'SUBMISSION_NOT_ACTIVE');
    report(args);
    const receipt = { written: true, ...(binding.objectiveId && { text: 'Report recorded. End your turn.' }) };
    if (binding.objectiveId && args.verdict === 'correct') text(args.verification_report.summary, 256 * 1024);
    if (sub.reportWritten) { check(canonical(await store.readJson(sub.reportFile)) === canonical(args), 'REPORT_CONFLICT'); return receipt; }
    check(!sub.reportWriting, 'REPORT_BUSY'); sub.reportWriting = true;
    try {
      await store.write(sub.reportFile, encoded(args));
      const digest = recordDigest(args);
      await persist(r, { commit: meta => {
        const target = meta.submissions.find((s) => s.submissionId === sub.submissionId);
        if (target) { target.reportDigest = digest; target.reportWritten = true; }
      } });
      ensure(r);
      sub.reportWriting = false;
      return receipt;
    } catch (e) {
      sub.reportWriting = false;
      if (!binding.objectiveId) void terminate(r, 'failed', e);
      throw e;
    }
  }

  return Object.freeze({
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
  });
}
