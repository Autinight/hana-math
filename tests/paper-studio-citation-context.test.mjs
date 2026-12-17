import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { evaluateReadinessGate, scanManuscriptTex } from '../packages/hana-math/paper-studio/paper-review-schema.mjs';

const bib = '@article{X, title={Sharp bounds}}\n@article{Y, title={Examples}}\n';
const claim = 'The bound is due to X \\cite{X}.';
const original = `We fix notation.\n\n${claim}`;
const article = body => `\\documentclass{article}\n\\begin{document}\n${body}\n\\end{document}\n`;

async function manuscript(t, main, extra = {}) {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-citation-context-'));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createPaperStore({ dataDir });
  const files = { 'main.tex': main, 'refs.bib': bib, ...extra };
  const tex = [];
  for (const [file, text] of Object.entries(files)) {
    await store.writeText('paper-context', `versions/v1/manuscript/${file}`, text);
    tex.push({ path: file, text });
  }
  const digests = await store.computeManuscriptDigest('paper-context', 'v1');
  assert.match(digests.citationDigest, /^[a-f0-9]{64}$/);
  return { ...digests, texScan: scanManuscriptTex(tex) };
}

// Only the audit is carried over. Compile, headline and blind review cover the new text.
function gate(current, audited, overrides = {}) {
  return evaluateReadinessGate({
    manuscriptDigest: current.digest,
    texDigest: current.texDigest,
    citationDigest: current.citationDigest,
    texScan: current.texScan,
    compileSummary: { ok: true, pdfBytes: 100, manuscriptDigest: current.digest },
    headlineCheck: { valid: true },
    ledger: { entries: ['X', 'Y', 'Z'].map(key => ({ key, status: 'verified' })) },
    refereeReviews: [{ round: 1, manuscriptDigest: current.digest, texDigest: current.texDigest, issues: [] }],
    citationReviews: [{ round: 1, stage: 'audit', verdict: 'pass', issues: [],
      manuscriptDigest: audited.digest, citationDigest: audited.citationDigest }],
    ...overrides,
  });
}

function expectStale(current, audited) {
  const result = gate(current, audited, { confirmMicroEdit: true, staleDiffSummary: 'Wording only' });
  assert.equal(result.stamp, 'DRAFT');
  assert.equal(result.stale.citation, true);
  assert.deepEqual(result.blockers.map(b => [b.gate, b.stale, b.waivable]), [['citation', true, false]]);
  assert.notEqual(current.citationDigest, audited.citationDigest);
  assert.equal(gate(current, current).stamp, 'READY');
}

test('standalone roadmap paragraphs do not age the audit, but compile and referee remain version-bound', async t => {
  const audited = await manuscript(t, original);
  assert.equal(gate(audited, audited).stamp, 'READY');
  for (const text of [
    `This section is organized as follows.\n\n${original}`,
    `${original}\n\nThis section is organized as follows.`,
    `We begin with a brief overview.\n\n${original}`,
    `${original}\n\nThe next section outlines the argument.`,
  ]) {
    const current = await manuscript(t, text);
    assert.equal(gate(current, audited).stamp, 'READY', text);
    assert.notEqual(current.digest, audited.digest);
    assert.notEqual(current.texDigest, audited.texDigest);
    const oldBuild = gate(current, audited, {
      compileSummary: { ok: true, pdfBytes: 100, manuscriptDigest: audited.digest },
      refereeReviews: [{ round: 1, texDigest: audited.texDigest, issues: [] }],
    });
    assert.deepEqual(oldBuild.blockers.map(b => b.gate), ['compile', 'referee']);
  }
});

test('a separate closing section and ordinary TeX comments leave the cited claim intact', async t => {
  const audited = await manuscript(t, original);
  for (const text of [
    `${original}\n\n\\section{Acknowledgments}\nWe thank our colleagues for their suggestions.`,
    `% Unrelated editorial note\n${original}`,
    `本节的安排如下。\n\n${original}`,
  ]) assert.equal(gate(await manuscript(t, text), audited).stamp, 'READY', text);
});

for (const [label, before, after] of [
  ['adding a closing section', original, `${original}\n\n\\section*{Acknowledgments}\nWe thank the organizers.`],
  ['editing only the final acknowledgments', `${original}\n\\section*{Acknowledgements}\nMany thanks.\n\\bibliography{refs}`,
    `${original}\n\\section*{Acknowledgements}\nWe thank our hosts.\n\nWe also thank the referee.\n\\bibliography{refs}`],
  ['adding Chinese acknowledgments', original, `${original}\n\\section{致谢}\n感谢同事的帮助。`],
  ['rewrapping ordinary prose', `${original}\n\nTheir theorem applies to embedded surfaces.`,
    `${original}\n\nTheir theorem  applies to\n\tembedded surfaces.`],
  ['adding a preface', original, `We begin with a brief overview.\n\n${original}`],
  ['adding a preface after a heading', `\\section{Bounds}\n${original}`, `\\section{Bounds}\nThis section is organized as follows.\n\n${original}`],
]) {
  test(`full document: reuse only the citation audit after ${label}`, async t => {
    const audited = await manuscript(t, article(before));
    const current = await manuscript(t, article(after));
    assert.equal(gate(current, audited).stamp, 'READY');
    assert.equal(current.citationDigest, audited.citationDigest);
    assert.notEqual(current.texDigest, audited.texDigest);
    assert.notEqual(current.digest, audited.digest);
  });
}

