import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPaperService } from '../packages/hana-math/paper-studio/paper-service.mjs';
import { createPaperCompileService } from '../packages/hana-math/paper-compile-service.mjs';
import { registerPaperDashboardRoutes } from '../packages/hana-math/paper-studio/paper-dashboard-routes.mjs';

const F1 = '1111111111111111';
const MINIMAL_PDF = Buffer.from('%PDF-1.4\n1 0 obj <<>> endobj\ntrailer <<>>\n%%EOF\n', 'latin1');

function makeValidStamp() {
  return {
    appId: 'hana-math',
    agentId: null,
    document: null,
    principal: {
      kind: 'app',
      appId: 'hana-math',
      credentialKind: 'app_surface_session',
      connectionKind: 'local',
      credentialId: 'surface-cred-1',
    },
  };
}

function makeRouteHarness(paperService, texCompiler) {
  const routes = [];
  const app = {
    get(pattern, handler) { routes.push({ pattern, handler }); },
  };
  registerPaperDashboardRoutes(app, paperService, { texCompiler });

  async function request(urlPath, { stamp = makeValidStamp(), method = 'GET' } = {}) {
    const url = new URL(`http://local${urlPath}`);
    for (const r of routes) {
      const paramNames = [];
      const regexStr = '^' + r.pattern.replace(/:([A-Za-z0-9_]+)/g, (_m, name) => {
        paramNames.push(name);
        return '([^/]+)';
      }) + '$';
      const match = new RegExp(regexStr).exec(url.pathname);
      if (!match) continue;
      const params = {};
      paramNames.forEach((name, idx) => { params[name] = decodeURIComponent(match[idx + 1]); });
      const req = { url: url.toString(), method, signal: { aborted: false } };
      const ctx = {
        req: { raw: req, param: name => params[name] },
        get: key => (key === 'appRequestContext' ? stamp : undefined),
      };
      return r.handler(ctx);
    }
    return new Response('Not Found', { status: 404 });
  }
  return { routes, request };
}

