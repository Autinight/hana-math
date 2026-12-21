import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { verificationPrompt } from '../packages/hana-math/verification-report.mjs';
import { createProfileService } from '../packages/hana-math/profile-service.mjs';
import { createProofRefinementService } from '../packages/hana-math/proof-refinement-service.mjs';
import { PROJECT_CORE_OPERATIONS } from '../packages/hana-math/runtime/research-runtime.mjs';

test('S1 #1: verificationPrompt generates V1 and V2 prompts with resolved reportTool without ReferenceError', () => {
  const v1 = verificationPrompt('V1', {
    statementBytes: 10, statement: 'Theorem 1.', proofBytes: 8, proof: 'Proof 1.',
    glossaryLocation: 'glossary.json', factIdAndLocationList: '[]',
  });
  assert.match(v1, /math_verification_report/);
  const v2 = verificationPrompt('V2', { factId: '0123456789abcdef' });
  assert.match(v2, /math_coverage_report/);
});

test('S1 #2: profile-service does not treat disabled math_proof_refinement as disabling math_team_refinement', async () => {
  const sdk = {
    dataDir: os.tmpdir(),
    storage: { global: { async get() { return { agentId: 'refiner-a1' }; } } },
    agents: {
      async list() {
        return {
          ok: true,
          agents: [{
            id: 'refiner-a1', state: 'active', deletedAt: null,
            ownerPluginId: 'hana-math', visibility: 'private',
            plugin: { ownerPluginId: 'hana-math', visibility: 'private', kind: 'role', roleId: 'refiner' },
          }],
        };
      },
      async config() {
        return {
          ok: true,
          config: {
            tool_call_mode: 'full',
            extensions: {
              app: {
                'hana-math': {
                  enabled: true,
                  tools: { math_proof_refinement: false },
                },
              },
            },
          },
        };
      },
    },
  };
  const profiles = createProfileService(sdk);
  const status = await profiles.getRoleToolStatus('refiner', { additionalAppTools: ['math_team_refinement'] });
  assert.equal(status.disabledTools.includes('math_team_refinement'), false);
});

test('S1 #3: refinement confirmed_error calls objective_fact_revoke (in PROJECT_CORE_OPERATIONS) and handles revokedFactIds', async (t) => {
  assert.ok(PROJECT_CORE_OPERATIONS.includes('objective_fact_revoke'));
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s1-rev-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const coreCalls = [];
  const fid = '0123456789abcdef';
  const aid = 'pa-0123456789ab';
  const svc = createProofRefinementService({
    dataDir,
    proofArtifacts: {
      async get() {
        return {
          artifact: {
            artifactId: aid, artifactFamilyId: 'paf-1', artifactKind: 'goal_proof', version: 1, projectId: 'p1',
            rootFactIds: [fid],
            proofManifest: { closureFactIds: [fid] },
            contentHash: 'a'.repeat(64),
            currentValidity: { status: 'valid' },
          },
          permissions: { projectState: 'paused' },
        };
      },
      async list() { return { artifacts: [] }; },
      async refreshAllValidity() { return { refreshed: 0 }; },
    },
    resolveProjectState: async () => ({ exists: true, state: 'paused', isSuperseded: false }),
    callCore: async (projectId, operation, args) => {
      coreCalls.push({ projectId, operation, args });
      if (operation === 'objective_fact_revoke') return { revokedFactIds: [args.factId], unprovedFactIds: [] };
      throw new Error(`Unexpected Core op: ${operation}`);
    },
  });
  const { branch } = await svc.createBranch({
    projectId: 'p1', baseArtifactId: aid, name: 'Refine', objective: 'Clean up', idempotencyKey: 'k-br-1',
  });
  await svc.reportOriginalProofError({
    projectId: 'p1', branchId: branch.branchId, factIds: [fid],
    reason: 'Counterexample found', evidence: 'x = 0 fails',
  });
  const decided = await svc.resolveOriginalProofError({
    projectId: 'p1', branchId: branch.branchId, outcome: 'confirmed_error',
    confirmRevoke: true, reason: 'Confirmed gap',
  });
  assert.deepEqual(decided.revokedFactIds, [fid]);
  assert.equal(coreCalls.length, 1);
  assert.equal(coreCalls[0].operation, 'objective_fact_revoke');
  assert.deepEqual(coreCalls[0].args, { action: 'revoke_fact', factId: fid, reason: 'Confirmed gap' });
  await svc.dispose();
});

