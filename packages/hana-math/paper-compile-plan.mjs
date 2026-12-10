// Pure subset of wip/0.18.0-inherited (c30a17d) paper-compile.mjs.
// No attachment, runtime, resource authorization or App entrypoint is wired here.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { deflateRawSync } from 'node:zlib';

const TEXT_MAX = 2 * 1024 * 1024, PDF_MAX = 64 * 1024 * 1024;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
function requireCheck(ok, reason) {
  if (ok) return;
  const code = `PAPER_COMPILE_${reason}`;
  throw Object.assign(new Error(code), { code });
}
const canonical = value => typeof value === 'string' && value.length <= 4096 && path.isAbsolute(value)
  && path.normalize(value) === value && (value === path.parse(value).root || !value.endsWith(path.sep)) && !/[\x00-\x1f\x7f]/.test(value);
const contains = (root, child) => child === root || child.startsWith(root + path.sep);
const rootsValid = roots => Array.isArray(roots) && roots.length <= 64 && new Set(roots).size === roots.length
  && Array.from(roots).every(root => canonical(root) && root !== path.parse(root).root);
const bytesWithin = (value, max) => value instanceof Uint8Array && value.length > 0 && value.length <= max;
function decode(bytes) {
  requireCheck(bytesWithin(bytes, TEXT_MAX), 'DIAGNOSTIC_INVALID');
  return new TextDecoder('utf-8', { fatal: false }).decode(bytes);
}

const ALLOWED_ENGINES = new Set(['pdftex', 'pdflatex', 'xelatex', 'lualatex', 'pdftex.exe', 'pdflatex.exe', 'xelatex.exe', 'lualatex.exe']);
// The caller must bind a fresh job cwd and actually authorize executable and
// read roots through Host/ResourceIO. Lexical checks do not establish authority.
export function buildPaperCompilePlan({ sourceBytes, sourceSha256, cwd, command, readRoots, taskId }) {
  requireCheck(bytesWithin(sourceBytes, TEXT_MAX) && typeof sourceSha256 === 'string'
    && /^[a-f0-9]{64}$/.test(sourceSha256) && sha(sourceBytes) === sourceSha256, 'SOURCE_INVALID');
  const engineBase = typeof command === 'string' ? path.basename(command).toLowerCase() : '';
  requireCheck(canonical(cwd) && cwd !== path.parse(cwd).root && canonical(command)
    && ALLOWED_ENGINES.has(engineBase) && rootsValid(readRoots)
    && readRoots.some(root => contains(root, command)), 'PATH_INVALID');
  requireCheck(typeof taskId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(taskId), 'TASK_INVALID');
  const isPdfTex = engineBase === 'pdftex' || engineBase === 'pdflatex' || engineBase === 'pdftex.exe' || engineBase === 'pdflatex.exe';
  const isLuaTex = engineBase === 'lualatex' || engineBase === 'lualatex.exe';
  const engineFlags = isPdfTex
    ? ['-fmt=pdflatex', '-progname=pdflatex', '-no-parse-first-line',
      '-cnf-line=openin_any=p', '-cnf-line=openout_any=p',
      '-cnf-line=MKTEXFMT=0', '-cnf-line=MKTEXPK=0', '-cnf-line=MKTEXTFM=0', '-cnf-line=MKTEXTEX=0',
      '-no-mktex=tex', '-no-mktex=tfm', '-no-mktex=pk']
    : isLuaTex
      ? ['-no-shell-escape']
      : ['-no-parse-first-line', '-cnf-line=openin_any=p', '-cnf-line=openout_any=p'];
  const args = isPdfTex
    ? ['-fmt=pdflatex', '-progname=pdflatex', '-no-shell-escape', '-no-parse-first-line',
      '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-recorder',
      '-cnf-line=openin_any=p', '-cnf-line=openout_any=p',
      '-cnf-line=MKTEXFMT=0', '-cnf-line=MKTEXPK=0', '-cnf-line=MKTEXTFM=0', '-cnf-line=MKTEXTEX=0',
      '-no-mktex=tex', '-no-mktex=tfm', '-no-mktex=pk', 'main.tex']
    : [...engineFlags.filter(f => f !== '-no-shell-escape'), '-no-shell-escape',
      '-interaction=nonstopmode', '-halt-on-error', '-file-line-error', '-recorder', 'main.tex'];
  return { runtime: 'command', profile: 'scoped', network: 'none', taskId, command, cwd, readRoots: [...readRoots], args };
}

