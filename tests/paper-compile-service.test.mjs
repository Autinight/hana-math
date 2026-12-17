// Tests for Math Settings TeX compiler path configuration and hardened two-pass compilation
// (including real local pdflatex when present).
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import {
  createPaperCompileService,
  normalizeTexCompilerPath,
  deriveTexReadRoots,
  registerTexSettings,
} from '../packages/hana-math/paper-compile-service.mjs';

const LOCAL_PDFLATEX = '/Library/TeX/texbin/pdflatex';
const hasRealPdflatex = existsSync(LOCAL_PDFLATEX);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function memoryStorage() {
  const map = new Map();
  return {
    async get(key) { return map.has(key) ? structuredClone(map.get(key)) : undefined; },
    async set(key, value) { map.set(key, structuredClone(value)); },
  };
}

test('normalizeTexCompilerPath enforces absolute pdflatex/pdftex allowlist and supports auto-detect reset', () => {
  assert.equal(normalizeTexCompilerPath(null), null);
  assert.equal(normalizeTexCompilerPath(undefined), null);
  assert.equal(normalizeTexCompilerPath('   '), null);
  assert.equal(normalizeTexCompilerPath('/Library/TeX/texbin/pdflatex'), '/Library/TeX/texbin/pdflatex');
  assert.equal(normalizeTexCompilerPath('/usr/local/texlive/2026/bin/universal-darwin/pdftex'), '/usr/local/texlive/2026/bin/universal-darwin/pdftex');

  for (const bad of [
    123,
    'pdflatex',
    './pdflatex',
    '/bin/sh',
    '/usr/bin/python3',
    '/Library/TeX/texbin/',
    '/Library/TeX/texbin/pdflatex --shell-escape',
    '/Library/TeX/texbin/pdflatex\n',
    '/',
  ]) {
    assert.throws(() => normalizeTexCompilerPath(bad), { code: 'PAPER_COMPILE_PATH_INVALID' });
  }

  const roots = deriveTexReadRoots('/usr/local/texlive/2026/bin/universal-darwin/pdftex', '/Library/TeX/texbin/pdflatex');
  assert.ok(roots.includes('/usr/local/texlive/2026'));
  assert.ok(roots.includes('/Library/TeX'));
  assert.ok(!roots.includes('/'));
  assert.ok(!roots.includes('/usr/local'));
});

test('registerTexSettings exposes GET/POST /settings/tex and POST /settings/tex/test with permission-denied safety', async t => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-tex-routes-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const storage = memoryStorage();
  let denied = false;
  const sdk = {
    dataDir,
    storage: { global: storage },
    process: {
      async resolveExecutable({ candidates }) {
        if (denied) throw Object.assign(new Error('denied'), { code: 'APP_CAPABILITY_DENIED' });
        if (candidates.includes('/bad/pdflatex')) return null;
        if (candidates.includes('/evil/pdflatex')) return { path: '/bin/sh', mtimeMs: 1, size: 100 };
        return { path: '/usr/local/texlive/2026/bin/universal-darwin/pdftex', mtimeMs: 1, size: 100 };
      },
    },
  };
  const service = createPaperCompileService(sdk, {
    execCompiler: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: 'stub' }),
  });

  const handlers = new Map();
  registerTexSettings({
    get(route, fn) { handlers.set(`GET ${route}`, fn); },
    post(route, fn) { handlers.set(`POST ${route}`, fn); },
  }, service);

  const invoke = async (key, body) => {
    let status = 200, payload;
    await handlers.get(key)({
      req: {
        async json() { return JSON.parse(body); },
        async text() { return body ?? ''; },
      },
      json(data, code = 200) { status = code; payload = data; return data; },
    });
    return { status, payload };
  };

  // Auto-detect GET
  const initial = await invoke('GET /settings/tex');
  assert.equal(initial.status, 200);
  assert.equal(initial.payload.ok, true);
  assert.equal(initial.payload.tex.mode, 'auto');
  assert.equal(initial.payload.tex.available, true);
  assert.equal(initial.payload.tex.resolvedPath, '/usr/local/texlive/2026/bin/universal-darwin/pdftex');

  // Reject symlink resolving to /bin/sh
  const evil = await invoke('POST /settings/tex', JSON.stringify({ compilerPath: '/evil/pdflatex' }));
  assert.equal(evil.status, 200);
  assert.equal(evil.payload.tex.available, false);
  assert.equal(evil.payload.tex.error.code, 'PAPER_COMPILE_PATH_INVALID');

  // Reject invalid basename on save
  const bad = await invoke('POST /settings/tex', JSON.stringify({ compilerPath: '/bin/bash' }));
  assert.equal(bad.status, 400);
  assert.equal(bad.payload.ok, false);
  assert.equal(bad.payload.error.code, 'PAPER_COMPILE_PATH_INVALID');

  // Save valid custom path & reset to auto
  const saved = await invoke('POST /settings/tex', JSON.stringify({ compilerPath: '/Library/TeX/texbin/pdflatex' }));
  assert.equal(saved.status, 200);
  assert.equal(saved.payload.tex.mode, 'custom');
  assert.equal(saved.payload.tex.configuredPath, '/Library/TeX/texbin/pdflatex');
  assert.equal(saved.payload.tex.available, true);

  // Permission denial surfaces cleanly without crashing settings panel
  denied = true;
  const blocked = await invoke('GET /settings/tex');
  assert.equal(blocked.status, 200);
  assert.equal(blocked.payload.tex.available, false);
  assert.equal(blocked.payload.tex.error.code, 'PAPER_COMPILE_PERMISSION_DENIED');

  denied = false;
  storage.get = async () => { throw new Error('storage unavailable'); };
  await assert.rejects(service.resolveCompiler(), { code: 'TEX_SETTINGS_READ_FAILED' });
  const explicit = await service.resolveCompiler('/Library/TeX/texbin/pdflatex');
  assert.equal(explicit.mode, 'custom');
});