for (const [label, before, after] of [
  ['fixing a typo in a separate final paragraph', `${original}\n\nFigures are in colur.`, `${original}\n\nFigures are in colour.`],
  ['combining prose and thanks', `${original}\n\\bibliography{refs}`, `${original}\n\nFigures are in colour.\n\\section*{Acknowledgments}\nMany thanks.\n\\bibliography{refs}`],
  ['editing prose before the bibliography', `${claim}\n\nSee the figuers.\n\\bibliography{refs}`, `${claim}\n\nSee the figures.\n\\bibliography{refs}`],
  ['broadening the last claim', `${claim}\n\nTheir theorem applies only to embedded surfaces.`,
    `${claim}\n\nTheir theorem applies to all immersed surfaces.`],
  ['adding an attribution', claim, `${claim}\n\nIn that paper the authors also establish the equality case.`],
  ['removing a condition', `${claim}\n\nThe surfaces are embedded.`, claim],
  ['changing one letter', `${claim}\n\nThe estimate does not hold.`, `${claim}\n\nThe estimate does now hold.`],
  ['changing Chinese prose', `${claim}\n\n该结论适用于嵌入曲面。`, `${claim}\n\n该结论适用于浸入曲面。`],
  ['reordering uncited paragraphs', `${claim}\n\nThe surfaces are embedded.\n\nThis is necessary.`,
    `${claim}\n\nThis is necessary.\n\nThe surfaces are embedded.`],
  ['editing text before acknowledgments', `${claim}\n\nOnly closed surfaces.\n\\section*{Acknowledgments}\nMany thanks.`,
    `${claim}\n\nAll surfaces.\n\\section*{Acknowledgments}\nMany thanks.`],
  ['editing a nonterminal section', `${claim}\n\\section{Acknowledgments}\nMany thanks.\n\\section{Appendix}\nDetails.`,
    `${claim}\n\\section{Acknowledgments}\nOther thanks.\n\\section{Appendix}\nDetails.`],
  ['editing citation arguments', 'See \\cite[Theorem 1]{X}.', 'See \\cite[Theorem  1]{X}.'],
  ['editing an inline literal', `${claim}\n\n\\verb|a b|`, `${claim}\n\n\\verb|a  b|`],
  ['editing verbatim code', `${claim}\n\\begin{verbatim}\na b\n\\end{verbatim}`, `${claim}\n\\begin{verbatim}\na  b\n\\end{verbatim}`],
  ['editing math', `${claim}\n\n$x + y$`, `${claim}\n\n$x  + y$`],
]) {
  test(`full document: re-audit after ${label}`, async t => {
    const audited = await manuscript(t, article(before));
    const current = await manuscript(t, article(after));
    expectStale(current, audited);
    assert.notEqual(current.texDigest, audited.texDigest);
    assert.notEqual(current.digest, audited.digest);
  });
}

test('a TeX comment ending in a bare carriage return cannot hide a changed hypothesis', async t => {
  const text = '% A long editorial note before the hypothesis.\rSuppose $x$ is positive.';
  const reviewed = await manuscript(t, text);
  const current = await manuscript(t, text.replace('positive', 'negative'));
  assert.notEqual(current.bodyDigest, reviewed.bodyDigest);
  assert.notEqual(current.citationDigest, reviewed.citationDigest);
});

test('confirming a micro-edit cannot change the value joined by a TeX line-end comment', async t => {
  const reviewed = await manuscript(t, 'The total is 1%\n2.');
  const current = await manuscript(t, 'The total is 1\n2.');
  const result = gate(current, current, {
    bodyDigest: current.bodyDigest,
    confirmMicroEdit: true,
    refereeReviews: [{ round: 1, verdict: 'accept', texDigest: reviewed.texDigest, bodyDigest: reviewed.bodyDigest, issues: [] }],
  });
  assert.deepEqual(result.blockers.map(b => b.gate), ['referee']);
});

