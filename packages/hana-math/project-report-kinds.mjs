// Pure kind contracts only. Authorization, binding, bytes and lifecycle stay in the service.
export const REPORT_ID = /^report-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const interval = ({ startSeq, endSeq }) => ({ kind: 'evaluation', startSeq, endSeq });
const validInterval = ({ startSeq, endSeq }) => Number.isSafeInteger(startSeq) && Number.isSafeInteger(endSeq)
  && startSeq >= 1 && startSeq <= endSeq;

const specs = Object.freeze({
  summary: Object.freeze({
    label: 'Math progress report',
    startValid: args => args.paper === undefined && args.audit === undefined && args.verification === undefined && args.revision === undefined,
    // Persisted validation intentionally differs from admission (legacy records).
    persistedValid: meta => meta.paper === undefined,
    recordFields: () => ({}),
    taskFields: () => ({}),
    artifactNames: Object.freeze({}),
    deliveredRoles: Object.freeze([]), // Summary retains its separate legacy export path.
  }),
  evaluation: Object.freeze({
    label: 'Math research evaluation',
    startValid: args => validInterval(args) && args.evaluator?.selection?.role === 'evaluator',
    persistedValid: meta => validInterval(meta) && typeof meta.model?.provider === 'string' && typeof meta.model.id === 'string',
    recordFields: args => {
      const { model, thinkingLevel } = args.evaluator.selection;
      return { ...interval(args), model, thinkingLevel: thinkingLevel ?? null, ghi: null, scoringVersion: args.evaluator.scoringVersion };
    },
    taskFields: interval,
  }),
});

export function resolveReportKind(kind) {
  if (kind === undefined) return 'summary';
  if (typeof kind === 'string' && Object.hasOwn(specs, kind)) return kind;
  throw Object.assign(new Error('PROJECT_INVALID_INPUT'), { code: 'PROJECT_INVALID_INPUT' });
}

export const reportKindSpec = kind => specs[resolveReportKind(kind)];

export function validReportStart(args, projectId) {
  if (!args) return false;
  try { return reportKindSpec(args.kind).startValid(args, projectId); }
  catch (error) { if (error.code === 'PROJECT_INVALID_INPUT') return false; throw error; }
}

export function validReportPayload(meta, projectId) {
  if (!meta) return false;
  try { return reportKindSpec(meta.kind).persistedValid(meta, projectId); }
  catch (error) { if (error.code === 'PROJECT_INVALID_INPUT') return false; throw error; }
}

export function reportTaskFields(meta) {
  return { projectId: meta.projectId, reportId: meta.reportId, ...reportKindSpec(meta.kind).taskFields(meta) };
}

// Host metadata may carry extra fields; only the required receipt fields bind authority.
export function matchesReportTaskFields(meta, metadata) {
  const expected = reportTaskFields(meta);
  return metadata != null && Object.entries(expected).every(([key, value]) => metadata[key] === value)
    && (resolveReportKind(meta.kind) !== 'summary' || metadata.kind === undefined);
}