test('real local pdflatex compiles valid paper and captures diagnostics on broken TeX', { skip: !hasRealPdflatex }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'math-real-tex-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = memoryStorage();

  const sdk = {
    dataDir: root,
    storage: { global: storage },
    process: {
      async resolveExecutable({ candidates }) {
        for (const c of candidates) {
          if (path.isAbsolute(c) && existsSync(c)) {
            const real = realpathSync(c);
            const st = await fs.stat(real);
            return { path: real, mtimeMs: st.mtimeMs, size: st.size };
          }
        }
        return null;
      },
    },
  };

  const texCompiler = createPaperCompileService(sdk);
  const saved = await texCompiler.saveSettings({ compilerPath: LOCAL_PDFLATEX });
  assert.equal(saved.available, true);
  assert.equal(saved.mode, 'custom');
  const tested = await texCompiler.testCompiler();
  assert.equal(tested.ok, true);
  assert.ok(tested.pdfBytes > 1000);
  assert.match(tested.version, /^This is pdfTeX/);

  const goodTex = Buffer.from([
    '\\documentclass{amsart}',
    '\\usepackage{amsmath,amssymb,amsthm,hyperref}',
    '\\newtheorem{theorem}{Theorem}',
    '\\title{Real TeX Compile Verification}',
    '\\begin{document}',
    '\\maketitle',
    '\\tableofcontents',
    '\\section{Main Result}\\label{sec:main}',
    '\\begin{theorem}\\label{thm:main}',
    'For every $n \\ge 1$, we have $n^2 \\ge n$. See Section~\\ref{sec:main} and \\cite{Alpha}.',
    '\\end{theorem}',
    '\\begin{thebibliography}{9}',
    '\\bibitem{Alpha} Opaque Author, \\emph{Verified Reference}, 2026.',
    '\\end{thebibliography}',
    '\\end{document}',
    '',
  ].join('\n'), 'utf8');
  const badTex = Buffer.from('\\documentclass{article}\n\\begin{document}\n\\totallyUndefinedMacro\n\\end{document}\n', 'utf8');

  const ok = await texCompiler.compileTex({ sourceBytes: goodTex, sourceSha256: sha(goodTex) });
  assert.equal(ok.ok, true);
  assert.ok(Buffer.isBuffer(ok.pdfBytes) && ok.pdfBytes.length > 1000);
  assert.ok(Buffer.isBuffer(ok.logBytes) && ok.logBytes.length > 0);
  assert.ok(Buffer.isBuffer(ok.flsBytes) && ok.flsBytes.length > 0);

  const bad = await texCompiler.compileTex({ sourceBytes: badTex, sourceSha256: sha(badTex) });
  assert.equal(bad.ok, false);
  assert.equal(bad.errorCode, 'PAPER_COMPILE_TEX_ERROR');
  assert.match(bad.logExcerpt, /totallyUndefinedMacro|Undefined control sequence/i);
});