test('paper dashboard routes enforce App-surface auth and serve list, status, PDF, and on-demand arXiv zip', async () => {
  const dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-paper-3a-'));
  await fs.mkdir(path.join(dataDir, 'context/projects/project-p/main'), { recursive: true });
  await fs.mkdir(path.join(dataDir, 'research/main-controls'), { recursive: true });
  await fs.writeFile(path.join(dataDir, 'context/projects/project-p/main/PROBLEM.md'), '# Problem P\n');
  await fs.writeFile(path.join(dataDir, 'research/main-controls/project-p.json'),
    JSON.stringify({ state: 'completed', completion: { at: 1700000000000, factIds: [F1] } }));

  const texCompiler = createPaperCompileService({ dataDir });
  const paperService = createPaperService({ dataDir }, {
    texCompiler,
    createEditorSession: null,
    readCore: async (_pid, op, args) => {
      if (op === 'fact_get') {
        return {
          fact_id: args.fact_id,
          predecessors: [],
          markdown: `---\nfact_id: ${args.fact_id}\npredecessors: []\nglossary_introduces: {}\nexternal_refs: [{"key":"Ref2024","title":"Example","year":2024}]\n---\n\n## Statement\nMain theorem.\n\n## Proof\nProof.\n`,
        };
      }
      if (op === 'subproject_provenance') return { parentProjectId: null, seedFactIds: [], imports: [] };
      if (op === 'gm_recent') return { entries: [] };
      throw new Error(`unexpected ${op}`);
    },
  });

  try {
    await paperService.invoke({
      action: 'create',
      paperId: 'paper-dash-1',
      title: 'Dashboard Visibility Test',
      autoDraft: false,
      sources: [{ projectId: 'project-p', label: 'Project P' }],
    });
    await paperService.store.writeText('paper-dash-1', 'versions/v1/manuscript/main.tex', '\\documentclass{amsart}\n\\begin{document}Hi\\end{document}\n');
    await paperService.store.writeText('paper-dash-1', 'versions/v1/manuscript/sections/01-intro.tex', 'Intro.\n');
    const buildDir = paperService.store.absolutePath('paper-dash-1', 'versions/v1/builds/latest');
    await fs.writeFile(path.join(buildDir, 'main.pdf'), MINIMAL_PDF);
    await fs.writeFile(path.join(buildDir, 'main.bbl'), '\\begin{thebibliography}{1}\\end{thebibliography}\n');
    await fs.writeFile(path.join(buildDir, 'summary.json'), JSON.stringify({ ok: true, pdfPages: 4, errors: [], warnings: { undefinedRefs: 0, undefinedCites: 0 } }));
    // Seed both a legacy audit-round-1.json and a Paper Studio 2.0 Reader diagnosis file to verify compatibility
    await paperService.store.writeJson('paper-dash-1', 'versions/v1/reviews/audit-round-1.json', {
      round: 1,
      role: 'paper-auditor',
      verdict: 'accept',
      summary: 'Legacy v1.0 audit summary.',
      issues: [],
    }, { allowReviewArchive: true });
    await paperService.store.writeJson('paper-dash-1', 'versions/v1/reviews/diagnosis-v1.json', {
      mode: 'delivery-checkup',
      summary: 'Notation is clean; Section 1 could motivate the stream construction.',
      issues: [{ id: 'RD-1', severity: 'exposition', location: 'sections/01-intro.tex', problem: 'Add brief motivation.' }],
      untouchedSections: ['sections/01-intro.tex'],
    }, { allowReviewArchive: true });

    const { request } = makeRouteHarness(paperService, texCompiler);

    // 1. Foreign / unauthenticated surface stamp is refused with 403
    const denied = await request('/papers/api/list', { stamp: null });
    assert.equal(denied.status, 403);

    // 2. List returns created paper
    const listRes = await request('/papers/api/list');
    assert.equal(listRes.status, 200);
    const listJson = await listRes.json();
    assert.equal(listJson.count, 1);
    assert.equal(listJson.papers[0].paperId, 'paper-dash-1');
    assert.equal(listJson.papers[0].pdfPages, 4);

    // 3. Status returns versions, sections, ledger entries, and artifact availability
    const statusRes = await request('/papers/api/status/paper-dash-1');
    assert.equal(statusRes.status, 200);
    const stJson = await statusRes.json();
    assert.equal(stJson.paperId, 'paper-dash-1');
    assert.deepEqual(stJson.versions[0].sections, ['01-intro.tex']);
    assert.equal(stJson.versions[0].artifacts.hasPdf, true);
    assert.equal(stJson.versions[0].artifacts.hasZip, true);
    assert.equal(stJson.versions[0].artifacts.hasBbl, true);
    assert.equal(stJson.ledgerEntries.length, 1);
    assert.equal(stJson.ledgerEntries[0].key, 'Ref2024');
    assert.equal(stJson.versions[0].latestDiagnosis.issueCount, 1);
    assert.deepEqual(stJson.versions[0].latestDiagnosis.untouchedSections, ['sections/01-intro.tex']);
    assert.equal(stJson.versions[0].latestReviews.legacyAuditor.verdict, 'accept');

    // 4. Artifact PDF returns inline PDF bytes
    const pdfRes = await request('/papers/api/artifact/paper-dash-1/v1/pdf');
    assert.equal(pdfRes.status, 200);
    assert.equal(pdfRes.headers.get('content-type'), 'application/pdf');
    const pdfBuf = Buffer.from(await pdfRes.arrayBuffer());
    assert.ok(pdfBuf.equals(MINIMAL_PDF));

    // 5. Artifact ZIP packages on demand with PK signature
    const zipRes = await request('/papers/api/artifact/paper-dash-1/v1/zip');
    assert.equal(zipRes.status, 200);
    assert.equal(zipRes.headers.get('content-type'), 'application/zip');
    const zipBuf = Buffer.from(await zipRes.arrayBuffer());
    assert.equal(zipBuf.subarray(0, 2).toString('latin1'), 'PK');
    assert.ok(zipBuf.includes('main.bbl'), 'legacy build with no bblGenerated flag');
    await fs.writeFile(path.join(buildDir, 'summary.json'), JSON.stringify({ ok: true, bblGenerated: false }));
    const rebuilt = await request('/papers/api/artifact/paper-dash-1/v1/zip');
    assert.equal(rebuilt.status, 200);
    assert.ok(!Buffer.from(await rebuilt.arrayBuffer()).includes('main.bbl'), 'do not republish a stale bibliography');

    // 6. Invalid ID / kind rejected with 400
    assert.equal((await request('/papers/api/status/BAD_ID')).status, 400);
    assert.equal((await request('/papers/api/artifact/paper-dash-1/v1/evil')).status, 400);
  } finally {
    await paperService.dispose();
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});