test('a percent sign in verb cannot hide a real citation from the Stage 4 gate', async t => {
  const text = String.raw`The format uses \verb|%| for comments; see \cite{X}.`;
  const current = await manuscript(t, article(text));
  const missing = gate(current, current, { citationReviews: [] });
  assert.equal(missing.stamp, 'DRAFT');
  assert.ok(missing.blockers.some(b => b.gate === 'citation' && !b.waivable && /No Stage 4/.test(b.message)));
  assert.deepEqual(current.texScan.citeKeys, ['X']);
  assert.equal(gate(current, current).stamp, 'READY');
  expectStale(await manuscript(t, article(text.replace('|%|', '|#|'))), current);
  expectStale(await manuscript(t, article(text.replace('comments', 'commands'))), current);
});

test('only commands outside inline literals and comments contribute delivery evidence', async t => {
  const example = String.raw`\verb!\cite{Fake}! \verb*+%\nocite{Fake}+ \verb%\bibitem{Fake}% \verb@\input{fake.xyz}@`;
  const literal = await manuscript(t, article(example));
  assert.deepEqual(literal.texScan.citeKeys, []);
  assert.equal(gate(literal, literal, { citationReviews: [] }).stamp, 'READY');
  const text = String.raw`${example} \verb*#%# 50\% \citep[cf.]{X}. % \cite{Fake}
    \\% \cite{Fake}
    \verb+{+ \cite{Y}.`;
  const current = await manuscript(t, article(text));
  assert.deepEqual(current.texScan.citeKeys, ['X', 'Y']);
  assert.equal(gate(current, current).stamp, 'READY');
  const invalid = await manuscript(t, article(text.replace('{Y}', '{#1}')));
  assert.deepEqual(invalid.texScan.unresolvedCitations.map(item => item.line), [5]);
});

test('verbatim examples are not delivery references and cannot hide the following citation', async t => {
  for (const environment of ['verbatim', 'verbatim*']) {
    const example = `\\begin{${environment}}\n\\cite{Fake}\n% } \\bibitem{Fake}\n\\end{${environment}}`;
    const current = await manuscript(t, article(`${example}\n${claim}`));
    assert.deepEqual(current.texScan.citeKeys, ['X']);
    assert.equal(gate(current, current).stamp, 'READY');
    assert.equal(gate(current, current, { citationReviews: [] }).stamp, 'DRAFT');
    expectStale(await manuscript(t, article(`${example.replace('Fake', 'Other')}\n${claim}`)), current);
  }
});

test('a v3 audit that omitted the final condition cannot pass after its removal', async t => {
  // v3 produced this same receipt for both sources, including the one with no tail.
  const v3 = '53055b5f572fcf0978decd4f2828c47dd63116461c0719e1e420299c55a31bbe';
  const audited = await manuscript(t, `${original}\n\nThe surfaces are embedded.`);
  const current = await manuscript(t, original);
  expectStale(current, { ...audited, citationDigest: v3 });
  expectStale(current, { ...current, citationDigest: v3 });
});

test('v2 whole-context audit receipts cannot stand in for a current audit of the same source', async t => {
  const current = await manuscript(t, original);
  const v2 = 'baf448366298ad2a92a77e54dc12c413b403babc929e75e905027aa9797a3b58';
  expectStale(current, { ...current, citationDigest: v2 });
  expectStale(current, { ...current, citationDigest: undefined });
});

test('the old #p-index SHA-256 receipt needs a new audit even for an identical manuscript', async t => {
  const current = await manuscript(t, original);
  const legacy = createHash('sha256').update(`main.tex#p1\0${claim}\0refs.bib\0${Buffer.byteLength(bib)}\0${bib}\0`).digest('hex');
  expectStale(current, { ...current, citationDigest: legacy });
});

