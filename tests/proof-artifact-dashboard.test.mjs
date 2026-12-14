import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { registerWorkspaceDashboardRoutes } from '../packages/hana-math/workspace-dashboard-routes.mjs';
import { createProofArtifactService } from '../packages/hana-math/proof-artifact-service.mjs';
import { createProofArtifactsController, normalizeInlineLatex } from '../packages/hana-math/ui/dashboard/proof-artifacts-view.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ENGINE_SRC = path.join(REPO_ROOT, 'engine', 'src');
const PREFIX = '/workspace-monitor';

function requestStamp(principal = {}, context = {}) {
  return Object.freeze({
    appId: 'hana-math',
    agentId: null,
    document: null,
    ...context,
    principal: Object.freeze({
      appId: 'hana-math',
      kind: 'app',
      credentialKind: 'app_surface_session',
      connectionKind: 'local',
      credentialId: 'surface-session-1',
      ...principal,
    }),
  });
}

function runPythonCore(dataDir, request) {
  const script = `
import json, sys, uuid
from pathlib import Path
from hana_math_engine import research
req = json.loads(sys.stdin.read())
res = research.dispatch(Path(req['dataDir']), {
    'schemaVersion': 1,
    'requestId': str(uuid.uuid4()),
    'operation': req['operation'],
    'arguments': req.get('args', {}),
    'context': {
        'projectId': req['projectId'],
        'runId': 'control-dash01',
        'author': 'dashboard-test',
        'role': 'main',
    },
})
sys.stdout.write(json.dumps(res, ensure_ascii=False))
`;
  const stdout = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ dataDir, ...request }),
    encoding: 'utf8',
    maxBuffer: 8 * 1024 * 1024,
  });
  const parsed = JSON.parse(stdout);
  if (parsed.ok === false) {
    const err = new Error(parsed.error?.message || parsed.error?.code || 'core_error');
    err.coreError = parsed.error;
    err.code = parsed.error?.code;
    throw err;
  }
  return parsed.result;
}

function addFact(sharedRoot, projectId, statement, predecessors = []) {
  const script = `
import json, sys
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
req = json.loads(sys.stdin.read())
fg = FactGraph(Path(req['sharedRoot']))
fid = fg.add(
    problem_id=req['projectId'],
    author='worker-1',
    predecessors=req['predecessors'],
    glossary_introduces={},
    external_refs=[],
    statement=req['statement'],
    proof='Complete synthetic proof.',
)
sys.stdout.write(json.dumps({'factId': fid}))
`;
  const out = execFileSync('python3.12', ['-B', '-c', script], {
    env: { ...process.env, PYTHONPATH: ENGINE_SRC },
    input: JSON.stringify({ sharedRoot, projectId, statement, predecessors }),
    encoding: 'utf8',
  });
  return JSON.parse(out).factId;
}

function mountRoutes(dashboard) {
  const routes = [];
  const app = {
    get(pattern, handler) { routes.push({ method: 'GET', pattern, handler }); },
    post(pattern, handler) { routes.push({ method: 'POST', pattern, handler }); },
  };
  registerWorkspaceDashboardRoutes(app, dashboard);

  function matchRoute(method, pathname) {
    for (const r of routes) {
      if (r.method !== method) continue;
      const reStr = '^' + r.pattern.replace(/:[^/]+/g, '[^/]+') + '$';
      if (new RegExp(reStr).test(pathname)) return r.handler;
    }
    return null;
  }

  return async function send(urlPath, { method = 'GET', stamp = requestStamp(), body = null, headers = {} } = {}) {
    const raw = new Request(`http://fixture.invalid${urlPath}`, {
      method,
      headers: body !== null ? { 'content-type': 'application/json', ...headers } : headers,
      body: body !== null ? (typeof body === 'string' ? body : JSON.stringify(body)) : undefined,
    });
    const pathname = new URL(raw.url).pathname;
    const handler = matchRoute(method, pathname);
    if (!handler) return new Response(null, { status: 404 });
    return handler({
      req: { raw },
      get(key) {
        assert.equal(key, 'appRequestContext');
        return stamp;
      },
    });
  };
}

