// Authenticated read-only HTTP routes for the Research Dashboard Papers view (Phase 3A).
// Protected by the same local App-surface guard as workspace-dashboard-routes.mjs.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { dashboardHeaders } from '../dashboard-request.mjs';
import { LIVE_APP } from '../ui/dashboard/live-protocol.mjs';
import { PAPER_ID_RE, VERSION_RE } from './paper-store.mjs';
import { loadVersionReviews, loadVersionDiagnoses, classifyVersionDiagnoses, readBuildBibliography } from './paper-tools.mjs';

export const PAPERS_ROUTE_PREFIX = '/papers/api';

const ARTIFACT_KINDS = Object.freeze({
  pdf: { file: 'main.pdf', mime: 'application/pdf', disposition: 'inline', ext: 'pdf' },
  zip: { file: 'arxiv-source.zip', mime: 'application/zip', disposition: 'attachment', ext: 'zip' },
  manifest: { file: 'DELIVERY_MANIFEST.md', mime: 'text/markdown; charset=utf-8', disposition: 'inline', ext: 'md' },
  log: { file: 'compile.log', mime: 'text/plain; charset=utf-8', disposition: 'inline', ext: 'log' },
});

function scopedUi(stamp) {
  const principal = stamp?.principal;
  return stamp?.appId === LIVE_APP && stamp.agentId === null && stamp.document === null
    && principal?.kind === 'app' && principal.appId === LIVE_APP
    && principal.credentialKind === 'app_surface_session' && principal.connectionKind === 'local'
    && typeof principal.credentialId === 'string' && principal.credentialId.length > 0;
}

function jsonPacket(body, status = 200) {
  return Response.json(body, { status, headers: dashboardHeaders });
}

async function fileExistsNonEmpty(absPath) {
  try {
    const st = await fs.stat(absPath);
    return st.isFile() && st.size > 0;
  } catch {
    return false;
  }
}

