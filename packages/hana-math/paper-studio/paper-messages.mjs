// Assemble reviewed Paper Studio copy. Select optional blocks before inserting
// user content so a literal template key or heading in the manuscript survives.
import templates from '../messages.generated.mjs';
import lines from '../lines.generated.mjs';
import { line, message, substitute } from '../messages.mjs';
import { computeOpenMustFixIssues, maskReferenceKeys } from './paper-review-schema.mjs';

const paragraphs = (...parts) => parts.filter(Boolean).join('\n\n');

function pin(source) {
  return source.artifactId && source.artifactContentHash
    ? `\nPinned proof ${source.artifactId} · ${source.artifactContentHash}` : '';
}

function sourceRows(sources) {
  return sources.map(s => `${s.label} · ${s.projectId} · headline Facts ${s.headlineFactIds.join(', ')}${pin(s)}`).join('\n');
}

const pivotRequirement = totalFacts => totalFacts >= 10 ? line('paperPivot', { totalFacts }) : '';

export function draftPrompt(meta, totalFacts) {
  return paragraphs(message('P1', {
    title: meta.title, paperId: meta.paperId, version: meta.latestVersion,
    sourceRows: sourceRows(meta.sources), totalFacts,
  }), pivotRequirement(totalFacts));
}

export function revisionPrompt(meta, version, plan) {
  let text = templates.P2[1];
  if (!plan.priorDiagnosisFile) text = text.replace('Prior reading diagnosis {{diagnosisPath}}\n', '');
  if (!plan.instructions) text = text.replace('User request\n{{instructions}}\n', '');
  return substitute(text, {
    title: meta.title, paperId: meta.paperId, baseVersion: plan.baseVersion, version,
    theme: plan.theme, plannedScope: plan.revisionScope, diagnosisPath: plan.priorDiagnosisFile,
    instructions: plan.instructions,
  }, 'P2');
}

export function resumePrompt({ meta, status, instructions, mounts, remainingRounds, outstanding, stage, plan }) {
  const { version, pipeline, baseVersion } = status;
  const direction = baseVersion
    ? [
      `Frozen base ${baseVersion} · working version ${version}`,
      plan && `Theme ${plan.theme} · initial scope ${plan.revisionScope}`,
      plan?.priorDiagnosisFile && `Prior reading diagnosis ${plan.priorDiagnosisFile}`,
      plan?.instructions,
      ...templates.P2[1].split('\n\n').slice(stage === 'revision checks' ? 2 : 1)
        .map(part => substitute(part, { version }, 'P2')),
    ].filter(Boolean).join('\n\n')
    : paragraphs(...templates.P1[0].split('\n\n').slice(stage + 1), pivotRequirement(meta.closureSize));
  return message('P2', {
    title: meta.title, paperId: meta.paperId, version, pipeline,
    stage: baseVersion ? stage : `Stage ${stage}`,
    remainingRounds, outstandingWork: outstanding.join('\n') || 'none',
    instructions: paragraphs(
      sourceRows(meta.sources),
      mounts.valid ? '' : `Source check — ${JSON.stringify(mounts.invalid)}`,
      direction, instructions,
    ),
  });
}

export function frozenPrompt(version, checkup, instructions) {
  return paragraphs(
    `Frozen version ${version}. Report the recorded decision, evidence and any outstanding reading diagnosis without editing the manuscript.`,
    checkup, instructions,
  );
}

