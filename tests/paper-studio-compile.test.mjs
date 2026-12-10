import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createPaperCompileService } from '../packages/hana-math/paper-compile-service.mjs';
import { parseCompileDiagnostics } from '../packages/hana-math/paper-compile-plan.mjs';

const MINIMAL_PDF = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'latin1');

test('parseCompileDiagnostics extracts file/line errors, warnings, and page count', () => {
  const log = [
    'This is pdfTeX, Version 3.141592653',
    './sections/02-main.tex:42: Undefined control sequence.',
    'LaTeX Warning: Reference `thm:missing\' on page 2 undefined on input line 10.',
    'LaTeX Warning: Citation `Ghost2025\' on page 3 undefined on input line 18.',
    'Overfull \\hbox (12.3pt too wide) in paragraph at lines 50--55',
    'Overfull \\hbox (4.1pt too wide) in paragraph at lines 60--61',
    'Output written on main.pdf (14 pages, 123456 bytes).',
  ].join('\n');
  const bibLog = [
    'This is BibTeX, Version 0.99d',
    'The top-level auxiliary file: main.aux',
    'The style file: plain.bst',
    'Database file #1: refs.bib',
    'Warning--I didn\'t find a database entry for "BibMiss2024"',
  ].join('\n');
  const diag = parseCompileDiagnostics(log, bibLog);
  assert.equal(diag.pdfPages, 14);
  assert.equal(diag.errors.length, 1); // Database file #1: refs.bib must NOT be counted as an error
  assert.deepEqual(diag.errors[0], {
    file: 'sections/02-main.tex',
    line: 42,
    message: 'Undefined control sequence.',
  });
  assert.equal(diag.warnings.undefinedRefs, 1);
  assert.equal(diag.warnings.undefinedCites, 2);
  assert.equal(diag.warnings.overfullBoxes, 2);

  // Real BibTeX failure ("I found no \citation commands") IS captured as an error
  const bibErrDiag = parseCompileDiagnostics(
    'This is pdfTeX\nOutput written on main.pdf (2 pages, 100 bytes).\n',
    'I found no \\citation commands---while reading file main.aux\n',
  );
  assert.equal(bibErrDiag.errors.length, 1);
  assert.match(bibErrDiag.errors[0].message, /I found no \\citation commands/);
});