/** Minimal DOM stub to test createProofArtifactsController rendering & button states in Node. */
function installFakeDom() {
  class FakeEl {
    constructor(tag) {
      this.tagName = tag.toUpperCase();
      this.className = '';
      this.textContent = '';
      this.children = [];
      this.dataset = {};
      this.disabled = false;
      this.hidden = false;
      this.value = '';
      this.title = '';
      this.type = '';
    }
    appendChild(child) { this.children.push(child); return child; }
    append(...nodes) { this.children.push(...nodes); }
    replaceChildren(...nodes) { this.children = [...nodes]; }
    findAll(pred, out = []) {
      if (pred(this)) out.push(this);
      for (const c of this.children) if (c instanceof FakeEl) c.findAll(pred, out);
      return out;
    }
    allText() {
      const parts = [this.textContent || ''];
      for (const c of this.children) {
        if (c instanceof FakeEl) parts.push(c.allText());
        else if (typeof c === 'string') parts.push(c);
      }
      return parts.join(' ');
    }
  }
  const prevDoc = globalThis.document;
  globalThis.document = {
    createElement: (tag) => new FakeEl(tag),
    createTextNode: (t) => String(t),
  };
  return {
    root: new FakeEl('aside'),
    restore() { globalThis.document = prevDoc; },
  };
}