import { existsSync } from 'node:fs';
import { createManagedReadOwner, managedDashboardReadOwnerFor, managedReadOwnerFor } from '../packages/hana-math/runtime/managed-read-owner.mjs';
import { createDashboardView } from '../packages/hana-math/dashboard-view.mjs';
import { createProjectRoster, restoredContext } from '../packages/hana-math/project/roster.mjs';
import { createMainDelivery } from '../packages/hana-math/main-delivery.mjs';
import { LIVE_APP, LIVE_PROVIDER, LIVE_ROUTE, LIVE_ACTIVATE, EPOCH_HEADER, SEQUENCE_HEADER } from '../packages/hana-math/ui/dashboard/live-protocol.mjs';
import { createPaperStore } from '../packages/hana-math/paper-studio/paper-store.mjs';
import { openRevision } from '../packages/hana-math/paper-studio/paper-dispatch.mjs';
import { createHorizonDialogue } from '../packages/hana-math/horizons/dialogue.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const PYTHON = process.env.PYTHON || (existsSync(path.join(os.homedir(), '.local/bin/python3.12')) ? path.join(os.homedir(), '.local/bin/python3.12') : 'python3.12');

test('S2 A2: managed-read-owner retires clean factSlots, preserves ioError cause, and keeps fenced/tampered slots fenced', async (t) => {
  if (process.platform !== 'darwin' || process.arch !== 'arm64') return;
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s2-mro-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const sdk = { dataDir };
  const owner = createManagedReadOwner(sdk);
  const prepareFact = managedReadOwnerFor(owner, sdk);
  const req = JSON.stringify({ schemaVersion: 1, requestId: '11111111-1111-4111-8111-111111111111', operation: 'fact_get', context: { projectId: 'p1', role: 'main' }, arguments: { fact_id: '0123456789abcdef' } });
  const root = path.join(dataDir, 'research', 'core-calls');
  await fs.mkdir(root, { recursive: true, mode: 0o700 });
  const reserve = async (_fresh, fn) => fn(root);
  const frame1 = await prepareFact({
    data: dataDir, projectId: 'p1', requestId: '11111111-1111-4111-8111-111111111111', request: req,
    reserve, guard: () => true, beforeStart: () => {},
  });
  assert.equal(frame1.retire(), true, 'non-tampered factSlot must support clean retire()');
  // Next prepare allocates a fresh O_EXCL slot instead of permanently fencing.
  const frame2 = await prepareFact({
    data: dataDir, projectId: 'p1', requestId: '22222222-2222-4222-8222-222222222222', request: req.replace('11111111-1111-4111-8111-111111111111', '22222222-2222-4222-8222-222222222222'),
    reserve, guard: () => true, beforeStart: () => {},
  });
  assert.ok(frame2.args.length > 0);
  await frame2.abandonBeforeStart();

  // Mid-prepare caller cancellation wraps as READ_SLOT_FENCED with original cause and still releases the slot cleanly.
  await assert.rejects(prepareFact({
    data: dataDir, projectId: 'p1', requestId: '33333333-3333-4333-8333-333333333333', request: req.replace('11111111-1111-4111-8111-111111111111', '33333333-3333-4333-8333-333333333333'),
    reserve,
    guard: () => { throw Object.assign(new Error('view denied'), { code: 'PROJECT_DASHBOARD_VIEW_DENIED' }); },
    beforeStart: () => {},
  }), (err) => err?.code === 'RESEARCH_RUNTIME_READ_SLOT_FENCED' && err?.cause?.code === 'PROJECT_DASHBOARD_VIEW_DENIED');

  // After clean caller cancellation, a subsequent prepare succeeds with a fresh slot.
  const frame3 = await prepareFact({
    data: dataDir, projectId: 'p1', requestId: '44444444-4444-4444-8444-444444444444', request: req.replace('11111111-1111-4111-8111-111111111111', '44444444-4444-4444-8444-444444444444'),
    reserve, guard: () => true, beforeStart: () => {},
  });
  // Explicit fence() MUST stay permanently fenced (never auto-unfenced on next prepare).
  frame3.fence();
  assert.equal(frame3.retire(), false);
  await assert.rejects(prepareFact({
    data: dataDir, projectId: 'p1', requestId: '55555555-5555-4555-8555-555555555555', request: req.replace('11111111-1111-4111-8111-111111111111', '55555555-5555-4555-8555-555555555555'),
    reserve, guard: () => true, beforeStart: () => {},
  }), { code: 'RESEARCH_RUNTIME_READ_SLOT_FENCED' });

  // Non-cancelled mid-prepare IO/tamper error on another project MUST also stay permanently fenced.
  let ioCalls = 0;
  await assert.rejects(prepareFact({
    data: dataDir, projectId: 'p2', requestId: '66666666-6666-4666-8666-666666666666', request: req.replace('11111111-1111-4111-8111-111111111111', '66666666-6666-4666-8666-666666666666'),
    reserve,
    guard: () => { if (++ioCalls === 3) throw Object.assign(new Error('disk error'), { code: 'EIO' }); },
    beforeStart: () => {},
  }), (err) => err?.code === 'RESEARCH_RUNTIME_READ_SLOT_FENCED' && err?.cause?.code === 'EIO');
  await assert.rejects(prepareFact({
    data: dataDir, projectId: 'p2', requestId: '77777777-7777-4777-8777-777777777777', request: req.replace('11111111-1111-4111-8111-111111111111', '77777777-7777-4777-8777-777777777777'),
    reserve, guard: () => true, beforeStart: () => {},
  }), { code: 'RESEARCH_RUNTIME_READ_SLOT_FENCED' });
  // Timeout and dashboard lease lifecycle errors during prepare() or takePublished() must NOT permanently fence slots.
  const prepareDash = managedDashboardReadOwnerFor(owner, sdk);
  for (const [idx, code] of ['RESEARCH_RUNTIME_TIMEOUT', 'PROJECT_DASHBOARD_SNAPSHOT_CHANGED', 'DASHBOARD_VIEW_EXPIRED', 'DASHBOARD_VIEW_REPLACED', 'DASHBOARD_VIEW_HOST_DENIED'].entries()) {
    const pid = `p-life-${idx}`;
    const mkReq = (rid) => JSON.stringify({ schemaVersion: 1, requestId: rid, operation: 'dashboard_memory', context: { projectId: pid, role: 'main' }, arguments: { view: 'overview' } });
    const rid1 = `8888888${idx}-8888-4888-8888-888888888888`;
    const rid2 = `9999999${idx}-9999-4999-8999-999999999999`;
    let guardCount = 0;
    await assert.rejects(prepareDash({
      data: dataDir, projectId: pid, requestId: rid1, request: mkReq(rid1),
      reserve,
      guard: () => { if (++guardCount === 3) throw Object.assign(new Error(code), { code }); },
      beforeStart: () => {},
    }), (err) => err?.code === code || err?.cause?.code === code);
    const recovered = await prepareDash({
      data: dataDir, projectId: pid, requestId: rid2, request: mkReq(rid2),
      reserve, guard: () => true, beforeStart: () => {},
    });
    assert.equal(recovered.retire(), true, `slot must recover after ${code}`);
  }
  // RESEARCH_RUNTIME_TIMEOUT during takePublished() must rethrow intact without marking tampered.
  let tpFail = false;
  const tpReq = JSON.stringify({ schemaVersion: 1, requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', operation: 'fact_get', context: { projectId: 'p-tp', role: 'main' }, arguments: { fact_id: '0123456789abcdef' } });
  const tpFrame = await prepareFact({
    data: dataDir, projectId: 'p-tp', requestId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', request: tpReq,
    reserve,
    guard: () => { if (tpFail) throw Object.assign(new Error('deadline'), { code: 'RESEARCH_RUNTIME_TIMEOUT' }); },
    beforeStart: () => {},
  });
  tpFail = true;
  await assert.rejects(tpFrame.takePublished(), { code: 'RESEARCH_RUNTIME_TIMEOUT' });
  assert.equal(tpFrame.retire(), true, 'takePublished timeout must allow clean retire()');
  tpFail = false;
  const tpRecovered = await prepareFact({
    data: dataDir, projectId: 'p-tp', requestId: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', request: tpReq.replace('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'),
    reserve, guard: () => true, beforeStart: () => {},
  });
  assert.equal(tpRecovered.retire(), true);

  await owner.dispose();
});

test('S2 A2b: dashboard-view keeps live lease bound on Core lock busy (RESEARCH_RUNTIME_REJECTED) and PROJECT_CORE_QUEUE_TIMEOUT', async () => {
  const routes = new Map();
  let registeredTool = null;
  const epoch = 'a'.repeat(32);
  const stampCtx = { documentId: 'doc-1', clientId: 'cli-1', viewId: 'view-1', providerId: LIVE_PROVIDER, appId: LIVE_APP, generation: 1, capabilities: ['read'] };
  const docObj = { access: 'acc-1', context: stampCtx };
  const sdk = {
    documents: {
      async requestView() { return { revision: 0, data: { epoch } }; },
      async read() { return { ok: true, content: '{}' }; },
    },
    tools: {
      async register(tool) { registeredTool = tool; },
    },
  };
  let nextErr = null;
  const view = createDashboardView(sdk, {
    authorizeDashboardView: async () => async () => {
      if (nextErr) { const e = nextErr; nextErr = null; throw e; }
      return { ok: true };
    },
  });
  view.registerRoutes({ get(routePath, handler) { routes.set(routePath, handler); } });
  await view.registerTool();
  const bindRes = await registeredTool.execute({
    action: 'bind', projectId: 'project-busy-test', documentId: 'doc-1', clientId: 'cli-1', viewId: 'view-1', expectedRevision: 0,
    context: { document: docObj },
  });
  assert.equal(bindRes.isError, false);
  const makeCtx = (p) => {
    const req = new Request(`http://localhost${p}`, { headers: { [EPOCH_HEADER]: epoch, [SEQUENCE_HEADER]: '1' } });
    const appRequestContext = { appId: LIVE_APP, agentId: null, document: docObj };
    return { req: { raw: req }, get(key) { return key === 'appRequestContext' ? appRequestContext : undefined; } };
  };
  const act = await routes.get(LIVE_ACTIVATE)(makeCtx(LIVE_ACTIVATE));
  assert.equal(act.status, 204);

  const overviewRoute = routes.get(`${LIVE_ROUTE}/api/overview`);
  // Mirror real createProjectCoreAccess.reported() wrapping: outer RESEARCH_RUNTIME_REJECTED has no top-level coreError;
  // the inner research-runtime cause carries coreError: { code: 'busy', message: 'project is busy' }.
  const runtimeBusyCause = Object.assign(new Error('project is busy'), {
    code: 'RESEARCH_RUNTIME_REJECTED', coreError: { code: 'busy', message: 'project is busy' },
  });
  nextErr = Object.assign(new Error('RESEARCH_RUNTIME_REJECTED', { cause: runtimeBusyCause }), {
    code: 'RESEARCH_RUNTIME_REJECTED',
  });
  const rBusy = await overviewRoute(makeCtx(`${LIVE_ROUTE}/api/overview`));
  assert.equal(rBusy.status, 503);
  assert.equal((await rBusy.json()).error.code, 'PROJECT_CORE_BUSY');

  // Direct unwrapped busy error shape also stays 503 without invalidating lease.
  nextErr = runtimeBusyCause;
  const rBusyDirect = await overviewRoute(makeCtx(`${LIVE_ROUTE}/api/overview`));
  assert.equal(rBusyDirect.status, 503);
  assert.equal((await rBusyDirect.json()).error.code, 'PROJECT_CORE_BUSY');

  nextErr = Object.assign(new Error('queue timeout'), { code: 'PROJECT_CORE_QUEUE_TIMEOUT' });
  const rTimeout = await overviewRoute(makeCtx(`${LIVE_ROUTE}/api/overview`));
  assert.equal(rTimeout.status, 503);
  assert.equal((await rTimeout.json()).error.code, 'PROJECT_CORE_QUEUE_TIMEOUT');

  const rOk = await overviewRoute(makeCtx(`${LIVE_ROUTE}/api/overview`));
  assert.equal(rOk.status, 200);
  assert.deepEqual(await rOk.json(), { ok: true });
  view.dispose();
});

test('Main handoff and resumeText send concise tool-only recovery guidance without full-text injection', async () => {
  const project = {
    meta: {
      projectId: 'project-handoff-slim',
      title: 'Bounded Title',
      researchMode: 'focused',
      startup: { state: 'accepted' },
    },
  };
  const roster = createProjectRoster({
    pool: {
      async roster(pid) {
        assert.equal(pid, 'project-handoff-slim');
        return { revision: 1, capacity: 4, remaining: 2, researchers: [{ romanName: 'Iris', description: 'D'.repeat(2000), cost: 2, status: 'busy' }] };
      },
    },
    store: {
      async readJson() { throw new Error('handoff must NOT read input.json to inline problem/operatorProfile'); },
    },
    objectiveContext: async () => { throw new Error('handoff must NOT call objectiveContext to inline notes/objectives'); },
    referenceReader: {
      async getObjectiveMounted() { return [{ projectId: 'project-ref-1', label: 'Ref', note: 'Short ref note' }]; },
    },
    location: (_, name) => name,
  });
  const handoffText = await roster.handoff(project);
  assert.ok(Buffer.byteLength(handoffText) < 2500, `handoff prompt too large: ${Buffer.byteLength(handoffText)} bytes`);
  assert.ok(handoffText.includes('Project project-handoff-slim · Bounded Title'));
  assert.ok(handoffText.includes('Read-only reference project-ref-1 · Ref · Short ref note'));
  assert.ok(handoffText.includes(restoredContext()));
  assert.match(handoffText, /math_material_read/);
  assert.match(handoffText, /project_notes/);
  assert.match(handoffText, /objective_notes/);
  assert.match(handoffText, /objective_memory/);
  assert.match(handoffText, /fact_graph/);
  assert.equal(handoffText.includes('D'.repeat(100)), false, 'must not inline researcher bios');
  assert.equal(await roster.kickoff(project, null), handoffText, 'non-initial kickoff(p, null) delegates to handoff(p)');

  // Astral math Unicode characters near the 128-code-point title cap must never split UTF-16 surrogate pairs.
  const astral = await roster.handoff({ meta: { ...project.meta, title: 'A'.repeat(127) + '𝕏' + 'tail' } });
  assert.equal(astral.isWellFormed(), true);
  assert.ok(astral.includes('A'.repeat(127) + '𝕏'));

  // Delivery resumeText() also never calls objectiveContext or duplicates restoredContext on handoff/resume.
  const delivery = createMainDelivery({
    sdk: {}, store: {}, now: () => 1000, active: () => true, save: async () => {}, bounded: p => p,
    track: (_, p) => p, block: async () => {}, check: () => {},
    checkBinding: async () => {}, collectDue: () => false, arm: async () => {},
    currentMode: () => 'default',
    objectiveContext: async () => { throw new Error('resumeText must NOT call objectiveContext'); },
  });
  const handoffResume = await delivery.resumeText({ meta: { projectId: 'project-handoff-slim' }, startupPrefix: handoffText });
  assert.equal(handoffResume, handoffText);
  const plainResume = await delivery.resumeText({ meta: { projectId: 'project-handoff-slim' }, startupPrefix: null });
  assert.ok(Buffer.byteLength(plainResume) < 1200, `plain resume too large: ${Buffer.byteLength(plainResume)} bytes`);
  assert.ok(plainResume.includes(restoredContext()));
});

test('S2 A5: horizons/dialogue retires dangling task when project disappears before horizonProject check', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s2-hz-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const projId = 'project-gone';
  const projPath = path.join(dataDir, 'research', 'projects', projId, 'project.json');
  await fs.mkdir(path.dirname(projPath), { recursive: true });
  await fs.writeFile(projPath, JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId: projId, state: 'ready',
    main: { privatePool: true, state: 'ready', sessionId: 'main-s1', agentId: 'a-main' },
  }));
  const tasks = new Map();
  const canceled = [];
  const sdk = {
    dataDir,
    sessions: {
      async get() { return { ok: true, session: { sessionId: 'caller-s1', path: '/caller.jsonl', ownerPluginId: null, lifecycle: 'active' } }; },
      async send() { return { accepted: true, ok: true, sessionId: 'main-s1' }; },
    },
    tasks: {
      async create(input) {
        const row = {
          taskId: 't-hz-1', scope: 'session', delivery: 'next-step', pluginId: 'hana-math',
          metadata: input.metadata, parentSessionId: 'caller-s1', parentSessionPath: '/caller.jsonl', status: 'running',
        };
        tasks.set(row.taskId, row);
        return row;
      },
      async get(id) { return tasks.get(id); },
      async cancel(id) { canceled.push(id); const row = { ...tasks.get(id), status: 'canceled' }; tasks.set(id, row); return row; },
      async complete() {},
      async fail() {},
    },
  };
  const dialogue = createHorizonDialogue({
    sdk,
    projects: {
      async horizonTarget(projectId) { return { projectId, sessionId: 'main-s1', agentId: 'a-main', assertCurrent() {} }; },
      async prepareHorizonReply() { return true; },
    },
  });
  const actor = { role: 'operator', agentId: 'session-' + 'b'.repeat(24) };
  const ctx = { callToken: 'tok', sessionPath: '/caller.jsonl', sessionId: 'caller-s1' };
  const asked = await dialogue.ask(actor, { projectId: projId, mode: 'discussion', body: 'Hi', idempotencyKey: 'k-gone' }, ctx, () => true);
  assert.equal(asked.status, 'accepted');
  // Check while project is still live on disk: remains accepted (proving live -> deleted transition).
  const whileLive = await dialogue.check(actor, { requestId: asked.requestId }, ctx, () => true);
  assert.equal(whileLive.status, 'accepted');
  // Delete project on disk: check() must retire and cancel task cleanly instead of throwing HORIZONS_DIALOGUE_DENIED!
  await fs.rm(projPath);
  const checked = await dialogue.check(actor, { requestId: asked.requestId }, ctx, () => true);
  assert.equal(checked.status, 'retired');
  assert.equal(checked.settlement, 'canceled');
  assert.deepEqual(canceled, ['t-hz-1']);
  // Repeated check() on the already-retired dialogue returns the retired view instead of throwing.
  const checkedAgain = await dialogue.check(actor, { requestId: asked.requestId }, ctx, () => true);
  assert.equal(checkedAgain.status, 'retired');
  assert.equal(checkedAgain.settlement, 'canceled');
});

