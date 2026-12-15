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

test('the old #p-index SHA-256 receipt needs a new audit even for an identical manuscript', async t => {
  const current = await manuscript(t, original);
  const legacy = createHash('sha256').update(`main.tex#p1\0${claim}\0refs.bib\0${Buffer.byteLength(bib)}\0${bib}\0`).digest('hex');
  expectStale(current, { ...current, citationDigest: legacy });
});

for (const [label, before, after] of [
  ['claim', claim, claim.replace('bound', 'sharp bound')],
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