test('Phase 1D routes: scopedUi auth gate, unfinished independent_result extract/export, completed goal_proof + confirmed restore, and legacy 503 compatibility', async () => {
  const pid = 'project-dash-pa';
  const rawTmp = await fs.mkdtemp(path.join(os.tmpdir(), 'hana-pa-dash-'));
  const dataDir = await fs.realpath(rawTmp);
  const sharedRoot = path.join(dataDir, 'context', 'projects', pid, 'shared');
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', 'facts'), { recursive: true });
  await fs.mkdir(path.join(sharedRoot, 'fact_graph', '_revoked'), { recursive: true });
  await fs.writeFile(path.join(sharedRoot, 'PROBLEM.md'), '# Synthetic Dashboard Problem\n', 'utf8');

  try {
    const f1 = addFact(sharedRoot, pid, 'Base Lemma L1');
    const f2 = addFact(sharedRoot, pid, 'Theta Rigidity Theorem', [f1]);
    const f3 = addFact(sharedRoot, pid, 'Unrelated Sibling Lemma');

    let projectState = 'paused';
    const paSvc = createProofArtifactService({
      dataDir,
      callCore: async (p, op, args) => runPythonCore(dataDir, { projectId: p, operation: op, args }),
      resolveProjectState: async () => ({
        exists: true,
        state: projectState,
        goalId: 'goal-1',
        completionFactIds: projectState === 'completed' ? [f2] : [],
        completionAt: projectState === 'completed' ? 1797000000000 : null,
        title: 'Index-4 Dashboard Sample',
        problemText: '# Synthetic Dashboard Problem\n',
      }),
    });

    const dashboard = {
      current: () => ({ state: 'active', projectId: pid, generation: 'gen-1' }),
      read: () => ({ nodes: [], edges: [] }),
      listProofArtifacts: (guard) => (guard() ? paSvc.list({ projectId: pid }) : { state: 'unavailable' }),
      getProofArtifact: (id, guard) => (guard() ? paSvc.get({ projectId: pid, artifactId: id }) : { state: 'unavailable' }),
      extractProofArtifact: (input, guard) => (guard() ? paSvc.extract({ ...input, projectId: pid, createdBy: 'dashboard-user' }) : { state: 'unavailable' }),
      restoreProofArtifact: (id, guard, _surface, target) => (guard() ? paSvc.restore({ projectId: pid, artifactId: id, actor: 'dashboard-user', target }) : { state: 'unavailable' }),
    };
    const send = mountRoutes(dashboard);

    // 1) Auth gate: non-local or missing stamp MUST be rejected 403
    const badStamp = requestStamp({ connectionKind: 'remote' });
    assert.equal((await send(`${PREFIX}/api/proof-artifacts`, { stamp: badStamp })).status, 403);
    assert.equal((await send(`${PREFIX}/api/proof-artifacts/extract`, { method: 'POST', stamp: badStamp, body: { artifactKind: 'independent_result', rootFactIds: [f2], targetStatement: 'S' } })).status, 403);

    // 2) Paused project (v2.2): list returns empty artifacts, permits independent extraction, canonical promotion & isolated refinement (not goal_proof)
    const list0 = await send(`${PREFIX}/api/proof-artifacts`);
    assert.equal(list0.status, 200);
    const list0Json = await list0.json();
    assert.equal(list0Json.artifacts.length, 0);
    assert.equal(list0Json.canonicalArtifactId, null);
    assert.equal(list0Json.permissions.canExtractIndependent, true);
    assert.equal(list0Json.permissions.canExtractGoalProof, false);
    assert.equal(list0Json.permissions.canPromoteCanonical, true);
    assert.equal(list0Json.permissions.canRefine, true);

    // 3) Unfinished project: goal_proof extract rejected 403; spoofed extra field rejected 400
    const badGoal = await send(`${PREFIX}/api/proof-artifacts/extract`, {
      method: 'POST',
      body: { artifactKind: 'goal_proof', rootFactIds: [f2], targetStatement: 'Goal' },
    });
    assert.equal(badGoal.status, 403);
    const spoofed = await send(`${PREFIX}/api/proof-artifacts/extract`, {
      method: 'POST',
      body: { artifactKind: 'independent_result', rootFactIds: [f2], targetStatement: 'S', projectId: 'project-other' },
    });
    assert.equal(spoofed.status, 400, 'Browser-supplied projectId must be rejected');

    // 4) Unfinished project: independent_result extract succeeds & exports valid ZIP
    const extInd = await send(`${PREFIX}/api/proof-artifacts/extract`, {
      method: 'POST',
      body: { artifactKind: 'independent_result', rootFactIds: [f2], targetStatement: 'Theta Rigidity Theorem', title: 'Theta' },
    });
    assert.equal(extInd.status, 200);
    const indBody = await extInd.json();
    assert.equal(indBody.artifact.proofManifest.factCount, 2);
    assert.equal(indBody.artifact.proofManifest.closureFactIds.includes(f3), false);

    const expRes = await send(`${PREFIX}/api/proof-artifacts/${indBody.artifact.artifactId}/export`);
    assert.equal(expRes.status, 200);
    assert.equal(expRes.headers.get('content-type'), 'application/zip');
    assert.equal(expRes.headers.get('x-hana-math-artifact-hash'), indBody.artifact.contentHash);
    const zipBuf = Buffer.from(await expRes.arrayBuffer());
    assert.equal(zipBuf.readUInt32LE(0), 0x04034b50, 'Valid ZIP local file header signature');

    // 5) Completed project: extract goal_proof v1.0 & v1.1, require explicit { confirm: true } on restore
    projectState = 'completed';
    const g1 = await (await send(`${PREFIX}/api/proof-artifacts/extract`, {
      method: 'POST',
      body: { artifactKind: 'goal_proof', rootFactIds: [f2], targetStatement: 'Theta Rigidity Theorem', setCanonical: true },
    })).json();
    const g2 = await (await send(`${PREFIX}/api/proof-artifacts/extract`, {
      method: 'POST',
      body: { artifactKind: 'goal_proof', rootFactIds: [f2, f3], concludingFactId: f2, targetStatement: 'Theta Rigidity Theorem', setCanonical: true },
    })).json();
    assert.equal(g2.canonicalArtifactId, g2.artifact.artifactId);

    const noConfirm = await send(`${PREFIX}/api/proof-artifacts/${g1.artifact.artifactId}/restore`, {
      method: 'POST',
      body: {},
    });
    assert.equal(noConfirm.status, 400);

    const okRestore = await send(`${PREFIX}/api/proof-artifacts/${g1.artifact.artifactId}/restore`, {
      method: 'POST',
      body: { confirm: true },
    });
    assert.equal(okRestore.status, 200);
    const restJson = await okRestore.json();
    assert.equal(restJson.canonicalArtifactId, g1.artifact.artifactId);

    // 6) Legacy dashboard mock without Proof Artifact methods returns 503 cleanly
    const legacySend = mountRoutes({
      current: () => ({ state: 'active', projectId: pid, generation: 'gen-1' }),
      read: () => ({ nodes: [], edges: [] }),
    });
    assert.equal((await legacySend(`${PREFIX}/api/proof-artifacts`)).status, 503);

    await paSvc.dispose();
  } finally {
    await fs.rm(dataDir, { recursive: true, force: true });
  }
});