test('S2 A6: paper-studio openRevision unblocks failing exhausted IN_PROGRESS version while rejecting passing IN_PROGRESS version', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s2-paper-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const paperStore = createPaperStore({ dataDir });
  // Case A: passing IN_PROGRESS v1 (verdict: 'accept', issues: []) must STILL require READY before opening v2!
  const passMeta = await paperStore.createPaper({ paperId: 'paper-s2-inprog-pass', title: 'Passing InProgress', sources: [{ projectId: 'p1' }] });
  await paperStore.writeJson(passMeta.paperId, 'versions/v1/reviews/referee-round-1.json', { role: 'paper-referee', round: 1, verdict: 'minor-revision', summary: 'r1', issues: [], resolutions: [] });
  await paperStore.writeJson(passMeta.paperId, 'versions/v1/reviews/referee-round-2.json', { role: 'paper-referee', round: 2, verdict: 'accept', summary: 'r2', issues: [], resolutions: [] });
  await assert.rejects(openRevision(paperStore, { paperId: passMeta.paperId }, { theme: 'structure' }), { code: 'PAPER_POLISH_REQUIRES_READY' });

  // Case B: failing IN_PROGRESS v1 (verdict: 'major-revision' at round 2) unblocks cleanly into v2!
  const meta = await paperStore.createPaper({ paperId: 'paper-s2-inprog', title: 'InProgress Test', sources: [{ projectId: 'p1' }] });
  await paperStore.writeJson(meta.paperId, 'versions/v1/reviews/referee-round-1.json', { role: 'paper-referee', round: 1, verdict: 'major-revision', summary: 'r1', issues: [], resolutions: [] });
  await paperStore.writeJson(meta.paperId, 'versions/v1/reviews/referee-round-2.json', { role: 'paper-referee', round: 2, verdict: 'major-revision', summary: 'r2', issues: [], resolutions: [] });
  const rev = await openRevision(paperStore, { paperId: meta.paperId }, { theme: 'structure' });
  assert.equal(rev.version, 'v2');
  assert.equal(rev.alreadyOpen, false);
});

