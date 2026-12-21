import { createPrivatePool } from './private-pool.mjs';
import { defineApp } from './sdk/app-contract/server-client.js';
import { registerPanel } from './panel-service.mjs';
import { createDashboardView } from './dashboard-view.mjs';
import { assertCoreCheck, registerMathContext } from './math-context-tool.mjs';
import { createAppResearchCore } from './runtime/research-runtime.mjs';
import { createResearchSessions } from './research-sessions.mjs';
import { createLiteratureService } from './literature-service.mjs';
import { createResearchService } from './research-service.mjs';
import { registerMathResearch } from './research-tools.mjs';
import { createProjectService } from './project-service.mjs';
import { createProjectMainSession } from './project-main-session.mjs';
import { createSummaryWriter } from './report-writer.mjs';
import { createContextProbe } from './context-probe.mjs';
import { createMathBootstrap } from './bootstrap.mjs';
import { createPaperCompileService } from './paper-compile-service.mjs';
import { createPaperService } from './paper-studio/paper-service.mjs';
import { registerPaperStudioTools } from './paper-studio/paper-tools.mjs';
import { registerWorkflowTools } from './workflow-tools.mjs';
import { createToolMetrics } from './tool-metrics.mjs';
import { createHorizonArchive } from './horizons/archive.mjs';
import { createHorizonAccess } from './horizons/access.mjs';
import { createHorizonDialogue } from './horizons/dialogue.mjs';
import { checkedSources, registerHorizonTools } from './horizons/tools.mjs';
import { registerSettingsTool } from './settings-tools.mjs';
import { createHorizonAlerts } from './horizons/alerts.mjs';
import { createHorizonReviews } from './horizons/reviews.mjs';
import { createHorizonSources } from './horizons/sources.mjs';
import { createHorizonHandoffs } from './horizons/handoffs.mjs';

