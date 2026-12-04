import { createHash } from 'node:crypto';

// Software Core fixture only. Resolve exactly the selected canonical bodies.
export function fixtureFactDigestBatch({ fact_ids }, markdownFor) {
  return { factDigests: Object.fromEntries(fact_ids.map(id => {
    const markdown = markdownFor(id);
    if (typeof markdown !== 'string') throw Object.assign(new Error('missing fixture fact'), { code: 'PROJECT_CORE_INVALID_RESULT' });
    return [id, createHash('sha256').update(markdown, 'utf8').digest('hex')];
  })) };
}
