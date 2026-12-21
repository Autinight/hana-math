// Same reserved headings as Core fact_sections. Never infer a field from a preview.
export function factSections(markdown, expectedId) {
  const invalid = section => {
    throw Object.assign(new Error(`Missing or ambiguous ${section} in Fact ${expectedId ?? 'record'}. Check the original Markdown.`),
      { code: 'INVALID_FACT_SECTION', section });
  };
  if (typeof markdown !== 'string' || !markdown.isWellFormed() || markdown.includes('\0')) invalid('record');
  const header = /^---\r?\n([\s\S]*?)\n---(?:\r?\n|$)/.exec(markdown);
  if (!header && (expectedId || markdown.startsWith('---'))) invalid('frontmatter');
  if (expectedId) {
    const ids = [...header[1].matchAll(/^fact_id:[ \t]*(\S+)[ \t]*\r?$/gm)];
    if (ids.length !== 1 || ids[0][1] !== expectedId) invalid('fact_id');
  }
  const body = markdown.slice(header?.[0].length ?? 0);
  const marks = [...body.matchAll(/(?:^|\n)[ \t]*## (statement|proof|intuition)[ \t]*\r?(?=\n|$)/gi)];
  const names = marks.map(match => match[1].toLowerCase());
  if (!['statement,proof', 'statement,proof,intuition'].includes(names.join()) ||
      body.slice(0, marks[0].index).trim()) invalid('statement / proof / intuition');
  const exact = header?.[0].includes('\nproof_id: ');
  const fields = { intuition: '' };
  for (const [i, name] of names.entries()) {
    // The next match already consumes the second LF between sections.
    const framed = body.slice(marks[i].index + marks[i][0].length, marks[i + 1]?.index);
    if (exact && (!framed.startsWith('\n') || !framed.endsWith('\n'))) invalid(name);
    fields[name] = exact ? framed.slice(1, -1) : framed.trim();
    if (!fields[name].trim() && name !== 'intuition') invalid(name);
  }
  return fields;
}