export const name = 'hana-math';
const startedRoots = new Set();
export default defineApp(async sdk => {
  // One dedicated App child per load. Do not replace an owner in-place for
  // the same trusted dataDir, even after partial setup. No filesystem IO here.
  const root = sdk.dataDir;
  if (startedRoots.has(root)) throw Object.assign(new Error('HANA_MATH_DUPLICATE_SETUP'), { code: 'HANA_MATH_DUPLICATE_SETUP' });
  startedRoots.add(root);
  const boot = createMathBootstrap(sdk);
  const instance = createAppResearchCore(sdk);
  const toolMetrics = createToolMetrics({ dataDir: sdk.dataDir });
  const instrumentedSdk = toolMetrics.wrapSdk(boot.guardedSdk);
  let research, projects, probes, papers;
  // These are local implementation bindings; callers never supply service names.
  const delegate = target => new Proxy(Object.create(null), { get: (_object, method) => (...args) => {
    boot.assertReady(); return target()[method](...args);
  } });
  const pool = createPrivatePool(boot.guardedSdk);
  const archive = createHorizonArchive({ dataDir: root });
  const access = createHorizonAccess(boot.guardedSdk);
  const sources = createHorizonSources({ dataDir: root });
  const alerts = createHorizonAlerts({ dataDir: root, archive });
  const reviews = createHorizonReviews({ dataDir: root, proofRefinement: delegate(() => projects.proofRefinement) });
  const bridge = { projects: delegate(() => projects), archive, access, reviews, proofArtifacts: delegate(() => projects.proofArtifacts) };
  const dialogue = createHorizonDialogue({ sdk: boot.guardedSdk, ...bridge });
  const handoffs = createHorizonHandoffs({ dataDir: root, ...bridge, checkSources: (...args) => checkedSources(bridge, ...args) });
  const horizons = { ...bridge, pool, dialogue, sources, alerts, handoffs };
  const view = createDashboardView(boot.guardedSdk, delegate(() => projects));
  const texCompiler = createPaperCompileService(boot.guardedSdk);
  try {
    await boot.own(() => { startedRoots.delete(root); });
    await boot.own(() => toolMetrics.dispose());
    await boot.own(() => instance.dispose());
    await boot.own(() => view.dispose());
    const sessions = createResearchSessions(sdk);
    const sessionOwner = await boot.own(() => sessions.dispose());
    const requestHook = await sdk.hooks.onDecision('provider/before-request', sessions.beforeProviderRequest)
      .catch(async error => { await sdk.logger.warn(`Worker tool projection unavailable: ${error.code}`); });
    if (requestHook) await boot.own(() => requestHook.disposeAsync());
    const services = await registerMathContext(boot.guardedSdk, { projects: bridge.projects, probes: delegate(() => probes), readReadiness: boot.readReadiness, toolMetrics });
    await boot.registerHandlers();
    await registerPanel(boot.guardedSdk, view, delegate(() => projects.workspaceDashboard), texCompiler, delegate(() => papers), toolMetrics, horizons);
    if (!view.supported) await sdk.logger.warn('Math live dashboard disabled: Host documents API unavailable.');
    await view.registerTool();
    await registerMathResearch(instrumentedSdk, delegate(() => research), delegate(() => projects), {
      papers: delegate(() => papers),
    });
    const externalPaper = method => async (args, context) => {
      await bridge.projects.authorizeOperator(context);
      return papers[method](args, context);
    };
    await registerPaperStudioTools(instrumentedSdk, {
      handlers: delegate(() => papers.toolHandlers),
      paperService: { invoke: externalPaper('invoke') },
    });
    await registerWorkflowTools(instrumentedSdk, {
      projects: delegate(() => projects),
      proofArtifacts: delegate(() => projects.proofArtifacts),
      papers: { create: externalPaper('create'), roleStatus: delegate(() => papers).roleStatus },
    });
    await registerHorizonTools(instrumentedSdk, horizons);
    await registerSettingsTool(instrumentedSdk, { projects: bridge.projects, horizons, texCompiler, profiles: services.profiles });
    // An explicitly requested build diagnostic still fails apply honestly.
    if (await sdk.launchArgs.get('core-self-test') === true) {
      assertCoreCheck(await services.core.check());
      await sdk.logger.info('Math CP2A managed core self-test passed.');
    }
    boot.start(async ({ assertPreparing, enableGoalAlarms }) => {
      await toolMetrics.hydrateFromDisk().catch(() => {});
      assertPreparing();
      // Constructors bind their original handlers to the exact registrations
      // above; all other SDK capabilities continue to go to the real SDK.
      const runtimeSdk = { ...sdk, tasks: { ...sdk.tasks, registerHandler: boot.attachHandler } };
      // A new App instance owns new work. Never make a project wait for an
      // inventory/cleanup of every previous run (including in the background).
      const deferHistoricalWork = true;
      probes = createContextProbe(runtimeSdk, services.contexts, { deferHistoricalWork });
      await boot.own(() => probes.dispose());
      await probes.recoveryReady; assertPreparing();
      const literature = createLiteratureService(runtimeSdk);
      assertPreparing();
      research = await createResearchService(runtimeSdk, { contexts: services.contexts, profiles: services.profiles,
        createCore: instance.createCore, sessions, literature, onRecoveryProgress: boot.onRecoveryProgress, deferHistoricalWork });
      sessionOwner.transfer(); await boot.own(() => research.dispose());
      assertPreparing();
      const summaryWriter = createSummaryWriter({ sdk: runtimeSdk, sessions: createResearchSessions(runtimeSdk), profiles: services.profiles });
      const writerOwner = await boot.own(() => summaryWriter.dispose());
      assertPreparing();
      projects = await createProjectService(runtimeSdk, { pool, directorAccess: access, contexts: services.contexts, profiles: services.profiles,
        research, createCore: instance.createCore, literature, createMainSession: createProjectMainSession, summaryWriter, deferHistoricalWork });
      writerOwner.transfer(); await boot.own(() => projects.dispose());
      assertPreparing();
      const paperSessions = createResearchSessions(runtimeSdk);
      const paperSessionOwner = await boot.own(() => paperSessions.dispose());
      papers = createPaperService(runtimeSdk, {
        profiles: services.profiles,
        sessions: paperSessions,
        createCore: instance.createCore,
        texCompiler,
        literature,
        proofArtifacts: projects.proofArtifacts,
        canMountSource: projects.canMountPaperSource,
        proofRefinement: projects.proofRefinement,
        startRefinementFromProposal: (payload) => projects.startRefinementFromProposal(payload),
      });
      projects.setPaperRevocationNotifier?.((payload) => papers?.scanRevocationImpact?.(payload));
      projects.setHorizonRevocationNotifier(alerts.revoked);
      paperSessionOwner.transfer();
      await boot.own(async () => { await papers.dispose(); await paperSessions.dispose(); });
      enableGoalAlarms();
      // One recovery pass after readiness; neither a scheduler nor a project startup dependency.
      setImmediate(() => void reviews.reconcile(() => boot.readReadiness().ready).catch(() => {}));
      // Do not automatically resume a previous research Goal on App load.
      // This instance can accept newly authorized work once its handlers exist.
    });
  } catch (error) {
    startedRoots.delete(root);
    await boot.dispose();
    throw error;
  }
});
