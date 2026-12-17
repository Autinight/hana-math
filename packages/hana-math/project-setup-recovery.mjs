// Read/repair only the original pre-kickoff Main. No workspace preparation,
// task settlement, session creation, Goal admission, or discovery of other projects.
import { createHash } from 'node:crypto';
import { readPriorProjectScope } from './research-prior-scope.mjs';
import { PROJECT_WORKER_IDS, isProjectWorkerCount } from './project-workers.mjs';
import { readResearchSessionInfo } from './research-session-info.mjs';
import { ensureProjectMainGoalTools, restoreTeamSelection } from './project-main-session.mjs';
import { isPreparedToolSelectionError, recoverFreshToolSelection } from './prepared-tool-selection.mjs';

const APP = 'hana-math';
const FAILURE_PHASES = ['tool-selection', 'tool-selection-readback'];
const DIGEST = /^[a-f0-9]{64}$/;
const CODE = /^[A-Za-z][A-Za-z0-9_-]{0,95}$/;
const text = value => typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[\x00-\x1f]/.test(value);
const sameModel = (left, right) => text(left?.provider) && text(left?.id) && left.provider === right?.provider && left.id === right?.id;
const check = (ok, code) => { if (!ok) throw Object.assign(new Error(code), { code }); };
const ownMain = row => row?.ownerPluginId === APP && row.namespace === 'home' && row.visibility === 'public';
const onlyState = (record, state) => record?.state === state && Object.keys(record).length === 1;

const originalToolFailure = ({ error, main }) => main?.state === 'unconfirmed' && main.role === 'main'
  && FAILURE_PHASES.includes(main.failurePhase) && main.phase === main.failurePhase && main.persistenceFailed === false
  && typeof main.error === 'string' && CODE.test(main.error) && error === main.error
  && !['PROJECT_SETUP_CANCELLED', 'PROJECT_SETUP_INTERRUPTED', 'PROJECT_MAIN_STATE_SAVE_FAILED'].includes(error);
const originalTaskConfirmed = meta => meta.taskCreation === 'confirmed' && meta.taskSettlement === 'confirmed' && !Object.hasOwn(meta, 'taskError')
  && meta.scheduleId === null && meta.scheduleCleanup?.state === 'confirmed' && meta.scheduleCleanup.removed === true
  && meta.scheduleCleanup.error === null;
function originalMainConfirmed(main, creator, cwd, kind) {
  const readback = main.modelReadback, created = main.creation;
  return main.identityConfirmed === true && main.createState === 'confirmed' && main.lifecycle === 'active'
    && ownMain(main) && main.cwd === cwd && main.kind === kind
    && [main.sessionId, main.sessionPath, main.agentId].every(text) && main.sessionId !== creator.sessionId && main.sessionPath !== creator.sessionPath
    && ownMain(created) && created.path === main.sessionPath && created.sessionPath === main.sessionPath
    && (!Object.hasOwn(created, 'sessionId') || created.sessionId === main.sessionId)
    && (!Object.hasOwn(created, 'sessionRef') || created.sessionRef?.sessionId === main.sessionId && created.sessionRef.sessionPath === main.sessionPath)
    && (created.sessionId === main.sessionId || created.sessionRef?.sessionId === main.sessionId)
    && created.agentId === main.agentId && created.cwd === cwd && created.kind === kind
    && sameModel(main.model, main.sessionModel) && sameModel(main.model, { provider: created.modelProvider, id: created.modelId })
    && readback?.source === 'sessions.context' && readback.state === 'confirmed' && readback.configurationConfirmed === true
    && readback.sessionId === main.sessionId && readback.error === null && sameModel(main.model, readback.model);
}

// Historical evidence only. A dashboard caller must also verify the live
// failed Host task and the exclusive fence; work need not still be pristine.
export function acceptedSetupRecoveryMain(meta, cwd, kind) {
  const { setupRecovery: recovery, startup, creator } = meta, original = recovery?.original;
  if (recovery?.state === 'accepted' && recovery.error === null && Object.keys(recovery).length === 3
    && (onlyState(startup, 'accepted') || onlyState(startup, 'skipped')) && original?.taskStatus === 'failed' && Object.keys(original).length === 4
    && onlyState(original.startup, 'not-sent') && originalToolFailure(original) && originalTaskConfirmed(meta)
    && text(creator?.sessionId) && text(creator.sessionPath) && originalMainConfirmed(original.main, creator, cwd, kind)) return original.main;
  return null;
}

