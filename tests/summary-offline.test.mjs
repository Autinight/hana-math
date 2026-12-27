import assert from 'node:assert/strict';
import test from 'node:test';
import { assertSummaryHtmlOffline } from '../packages/hana-math/summary-render.mjs';

const gif = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7';
const fixtureUrl = 'https://example.invalid/opaque.png';
const envelope = (body, head = '') => `<!doctype html><html><head><meta charset="utf-8"><title></title>${head}</head><body class="md">${body}</body></html>`;
const offlineError = { code: 'SUMMARY_HTML_NOT_SELF_CONTAINED' };

test('offline reports allow embedded images and citations but block active content and external resources', () => {
  assertSummaryHtmlOffline(envelope(`<a href="${fixtureUrl}">Paper</a><img src="${gif}"><p>&lt;script&gt;</p>`));
  for (const html of [
    envelope('<script>alert(1)</script>'),
    envelope('<a href="javascript:alert(1)">Paper</a>'),
    envelope(`<img src="${gif}" ONLOAD="alert(1)">`),
    envelope(`<img src="${gif}" srcset="${gif} 1x, ${fixtureUrl} 2x">`),
    envelope('', '<link rel="stylesheet" href="./opaque.css">'),
    envelope('', '<meta http-equiv="refresh" content="0">'),
    envelope('', '<style>p{background-image:url(./opaque.png)}</style>'),
    envelope('<iframe src="about:blank"></iframe>'),
  ]) assert.throws(() => assertSummaryHtmlOffline(html), offlineError, html);
});
