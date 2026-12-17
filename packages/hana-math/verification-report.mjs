import { line, message } from './messages.mjs';
import { researchToolName } from './research-bindings.mjs';
import { WORKER_CONTEXT_TOOL } from './worker-context.mjs';

// Issue annotations, never verdicts or operational failure codes.
export const VERIFICATION_REASONS = Object.freeze(['incorrect', 'incomplete', 'unresolved']);
export const SESSION_PROMPT_BYTES = 512 * 1024;
const fits = text => Buffer.byteLength(text) <= SESSION_PROMPT_BYTES;
const join = rows => rows.filter(Boolean).join('\n');
const failure = () => { throw Object.assign(new Error('VERIFIER_INPUT_TOO_LARGE'), { code: 'VERIFIER_INPUT_TOO_LARGE' }); };

export function verificationPrompt(key, fields) {
  const body = message(key, fields);
  const end = body.indexOf('\n');
  const reportTool = researchToolName('math_verification_report', { coverage: key === 'V2' });
  const prompt = body.slice(0, end + 1) + message('V0', { reportTool }) + body.slice(end);
  if (!fits(prompt)) failure();
  return prompt;
}

export function workerVerificationFeedback(receipt, report, assignmentVersion) {
  return { ...receipt, ...(assignmentVersion && { assignmentVersion }),
    ...(receipt.verdict === 'wrong' || receipt.verification_verdict === 'wrong' ? { verification_report: report } : {}) };
}

function verdictLine(f) {
  if (f.kind === 'operational_failure') return line(f.verification_verdict === 'correct' ? 'notRecorded'
    : f.verification_verdict === 'wrong' ? 'rejectedWrite' : 'interrupted');
  if (f.accepted && f.verdict === 'correct' && /^[0-9a-f]{16}$/.test(f.fact_id)) return line('passed', { factId: f.fact_id });
  if (f.verdict === 'wrong') return line('rejected');
  return line('uncertain');
}

function reviewLines(f) {
  const report = f.verification_report;
  if (!report) return [];
  const body = [];
  if (report.summary) body.push(line('reviewSummary', report));
  let unresolved = false;
  for (const group of ['critical_errors', 'gaps']) {
    const items = report[group];
    if (!items?.length) continue;
    body.push(group);
    for (const row of items) {
      const reasonIfPresent = row.reason ? `Classification: ${row.reason}.` : '';
      const text = line('issue', { ...row, reasonIfPresent });
      body.push(reasonIfPresent ? text : text.slice(0, -1));
      unresolved ||= row.reason === 'unresolved';
    }
  }
  if (unresolved) body.push(line('unresolved'));
  if (f.repair_hints) body.push(line('repair', { repairHints: f.repair_hints }));
  return body.length ? body : [line('noIssues')];
}

export function reviewText(feedback) {
  return join([verdictLine(feedback), ...reviewLines(feedback)]);
}

export function workerSubmission(meta, id) {
  const [sub, duplicate] = meta.submissions.filter(s => s.submissionId === id);
  if (!sub || duplicate || !sub.attemptId || !sub.workerAgentId || sub.workerAgentId !== meta.selections?.worker?.agentId) return null;
  const owner = meta.sessions.find(s => s.role === 'worker' && s.sessionId === sub.workerSessionId);
  return owner && owner.assignmentVersion === sub.assignmentVersion && owner.agentId === sub.workerAgentId ? sub : null;
}

export function hasReview(meta, sub) {
  return sub?.reportWritten === true && sub.assignmentVersion === meta.assignmentVersion && (sub.state === 'rejected'
    || sub.state === 'not-recorded' && sub.operationalFailure?.verification_verdict !== 'correct');
}

export function withReview(prefix, f, { meta, recovery = false, advice = '' } = {}) {
  const combine = body => [prefix, body, advice].filter(Boolean).join('\n\n');
  if (!f) return combine('');
  if (f.precheck) {
    const detail = typeof f.precheck.detail === 'string' ? f.precheck.detail : '';
    const notice = combine('The candidate did not reach independent review. ' + detail);
    if (!fits(notice)) failure();
    return notice;
  }
  const version = f.assignmentVersion ?? f.submissionId;
  const old = f.assignmentVersion && f.assignmentVersion !== meta?.assignmentVersion;
  const title = old ? `Review of ${version}. The active assignment is ${meta.assignmentVersion}.` : `Review of ${version}`;
  const prior = recovery && !old && meta?.verifiedFactIds?.filter(id => id !== f.fact_id
    && (!f.assignmentVersion || meta.submissions.some(s => s.factId === id && s.assignmentVersion === f.assignmentVersion)));
  function build(body) {
    const state = recovery && !old
      ? join([`Last confirmed state for ${version} — ${verdictLine(f)}`, prior?.length && `Registered Fact IDs for this work — ${prior.join(', ')}.`,
        body, 'The earlier submission text is not included. Do not infer the argument from the verdict.'])
      : join([title, verdictLine(f), body]);
    const retry = !old && f.kind === 'operational_failure' && f.verification_verdict === 'correct';
    return combine(join([state, retry && 'Recheck the current premises. Any new submission requires the complete argument and a fresh review.']));
  }
  const rows = reviewLines(f);
  const rendered = build(join(rows));
  if (fits(rendered)) return rendered;
  const sub = !old && meta && workerSubmission(meta, f.submissionId);
  const available = hasReview(meta, sub) && /^[0-9a-f]{64}$/.test(sub.reportDigest)
    && (f.verdict ?? f.verification_verdict) === 'wrong';
  const contextTool = researchToolName(WORKER_CONTEXT_TOOL, { refinement: !!meta?.refinementScope });
  const notice = available ? line('readReview', {
    feedbackReadback: `${contextTool}(${JSON.stringify({ section: 'review', submissionId: f.submissionId })})`,
  }) : line('unavailableReview');
  const kept = [];
  for (const row of rows) {
    if (!fits(build(join([...kept, row, notice])))) break;
    kept.push(row);
  }
  if (kept.some(row => row.endsWith(' Classification: unresolved.')) && !kept.includes(line('unresolved'))
    && fits(build(join([...kept, line('unresolved'), notice])))) kept.push(line('unresolved'));
  const partial = build(join([...kept, notice]));
  if (!fits(partial)) failure();
  return partial;
}
