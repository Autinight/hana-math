import { isProxy } from 'node:util/types';
import { researchAppToolNames } from '../research-bindings.mjs';
import { objectiveTools } from '../objective-tools.mjs';
import { workerSubmission } from '../verification-report.mjs';

const limit = 32;
const states = ['pending', 'verifying', 'submitting', 'accepted', 'rejected', 'not-recorded', 'interrupted'];
const waitsForReview = code => code === 'SUBMISSION_ALREADY_PENDING';
const reason = code => typeof code === 'string' && /^(?:[A-Z][A-Z0-9_]{0,63}|app_[a-z0-9_]{1,60})$/.test(code) ? code : 'RESEARCH_TOOL_FAILED';

function operation(tool, input) {
  if (tool === 'math_material_read' && input.section === 'review') return { section: 'review' };
  const actions = objectiveTools[tool]?.parameters.properties.action?.enum;
  return actions?.includes(input.action) ? { action: input.action } : {};
}

export function workerCall({ meta, roundSubmission }, binding, tool, args) {
  if (meta.mode !== 'project-worker' || binding.role !== 'worker') return null;
  const value = key => args && !isProxy(args) ? Object.getOwnPropertyDescriptor(args, key)?.value : undefined;
  const review = tool === 'math_material_read' && /^reviews\/(submission-[a-f0-9-]{36})\.md$/.exec(value('path'));
  const row = { at: Date.now(), assignmentVersion: binding.assignmentVersion ?? 'unknown', tool,
    ...operation(tool, { action: value('action'), section: review && 'review' }) };
  if (review || roundSubmission) {
    const sub = workerSubmission(meta, review ? review[1] : roundSubmission);
    if (!sub) row.verificationState = 'unknown';
    else if (sub.assignmentVersion !== binding.assignmentVersion) row.verificationState = 'assignment-mismatch';
    else {
      row.submissionId = sub.submissionId;
      row.verificationState = states.includes(sub.state) ? sub.state : 'unknown';
    }
  }
  return row;
}

export function recordWorkerFailure(meta, row, code) {
  if (!row) return;
  if (waitsForReview(code)) row.verificationState ??= 'unknown';
  else if (row.section !== 'review') {
    delete row.submissionId;
    delete row.verificationState;
  }
  const recent = meta.workerToolFailures ??= [];
  recent.push({ ...row, code: reason(code) });
  if (recent.length > limit) recent.shift();
}

export function workerFailures(meta) {
  if (!Array.isArray(meta.workerToolFailures)) return [];
  const allowed = meta.privateAssignment?.objectiveId
    ? [...researchAppToolNames('worker', { objective: true }), ...researchAppToolNames('worker', { objective: true, leader: true })]
    : researchAppToolNames('worker', { refinement: !!meta.refinementScope });
  const rows = [];
  for (const item of meta.workerToolFailures.slice(-limit)) {
    if (!allowed.includes(item?.tool) || !Number.isSafeInteger(item.at) || item.at <= 0) continue;
    const { at, tool, assignmentVersion: version, submissionId, verificationState } = item;
    const assignmentVersion = Number.isSafeInteger(version) && version > 0 && version <= meta.assignmentVersion ? version : 'unknown';
    const row = { at, tool, assignmentVersion, code: reason(item.code), ...operation(tool, item) };
    if (row.section === 'review' || waitsForReview(row.code)) {
      row.verificationState = verificationState === 'assignment-mismatch' ? verificationState : 'unknown';
      const sub = typeof submissionId === 'string' && /^submission-[0-9a-f-]{36}$/.test(submissionId)
        && workerSubmission(meta, submissionId);
      if (sub && sub.assignmentVersion === (meta.privateAssignment ? assignmentVersion : undefined)) {
        row.submissionId = submissionId;
        if (states.includes(verificationState)) row.verificationState = verificationState;
      }
    }
    rows.push(row);
  }
  return rows;
}