const UNSETTLED_REF_PATTERNS = [
  /(?:^|\n)(?:LaTeX|Package\s+[^\s:]+)\s+Warning:\s*(?:Reference|Citation)\b[\s\S]{0,240}?\bundefined\b/i,
  /(?:^|\n)(?:LaTeX|Package\s+[^\s:]+)\s+Warning:\s*Label\b[^\r\n]*\bmultiply[- ]defined\b/i,
  /(?:^|\n)(?:LaTeX|Package\s+[^\s:]+)\s+Warning:[^\r\n]*(?:There were undefined (?:references|citations)|There were multiply-defined labels|Label\(s\) may have changed|has changed|re-?run\b)/i,
  /\bThere were undefined (?:references|citations)\b/i,
  /\bThere were multiply-defined labels\b/i,
  /\bLabel\(s\) may have changed\b/i,
  /\bRerun\s+(?:to\s+get|LaTeX|pdflatex|BibTeX|Biber)\b/i,
  /\bPlease\s+(?:\(re\)|re-?)?run\b/i,
];
function hasUnsettledReferences(log) {
  return UNSETTLED_REF_PATTERNS.some(pattern => pattern.test(log));
}

// Retrospective lexical recorder check and PDF envelope only. Realpath checks,
// isolation, exit/timeout handling and PDF interpretation are not supplied here.
// `pass` is the 1-based pass number that produced these outputs; any pass >= 2
// is a final pass and must have settled references (TOC/hyperref may need 3).
export const PAPER_COMPILE_MAX_PASS = 4;
export function checkPaperCompileOutput({ logBytes, flsBytes, pdfBytes, cwd, readRoots, pass }) {
  requireCheck(canonical(cwd) && cwd !== path.parse(cwd).root && rootsValid(readRoots)
    && Number.isInteger(pass) && pass >= 1 && pass <= PAPER_COMPILE_MAX_PASS, 'INPUT_INVALID');
  const log = decode(logBytes), fls = decode(flsBytes);
  requireCheck(/^This is (?:pdfTeX|XeTeX|Lua(?:HB)?TeX)[, ]/.test(log) && !log.includes('\0'), 'LOG_INVALID');
  requireCheck(!/(?:^|\n)\s*!|(?:LaTeX|Package\s+[^\r\n]+) Error:|Fatal error|Emergency stop|^.+:\d+:.*(?:Error|Undefined control sequence)/im.test(log), 'TEX_ERROR');
  if (pass >= 2) requireCheck(!hasUnsettledReferences(log), 'REFERENCES_UNSETTLED');
  requireCheck(/Output written on main\.pdf\s*\(/.test(log), 'LOG_INVALID');
  requireCheck(bytesWithin(pdfBytes, PDF_MAX) && pdfBytes.length > 8
    && /^%PDF-(?:1\.[0-9]|2\.0)(?:\r|\n)/.test(Buffer.from(pdfBytes.subarray(0, 16)).toString('latin1'))
    && /%%EOF[\t\r\n ]*$/.test(Buffer.from(pdfBytes.subarray(-1024)).toString('latin1')), 'PDF_INVALID');
  const lines = fls.split(/\r?\n/), inputs = new Set();
  requireCheck(lines.length <= 32768, 'RECORDER_INVALID');
  let pwd = false, output = false;
  for (const line of lines) {
    if (!line) continue;
    const match = /^(PWD|INPUT|OUTPUT) (.+)$/.exec(line);
    requireCheck(match && !/[\x00-\x1f\x7f]/.test(match[2]), 'RECORDER_INVALID');
    const [, kind, name] = match, file = path.resolve(cwd, name);
    if (kind === 'PWD') { requireCheck(name === cwd, 'RECORDER_INVALID'); pwd = true; continue; }
    requireCheck(contains(cwd, file) || kind === 'INPUT' && readRoots.some(root => contains(root, file)), 'RECORDER_OUTSIDE_ROOTS');
    if (kind === 'INPUT') inputs.add(file);
    if (kind === 'OUTPUT' && file === path.join(cwd, 'main.pdf')) output = true;
  }
  requireCheck(pwd && output && inputs.has(path.join(cwd, 'main.tex')), 'RECORDER_INVALID');
  return { inputs: [...inputs], pdfSha256: sha(pdfBytes), pdfBytes: pdfBytes.length, logSha256: sha(logBytes), flsSha256: sha(flsBytes) };
}

const ALLOWED_BIBTEX = new Set(['bibtex', 'bibtex.exe']);
export function buildBibtexCompilePlan({ cwd, command, readRoots, taskId }) {
  const base = typeof command === 'string' ? path.basename(command).toLowerCase() : '';
  requireCheck(canonical(cwd) && cwd !== path.parse(cwd).root && canonical(command)
    && ALLOWED_BIBTEX.has(base) && rootsValid(readRoots)
    && readRoots.some(root => contains(root, command)), 'PATH_INVALID');
  requireCheck(typeof taskId === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,255}$/.test(taskId), 'TASK_INVALID');
  return { runtime: 'command', profile: 'scoped', network: 'none', taskId, command, cwd, readRoots: [...readRoots], args: ['main'] };
}

