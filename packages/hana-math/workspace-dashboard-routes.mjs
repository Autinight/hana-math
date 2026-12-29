import { dashboardProjectId, parseDashboardCatalog } from './ui/dashboard/catalog.mjs';
import { isWorkspaceIpcCapacity, workspaceProjectBusy } from './dashboard-monitor-transport.mjs';
import { dashboardHeaders, dashboardSelection } from './dashboard-request.mjs';
import { validTerminalEnd, validSnapshotName } from './terminal-dashboard-read.mjs';
import { id, livePaths, LIVE_APP } from './ui/dashboard/live-protocol.mjs';
import { ARTIFACT_ID_RE } from './proof/records.mjs';
import { BRANCH_ID_RE, TASK_ID_RE } from './proof-refinement-service.mjs';
import { buildProofArtifactZip } from './proof-artifact-export.mjs';

const PREFIX = '/workspace-monitor';
const GENERATION = 'x-hana-math-monitor-generation';
const unavailable = Object.freeze({ state: 'unavailable' });
const busy = Object.freeze({ state: 'unavailable', reason: 'project_busy' });
const packet = (value = unavailable, status = 200) => Response.json(value, { status, headers: dashboardHeaders });
const generationId = value => id(value) && !value.includes(',');
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value) && !Object.hasOwn(value, 'error');

function scopedUi(stamp) {
  const principal = stamp?.principal;
  // Read only Host middleware's stamp. These literals are minted by
  // app surface authentication in the shipped Host, not caller headers.
  // This proves a same-App surface session on Host-classified local ingress,
  // not a physical connection, exact card ID, or still-mounted page.
  return stamp?.appId === LIVE_APP && stamp.agentId === null && stamp.document === null
    && principal?.kind === 'app' && principal.appId === LIVE_APP
    && principal.credentialKind === 'app_surface_session' && principal.connectionKind === 'local'
    && typeof principal.credentialId === 'string' && principal.credentialId.length > 0;
}

function currentPacket(result) {
  if (result?.state === 'idle' || result?.state === 'unavailable') return packet({ state: result.state });
  const projects = parseDashboardCatalog(result?.projects);
  // Same epoch-ms bounds as endedAt, but a saved read is not terminal evidence.
  if (result?.state === 'saved' && dashboardProjectId(result.projectId) && generationId(result.generation) && validTerminalEnd(result.asOf)) {
    return packet({ state: 'saved', projectId: result.projectId, generation: result.generation, asOf: result.asOf,
      ...(projects ? { projects } : {}) });
  }
  if ((result?.state === 'active' || result?.state === 'snapshot' && validTerminalEnd(result.endedAt))
    && dashboardProjectId(result.projectId) && generationId(result.generation)) {
    return packet({ state: result.state, projectId: result.projectId, generation: result.generation,
      ...(result.state === 'snapshot' && { endedAt: result.endedAt, ...(validSnapshotName(result.projectName) && { projectName: result.projectName }) }),
      ...(projects ? { projects } : {}) });
  }
  return packet(unavailable, 503);
}

function matchesSelection(selection, data) {
  if (!record(data)) return false;
  switch (selection.view) {
    case 'overview': return ['channel_counts', 'facts_by_author', 'verdicts'].every(key => record(data[key]));
    case 'factgraph': return Array.isArray(data.nodes) && Array.isArray(data.edges);
    case 'fact': return typeof data.id === 'string' && data.id === selection.factId
      && typeof data.statement === 'string' && typeof data.proof === 'string' && Array.isArray(data.predecessors);
    case 'channels': return Array.isArray(data.channels);
    case 'channel': return Array.isArray(data.entries);
    default: return false;
  }
}