test('Phase 1D UI controller: strictly read-only observation (zero forms/POSTs), closure highlight/isolate, and ZIP export', async () => {
  const dom = installFakeDom();
  try {
    let emitted = null;
    let highlighted = null;
    const savedFiles = [];
    const postCalls = [];
    const controller = createProofArtifactsController({
      fetchApi: async (url, init) => {
        if (init?.method && init.method !== 'GET') postCalls.push({ url, method: init.method });
        if (url === `${PREFIX}/api/proof-artifacts` && (!init || init.method === 'GET')) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              projectId: 'project-unfinished',
              canonicalArtifactId: null,
              families: {},
              artifacts: [{
                artifactId: 'pa-abcdef012345',
                artifactFamilyId: 'fam-111111111111',
                projectId: 'project-unfinished',
                artifactKind: 'independent_result',
                displayVersion: 'v1.0',
                title: 'Theta',
                targetStatement: 'Theta theorem',
                rootFactIds: ['0000000000000002'],
                closureFactIds: ['0000000000000001', '0000000000000002'],
                factCount: 2,
                maxDepth: 1,
                externalRefCount: 0,
                contentHash: 'a'.repeat(64),
                validationSnapshot: { status: 'verified' },
                currentValidity: { status: 'valid' },
                isCanonical: false,
                isFamilyCurrent: true,
              }],
              permissions: {
                projectState: 'paused',
                isCompleted: false,
                isActiveGoal: false,
                canExtractIndependent: true,
                canExtractGoalProof: false,
                canPromoteCanonical: true,
                canRefine: true,
              },
            }),
          };
        }
        if (url === `${PREFIX}/api/proof-artifacts/pa-abcdef012345/export` && (!init || init.method === 'GET')) {
          return { ok: true, status: 200, arrayBuffer: async () => new Uint8Array([80, 75, 5, 6]).buffer };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
      saveFile: async (f) => { savedFiles.push(f); },
      onStateChange: (s) => { emitted = s; },
      onHighlightClosure: (hl) => { highlighted = hl; },
    });

    controller.mount(dom.root);
    await controller.refresh('project-unfinished');

    // Strictly read-only: ZERO verbose notice banner on active/paused projects, ZERO forms/inputs/textareas/selects and ZERO mutation buttons!
    assert.equal(dom.root.findAll((n) => n.className?.includes('pa-perm-banner')).length, 0);
    assert.equal(dom.root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)).length, 0);
    assert.equal(dom.root.findAll((n) => ['extract', 'promote-canonical', 'start-refinement', 'switch-version', 'switch-family-version'].includes(n.dataset?.action)).length, 0);

    // Exposes full copyable artifactId
    const idCode = dom.root.findAll((n) => n.tagName === 'CODE' && n.dataset?.artifactId === 'pa-abcdef012345')[0];
    assert.ok(idCode, 'Card must display full copyable artifactId');
    assert.equal(emitted?.artifacts?.length, 1);

    // Toggle "高亮闭包" -> "仅看闭包" -> "返回全图"
    const hlBtn = dom.root.findAll((n) => n.dataset?.action === 'highlight-closure')[0];
    assert.ok(hlBtn);
    hlBtn.onclick();
    assert.equal(highlighted?.artifactId, 'pa-abcdef012345');
    assert.equal(highlighted?.mode, 'highlight');

    const isoBtn = dom.root.findAll((n) => n.dataset?.action === 'isolate-closure')[0];
    assert.ok(isoBtn, 'Isolate closure button must be rendered on artifact cards');
    isoBtn.onclick();
    assert.equal(highlighted?.mode, 'isolate');
    assert.equal(highlighted?.artifactId, 'pa-abcdef012345');
    const backBtn = dom.root.findAll((n) => n.dataset?.action === 'isolate-closure')[0];
    assert.equal(backBtn.textContent, '返回全图');
    backBtn.onclick();
    assert.equal(highlighted, null, 'Clicking 返回全图 must clear isolated closure view');

    // Read-only ZIP export still works cleanly
    const expBtn = dom.root.findAll((n) => n.dataset?.action === 'export-zip')[0];
    assert.ok(expBtn);
    await expBtn.onclick();
    assert.equal(savedFiles.length, 1);
    assert.equal(postCalls.length, 0, 'Read-only panel must NEVER issue POST mutations');

    controller.dispose();
  } finally {
    dom.restore();
  }
});