/** Parse structured errors, warnings, and PDF page count from LaTeX + optional BibTeX logs. */
export function parseCompileDiagnostics(logText, bibtexLog = '') {
  const log = typeof logText === 'string' ? logText : '';
  const bib = typeof bibtexLog === 'string' ? bibtexLog : '';

  const pageMatch = /Output written on main\.pdf\s*\((\d+)\s+page/i.exec(log);
  const pdfPages = pageMatch ? Number(pageMatch[1]) : 0;

  const errors = [];
  const seenErrors = new Set();
  const pushError = (file, line, message) => {
    const cleanMsg = String(message || '').trim().slice(0, 400);
    if (!cleanMsg) return;
    const normFile = file ? String(file).replace(/^\.\//, '') : 'main.tex';
    const normLine = Number.isInteger(line) && line > 0 ? line : null;
    const key = `${normFile}:${normLine ?? ''}:${cleanMsg}`;
    if (seenErrors.has(key)) return;
    seenErrors.add(key);
    errors.push({ file: normFile, line: normLine, message: cleanMsg });
  };

  const lines = log.split(/\r?\n/);
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    // -file-line-error format: ./sections/03-main.tex:42: Undefined control sequence.
    const fle = /^(\.?\/?[^\s:]+\.(?:tex|sty|cls|bib|bbl)):(\d+):\s*(.+)$/.exec(line);
    if (fle) {
      pushError(fle[1], Number(fle[2]), fle[3]);
      continue;
    }
    // Classic TeX error: ! Undefined control sequence. followed soon by l.42 ...
    const bang = /^!\s*(.+)$/.exec(line);
    if (bang) {
      let lineNo = null;
      for (let j = i + 1; j < Math.min(lines.length, i + 6); j += 1) {
        const lm = /^l\.(\d+)\b/.exec(lines[j]);
        if (lm) { lineNo = Number(lm[1]); break; }
      }
      pushError('main.tex', lineNo, bang[1]);
      continue;
    }
    const pkgErr = /^((?:LaTeX|Package\s+[^\s]+)\s+Error:\s*.+)$/.exec(line);
    if (pkgErr) {
      pushError('main.tex', null, pkgErr[1]);
    }
  }

  if (bib) {
    for (const line of bib.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (/^(?:I couldn't|I found no \\|Illegal,|Repeated entry|You're missing|Too many commas|Warning--I didn't find a database entry)/i.test(trimmed)
        || /---line (\d+) of file ([^\s]+)/i.test(trimmed)) {
        const bm = /---line (\d+) of file ([^\s]+)/i.exec(trimmed);
        if (bm) pushError(bm[2], Number(bm[1]), trimmed);
        else if (!/^Warning--/i.test(trimmed)) pushError('refs.bib', null, trimmed);
      }
    }
  }

  const undefinedRefMatches = [...log.matchAll(/(?:LaTeX|Package\s+[^\s:]+)\s+Warning:\s*Reference\s+[`']([^'`]+)['`].*undefined/gi)];
  const undefinedCiteMatches = [...log.matchAll(/(?:LaTeX|Package\s+[^\s:]+)\s+Warning:\s*Citation\s+[`']([^'`]+)['`].*undefined/gi)];
  const bibMissingCites = bib ? [...bib.matchAll(/Warning--I didn't find a database entry for "([^"]+)"/gi)] : [];
  const overfullMatches = [...log.matchAll(/Overfull \\hbox/g)];

  const undefinedRefKeys = [...new Set(undefinedRefMatches.map(m => m[1]))];
  const undefinedCiteKeys = [...new Set([...undefinedCiteMatches.map(m => m[1]), ...bibMissingCites.map(m => m[1])])];
  let undefinedRefs = undefinedRefKeys.length;
  let undefinedCites = undefinedCiteKeys.length;
  if (undefinedRefs === 0 && /There were undefined references/i.test(log)) undefinedRefs = 1;
  if (undefinedCites === 0 && /There were undefined citations/i.test(log)) undefinedCites = 1;

  return {
    pdfPages,
    errors: errors.slice(0, 64),
    warnings: {
      undefinedRefs,
      undefinedCites,
      overfullBoxes: overfullMatches.length,
      ...(undefinedRefKeys.length ? { undefinedRefKeys } : {}),
      ...(undefinedCiteKeys.length ? { undefinedCiteKeys } : {}),
    },
  };
}

// Standard IEEE 802.3 CRC-32 table for pure-JS ZIP packaging (no external zip binary needed).
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let c = i;
    for (let k = 0; k < 8; k += 1) c = (c & 1) ? (0xedb88320 ^ (c >>> 1)) : (c >>> 1);
    table[i] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** Build a valid standard ZIP archive buffer from [{ name, data: Buffer | Uint8Array }]. */
export function createZipArchive(entries) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;

  for (const entry of entries) {
    const name = String(entry.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    requireCheck(name.length > 0 && !name.split('/').some(p => p === '..' || p === ''), 'ZIP_PATH_INVALID');
    const nameBuf = Buffer.from(name, 'utf8');
    const raw = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data);
    const compressed = deflateRawSync(raw);
    const method = compressed.length < raw.length ? 8 : 0;
    const payload = method === 8 ? compressed : raw;
    const crc = crc32(raw);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0x0800, 6); // UTF-8 filename flag
    localHeader.writeUInt16LE(method, 8);
    localHeader.writeUInt16LE(0, 10); // mod time
    localHeader.writeUInt16LE(0x21, 12); // mod date (1980-01-01)
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(payload.length, 18);
    localHeader.writeUInt32LE(raw.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, nameBuf, payload);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4); // version made by
    centralHeader.writeUInt16LE(20, 6); // version needed
    centralHeader.writeUInt16LE(0x0800, 8); // UTF-8
    centralHeader.writeUInt16LE(method, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0x21, 14);
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(payload.length, 20);
    centralHeader.writeUInt32LE(raw.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, nameBuf);

    offset += localHeader.length + nameBuf.length + payload.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0);
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, endRecord]);
}
