import { createHash } from 'node:crypto';

// Positive, closed vocabulary for editorial signposts. A navigation word alone
// is not evidence: qualifications, math, commands and unfamiliar prose all stay.
const NAVIGATION = new Set(`overview outline outlines roadmap preview previews introduction introductory
  organization organisation organized organised arranged structured divided proceeds structure`.split(/\s+/));
const CONNECTIVES = new Set(`a an the this that these our its we here first next then now briefly brief short
  following remainder rest of in as to for with and is are will be begin start give present provide describe
  follows section sections subsection chapter paper article note paragraph argument proof discussion`.split(/\s+/));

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

// Preserve the ordered text itself (including every occurrence, title, theorem,
// macro and earlier hypothesis), not paragraph positions or a deduplicated key set.
export function citationTexContext(path, text) {
  const paragraphs = [];
  let depth = 0;
  let lastSection = -1;
  const source = text.replace(/^[ \t]*%[^\r\n]*(?:\r?\n|$)/gm, '');
  for (const raw of source.split(/\r?\n[ \t]*\r?\n/)) {
    const paragraph = raw.trim();
    if (!paragraph || (depth === 0 && isSignpost(paragraph))) continue;
    if (depth === 0 && /^\\(?:chapter|section)\*?\{/.test(paragraph)) lastSection = paragraphs.length;
    paragraphs.push(paragraph);
    // A paragraph inside an argument, definition or theorem is not free prose.
    // Skip escaped delimiters and comments when tracking group boundaries.
    for (const [token] of paragraph.matchAll(/%[^\r\n]*|\\(?:begin|end)\{(?!document\})[\w*.-]+\}|\\.|[{}]/g)) {
      if (token === '{' || token.startsWith('\\begin{')) depth++;
      if (token === '}' || token.startsWith('\\end{')) depth--;
    }
  }
  // An input boundary can split a single claim. Bind every fragment, including
  // plain prose; a closing acknowledgments section has its own explicit boundary.
  if (lastSection > 0 && path === 'main.tex') {
    const tail = paragraphs.slice(lastSection).join('\n');
    if (/^\\(?:chapter|section)\*?\{(?:acknowledg[e]?ments|致谢)\}[^\\%$#&{}^_~]*$/i.test(tail)) paragraphs.length = lastSection;
  }
  return createHash('sha256').update(JSON.stringify(paragraphs)).digest('hex');
}
