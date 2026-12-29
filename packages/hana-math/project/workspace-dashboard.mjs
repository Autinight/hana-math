import { createDashboardAuthority } from './dashboard-authority.mjs';
import { createDashboardReaders } from './dashboard-reader.mjs';
import { createDashboardPublication } from './dashboard-publication.mjs';
import { createDashboardSelection } from './dashboard-selection.mjs';
import { createDashboardProofActions } from './dashboard-proofs.mjs';

export function createProjectWorkspaceDashboard({
  sdk,
  library,
  refinementSnapshot,
  objectiveSnapshot,
  store,
  dataDir,
  research,
  createCore,
  lineages,
  proofArtifacts,
  proofRefinement,
  bounded,
  projects,
  damaged,
  freshProjects,
  get,
  location,
  openForBusiness,
  live,
  ready,
  save,
  track,
  ensureProjectDetails,
  authorize,
  paperCreatorGuard,
  listAgents,
  ownSessions,
  hasPendingOperatorWork,
  dashboardAdmissions,
  dashboardMemoryAdmissions,
  dashboardViewAdmissions,
  workspaceCoreWrites,
  queueCore,
  taskReceipt,
  reconcileSetupTask,
  isClosing,
  isDisposed,
  getGoalActions,
  getWorkerObservation,
  getGoalDashboard,
  isReportsShutdownIdle,
}) {
  const projectDashboardWriteState = id => research.projectDashboardWriteState?.(id);
  const prepareProjectHistory = (...args) => research.prepareProjectHistory(...args);
  const {
    followConsent, dashboardFollow, dashboardUnfollow, getFollowState, getFollowStamp, getFollowArchiveStamp,
    dashboardFollowPermits, originalDashboardRecoveryMain, dashboardProjectReliable, readSetupReceipt,
    verifyPublicationOwner,
  } = createDashboardAuthority({
    sdk, store, bounded, projects, damaged, get, location, save, track, listAgents, getGoalDashboard, live,
    openForBusiness, authorize, paperCreatorGuard, taskReceipt, reconcileSetupTask, isDisposed,
    followPolicyChanged: (p, enabled) => followPolicyChanged(p, enabled),
  });
  const {
    dashboardSnapshot, readDashboard, dashboardOverview, authorizeDashboardView, makeDashboardViewReader,
    readForPublication,
  } = createDashboardReaders({
    store, objectiveSnapshot, get, paperCreatorGuard, authorize, ready, dashboardAdmissions, queueCore,
    dashboardMemoryAdmissions, workspaceCoreWrites, getGoalDashboard, live, projects, getWorkerObservation,
    freshProjects, dashboardFollowPermits, getFollowState, getFollowStamp, verifyPublicationOwner,
    readSetupReceipt, dashboardViewAdmissions, projectDashboardWriteState, prepareProjectHistory,
  });
  const {
    loadArchive, activateAfterLoad, nextMonitorActivation, followPolicyChanged, projectIsLive,
    grantWorkspaceDashboard, revokeWorkspaceGrant, lookupWorkspaceGrant, publisher, currentAfterPreparation,
    workspaceMonitor, syncGoalActiveDashboard, syncMainGoalCompleteDashboard,
    drainPublication, endDrainPublication, closePublisher, unsubscribeDashboardEvents, isDrainingPublication,
    publicationPending, savedProjectId, readPublished,
  } = createDashboardPublication({
    isArchived: library.isArchived,
    store, workspaceCoreWrites, getGoalDashboard, isClosing, projects, dashboardProjectReliable, damaged,
    getFollowState, dashboardFollowPermits, getFollowStamp, makeDashboardViewReader, readForPublication,
    isDisposed, forgetSurfaceReaders: id => forgetSurfaceReaders(id), createCore, getWorkerObservation,
    verifyPublicationOwner, getGoalActions, getFollowArchiveStamp, dashboardViewAdmissions,
    hasPendingOperatorWork, isReportsShutdownIdle, ensureProjectDetails, freshProjects, track,
    setFollow: followConsent.set,
    invalidateDashboardProjectAvailability: id => invalidateDashboardProjectAvailability(id), bounded,
    researchShutdownIdle: () => research.dashboardShutdownIdle?.(),
    projectDashboardWriteState, prepareProjectHistory,
    projectWorkerMonitor: (...args) => research.projectWorkerMonitor(...args),
    projectDashboardHistorySeal: (...args) => research.projectDashboardHistorySeal?.(...args),
    subscribeProjectDashboardTerminal: research.subscribeProjectDashboardTerminal,
    subscribeProjectWorkerSettlement: research.subscribeProjectWorkerSettlement,
  });
  const { workspaceDashboard, withSelection, invalidateDashboardProjectAvailability, forgetSurfaceReaders } = createDashboardSelection({
    library,
    store, isClosing, isDisposed, projects, ownSessions, listAgents, projectIsLive, getGoalDashboard,
    dashboardProjectReliable, dashboardFollowPermits, getFollowStamp, publicationPending,
    currentAfterPreparation, savedProjectId, ensureProjectDetails, makeDashboardViewReader, createCore,
    readPublished, readLineage: id => lineages.read(id), getArtifact: input => proofArtifacts.get(input),
    dataDir,
  });
  const dashboardProofActions = createDashboardProofActions({
    withSelection, refinementSnapshot, overview: proofRefinement?.getProjectRefinementOverview,
    list: proofArtifacts?.list, get: proofArtifacts?.get, extract: proofArtifacts?.extract,
    restore: proofArtifacts?.restore, createBranch: proofRefinement?.createBranch,
    createTask: proofRefinement?.createTask, applyUserDecision: proofRefinement?.applyUserDecision,
    resolveOriginalProofError: proofRefinement?.resolveOriginalProofError,
  });

  return Object.freeze({
    loadArchive,
    activateAfterLoad,
    nextMonitorActivation,
    followConsent,
    getFollowState,
    originalDashboardRecoveryMain,
    revokeWorkspaceGrant,
    publisher,
    isDrainingPublication,
    drainPublication,
    endDrainPublication,
    closePublisher,
    unsubscribeDashboardEvents,
    dashboardFollow,
    dashboardUnfollow,
    dashboardSnapshot,
    readDashboard,
    dashboardOverview,
    authorizeDashboardView,
    grantWorkspaceDashboard,
    lookupWorkspaceGrant,
    invalidateDashboardProjectAvailability,
    workspaceMonitor,
    workspaceDashboard: Object.freeze({ ...workspaceDashboard, ...dashboardProofActions }),
    syncGoalActiveDashboard,
    syncMainGoalCompleteDashboard,
  });
}