export function registerPaperDashboardRoutes(app, paperService, { texCompiler = null } = {}) {
  if (!paperService) return;

  const checkAccess = c => {
    const request = c.req.raw;
    const stamp = c.get('appRequestContext');
    if (request.method !== 'GET') return { ok: false, status: 405 };
    if (request.signal?.aborted || !scopedUi(stamp)) return { ok: false, status: 403 };
    return { ok: true, request, stamp };
  };

  app.get(`${PAPERS_ROUTE_PREFIX}/list`, async c => {
    const gate = checkAccess(c);
    if (!gate.ok) return jsonPacket({ ok: false, error: { code: 'PAPER_DASHBOARD_DENIED' } }, gate.status);
    try {
      const url = new URL(gate.request.url);
      const includeArchived = url.searchParams.get('includeArchived') === '1';
      const result = await paperService.list({ includeArchived });
      return jsonPacket(result, 200);
    } catch (error) {
      return jsonPacket({ ok: false, error: { code: error?.code || 'PAPER_LIST_FAILED' } }, 500);
    }
  });

  app.get(`${PAPERS_ROUTE_PREFIX}/status/:paperId`, async c => {
    const gate = checkAccess(c);
    if (!gate.ok) return jsonPacket({ ok: false, error: { code: 'PAPER_DASHBOARD_DENIED' } }, gate.status);
    const paperId = c.req.param('paperId');
    if (typeof paperId !== 'string' || !PAPER_ID_RE.test(paperId)) {
      return jsonPacket({ ok: false, error: { code: 'PAPER_INVALID_ID' } }, 400);
    }
    try {
      const detail = await paperService.status({ paperId });
      const store = typeof paperService.getStore === 'function' ? paperService.getStore() : paperService.store;
      const brief = await store.readText(paperId, 'BRIEF.md').catch(() => '');
      const ledger = await store.readJson(paperId, 'REFERENCE_LEDGER.json').catch(() => ({ entries: [] }));

      const versions = await Promise.all((detail.versions || []).map(async v => {
        const buildDir = store.absolutePath(paperId, `versions/${v.version}/builds/latest`);
        const manuscriptDir = store.absolutePath(paperId, `versions/${v.version}/manuscript`);
        const [hasPdf, hasZip, hasManifest, hasLog, hasBbl, hasMainTex, auditList, refereeList, diagnosisList] = await Promise.all([
          fileExistsNonEmpty(path.join(buildDir, 'main.pdf')),
          fileExistsNonEmpty(path.join(buildDir, 'arxiv-source.zip')),
          fileExistsNonEmpty(path.join(buildDir, 'DELIVERY_MANIFEST.md')),
          fileExistsNonEmpty(path.join(buildDir, 'compile.log')),
          fileExistsNonEmpty(path.join(buildDir, 'main.bbl')),
          fileExistsNonEmpty(path.join(manuscriptDir, 'main.tex')),
          loadVersionReviews(store, paperId, v.version, 'audit'),
          loadVersionReviews(store, paperId, v.version, 'referee'),
          loadVersionDiagnoses(store, paperId, v.version),
        ]);
        const latestAudit = auditList.at(-1) || null;
        const latestReferee = refereeList.at(-1) || null;
        const { latestDelivery, latestAny } = classifyVersionDiagnoses(diagnosisList);
        const latestDiag = latestDelivery || latestAny;
        return {
          ...v,
          artifacts: {
            hasPdf,
            hasZip: hasZip || hasMainTex,
            hasManifest,
            hasLog,
            hasBbl,
          },
          latestDiagnosis: latestDiag ? {
            file: latestDiag.file,
            summary: typeof latestDiag.data?.summary === 'string' ? latestDiag.data.summary : '',
            issueCount: Array.isArray(latestDiag.data?.issues) ? latestDiag.data.issues.length : 0,
            issues: Array.isArray(latestDiag.data?.issues) ? latestDiag.data.issues.slice(0, 40) : [],
            untouchedSections: Array.isArray(latestDiag.data?.untouchedSections) ? latestDiag.data.untouchedSections : [],
          } : null,
          latestReviews: {
            ...(latestAudit ? {
              legacyAuditor: {
                round: latestAudit.round,
                verdict: latestAudit.verdict,
                summary: latestAudit.summary,
                issueCount: (latestAudit.issues || []).length,
              },
            } : {}),
            referee: latestReferee ? {
              round: latestReferee.round,
              verdict: latestReferee.verdict,
              summary: latestReferee.summary,
              issueCount: (latestReferee.issues || []).length,
            } : null,
          },
        };
      }));

      return jsonPacket({
        ...detail,
        brief,
        ledgerEntries: Array.isArray(ledger?.entries) ? ledger.entries.slice(0, 200) : [],
        versions,
      }, 200);
    } catch (error) {
      const code = error?.code || 'PAPER_STATUS_FAILED';
      const status = code === 'PAPER_NOT_FOUND' ? 404 : 500;
      return jsonPacket({ ok: false, error: { code } }, status);
    }
  });

  app.get(`${PAPERS_ROUTE_PREFIX}/artifact/:paperId/:version/:kind`, async c => {
    const gate = checkAccess(c);
    if (!gate.ok) return jsonPacket({ ok: false, error: { code: 'PAPER_DASHBOARD_DENIED' } }, gate.status);
    const paperId = c.req.param('paperId');
    const version = c.req.param('version');
    const kind = c.req.param('kind');
    if (!PAPER_ID_RE.test(paperId || '') || !VERSION_RE.test(version || '') || !Object.hasOwn(ARTIFACT_KINDS, kind)) {
      return jsonPacket({ ok: false, error: { code: 'PAPER_ARTIFACT_INVALID' } }, 400);
    }
    const spec = ARTIFACT_KINDS[kind];
    try {
      const store = typeof paperService.getStore === 'function' ? paperService.getStore() : paperService.store;
      await store.readPaperMeta(paperId); // validates paper exists
      await store.readVersionStatus(paperId, version); // validates version exists
      const buildDir = store.absolutePath(paperId, `versions/${version}/builds/latest`);
      const targetPath = path.join(buildDir, spec.file);

      let bytes = null;
      try {
        bytes = await fs.readFile(targetPath);
      } catch (err) {
        if (err?.code === 'ENOENT' && kind === 'zip' && texCompiler && typeof texCompiler.packageArxivSource === 'function') {
          // Package arXiv zip on demand from manuscript/ + main.bbl if not already built
          const manuscriptDir = store.absolutePath(paperId, `versions/${version}/manuscript`);
          const { digest } = await store.computeManuscriptDigest(paperId, version);
          const { bblBytes } = await readBuildBibliography(store, paperId, version, digest);
          const pkg = await texCompiler.packageArxivSource({ manuscriptDir, bblBytes });
          bytes = pkg.zipBytes;
        } else {
          throw err;
        }
      }
      if (!bytes || bytes.length === 0) {
        return jsonPacket({ ok: false, error: { code: 'PAPER_ARTIFACT_NOT_FOUND' } }, 404);
      }
      const filename = kind === 'zip' ? `${paperId}-${version}-arxiv-source.zip` : `${paperId}-${version}.${spec.ext}`;
      return new Response(bytes, {
        status: 200,
        headers: {
          ...dashboardHeaders,
          'content-type': spec.mime,
          'content-disposition': `${spec.disposition}; filename="${filename}"`,
        },
      });
    } catch (error) {
      const code = error?.code || 'PAPER_ARTIFACT_FAILED';
      const status = ['ENOENT', 'PAPER_NOT_FOUND', 'PAPER_VERSION_NOT_FOUND', 'PAPER_COMPILE_SOURCE_INVALID'].includes(code) ? 404 : 500;
      return jsonPacket({ ok: false, error: { code } }, status);
    }
  });
}