export function registerWorkspaceDashboardRoutes(app, dashboard) {
  const FACT_PATH = new RegExp(`^${PREFIX}/api/fact/([0-9a-f]{16})$`);
  function register(path, selection) {
    app.get(path, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      // No session/agent or generation supplied by the browser can grant
      // a reader. The Project service checks generation and grant again at
      // its own admission, dequeue and delivery gates using this guard.
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'GET') return packet(unavailable, 405);
      let resolvedSelection = selection;
      if (path === `${PREFIX}/api/fact/:factId`) {
        const match = FACT_PATH.exec(url.pathname);
        if (!match || url.search || request.body !== null) return packet(unavailable, 400);
        resolvedSelection = Object.freeze({ view: 'fact', factId: match[1] });
      } else if (url.pathname !== path || url.search || request.body !== null) {
        return packet(unavailable, 400);
      }
      const generation = request.headers.get(GENERATION);
      if (resolvedSelection ? !generationId(generation) : generation !== null) return packet(unavailable, 400);
      if (typeof dashboard?.current !== 'function' || typeof dashboard?.read !== 'function') return packet(unavailable, 503);
      try {
        const surfaceKey = stamp.principal.credentialId;
        const result = resolvedSelection
          ? await dashboard.read(resolvedSelection, generation, guard, surfaceKey)
          : await dashboard.current(guard, surfaceKey);
        if (!guard()) return packet(unavailable, 403);
        if (!resolvedSelection) return currentPacket(result);
        if (result === workspaceProjectBusy) return packet(busy, 409);
        if (isWorkspaceIpcCapacity(result)) return packet(result, 409);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return matchesSelection(resolvedSelection, result) ? packet(result) : packet(unavailable, 503);
      } catch (error) {
        // Do not serialize reader exceptions, recover data, or fall back to
        // an unbound Project/creator read after a failed guard.
        const errCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
        console.warn(`[hana-math:dashboard] route 409 (${path}): ${errCode}`);
        return packet(unavailable, 409);
      }
    });
  }
  register(`${PREFIX}/current`, null);
  for (const path of livePaths) register(`${PREFIX}${path}`, dashboardSelection(path));
  register(`${PREFIX}/api/fact/:factId`, null);
  if (typeof app.post === 'function') app.post('/library', async c => {
    const request = c.req.raw;
    const stamp = c.get('appRequestContext');
    const guard = () => !request.signal.aborted && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'POST' || url.pathname !== '/library' || url.search) return packet(unavailable, 400);
    let input;
    try { input = await request.json(); } catch { return packet(unavailable, 400); }
    if (!guard() || !record(input)) return packet(unavailable, 400);
    try {
      const result = await dashboard.libraryRequest(input, guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      return result?.state === 'unavailable' ? packet(unavailable, 409) : packet(result);
    } catch (error) {
      const code = error?.code;
      if (code === 'PROJECT_INVALID_INPUT') return packet(unavailable, 400);
      if (['PROJECT_OWNER_DENIED', 'PROJECT_MAIN_DENIED', 'PROJECT_DASHBOARD_VIEW_DENIED'].includes(code)) return packet(unavailable, 403);
      if (['PROJECT_NOT_FOUND', 'PROOF_ARTIFACT_NOT_FOUND'].includes(code)) return packet(unavailable, 404);
      return packet(unavailable, 503);
    }
  });
  if (typeof app.post === 'function') app.post(`${PREFIX}/select`, async c => {
    const request = c.req.raw, signal = request.signal;
    const stamp = c.get('appRequestContext');
    const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'POST') return packet(unavailable, 405);
    if (url.pathname !== `${PREFIX}/select` || url.search || request.headers.get(GENERATION) !== null) return packet(unavailable, 400);
    let body;
    try { body = await request.json(); } catch { return packet(unavailable, 400); }
    if (!guard()) return packet(unavailable, 403);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return packet(unavailable, 400);
    const keys = Object.keys(body);
    if (keys.length !== 1 || keys[0] !== 'projectId' || !dashboardProjectId(body.projectId)) return packet(unavailable, 400);
    if (typeof dashboard?.select !== 'function') return packet(unavailable, 503);
    try {
      const result = await dashboard.select(body.projectId, guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      if (result?.state === 'forbidden') return packet(unavailable, 403);
      if (result?.state === 'unavailable') return packet(unavailable, 409);
      return currentPacket(result);
    } catch (error) {
      const errCode = typeof error?.code === 'string' ? error.code : 'UNKNOWN';
      console.warn(`[hana-math:dashboard] route 409 (${PREFIX}/select): ${errCode}`);
      return packet(unavailable, 409);
    }
  });

  // --- Phase 1D: Proof Artifacts routes (same scopedUi local App-surface gate) ---
  const ARTIFACT_GET_PATH = new RegExp(`^${PREFIX}/api/proof-artifacts/(pa-[0-9a-f]{12})$`);
  const ARTIFACT_EXPORT_PATH = new RegExp(`^${PREFIX}/api/proof-artifacts/(pa-[0-9a-f]{12})/export$`);
  const ARTIFACT_RESTORE_PATH = new RegExp(`^${PREFIX}/api/proof-artifacts/(pa-[0-9a-f]{12})/restore$`);
  const REFINEMENT_DECISION_PATH = new RegExp(`^${PREFIX}/api/proof-refinement/tasks/(rt-[0-9a-f]{12})/decision$`);
  const REFINEMENT_RESOLVE_ERROR_PATH = new RegExp(`^${PREFIX}/api/proof-refinement/branches/(rb-[0-9a-f]{12})/resolve-error$`);
  const EXTRACT_ALLOWED_KEYS = new Set([
    'artifactKind', 'rootFactIds', 'targetStatement', 'title', 'description',
    'artifactFamilyId', 'displayVersion', 'parentArtifactIds', 'setCanonical',
  ]);
  const REFINEMENT_BRANCH_KEYS = new Set(['baseArtifactId', 'name', 'objective']);
  const REFINEMENT_TASK_KEYS = new Set(['branchId', 'type', 'objective', 'constraints', 'taskBudget']);
  const REFINEMENT_DECISION_KEYS = new Set(['decision', 'confirmed', 'expectedReviewId', 'expectedReviewDigest', 'promoteCanonical', 'reason']);
  const REFINEMENT_RESOLVE_ERROR_KEYS = new Set(['outcome', 'reason', 'confirmRevoke']);
  const proofErrorStatus = (errCode) => {
    switch (errCode) {
      case 'PROOF_ARTIFACT_INVALID_INPUT':
      case 'PROOF_TARGET_COVERAGE_INCOMPLETE':
      case 'PROOF_TARGET_COVERAGE_UNVERIFIED':
      case 'PROOF_RESTORE_CONFIRMATION_REQUIRED':
      case 'REFINEMENT_INVALID_INPUT':
      case 'REFINEMENT_SCOPE_CONFLICT':
      case 'REFINEMENT_SCOPE_FACT_OUT_OF_CLOSURE':
      case 'REFINEMENT_SCOPE_TRANSITIVE_CONFLICT':
      case 'REFINEMENT_SCOPE_METHOD_CONFLICT':
      case 'REFINEMENT_REPLACEMENT_INCOMPATIBLE':
      case 'REFINEMENT_UNCONFIRMED_ASSUMPTIONS':
      case 'REFINEMENT_CANDIDATE_EMPTY':
      case 'REFINEMENT_CANDIDATE_UNVERIFIED':
      case 'REFINEMENT_CANDIDATE_OUT_OF_SCOPE':
      case 'REFINEMENT_FORBIDDEN_IN_CLOSURE':
      case 'REFINEMENT_PRESERVED_FACT_MISSING':
      case 'REFINEMENT_REPLACEMENT_NOT_IN_CLOSURE':
      case 'REFINEMENT_CONFIRMATION_REQUIRED':
      case 'REFINEMENT_REVIEW_BINDING_REQUIRED':
        return 400;
      case 'PROOF_GOAL_REQUIRES_COMPLETED_PROJECT':
      case 'PROOF_CANONICAL_REQUIRES_GOAL_PROOF':
      case 'REFINEMENT_PROJECT_GOAL_ACTIVE':
      case 'REFINEMENT_MERGE_REQUIRES_USER_APPROVAL':
      case 'PROJECT_SUPERSEDED_READONLY':
        return 403;
      case 'PROOF_ARTIFACT_NOT_FOUND':
      case 'PROOF_FACT_MISSING':
      case 'REFINEMENT_BRANCH_NOT_FOUND':
      case 'REFINEMENT_TASK_NOT_FOUND':
        return 404;
      case 'PROOF_ARTIFACT_RESTORE_BLOCKED_INVALID':
      case 'PROOF_FACT_PRUNED':
      case 'PROOF_FACT_REVOKED':
      case 'PROOF_FACT_TAMPERED':
      case 'PROOF_DEPENDENCY_CYCLE':
      case 'REFINEMENT_BASELINE_INVALID':
      case 'REFINEMENT_BASELINE_CONFLICT':
      case 'REFINEMENT_DEPENDENCY_CYCLE':
      case 'REFINEMENT_FROZEN_ORIGINAL_ERROR':
      case 'REFINEMENT_MERGE_BLOCKED_REVOKED':
      case 'REFINEMENT_CANDIDATE_INVALID':
      case 'REFINEMENT_CONCURRENCY_LIMIT':
      case 'REFINEMENT_INVALID_TRANSITION':
      case 'REFINEMENT_BRANCH_CLOSED':
      case 'REFINEMENT_REVIEW_REQUIRED':
      case 'REFINEMENT_REVIEW_STALE':
      case 'REFINEMENT_NOT_FROZEN':
        return 409;
      default:
        return 500;
    }
  };
  const proofErrPacket = (error, fallbackCode) => {
    const errCode = typeof error?.code === 'string' && /^[A-Z0-9_]{1,96}$/.test(error.code) ? error.code : fallbackCode;
    const message = typeof error?.message === 'string' && error.message.length <= 400 ? error.message : errCode;
    return packet({ ok: false, error: { code: errCode, message } }, proofErrorStatus(errCode));
  };

  app.get(`${PREFIX}/api/proof-artifacts`, async c => {
    const request = c.req.raw, signal = request.signal;
    const stamp = c.get('appRequestContext');
    const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'GET') return packet(unavailable, 405);
    if (url.pathname !== `${PREFIX}/api/proof-artifacts` || url.search || request.body !== null) return packet(unavailable, 400);
    if (typeof dashboard?.listProofArtifacts !== 'function') return packet(unavailable, 503);
    try {
      const result = await dashboard.listProofArtifacts(guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      if (result?.state === 'unavailable') return packet(unavailable, 409);
      return packet(result, 200);
    } catch (error) {
      return proofErrPacket(error, 'PROOF_ARTIFACT_LIST_FAILED');
    }
  });

  app.get(`${PREFIX}/api/proof-artifacts/:artifactId`, async c => {
    const request = c.req.raw, signal = request.signal;
    const stamp = c.get('appRequestContext');
    const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'GET') return packet(unavailable, 405);
    const match = ARTIFACT_GET_PATH.exec(url.pathname);
    if (!match || !ARTIFACT_ID_RE.test(match[1]) || url.search || request.body !== null) return packet(unavailable, 400);
    if (typeof dashboard?.getProofArtifact !== 'function') return packet(unavailable, 503);
    try {
      const result = await dashboard.getProofArtifact(match[1], guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      if (result?.state === 'unavailable') return packet(unavailable, 409);
      return packet(result, 200);
    } catch (error) {
      return proofErrPacket(error, 'PROOF_ARTIFACT_GET_FAILED');
    }
  });

  app.get(`${PREFIX}/api/proof-artifacts/:artifactId/export`, async c => {
    const request = c.req.raw, signal = request.signal;
    const stamp = c.get('appRequestContext');
    const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'GET') return packet(unavailable, 405);
    const match = ARTIFACT_EXPORT_PATH.exec(url.pathname);
    if (!match || !ARTIFACT_ID_RE.test(match[1]) || url.search || request.body !== null) return packet(unavailable, 400);
    if (typeof dashboard?.getProofArtifact !== 'function') return packet(unavailable, 503);
    try {
      const result = await dashboard.getProofArtifact(match[1], guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      if (result?.state === 'unavailable' || !result?.artifact) return packet(unavailable, 409);
      const pkg = buildProofArtifactZip(result.artifact);
      return new Response(pkg.zipBytes, {
        status: 200,
        headers: {
          ...dashboardHeaders,
          'content-type': 'application/zip',
          'content-disposition': `attachment; filename="${pkg.filename}"`,
          'x-hana-math-artifact-hash': result.artifact.contentHash,
        },
      });
    } catch (error) {
      return proofErrPacket(error, 'PROOF_ARTIFACT_EXPORT_FAILED');
    }
  });

  if (typeof app.post === 'function') {
    app.post(`${PREFIX}/api/proof-artifacts/extract`, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'POST') return packet(unavailable, 405);
      if (url.pathname !== `${PREFIX}/api/proof-artifacts/extract` || url.search) return packet(unavailable, 400);
      let body;
      try { body = await request.json(); } catch { return packet(unavailable, 400); }
      if (!guard()) return packet(unavailable, 403);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return packet(unavailable, 400);
      const keys = Object.keys(body);
      if (keys.length === 0 || !keys.every(k => EXTRACT_ALLOWED_KEYS.has(k))) return packet(unavailable, 400);
      if (typeof dashboard?.extractProofArtifact !== 'function') return packet(unavailable, 503);
      try {
        const result = await dashboard.extractProofArtifact(body, guard, stamp.principal.credentialId);
        if (!guard()) return packet(unavailable, 403);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return packet(result, 200);
      } catch (error) {
        return proofErrPacket(error, 'PROOF_ARTIFACT_EXTRACT_FAILED');
      }
    });

    app.post(`${PREFIX}/api/proof-artifacts/:artifactId/restore`, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'POST') return packet(unavailable, 405);
      const match = ARTIFACT_RESTORE_PATH.exec(url.pathname);
      if (!match || !ARTIFACT_ID_RE.test(match[1]) || url.search) return packet(unavailable, 400);
      let body;
      try { body = await request.json(); } catch { return packet(unavailable, 400); }
      if (!guard()) return packet(unavailable, 403);
      const restoreKeys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
      const target = restoreKeys.includes('target') ? body.target : 'auto';
      if (!body || typeof body !== 'object' || Array.isArray(body) || body.confirm !== true
        || !restoreKeys.every(k => k === 'confirm' || k === 'target')
        || !['auto', 'canonical', 'family'].includes(target)) {
        return packet({ ok: false, error: { code: 'PROOF_RESTORE_CONFIRMATION_REQUIRED', message: 'Explicit user confirmation ({ confirm: true, target? }) is required.' } }, 400);
      }
      if (typeof dashboard?.restoreProofArtifact !== 'function') return packet(unavailable, 503);
      try {
        const result = await dashboard.restoreProofArtifact(match[1], guard, stamp.principal.credentialId, target);
        if (!guard()) return packet(unavailable, 403);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return packet(result, 200);
      } catch (error) {
        return proofErrPacket(error, 'PROOF_ARTIFACT_RESTORE_FAILED');
      }
    });
  }

  // --- Phase 3C: Proof Refinement Dashboard Routes (strictly local-host scopedUi gate) ---
  app.get(`${PREFIX}/api/proof-refinement`, async c => {
    const request = c.req.raw, signal = request.signal;
    const stamp = c.get('appRequestContext');
    const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'GET') return packet(unavailable, 405);
    if (url.pathname !== `${PREFIX}/api/proof-refinement` || url.search || request.body !== null) return packet(unavailable, 400);
    if (typeof dashboard?.getProofRefinementState !== 'function') return packet(unavailable, 503);
    try {
      const result = await dashboard.getProofRefinementState(guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      if (result?.state === 'unavailable') return packet(unavailable, 409);
      return packet(result, 200);
    } catch (error) {
      return proofErrPacket(error, 'REFINEMENT_STATE_FAILED');
    }
  });

  if (typeof app.post === 'function') {
    app.post(`${PREFIX}/api/proof-refinement/branches`, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'POST') return packet(unavailable, 405);
      if (url.pathname !== `${PREFIX}/api/proof-refinement/branches` || url.search) return packet(unavailable, 400);
      let body;
      try { body = await request.json(); } catch { return packet(unavailable, 400); }
      if (!guard()) return packet(unavailable, 403);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return packet(unavailable, 400);
      const keys = Object.keys(body);
      if (keys.length === 0 || !keys.every(k => REFINEMENT_BRANCH_KEYS.has(k))) return packet(unavailable, 400);
      if (typeof dashboard?.createRefinementBranch !== 'function') return packet(unavailable, 503);
      try {
        const result = await dashboard.createRefinementBranch(body, guard, stamp.principal.credentialId);
        if (!guard()) return packet(unavailable, 403);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return packet(result, 200);
      } catch (error) {
        return proofErrPacket(error, 'REFINEMENT_BRANCH_CREATE_FAILED');
      }
    });

    app.post(`${PREFIX}/api/proof-refinement/tasks`, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'POST') return packet(unavailable, 405);
      if (url.pathname !== `${PREFIX}/api/proof-refinement/tasks` || url.search) return packet(unavailable, 400);
      let body;
      try { body = await request.json(); } catch { return packet(unavailable, 400); }
      if (!guard()) return packet(unavailable, 403);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return packet(unavailable, 400);
      const keys = Object.keys(body);
      if (keys.length === 0 || !keys.every(k => REFINEMENT_TASK_KEYS.has(k))) return packet(unavailable, 400);
      if (typeof dashboard?.createRefinementTask !== 'function') return packet(unavailable, 503);
      try {
        const result = await dashboard.createRefinementTask(body, guard, stamp.principal.credentialId);
        if (!guard()) return packet(unavailable, 403);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return packet(result, 200);
      } catch (error) {
        return proofErrPacket(error, 'REFINEMENT_TASK_CREATE_FAILED');
      }
    });

    app.post(`${PREFIX}/api/proof-refinement/tasks/:taskId/decision`, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'POST') return packet(unavailable, 405);
      const match = REFINEMENT_DECISION_PATH.exec(url.pathname);
      if (!match || !TASK_ID_RE.test(match[1]) || url.search) return packet(unavailable, 400);
      let body;
      try { body = await request.json(); } catch { return packet(unavailable, 400); }
      if (!guard()) return packet(unavailable, 403);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return packet(unavailable, 400);
      const keys = Object.keys(body);
      if (keys.length === 0 || !keys.every(k => REFINEMENT_DECISION_KEYS.has(k))) return packet(unavailable, 400);
      if (typeof dashboard?.decideRefinementTask !== 'function') return packet(unavailable, 503);
      try {
        const result = await dashboard.decideRefinementTask(match[1], body, guard, stamp.principal.credentialId);
        if (!guard()) return packet(unavailable, 403);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return packet(result, 200);
      } catch (error) {
        return proofErrPacket(error, 'REFINEMENT_DECISION_FAILED');
      }
    });

    app.post(`${PREFIX}/api/proof-refinement/branches/:branchId/resolve-error`, async c => {
      const request = c.req.raw, signal = request.signal;
      const stamp = c.get('appRequestContext');
      const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
      if (!guard()) return packet(unavailable, 403);
      const url = new URL(request.url);
      if (request.method !== 'POST') return packet(unavailable, 405);
      const match = REFINEMENT_RESOLVE_ERROR_PATH.exec(url.pathname);
      if (!match || !BRANCH_ID_RE.test(match[1]) || url.search) return packet(unavailable, 400);
      let body;
      try { body = await request.json(); } catch { return packet(unavailable, 400); }
      if (!guard()) return packet(unavailable, 403);
      if (!body || typeof body !== 'object' || Array.isArray(body)) return packet(unavailable, 400);
      const keys = Object.keys(body);
      if (keys.length === 0 || !keys.every(k => REFINEMENT_RESOLVE_ERROR_KEYS.has(k))) return packet(unavailable, 400);
      if (typeof dashboard?.resolveRefinementError !== 'function') return packet(unavailable, 503);
      try {
        const result = await dashboard.resolveRefinementError(match[1], body, guard, stamp.principal.credentialId);
        if (!guard()) return packet(unavailable, 403);
        if (result?.state === 'unavailable') return packet(unavailable, 409);
        return packet(result, 200);
      } catch (error) {
        return proofErrPacket(error, 'REFINEMENT_ERROR_RESOLVE_FAILED');
      }
    });
  }

  // --- Phase 4B: Read-only Project Lineage, Historical Generations & Seed Review Alerts ---
  app.get(`${PREFIX}/api/project-lineage`, async c => {
    const request = c.req.raw, signal = request.signal;
    const stamp = c.get('appRequestContext');
    const guard = () => signal?.aborted === false && c.get('appRequestContext') === stamp && scopedUi(stamp);
    if (!guard()) return packet(unavailable, 403);
    const url = new URL(request.url);
    if (request.method !== 'GET') return packet(unavailable, 405);
    if (url.pathname !== `${PREFIX}/api/project-lineage` || url.search || request.body !== null) return packet(unavailable, 400);
    if (typeof dashboard?.getProjectLineage !== 'function') return packet(unavailable, 503);
    try {
      const result = await dashboard.getProjectLineage(guard, stamp.principal.credentialId);
      if (!guard()) return packet(unavailable, 403);
      if (result?.state === 'unavailable') return packet(unavailable, 409);
      return packet(result, 200);
    } catch (error) {
      return proofErrPacket(error, 'PROJECT_LINEAGE_READ_FAILED');
    }
  });
}
