import { createHash } from 'node:crypto';

// Only standalone editorial signposts can be omitted before a citation. Keep
// qualifications, math, commands and unfamiliar prose as possible premises.
const NAVIGATION = new Set(`overview outline outlines roadmap preview previews introduction
  organization organisation organized organised arranged structured divided proceeds structure`.split(/\s+/));
const CONNECTIVES = new Set(`a an the this our we here first next then now briefly brief short
  following remainder rest of in as with and is are will be begin start give present provide
  follows section sections subsection chapter paper article note paragraph argument proof`.split(/\s+/));

function isSignpost(paragraph) {
  if (/^(?:本|下)(?:章|节|文)(?:的)?(?:组织|安排|结构)(?:如下|如后)[。：:]$/.test(paragraph)) return true;
  if (!/^[a-z, \t\r\n]+[.:]$/i.test(paragraph)) return false;
  const words = paragraph.slice(0, -1).toLowerCase().split(/[,\s]+/);
  return words.some(word => NAVIGATION.has(word))
    && words.every(word => NAVIGATION.has(word) || CONNECTIVES.has(word));
}

// Keep source selection identical for delivery and audit. Literal inputs in
// other formats need a diagnostic rather than an invisible dependency.
export const isCitationSource = path => !/(^|\/)\./.test(path) && /\.(tex|inc|bib|bbl|sty|cls|def|clo)$/i.test(path);

export const isTexSource = path => isCitationSource(path) && !/\.bib$/i.test(path);

const TEX_LEX_TOKENS = /\\verb(?![a-zA-Z])[ \t]*\*?(\S).*?\1|(\\begin\s*\{(verbatim\*?)\})([\s\S]*?)(\\end\{\3\})|\\.|%.*/gu;

export function maskTexCodeView(raw) {
  const text = raw.replace(/\r\n?/g, '\n');
  const code = text.replace(TEX_LEX_TOKENS, (token, delimiter, open, environment, body, close) => {
    if (delimiter) return '#'.repeat(token.length);
    if (environment) return open + body.replace(/[^\n]/g, '#') + close;
    return token.startsWith('%') ? '#'.repeat(token.length) : token;
  });
  return { text, code };
}

// Consume escapes and complete literals before recognizing %. Keep line numbers
// and offsets aligned: scan masked code, but hash the actual literal content.
export function lexCitationTex(text) {
  text = text.replace(/\r\n?/g, '\n');
  const masked = text.replace(TEX_LEX_TOKENS, (token, delimiter, open, environment, body, close) => {
    if (delimiter) return '#'.repeat(token.length);
    if (environment) return open + body.replace(/[^\r\n]/g, '#') + close;
    return token.startsWith('%') ? '' : token;
  });
  const raw = text.split('\n');
  return masked.split('\n').map((code, i) => ({
    code, text: raw[i].slice(0, code.length),
    commentOnly: code.length < raw[i].length && !code.trim(),
    joinsNext: code.length < raw[i].length,
  }));
}

export function* citationCommands(code) {
  const commands = /\\\\|\\(cite[a-z]*|nocite|bibitem|bibliography|[a-z]+cites?|csname\s*(?:cite[a-z]*|nocite|bibitem)\s*\\endcsname)(?![a-z])/gi;
  for (const match of code.matchAll(commands)) {
    const command = match[1];
    if (!command || command === 'citestyle') continue;
    yield { command, token: match[0], index: match.index, isCite: command.startsWith('cite') && command !== 'cites' };
  }
}

// A blank line inside a theorem, argument or macro does not end its context.
// Document delimiters and bibliography commands are separate from body prose.
function contextBlocks(lines) {
  const source = lines.map(line => line.text).join('\n');
  const code = lines.map(line => line.code).join('\n');
  const blocks = [];
  let start = 0, depth = 0, math = false;
  function flush(end) {
    const raw = source.slice(start, end).trim();
    if (!raw || isSignpost(raw)) return;
    // Fold line wrapping only in plain paragraphs. Keep TeX, including literal
    // and math whitespace, exactly as it appeared before masking.
    const prose = !/[\\%$#&{}^_~]/.test(raw);
    blocks.push({ text: prose ? raw.replace(/[ \t\n]+/g, ' ') : raw, prose });
  }
  const tokens = /\n[ \t]*\n|\\(begin|end)\s*\{([\w*.-]+)\}|\\(bibliography(?:style)?|(?:chapter|section)\*?)\s*\{([^{}\\]*)\}|\\[a-zA-Z]+|\\.|\$\$?|[{}]/g;
  for (const match of code.matchAll(tokens)) {
    const [token, action, environment, command, argument] = match;
    if (environment && environment !== 'document') depth += action === 'begin' ? 1 : -1;
    else if (token === '{' || token === '\\[' || token === '\\(') depth++;
    else if (token === '}' || token === '\\]' || token === '\\)') depth--;
    else if (token.startsWith('$')) math = !math;
    if (depth !== 0 || math) continue;

    const separate = environment === 'document' || command;
    if (!separate && token !== '\\par' && !token.startsWith('\n')) continue;
    flush(match.index);
    start = match.index + token.length;
    if (separate) {
      const footer = action === 'end' || command?.startsWith('bibliography');
      const thanks = !footer && /^(?:acknowledg[e]?ments|致谢)$/i.test(argument);
      blocks.push({ text: source.slice(match.index, start), footer, thanks });
    }
  }
  flush(source.length);
  return blocks;
}

// Only main.tex has a known end. Exempt an explicitly titled, plain-text
// acknowledgments section there, never the prose preceding its heading.
export function texContexts(path, text) {
  const lines = lexCitationTex(text).filter(line => !line.commentOnly);
  const blocks = contextBlocks(lines);
  const joins = lines.flatMap((line, index) => line.joinsNext ? [[index, line.text]] : []);
  const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
  const body = digest([blocks.map(block => block.text), joins]);
  if (path === 'main.tex') {
    let end = blocks.length;
    while (blocks[end - 1]?.footer) end--;
    const thanks = blocks.findLastIndex(block => block.thanks);
    if (thanks >= 0 && blocks.slice(thanks + 1, end).every(block => block.prose)) {
      blocks.splice(thanks, end - thanks);
    }
  }
  return { body, citation: digest(blocks.map(block => block.text)) };
}