for (const [label, before, after] of [
  ['claim', claim, claim.replace('bound', 'sharp bound')],
  ['continuation across a comment line', `${claim}\n% note\nOnly for compact maps.`, `${claim}\n% note\nFor all maps.`],
  ['unfinished claim', 'By \\cite{X}, the estimate holds\n\nfor compact maps.', 'By \\cite{X}, the estimate holds\n\nfor all maps.'],
  ['theorem tail', article(`\\begin{theorem}\n${claim}\n\nOnly for compact maps.\n\\end{theorem}`),
    article(`\\begin{theorem}\n${claim}\n\nFor all maps.\n\\end{theorem}`)],
  ['explicit premise in final prose', article(`${claim}\n\nAssume compactness.`), article(`${claim}\n\nAssume completeness.`)],
  ['explicit qualification in final prose', `${claim}\n\nThis requires compactness.`, `${claim}\n\nThis requires completeness.`],
  ['premise before a later citation', article(`${claim}\n\nAssume compactness.\n\nSee \\cite{Y}.`),
    article(`${claim}\n\nAssume completeness.\n\nSee \\cite{Y}.`)],
  ['citation in a closing section', article(original), article(`${original}\n\n\\section*{Acknowledgments}\nSee \\verb|%| and \\cite{X}.`)],
  ['key', claim, claim.replace('{X}', '{Y}')],
  ['repeated use of one key', claim, `${claim}\n\n${claim}`],
  ['occurrence order', `${claim}\n\nSee \\cite{Y}.`, `See \\cite{Y}.\n\n${claim}`],
  ['heading', `\\section{Compact case}\n\n${original}`, `\\section{General case}\n\n${original}`],
  ['distant assumption', `Assume compactness.\n\nWe start the proof.\n\n${original}`, `Assume completeness.\n\nWe start the proof.\n\n${original}`],
  ['ambiguous prose', `All surfaces have boundary.\n\n${original}`, `All surfaces are closed.\n\n${original}`],
  ['qualified roadmap', `We give an overview for smooth maps.\n\n${original}`, `We give an overview for weak maps.\n\n${original}`],
  ['signpost-like text inside a macro',
    `\\newcommand{\\scope}{\n\nAn overview.\n\n}\n\n${original}`,
    `\\newcommand{\\scope}{\n\nAn outline.\n\n}\n\n${original}`],
  ['theorem relocation at the same paragraph index',
    `\\begin{theorem}[A]\n\n${claim}\n\n\\end{theorem}\n\\begin{theorem}[B]\n\\end{theorem}`,
    `\\begin{theorem}[A]\n\\end{theorem}\n\\begin{theorem}[B]\n\n${claim}\n\n\\end{theorem}`],
]) {
  test(`audit expires on changed ${label}`, async t => {
    const audited = await manuscript(t, before);
    expectStale(await manuscript(t, after), audited);
  });
}

test('same key with a different source, bibliography path or second bibliography requires re-audit', async t => {
  const audited = await manuscript(t, original, { 'other.bib': '@book{Z,title={Notes}}' });
  for (const files of [
    { 'other.bib': '@book{Z,title={Notes}}', 'refs.bib': bib.replace('Sharp bounds', 'A new source') },
    { 'renamed.bib': '@book{Z,title={Notes}}' },
    { 'other.bib': '@book{Z,title={Survey}}' },
  ]) {
    const current = await manuscript(t, original, files);
    assert.equal(current.texDigest, audited.texDigest);
    expectStale(current, audited);
  }
});

test('a citation and its qualification can span two files', async t => {
  for (const ext of ['tex', 'inc']) {
    const main = `\\input{a.tex}\n\\input{b.${ext}}`;
    const version = scope => manuscript(t, main, {
      'a.tex': 'By \\cite{X}, the bound holds', [`b.${ext}`]: `for ${scope} surfaces.`,
    });
    expectStale(await version('all'), await version('compact'));
  }
});

test('bind file paths, macro definitions, input order and surrounding claims, not standalone signposts', async t => {
  const main = '\\input{macros}\n\\input{setup}\n\\input{intro}\n\\input{later}\n';
  const files = {
    'macros.tex': '\\newcommand{\\spaceX}{M}',
    'setup.tex': 'All spaces are compact.',
    'intro.tex': `For $\\spaceX$ we have the bound \\cite{X}.`,
    'later.tex': 'Other results follow.',
  };
  const audited = await manuscript(t, main, files);
  const change = updates => manuscript(t, main, { ...files, ...updates });
  const prefaced = await manuscript(t, `We first give a brief outline.\n\n${main}`, files);
  assert.equal(gate(prefaced, audited).stamp, 'READY');
  assert.equal(gate(await change({ 'later.tex': 'An overview.\n\nOther results follow.' }), audited).stamp, 'READY');
  expectStale(await change({ 'later.tex': 'This requires compactness.' }), audited);
  expectStale(await change({ 'macros.tex': '\\newcommand{\\spaceX}{N}' }), audited);
  expectStale(await change({ 'setup.tex': 'All spaces are complete.' }), audited);
  expectStale(await manuscript(t, main.replace('\\input{setup}\n\\input{intro}', '\\input{intro}\n\\input{setup}'), files), audited);
  expectStale(await manuscript(t, '', { 'one.tex': claim }), await manuscript(t, '', { 'two.tex': claim }));
});

test('ambiguous input order cannot hide earlier assumptions or changes to local TeX packages', async t => {
  const main = '\\input{intro}\n\\input{setup}';
  const files = { 'intro.tex': `\\input{setup}\n\n${claim}`, 'setup.tex': 'All spaces are compact.' };
  const audited = await manuscript(t, main, files);
  expectStale(await manuscript(t, main, { ...files, 'setup.tex': 'All spaces are complete.' }), audited);
  const withStyle = name => manuscript(t, `\\usepackage{local}\n\n${original}`, {
    'local.sty': `\\newcommand{\\spaceX}{${name}}`,
  });
  expectStale(await withStyle('N'), await withStyle('M'));
});
