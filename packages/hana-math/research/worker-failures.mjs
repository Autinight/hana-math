import { isProxy } from 'node:util/types';
import { researchAppToolNames, researchOperations } from '../research-bindings.mjs';
import { REFERENCE_READ_ACTIONS } from '../project-references.mjs';
import { localMemoryActions, subgoalReadActions } from '../tool-contracts.mjs';
import { WORKER_CONTEXT_SECTIONS, WORKER_CONTEXT_TOOL } from '../worker-context.mjs';
import { workerSubmission } from '../verification-report.mjs';

const limit = 32;
const actions = { math_local_memory: localMemoryActions, math_subgoal_read: subgoalReadActions, math_reference_read: REFERENCE_READ_ACTIONS };
const states = ['pending', 'verifying', 'submitting', 'accepted', 'rejected', 'not-recorded', 'interrupted'];
const waitsForReview = code => code === 'SUBMISSION_ALREADY_PENDING' || code === 'HANDOFF_SUBMISSION_PENDING';
const reason = code => typeof code === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'RESEARCH_TOOL_FAILED';

function operation(tool, input) {
  const name = researchOperations[tool] ?? tool;
  if (name === WORKER_CONTEXT_TOOL && WORKER_CONTEXT_SECTIONS.includes(input.section)) return { section: input.section };
  if (actions[name]?.includes(input.action)) return { action: input.action };
  return {};
}

export function workerCall({ meta, roundSubmission }, binding, tool, args) {
  if (meta.mode !== 'project-worker' || binding.role !== 'worker') return null;
  const value = key => args && !isProxy(args) ? Object.getOwnPropertyDescriptor(args, key)?.value : undefined;
  const row = { at: Date.now(), assignmentVersion: binding.assignmentVersion ?? 'unknown', tool,
    ...operation(tool, { action: value('action'), section: value('section') }) };
  if (row.section === 'review' || roundSubmission && ['fact_submit', 'math_worker_handoff'].includes(researchOperations[tool] ?? tool)) {
    const sub = workerSubmission(meta, row.section === 'review' ? value('submissionId') : roundSubmission);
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
  const allowed = researchAppToolNames('worker', { refinement: !!meta.refinementScope });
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