test('Phase 1D UI math rendering: normalizeInlineLatex wraps bare commands while preserving explicit delimiters, and renderMath is invoked for artifact titles & statements', async () => {
  assert.equal(normalizeInlineLatex('\\theta 图刚性定理'), '$\\theta$ 图刚性定理');
  assert.equal(normalizeInlineLatex('设 \\Sigma \\to \\mathbb{B}^3 有边界 \\Gamma_1'), '设 $\\Sigma$ $\\to$ $\\mathbb{B}^3$ 有边界 $\\Gamma_1$');
  assert.equal(normalizeInlineLatex('Already wrapped $\\theta$-graph'), 'Already wrapped $\\theta$-graph');
  assert.equal(normalizeInlineLatex('Plain text without latex'), 'Plain text without latex');

  const dom = installFakeDom();
  try {
    const renderedCalls = [];
    const controller = createProofArtifactsController({
      fetchApi: async () => ({
        ok: true,
        status: 200,
        json: async () => ({
          projectId: 'project-math-render',
          canonicalArtifactId: null,
          families: {},
          artifacts: [{
            artifactId: 'pa-123456abcdef',
            artifactFamilyId: 'fam-123456abcdef',
            projectId: 'project-math-render',
            artifactKind: 'independent_result',
            displayVersion: 'v1.0',
            title: '\\theta 图刚性定理',
            targetStatement: '设 $X: \\Sigma \\to \\mathbb{B}^3$ 满足 $\\lambda_1 \\ge 1$',
            rootFactIds: ['0000000000000002'],
            closureFactIds: ['0000000000000001', '0000000000000002'],
            factCount: 2,
            maxDepth: 1,
            externalRefCount: 0,
            contentHash: 'b'.repeat(64),
            validationSnapshot: { status: 'verified' },
            currentValidity: { status: 'valid' },
            isCanonical: false,
            isFamilyCurrent: true,
          }],
          permissions: {
            projectState: 'paused',
            isCompleted: false,
            canExtractIndependent: true,
            canExtractGoalProof: false,
            canPromoteCanonical: false,
            canRefine: false,
          },
        }),
      }),
      renderMath: (node, text) => {
        renderedCalls.push({ cls: node.className, text });
        node.textContent = `[MATH:${text}]`;
      },
    });
    controller.mount(dom.root);
    await controller.refresh('project-math-render');
    assert.ok(renderedCalls.some((c) => c.cls === 'pa-card-title' && c.text === '$\\theta$ 图刚性定理'));
    assert.ok(renderedCalls.some((c) => c.cls === 'pa-card-stmt' && c.text.includes('$X: \\Sigma \\to \\mathbb{B}^3$')));
    controller.dispose();
  } finally {
    dom.restore();
  }
});