// Blind roles get the public lines of the brief, never the source file. Use
// the same boundary for a live read and for the dispatch-time snapshot.
export function blindVisible(meta, text, path = '') {
  if (/(?:NARRATIVE|OUTLINE)\.md|REFERENCE_LEDGER\.json|(?:context|research)[/\\]projects[/\\]|audit-round-\d+/i.test(text)) return false;
  if (/CONFIRMED_SOURCE_GRAPH_GAP|(?:paper_source|fact)_(?:graph|memory)|(?<![a-z0-9])pa-[a-f0-9]{12}(?![a-z0-9])/i.test(text)) return false;
  if (/(?<![a-z0-9])Fact(?:[ _-]?ID)?[\W_]+[a-f0-9]{16}(?![a-z0-9])/i.test(text)) return false;
  const lower = text.toLowerCase();
  if (meta.sources.some(s => new RegExp(`(?<![a-z0-9])${RegExp.escape(s.projectId)}(?![a-z0-9])`, 'i').test(text)
    || s.headlineFactIds.some(id => lower.includes(id))
    || (s.artifactId && lower.includes(s.artifactId))
    || (s.artifactContentHash && lower.includes(s.artifactContentHash)))) return false;

  const unlabelled = /(?<![a-z0-9])(?!\d{16}(?![a-z0-9]))[a-f0-9]{16}(?![a-z0-9])/i;
  if (!unlabelled.test(text)) return true;
  const unlabelledAll = /(?<![a-z0-9])(?!\d{16}(?![a-z0-9]))[a-f0-9]{16}(?![a-z0-9])/gi;
  const linkRe = /\b(?:https?:\/\/[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*(?::\d{1,5})?(?:\/(?:~[A-Za-z0-9._-]+|[A-Za-z0-9\-._:%+]+))*\/?(?:\?(?:\\&|[A-Za-z0-9\-._:/@&+=%])*)?(?:\\?#[A-Za-z0-9\-._:/?@&+=%]*)?|10\.\d{4,9}\/(?:\\?#|[A-Za-z0-9\-._:/@+=%])+)/gi;
  const prose = maskReferenceKeys(text, path).replace(linkRe, link => {
    const rest = link.replace(/^(?:https?:\/\/|10\.\d{4,9}\/)/i, '');
    for (const tok of rest.split(/\\[#&]|[/?#&=]+/)) {
      for (const m of tok.matchAll(unlabelledAll)) {
        if (/(?:[.:~]|__)/.test(tok.slice(0, m.index))) return link;
      }
    }
    return ' ';
  });
  return !unlabelled.test(prose);
}

export function assertBlindText(meta, text, path = '') {
  if ((path && !blindVisible(meta, path)) || !blindVisible(meta, text, path)) {
    throw Object.assign(new Error('Remove private source material from this blind assignment.'), {
      code: 'PAPER_FILE_FORBIDDEN',
    });
  }
}

export function publicBrief(meta, text, role) {
  if (!text.startsWith('# Paper brief\n')) return '';
  const allowed = role === 'referee' ? /^Intended audience — / : /^(?:Intended audience|Intended format|Purpose) — /;
  const fields = text.split('\n#')[0].split('\n').filter(row => allowed.test(row) && blindVisible(meta, row));
  return role === 'referee' ? fields[0]?.slice('Intended audience — '.length) : fields.join('\n');
}

export function assignmentPrompt({ meta, version, pipeline, task, shortRole, pivots, body, blindParts = null }) {
  const blind = shortRole === 'referee' || shortRole === 'reader';
  const title = blind && !blindVisible(meta, meta.title) ? 'Manuscript' : meta.title;
  const assignmentScope = pivots?.map(({ source, factIds }) =>
    `Source ${source.label} · ${source.projectId} · Facts ${factIds.join(', ')}${pin(source)}`).join('\n');
  const heading = assignmentScope ? templates.P3[0] : templates.P3[0].replace('{{assignmentScope}}\n', '');
  const prompt = paragraphs(substitute(heading, {
    title, paperId: meta.paperId, version, pipeline, task, assignmentScope,
  }, 'P3'), body);
  if (blind) assertBlindText(meta, [meta.paperId, task, ...(blindParts ?? [body])].join('\n'));
  return prompt;
}

export function writerPrompt({ version, section, files, assignment, parallel }) {
  const [sectionText, filesText] = lines.paperScope.split(/(?<=\.) /);
  const scope = [
    section && substitute(sectionText, { section }, 'P4'),
    files.length && substitute(filesText, { files: files.join(', ') }, 'P4'),
  ].filter(Boolean).join(' ');
  return paragraphs(scope, line(assignment, { version }), line(parallel ? 'paperParallel' : 'paperSolo'));
}

export function citationPrompt(stage, round, recheck) {
  if (stage === 'pre_draft') return line('paperPreDraft');
  if (stage === 'revision') return line('paperAdditional');
  return paragraphs(line('paperAudit', { round }), recheck
    ? paragraphs(line('paperLocal'), line('paperChanges', recheck))
    : line('paperFull'));
}

export function refereePrompt({ version, round, brief, diagnostics, prior, authorResponse, comparison }) {
  let text = templates.P6[0];
  if (!brief) text = text.replace('Intended audience\n{{publicBrief}}\n', '');
  if (!diagnostics) text = text.replace('Build diagnostics\n{{buildSummary}}', '');
  const first = substitute(text.trimEnd(), {
    version, round, publicBrief: brief, buildSummary: diagnostics,
  }, 'P6');
  if (round === 1) return first;

  const ids = prior.flatMap(review => review.issues.map(issue => issue.id));
  const open = computeOpenMustFixIssues(prior).map(({ id, category, location, problem, suggestion }) =>
    ({ id, category, location, problem, suggestion }));
  let followup = templates.P6[1];
  if (!authorResponse) followup = followup.replace('Author response\n{{authorResponse}}\n', '');
  if (!comparison) followup = followup.replace('\n{{diff}}', '');
  return paragraphs(first, substitute(followup, {
    usedIssueIds: ids.join(', ') || 'none', openIssues: JSON.stringify(open), authorResponse,
    diffStatus: !comparison ? 'Previous snapshot unavailable'
      : comparison.complete ? 'Complete manuscript diff' : 'Diff excerpt',
    diff: comparison?.diff,
  }, 'P6'));
}

const readingModes = {
  'skeleton-check': ['skeleton', 'paperSkeletonQuestion'],
  'delivery-checkup': ['delivery', 'paperDeliveryQuestion'],
  'post-revision-checkup': ['revision', 'paperRevisionQuestion'],
};

export function checkupMode(status) {
  return status.pipeline === 'polish' ? 'post-revision-checkup' : 'delivery-checkup';
}

export function diagnosisPath(version, mode) {
  return `versions/${version}/reviews/diagnosis-${readingModes[mode][0]}-${version}.json`;
}

export function readerPrompt({ version, mode, brief, baseVersion, priorDiagnosisPath }) {
  let text = templates.P7[0];
  if (!brief) text = text.replace('Approved brief — {{briefSource}}\n', '');
  if (mode !== 'post-revision-checkup') text = text.replace('{{comparisonBase}}\n', '');
  return substitute(text, {
    version, mode, briefSource: brief, diagnosisPath: diagnosisPath(version, mode),
    comparisonBase: priorDiagnosisPath ? `Comparison base ${baseVersion} · prior diagnosis ${priorDiagnosisPath}`
      : 'Comparison unavailable.',
    readingQuestion: line(readingModes[mode][1]),
  }, 'P7');
}
