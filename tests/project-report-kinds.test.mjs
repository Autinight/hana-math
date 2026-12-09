// Opaque contract fixtures only; no Host, storage, model or mathematical execution.
import test from 'node:test';
import assert from 'node:assert/strict';
import { resolveReportKind, reportKindSpec, validReportStart, validReportPayload,
  reportTaskFields, matchesReportTaskFields } from '../packages/hana-math/project-report-kinds.mjs';

const projectId = 'project-fixture', reportId = 'report-01234567-89ab-cdef-0123-456789abcdef';
const paper = { paperId: 'main', target: { opaque: true }, brief: 'Opaque fixture', instructions: '' };
const audit = { sourceReportId: reportId, paperId: 'main' };

test('kind resolution defaults only omission, accepts explicit summary, and rejects retired legacy paper kinds', () => {
  assert.equal(resolveReportKind(), 'summary');
  assert.equal(resolveReportKind('summary'), 'summary');
  assert.equal(reportKindSpec(), reportKindSpec('summary'));
  for (const kind of [null, '', 'unknown', 'toString', '__proto__', 0, false, {}, [],
    'paper-source', 'paper-plan', 'paper-section', 'paper-revision', 'paper-chapter-tree',
    'reference-audit', 'reference-verification', 'paper-math-verification', 'paper-compile']) {
    assert.throws(() => resolveReportKind(kind), { code: 'PROJECT_INVALID_INPUT', message: 'PROJECT_INVALID_INPUT' });
    assert.equal(validReportStart({ kind }, projectId), false);
    assert.equal(validReportPayload({ kind }, projectId), false);
  }
});

test('summary admission and legacy persisted payload rules remain distinct', () => {
  for (const kind of [undefined, 'summary']) {
    assert.equal(validReportStart({ kind, language: 'English' }, projectId), true);
    assert.equal(validReportPayload({ kind }, projectId), true);
    assert.equal(validReportStart({ kind, paper }, projectId), false);
    assert.equal(validReportStart({ kind, audit }, projectId), false);
    assert.equal(validReportPayload({ kind, paper }, projectId), false);
    assert.equal(validReportPayload({ kind, audit }, projectId), true, 'legacy persisted summary does not validate audit');
  }
  assert.equal(validReportStart(null, projectId), false);
  assert.equal(validReportPayload(null, projectId), false);
});

test('summary persistence and task fields preserve their contracts', () => {
  for (const kind of [undefined, 'summary']) {
    assert.deepEqual(reportKindSpec(kind).recordFields(), {});
    assert.equal(reportKindSpec(kind).label, 'Math progress report');
    assert.deepEqual(reportKindSpec(kind).deliveredRoles, [], 'summary uses its legacy export path');
    const meta = { projectId, reportId, kind }, fields = reportTaskFields(meta);
    assert.deepEqual(fields, { projectId, reportId });
    assert.equal(Object.hasOwn(fields, 'kind'), false);
    assert.equal(matchesReportTaskFields(meta, fields), true);
    assert.equal(matchesReportTaskFields(meta, { ...fields, hostTrace: 'opaque' }), true);
    assert.equal(matchesReportTaskFields(meta, { ...fields, kind: 'summary' }), false);
    assert.equal(matchesReportTaskFields(meta, { ...fields, projectId: 'project-other' }), false);
    assert.equal(matchesReportTaskFields(meta, { ...fields, reportId: 'report-other' }), false);
    assert.equal(matchesReportTaskFields(meta, null), false);
  }
});