test('Phase 1D UI read-only multi-version view: renders Canonical/version badges & full IDs with ZERO write controls', async () => {
  const dom = installFakeDom();
  try {
    const controller = createProofArtifactsController({
      fetchApi: async (url, init) => {
        assert.equal(init?.method || 'GET', 'GET', 'Read-only panel must only issue GET requests');
        if (url === `${PREFIX}/api/proof-artifacts`) {
          return {
            ok: true,
            status: 200,
            json: async () => ({
              projectId: 'project-mayer',
              canonicalArtifactId: 'pa-aaaaaaaaaaaa',
              families: {},
              artifacts: [
                {
                  artifactId: 'pa-bbbbbbbbbbbb',
                  artifactFamilyId: 'goal-proof',
                  projectId: 'project-mayer',
                  artifactKind: 'goal_proof',
                  coversOriginalGoal: true,
                  displayVersion: 'v1.1',
                  title: 'Mayer v1.1',
                  targetStatement: 'Main Theorem 2',
                  rootFactIds: ['0000000000000002'],
                  closureFactIds: ['0000000000000001', '0000000000000002'],
                  factCount: 2,
                  maxDepth: 1,
                  externalRefCount: 0,
                  contentHash: 'c'.repeat(64),
                  validationSnapshot: { status: 'verified' },
                  currentValidity: { status: 'valid' },
                  isCanonical: false,
                  isFamilyCurrent: false,
                },
                {
                  artifactId: 'pa-aaaaaaaaaaaa',
                  artifactFamilyId: 'goal-proof',
                  projectId: 'project-mayer',
                  artifactKind: 'goal_proof',
                  coversOriginalGoal: true,
                  displayVersion: 'v1.0',
                  title: 'Mayer v1.0',
                  targetStatement: 'Main Theorem 1',
                  rootFactIds: ['0000000000000001'],
                  closureFactIds: ['0000000000000001'],
                  factCount: 1,
                  maxDepth: 0,
                  externalRefCount: 0,
                  contentHash: 'd'.repeat(64),
                  validationSnapshot: { status: 'verified' },
                  currentValidity: { status: 'valid' },
                  isCanonical: true,
                  isFamilyCurrent: true,
                },
              ],
              permissions: {
                projectState: 'completed',
                isCompleted: true,
                canExtractIndependent: true,
                canExtractGoalProof: true,
                canPromoteCanonical: true,
                canRefine: true,
                completionFactIds: ['0000000000000001', '0000000000000002'],
              },
            }),
          };
        }
        return { ok: false, status: 404, json: async () => ({}) };
      },
    });

    controller.mount(dom.root);
    await controller.refresh('project-mayer');

    // Renders both versions, Canonical badge, copyable IDs, and ZERO forms/mutation controls
    const fullText = dom.root.allText();
    assert.ok(fullText.includes('Mayer v1.1'));
    assert.ok(fullText.includes('Mayer v1.0'));
    assert.ok(fullText.includes('★ Canonical'));
    assert.equal(dom.root.findAll((n) => ['FORM', 'INPUT', 'TEXTAREA', 'SELECT'].includes(n.tagName)).length, 0);
    assert.equal(dom.root.findAll((n) => n.dataset?.action === 'switch-version').length, 0);
    assert.equal(dom.root.findAll((n) => n.tagName === 'CODE' && Boolean(n.dataset?.artifactId)).length, 2);

    controller.dispose();
  } finally {
    dom.restore();
  }
});