test('compileDirectory runs pdflatex -> bibtex -> pdflatex x2, writes build artifacts, and packages arxiv-source.zip with .bbl', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-1c-'));
  const manuscriptDir = path.join(dataDir, 'manuscript');
  const buildDir = path.join(dataDir, 'builds/latest');
  await fs.mkdir(path.join(manuscriptDir, 'sections'), { recursive: true });
  await fs.writeFile(path.join(manuscriptDir, 'main.tex'), '\\documentclass{amsart}\n\\input{macros}\n\\begin{document}\n\\input{sections/01-intro}\n\\bibliographystyle{plain}\n\\bibliography{refs}\n\\end{document}\n');
  await fs.writeFile(path.join(manuscriptDir, 'macros.tex'), '\\newcommand{\\R}{\\mathbb{R}}\n');
  await fs.writeFile(path.join(manuscriptDir, 'sections/01-intro.tex'), 'See \\cite{FS2016}.\n');
  await fs.writeFile(path.join(manuscriptDir, 'refs.bib'), '@article{FS2016, title={Sharp}, author={Fraser, A.}, year={2016}}\n');
  // Stray build file that must be excluded from arxiv zip
  await fs.writeFile(path.join(manuscriptDir, 'stale.aux'), 'ignore me\n');

  const invocations = [];
  const texBin = '/Library/TeX/texbin/pdflatex';
  const bibBin = '/Library/TeX/texbin/bibtex';

  const service = createPaperCompileService({ dataDir }, {
    resolveExecutable: async candidates => {
      if (candidates.some(c => c.includes('bibtex'))) return { path: bibBin, mtimeMs: 1, size: 100 };
      return { path: texBin, mtimeMs: 1, size: 100 };
    },
    execCompiler: async (command, args, options) => {
      invocations.push({ command, args, env: options.env });
      if (command === bibBin) {
        assert.deepEqual(args, ['main']);
        assert.equal(options.env?.openin_any, 'p');
        await fs.writeFile(path.join(options.cwd, 'main.bbl'), '\\begin{thebibliography}{1}\n\\bibitem{FS2016} Fraser.\n\\end{thebibliography}\n');
        await fs.writeFile(path.join(options.cwd, 'main.blg'), 'This is BibTeX\n');
        return { exitCode: 0, signal: null, stdout: 'This is BibTeX', stderr: '' };
      }
      // Verify hardened flags on pdflatex
      assert.ok(args.includes('-no-shell-escape'));
      assert.ok(args.includes('-recorder'));
      assert.ok(args.includes('-file-line-error'));
      assert.ok(args.some(a => a.includes('openin_any=p')));
      // Verify multi-file tree was copied into isolated cwd
      const intro = await fs.readFile(path.join(options.cwd, 'sections/01-intro.tex'), 'utf8');
      assert.match(intro, /FS2016/);

      await fs.writeFile(path.join(options.cwd, 'main.aux'), '\\bibdata{refs}\n\\citation{FS2016}\n');
      await fs.writeFile(path.join(options.cwd, 'main.pdf'), MINIMAL_PDF);
      await fs.writeFile(path.join(options.cwd, 'main.fls'), [
        `PWD ${options.cwd}`,
        `INPUT ${path.join(options.cwd, 'main.tex')}`,
        `INPUT ${path.join(options.cwd, 'macros.tex')}`,
        `INPUT ${path.join(options.cwd, 'sections/01-intro.tex')}`,
        `OUTPUT ${path.join(options.cwd, 'main.pdf')}`,
      ].join('\n') + '\n');
      await fs.writeFile(path.join(options.cwd, 'main.log'),
        'This is pdfTeX, Version 3.141592653\nOutput written on main.pdf (5 pages, 42 bytes).\n');
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
  });

  try {
    const compiled = await service.compileDirectory({ manuscriptDir, buildDir });
    assert.equal(compiled.ok, true);
    assert.equal(compiled.summary.pdfPages, 5);
    assert.equal(compiled.summary.bibtexRan, true);
    assert.equal(compiled.summary.bblGenerated, true);
    assert.equal(compiled.summary.errors.length, 0);
    assert.equal(compiled.summary.warnings.undefinedRefs, 0);
    assert.equal(compiled.summary.warnings.undefinedCites, 0);
    assert.deepEqual(invocations.map(i => path.basename(i.command)), ['pdflatex', 'bibtex', 'pdflatex', 'pdflatex']);

    // Check persisted build artifacts
    const persistedSummary = JSON.parse(await fs.readFile(path.join(buildDir, 'summary.json'), 'utf8'));
    assert.equal(persistedSummary.ok, true);
    assert.equal(persistedSummary.pdfPages, 5);
    assert.ok((await fs.readFile(path.join(buildDir, 'main.pdf'))).equals(MINIMAL_PDF));
    assert.match(await fs.readFile(path.join(buildDir, 'main.bbl'), 'utf8'), /thebibliography/);

    // Package arXiv source zip including .bbl and excluding .aux
    const zipPath = path.join(buildDir, 'arxiv-source.zip');
    const pkg = await service.packageArxivSource({
      manuscriptDir,
      bblPath: path.join(buildDir, 'main.bbl'),
      outputZipPath: zipPath,
    });
    assert.equal(pkg.includesBbl, true);
    assert.deepEqual(pkg.entries, ['macros.tex', 'main.bbl', 'main.tex', 'refs.bib', 'sections/01-intro.tex']);

    // Verify ZIP integrity via Python stdlib zipfile
    const listed = execFileSync('python3.12', [
      '-c',
      'import sys, zipfile, json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(sorted(z.namelist())))',
      zipPath,
    ], { encoding: 'utf8' });
    assert.deepEqual(JSON.parse(listed), ['macros.tex', 'main.bbl', 'main.tex', 'refs.bib', 'sections/01-intro.tex']);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('compileDirectory surfaces structured TeX errors and refuses symlinks', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-1c-err-'));
  const manuscriptDir = path.join(dataDir, 'manuscript');
  await fs.mkdir(manuscriptDir, { recursive: true });
  await fs.writeFile(path.join(manuscriptDir, 'main.tex'), '\\documentclass{amsart}\n\\begin{document}\\bogus\\end{document}\n');

  const service = createPaperCompileService({ dataDir }, {
    resolveExecutable: async () => ({ path: '/Library/TeX/texbin/pdflatex', mtimeMs: 1, size: 100 }),
    execCompiler: async (_cmd, _args, options) => {
      await fs.writeFile(path.join(options.cwd, 'main.log'),
        'This is pdfTeX, Version 3.141592653\n./main.tex:2: Undefined control sequence.\nl.2 \\begin{document}\\bogus\n');
      return { exitCode: 1, signal: null, stdout: '', stderr: '' };
    },
  });

  try {
    const res = await service.compileDirectory({ manuscriptDir });
    assert.equal(res.ok, false);
    assert.equal(res.summary.errorCode, 'PAPER_COMPILE_TEX_ERROR');
    assert.equal(res.summary.errors[0].file, 'main.tex');
    assert.equal(res.summary.errors[0].line, 2);

    // Symlink refusal
    await fs.symlink('/etc/hosts', path.join(manuscriptDir, 'evil.tex'));
    await assert.rejects(() => service.compileDirectory({ manuscriptDir }), { code: 'PAPER_COMPILE_SYMLINK_REFUSED' });
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('compileDirectory skips BibTeX cleanly when main.aux has \\bibdata but no \\citation (Stage 1 skeleton)', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-nobib-'));
  const manuscriptDir = path.join(dataDir, 'manuscript');
  await fs.mkdir(manuscriptDir, { recursive: true });
  await fs.writeFile(path.join(manuscriptDir, 'main.tex'), '\\documentclass{amsart}\n\\begin{document}\nSkeleton without cites.\n\\bibliography{refs}\n\\end{document}\n');
  await fs.writeFile(path.join(manuscriptDir, 'refs.bib'), '% empty\n');

  const invocations = [];
  const texBin = '/Library/TeX/texbin/pdflatex';
  const bibBin = '/Library/TeX/texbin/bibtex';
  const service = createPaperCompileService({ dataDir }, {
    resolveExecutable: async candidates => (candidates.some(c => c.includes('bibtex'))
      ? { path: bibBin, mtimeMs: 1, size: 100 }
      : { path: texBin, mtimeMs: 1, size: 100 }),
    execCompiler: async (command, _args, options) => {
      invocations.push(path.basename(command));
      if (command === bibBin) {
        return { exitCode: 2, signal: null, stdout: 'I found no \\citation commands---while reading file main.aux\n', stderr: '' };
      }
      await fs.writeFile(path.join(options.cwd, 'main.aux'), '\\bibstyle{plain}\n\\bibdata{refs}\n');
      await fs.writeFile(path.join(options.cwd, 'main.pdf'), MINIMAL_PDF);
      await fs.writeFile(path.join(options.cwd, 'main.fls'), `PWD ${options.cwd}\nINPUT ${path.join(options.cwd, 'main.tex')}\nOUTPUT ${path.join(options.cwd, 'main.pdf')}\n`);
      await fs.writeFile(path.join(options.cwd, 'main.log'), 'This is pdfTeX, Version 3.141592653\nOutput written on main.pdf (2 pages, 42 bytes).\n');
      return { exitCode: 0, signal: null, stdout: '', stderr: '' };
    },
  });

  try {
    const res = await service.compileDirectory({ manuscriptDir });
    assert.equal(res.ok, true);
    assert.equal(res.summary.bibtexRan, false);
    assert.equal(res.summary.errors.length, 0);
    assert.deepEqual(invocations, ['pdflatex', 'pdflatex']);
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