test('S2 A8: Python Core read-only fact_list skips check_control_capacity even when control dir exceeds capacity', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s2-pycap-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const pyScript = `
import sys, uuid
from unittest.mock import patch
from hana_math_engine import research as r

data = sys.argv[1]
with patch.object(r, 'check_control_capacity', side_effect=AssertionError('read-only op must not call check_control_capacity')):
    res = r.dispatch(data, {
        'schemaVersion': 1,
        'requestId': str(uuid.uuid4()),
        'operation': 'fact_list',
        'context': {'projectId': 'p-ro', 'runId': 'run-1', 'role': 'main', 'author': 'main'},
        'arguments': {},
    })
assert res['ok'] is True, res
print('PY_RO_OK')
`;
  const { stdout } = await execFileAsync(PYTHON, ['-B', '-c', pyScript, dataDir], {
    env: { ...process.env, PYTHONPATH: path.resolve('engine/src') },
  });
  assert.match(stdout, /PY_RO_OK/);
});

import { createProjectStore } from '../packages/hana-math/project/store.mjs';
import { createContextStore } from '../packages/hana-math/context-service.mjs';
import { createIdempotencyStore } from '../packages/hana-math/idempotency-store.mjs';

test('S3 B11: resolveProofProjectState propagates corrupt main-controls JSON instead of degrading to unmanaged or goal.json', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s3-store-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const store = createContextStore(dataDir);
  const pid = 'project-s3-corrupt';
  await store.write(`research/projects/${pid}/project.json`, JSON.stringify({
    schemaVersion: 2, collaboration: 'objective', projectId: pid, state: 'ready',
    main: { privatePool: true, state: 'ready', sessionId: 's1', agentId: 'a1' },
  }), true);
  // Corrupt main-controls JSON + legacy goal.json present: must THROW, never fall back to goal.json or 'unmanaged'!
  await store.write(`research/main-controls/${pid}.json`, '{corrupt json', true);
  await store.write(`research/projects/${pid}/goal.json`, JSON.stringify({ state: 'paused' }), true);
  const ps = createProjectStore({ store, dataDir, deferHistoricalWork: true, lineages: { async reconcile() {} } });
  await assert.rejects(ps.resolveProofProjectState(pid));
});

