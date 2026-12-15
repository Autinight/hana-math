// Issue annotations, never verdicts or operational failure codes.
export const VERIFICATION_REASONS = Object.freeze(['incorrect', 'incomplete', 'unresolved']);

// Leave room in the 512 KiB session prompt for kickoff and mounted references.
const FEEDBACK_BYTES = 480 * 1024;

export function workerVerificationFeedback(receipt, report, brief = '') {
  const limit = FEEDBACK_BYTES - Buffer.byteLength(brief);
  const { critical_errors, gaps } = report;
  if (![...critical_errors, ...gaps].some(item => Object.hasOwn(item, 'reason'))) return receipt;

  const guidance = 'Correct errors, supply missing steps, and seek evidence or a fresh review for unresolved issues. An unresolved issue is not a refutation.';
  const feedback = { ...receipt, verification_guidance: guidance, verification_report: report };
  // The original report file and Core audit retain every issue verbatim.
  if (Buffer.byteLength(JSON.stringify(feedback)) <= limit) return feedback;
  const reason = item => item.reason ?? null;
  const compact = { ...receipt, verification_guidance: guidance, verification_report_omitted: true,
    issue_reasons: { critical_errors: critical_errors.map(reason), gaps: gaps.map(reason) } };
  if (Buffer.byteLength(JSON.stringify(compact)) > limit) {
    // Escaped JSON can be much larger than the UTF-8 repair hints themselves.
    delete compact.repair_hints;
    compact.repair_hints_omitted = true;
  }
  return compact;
}