export function assertOriginalSetupFailure(meta, workers, cwd, kind) {
  check(!Object.hasOwn(meta, 'setupRecovery') && onlyState(meta.startup, 'not-sent'), 'PROJECT_RESUME_SETUP_ALREADY_ATTEMPTED');
  check(meta.state === 'unconfirmed' && originalToolFailure(meta), 'PROJECT_RESUME_SETUP_NOT_ELIGIBLE');
  check(originalTaskConfirmed(meta), 'PROJECT_RESUME_SETUP_TASK_UNCONFIRMED');
  check(originalMainConfirmed(meta.main, meta.creator, cwd, kind), 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
  const history = meta.assignmentHistory;
  // Require the originally created, pristine records: even an idle start with
  // an error or a stopped/rolled-back assignment is not proof of no attempt.
  check(history?.available === true && history.coverage === 'complete' && history.total === 0 && history.omitted === 0
    && history.recordingComplete !== false && Array.isArray(history.assignments) && history.assignments.length === 0
    && !meta.cleanupPending && !meta.indeterminate && (meta.schemaVersion === 2
      ? meta.main.privatePool === true && workers.length === 0 : isProjectWorkerCount(workers.length))
    && workers.every((worker, i) => worker.workerId === PROJECT_WORKER_IDS[i]
      && Object.keys(worker).length === 6 && onlyState(worker.assignment, 'unassigned') && onlyState(worker.start, 'idle')
      && worker.lastRun === null && worker.status === null && Array.isArray(worker.runs) && worker.runs.length === 0), 'PROJECT_RESUME_SETUP_WORK_UNCONFIRMED');
}

export async function verifyPristineSetupWorkspace(store, projectId, binding, guard) {
  const base = `context/projects/${projectId}`, main = `${base}/main`;
  await readPriorProjectScope(store, projectId, [], guard);
  const empty = async (name, optional = false) => {
    const names = await store.list(name).catch(error => { if (optional && error.code === 'ENOENT') return []; throw error; });
    guard(); check(names.length === 0, 'PROJECT_RESUME_SETUP_WORK_UNCONFIRMED');
  };
  const absent = async name => {
    const exists = await store.fileIdentity(name).then(() => true, error => { if (error.code === 'ENOENT') return false; throw error; });
    guard(); check(!exists, 'PROJECT_RESUME_SETUP_WORK_UNCONFIRMED');
  };
  await empty(`${base}/shared/fact_graph/facts`);
  await empty(`${base}/shared/global_memory`);
  await empty(`${base}/research`, true);
  await empty(`research/projects/${projectId}/reports`, true);
  await absent(`research/main-controls/${projectId}.json`);
  const context = await store.readJson(`${base}/project.json`); guard();
  const receipt = await store.readJson(`${main}/project-workspace.json`); guard();
  const shared = { root: store.absolute(`${base}/shared`), factGraph: store.absolute(`${base}/shared/fact_graph`),
    globalMemory: store.absolute(`${base}/shared/global_memory`) };
  const sameShared = value => value && Object.keys(value).length === 3 && Object.keys(shared).every(key => value[key] === shared[key]);
  check(context?.schemaVersion === 1 && context.projectId === projectId && context.state === 'ready' && DIGEST.test(context.referenceSha256)
    && receipt?.schemaVersion === 1 && receipt.projectId === projectId && receipt.role === 'main' && receipt.scope === 'project-main'
    && receipt.state === 'ready' && receipt.cwd === binding.cwd && receipt.referenceSha256 === context.referenceSha256 && sameShared(receipt.shared)
    && receipt.localMemory === null && receipt.verificationId === null && !Object.hasOwn(receipt, 'workerId') && !Object.hasOwn(receipt, 'runId')
    && Array.isArray(receipt.files) && receipt.files.length <= 256, 'PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED');
  const seen = new Set();
  for (const file of receipt.files) {
    check(text(file?.path) && !seen.has(file.path) && typeof file.sha256 === 'string' && DIGEST.test(file.sha256), 'PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED');
    seen.add(file.path);
    const bytes = await store.read(`${main}/${file.path}`); guard();
    check(createHash('sha256').update(bytes).digest('hex') === file.sha256, 'PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED');
    if (file.path === 'PATHS.json') {
      const mapping = JSON.parse(bytes.toString('utf8'));
      check(mapping?.schemaVersion === 1 && mapping.projectId === projectId && mapping.role === 'main' && mapping.scope === 'project-main'
        && mapping.cwd === binding.cwd && mapping.localMemory === null && mapping.verificationId === null
        && sameShared(mapping.shared), 'PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED');
    }
  }
  check(['PROBLEM.md', 'OPERATOR.md', 'PATHS.json', 'CONTEXT.md'].every(name => seen.has(name)), 'PROJECT_RESUME_SETUP_WORKSPACE_UNCONFIRMED');
}

// sdk ports here are all bounded and guarded by the single recovery attempt.
export async function verifyResumeMain(sdk, binding) {
  const root = await sdk.agents.list({ lifecycle: 'all' });
  const matches = root?.ok !== false && !root?.error && Array.isArray(root?.agents) ? root.agents.filter(a => a?.id === binding.agentId) : [];
  const [agent] = matches;
  check(matches.length === 1 && agent.state === 'active' && agent.deletedAt == null && agent.ownerPluginId === APP
    && ['private', 'plugin_private'].includes(agent.visibility) && agent.plugin?.ownerPluginId === APP
    && ['private', 'plugin_private'].includes(agent.plugin?.visibility) && agent.plugin.kind === 'role' && agent.plugin.roleId === 'main', 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
  const emptyMain = session => check(session?.messageCount === 0, 'PROJECT_RESUME_SETUP_MAIN_HISTORY_UNCONFIRMED');
  const identitySdk = { sessions: {
    async get(ref) {
      const result = await sdk.sessions.get(ref);
      if (result?.session?.sessionId === binding.sessionId) emptyMain(result.session);
      return result;
    },
    async list(query) {
      const result = await sdk.sessions.list(query);
      if (Array.isArray(result?.sessions)) for (const row of result.sessions) if (row?.sessionId === binding.sessionId) emptyMain(row);
      return result;
    },
  } };
  const info = await readResearchSessionInfo(identitySdk, { sessionId: binding.sessionId }, { namespace: 'home' });
  check(info.path === binding.sessionPath && info.lifecycle === 'active' && ownMain(info)
    && ['sessionId', 'agentId', 'cwd', 'kind'].every(key => info[key] === binding[key]), 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
  for (const side of ['get', 'list']) for (const [field, expected] of [['modelId', binding.model.id], ['modelProvider', binding.model.provider]]) {
    const projected = info.modelProjection[side][field];
    check(projected.state !== 'value' || projected.value === expected, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
  }
  const context = await sdk.sessions.context({ sessionId: binding.sessionId });
  check(context?.ok !== false && !context?.error && context?.sessionId === binding.sessionId
    && sameModel(binding.model, context.model), 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
  check(context.isStreaming === false && context.isCompacting === false && context.pendingMessageCount === 0, 'PROJECT_RESUME_SETUP_MAIN_NOT_IDLE');
}

export async function verifyRecoveredSetupTools(sdk, binding) {
  const receipt = await sdk.sessions.getToolSelection({ sessionId: binding.sessionId });
  const target = binding.toolSelection.resolved;
  check(receipt?.ok !== false && !receipt?.error && receipt?.sessionId === binding.sessionId && receipt.effective === 'current'
    && receipt.pendingToolNames === null && Array.isArray(receipt.toolNames) && receipt.toolNames.length === target.length
    && target.every((name, index) => name === receipt.toolNames[index]), 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED');
}

export async function restoreSetupTools(sdk, { profiles, binding, guard, claim, verifyMain }) {
  const port = {
    async setActiveTools(input) {
      guard(); check(input.sessionId === binding.sessionId, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
      await verifyMain(); guard();
      await claim(); guard();
      return sdk.sessions.setActiveTools(input);
    },
    async getToolSelection(input) {
      guard(); check(input.sessionId === binding.sessionId, 'PROJECT_RESUME_SETUP_MAIN_MISMATCH');
      return sdk.sessions.getToolSelection(input);
    },
  };
  const scoped = { ...sdk, sessions: { ...sdk.sessions, ...port,
    async setActiveTools(input) {
      try { return await port.setActiveTools(input); }
      catch (error) {
        if (!isPreparedToolSelectionError(error)) throw error;
        guard();
        try { return await recoverFreshToolSelection(error, input, port); }
        catch {
          // Do not let the Goal helper's ordinary unavailable-tool fallback
          // retry any failed step after the shared compatibility helper ran.
          check(false, 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED');
        }
      }
    },
  } };
  // Historical selection is evidence, not a current target or permission. Force
  // a fresh Host set/readback without changing the historical object or cache.
  const result = binding.privatePool ? await restoreTeamSelection(scoped, { profiles, binding })
    : await ensureProjectMainGoalTools(scoped, { profiles, binding: { ...binding, toolSelection: null } });
  guard();
  check(result?.state === 'ready' && result.selection?.sessionId === binding.sessionId && result.selection.effective === 'current'
    && result.selection.pendingToolNames === null, 'PROJECT_RESUME_SETUP_TOOLS_UNCONFIRMED');
  return result;
}