test('S3 B13: Python Core maps corrupt glossary.json and seeds.json to io_error (not invalid_request) and never wipes glossary', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s3-py-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const pyScript = `
import json, sys, uuid
from pathlib import Path
from hana_math_engine.core.factgraph import FactGraph
from hana_math_engine import proof_artifact as pa, research as r

data = Path(sys.argv[1])
shared = data / 'context' / 'projects' / 'p-corrupt' / 'shared'
fg = FactGraph(shared)
fg.glossary_path.parent.mkdir(parents=True, exist_ok=True)
fg.glossary_path.write_text('{corrupt glossary', encoding='utf-8')
try:
    fg.glossary()
    raise AssertionError('corrupt glossary.json must raise')
except (json.JSONDecodeError, OSError, ValueError):
    pass
assert fg.glossary_path.read_text(encoding='utf-8') == '{corrupt glossary'

seeds = shared / 'fact_graph' / 'seeds.json'
seeds.write_text('{corrupt seeds', encoding='utf-8')
res = r.dispatch(str(data), {
    'schemaVersion': 1,
    'requestId': str(uuid.uuid4()),
    'operation': 'proof_artifact_check_validity',
    'context': {'projectId': 'p-corrupt', 'runId': 'run-1', 'role': 'main', 'author': 'main'},
    'arguments': {'closureFactIds': ['0123456789abcdef']},
})
assert res['ok'] is False and res['error']['code'] == 'io_error', f'expected io_error, got {res}'
print('PY_S3_OK')
`;
  const { stdout } = await execFileAsync(PYTHON, ['-B', '-c', pyScript, dataDir], {
    env: { ...process.env, PYTHONPATH: path.resolve('engine/src') },
  });
  assert.match(stdout, /PY_S3_OK/);
});

test('S3 P1: idempotency-store persists adopted reconcile result and rethrows original error cleanly', async (t) => {
  const dataDir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'hana-s3-idem-')));
  t.after(() => fs.rm(dataDir, { recursive: true, force: true }));
  const idem = createIdempotencyStore({ dataDir });
  await assert.rejects(idem.execute({
    scope: 'test:s3',
    key: 'k1',
    payload: { x: 1 },
    run: async () => { throw Object.assign(new Error('late network drop'), { code: 'NET_DROP' }); },
    reconcile: async () => ({ adopted: true, id: 'res-1' }),
  }), { code: 'NET_DROP' });
  const saved = await idem.readIntent('test:s3', 'k1');
  assert.equal(saved.status, 'completed');
  assert.deepEqual(saved.result, { adopted: true, id: 'res-1' });
});
