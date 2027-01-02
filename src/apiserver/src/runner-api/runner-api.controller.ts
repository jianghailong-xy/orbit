import { addEventImageSizes } from '../attachments/event-image-sizes';
import { recordMovePush, SESSION_MACHINE_MOVE_V1, sessionMoveHeartbeat } from '../sessions/session-machine-move';
import { appendQuotedMessage } from '../feishu/feishu-quoted-message';
import { CoordinatorHandoffService } from '../projects/coordinator-handoff.service';
import { LandingCandidateService } from '../projects/landing-candidate.service';
import { SandboxControl } from '../managed-runners/sandbox-control';
import { landingStepSandboxForClaim } from './landing-step-sandbox';
import { appendRunQuestionContext, questionRecipient, RUN_QUESTION_PREFIX } from '../sessions/run-question';
import { DRAIN_SKIPS_HELD, replyLanguages, workTranslation, turnTranslationOf } from '../sessions/turn-translation';
import { isRunNotifyTurn, runNotifyContent } from '../sessions/run-notify';
import { acceptedFinalizeBranch, codelessClaimFields } from '../sessions/codeless-checkout';
import { readReleasedLostRuns } from '../sessions/lost-runner-run';
import { AccountHealthService, makeTrialDue } from '../providers/account-health.service';
import { type FailureCodeDecision, failureCodeOf, runFailureColumns } from './run-failure-columns';
import {
  type AgyHooksTrustCardInput, acceptsBetaUpdates, BG_OWNER_STOP_V1, BROWSER_CLEAR_V1, BROWSER_OPEN_V1, type BackgroundJobStopCommand, CONDITION_PROBE_CAPABILITY, GUIDE_PROBE_CAPABILITY, readMergeRecovery, mergeRecoveryReady, PREVIEW_MOUNT_V1, type PreviewMount, RUNNER_BURST_UNBOUNDED, RUNNER_RESTART_INTERRUPT_REASON, RUNNER_UPDATE_INTERRUPT_REASON, type MergeRecovery, SESSION_MERGE_PULL_REQUEST_CAPABILITY, MERGE_PINNED_COMMIT_CAPABILITY, PUSH_AS_ME_CAPABILITY, SESSION_ATTACH_V1, SESSION_RELEASED_V1 } from '@orbit/shared';
import { recordSessionMergePullRequest, storedBypassedRules } from '../projects/pull-request-landing';
import { OWNER_SECRET_CAPABILITY, OwnerSecretsService } from '../owner-requests/owner-secrets.service';
import { ConditionsService } from '../conditions/conditions.service';
import { GithubWorkspaceService } from '../github/github-workspace.service';
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  ForbiddenException,
  Get,
  Headers,
  HttpCode,
  HttpException,
  Inject,
  Logger,
  NotFoundException,
  Optional,
  Param,
  Post,
  Query,
  Req,
  Res,
  ServiceUnavailableException,
  StreamableFile,
  UploadedFile as UploadedFileParam,
  UnauthorizedException,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import type { Request, Response } from 'express';
import { plainToInstance } from 'class-transformer';
import { PublicIdPipe } from '../common/public-id';
import { KeepsPublicIdTwin, MachineProtocol } from '../common/machine-protocol';
import { isStopping, pauseUnlessStopping } from '../common/graceful-stop';
import { toolCallInSession, toolCallsInSession, toolCallsOfKeys } from '../common/run-event-tool-calls';
import { registerDingTalkReply } from '../dingtalk/dingtalk-outbox-register';
import { registerFeishuReply } from '../feishu/feishu-outbox-register';
import { deriveSessionCapabilities, type SessionCapabilityFields } from '../sessions/session-state';
import { readWorktreeArtifactRequest, worktreeFileAnswerKey } from '../sessions/worktree-artifact';
import { importForkSessionId } from '../sessions/import-fork';
import { reloadCarriesEnv } from '../sessions/session-settings';
import { joinStartingTurn } from '../sessions/join-starting-turn';
import {
  attributeEngineConfirmation,
  causeOfConfigTurn,
  claimRecordsMode,
  configTurnPayload,
  recordActualPermissionMode,
  recordEngineReportedModes,
} from '../sessions/actual-permission-mode';
import {
  branchName, LIVE_BINDING_WHERE, PROJECT_FOLDER_SELECT, projectFolderNotGit,
} from '../projects/project-criterion-landing';
import { TasksService } from '../tasks/tasks.service';
import { MergeReceiptService } from '../sessions/merge-receipt.service';
import { mergeFailureMessage, pinnedMergeLeftCommits } from '../sessions/pinned-merge';
import { settleQueuedCommit } from '../sessions/queued-merge';
import {
  bgJobActivityAfterReports,
  sameBgJobActivity,
} from '../sessions/background-job-activity';
import {
  checkpointIdForCommit,
  reportedLandingAuthority,
} from '../projects/task-checkpoint.service';
import { FileInterceptor } from '@nestjs/platform-express';
import { CreatorType, Prisma, TaskStatus, type Approval, type Runner } from '@prisma/client';
import { randomUUID } from 'crypto';
import { PLAN_USAGE_CAS_ATTEMPTS, storeHeartbeatPlanUsage } from './codex-reset-plan-usage';
import { latestAgentToolsReport } from './agent-tools-report';
import { withActiveSessions } from '../providers/active-sessions';
import { accountAfterSignOut, accountAfterUsageLimit, accountAfterUsageLimitAt, accountSwitchNotice, changedPlans, runAccount, waitsForWarmCache } from '../providers/plan-usage-accounts';
import {
  ACCOUNT_MOVE_CAPABILITY,
  CLAUDE_ACCOUNT_MOVE_V1,
} from '../providers/account-move-capability';
import { ACCOUNT_CHOICE, ACCOUNT_PINNED, accountEnvVar, DEFAULT_ACCOUNT } from '../providers/account';
import { onRemovedDefault, sessionAccountPausedUntil, type WorkspaceAccountChoices } from '../providers/plan-usage-accounts';
import { loginsFor, machineLoginClaimFields, RUNNER_LOGINS, type LoginWork } from '../providers/runner-logins';
import { dispatchCodexResetCommand, receiveCodexResetResult } from './codex-reset-relay';
import {
  INTEGRATION_RESULT_REFUSAL_STATUS,
  IntegrationJobRefused,
  IntegrationJobRelay,
} from './integration-job-relay';
import { WikiRepoOpRefused, WikiRepoOps, WIKI_REPO_OP_REFUSAL_STATUS } from '../wiki-worker/wiki-repo-ops';
import { MainCheckoutService } from '../workspaces/main-checkout.service';
import type { MainCheckoutActionResult, MainCheckoutSnapshotAnswer } from '@orbit/shared';
import {
  AgentProvider,
  openCodeKeyOf,
  AgentExecConfig,
  ActivateTurnLeasesRequest,
  ArtifactResultRequest,
  ApprovalCreateRequest,
  ApprovalDecisionResponse,
  ApprovalStatus,
  ClaimedSession,
  ConversationTurnKind,
  DevicePollRequest,
  DevicePollResponse,
  DeviceStartRequest,
  DeviceStartResponse,
  apiErrorRetryAt,
  apiErrorRetryBudgetLeft,
  POOL_RATE_LIMIT_WAIT_MS,
  isAsyncAgentLaunchAck,
  isRateLimitApiErrorText,
  isRetryableApiErrorText,
  IntegrationJobOutputRequest,
  IntegrationJobOutputResponse,
  IntegrationJobProgressRequest,
  IntegrationJobReleaseRequest,
  LandingFastCarryAttestRequest,
  LandingFastCarryAttestResponse,
  LandingStepSandboxRequest,
  LandingStepSandboxResponse,
  IntegrationJobReleaseResponse,
  IntegrationJobResultRequest,
  IntegrationJobResultResponse,
  isUsageLimitErrorText,
  quotaLimitModel,
  parseQuotaResetAt,
  RunFailureKind,
  runFailureIs,
  runnerFailureCode,
  usageLimitResetsAt,
  workflowLaunchReceipt,
  delegateLaunchReceipt,
  type PlanUsage,
  PermissionMode,
  QuestionAnswers,
  ReclaimResponse,
  ReclaimSession,
  ReleaseTurnLeasesRequest,
  ReturnSlotRequest,
  ReturnSlotResponse,
  RunEventBatch,
  RunEventType,
  RunStatus,
  RunInboxResponse,
  RunnerHeartbeatRequest,
  RunnerHeartbeatResponse,
  AccountRemoveCommand,
  AccountRemoveMove,
  AccountRemoveResult,
  ClaudeAccountSwapCommand,
  ClaudeAccountSwapResult,
  CodexAccountRemoveResult,
  InstallCommand,
  InstallResult,
  LOGIN_BROWSER_OUTCOMES,
  LOGIN_FAILURE_REASONS,
  LOGIN_CLOUD_BROWSER_V1,
  LOGIN_RUNNER_BROWSER_V1,
  CloudBrowserSignIn,
  LoginCommand,
  LoginEngine,
  LoginResult,
  OrchestrationCredentialResponse,
  RepoCleanupCommand,
  CLAUDE_HISTORY_MAX_TRANSCRIPTS,
  ClaudeHistoryTranscript,
  RunnerClaudeHistoryResult,
  RunnerDirProbeResult,
  RunnerGuideProbeResult,
  RunnerRegisterRequest,
  RunnerRegisterResponse,
  RunnerRepoCleanupResult,
  SessionCommitResultRequest,
  RunFinalizeRequest,
  RunFinalizeResponse,
  type RunReleaseRequest,
  SESSION_RELEASE_V1,
  SessionDiffResultRequest,
  LEGACY_END_REASONS,
  SessionEndReason,
  SessionMergeResultRequest,
  SourcePinRequest,
  SourcePinResponse,
  TakeoverTurnLeasesRequest,
  TakeoverTurnLeasesResponse,
  BATCH_TAKEOVER_TURN_LEASES_MAX,
  type BatchTakeoverTurnLeasesRequest,
  type BatchTakeoverTurnLeasesResponse,
  type BatchTakeoverTurnLeasesResult,
  TurnAttachment,
  ACCEPTANCE_END_REASONS,
  type AcceptanceEndReason,
  TurnCompleteRequest,
  type WikiRepoOpCommand,
  type WikiRepoOpFragmentRequest,
  type WikiRepoOpProgressRequest,
  type WikiRepoOpResultRequest,
  type WikiRepoOpResultResponse,
  WorktreesRemovableRequest,
  WorktreesRemovableResponse,
  WORKTREE_RECLAIM_CAPABILITY,
  type WorktreeReclaimCommand,
  type WorktreeReclaimResult,
  gracefulEndStatus,
  supportsMidTurnSteer,
  supportsSteerWithdraw,
  supportsTargetBoundCurrentWorkSteer,
  TURN_COMPLETE_STEER_REQUEUE,
  AbandonedSteer,
  ActivateTurnLeasesResponse,
  fastModeAvailable,
  type CodexRateLimitResetResultRequest,
  type RunnerModelCatalog,
  isAccountEngine,
  isAuthErrorText,
  withEnginePlanUsage,
  type AccountEngine,
  type NormalizedRunEvent,
  toUuid,
  uuidToBase62,
  CLAUDE_REGION_V1,
  TASK_FORK_V1,
  CLAUDE_REGION_REFUSED_SUBTYPE,
  CLAUDE_REGION_STOPPED_SUBTYPE,
  type ClaudeRegionCheckRequest,
  type ClaudeRegionCheckResponse,
  type ExternalMessageFrom,
  type OrbitMessageFrom,
  type SessionMessageFrom,
  CLONE_WORKDIR_CAPABILITY,
  UNCLASSIFIED_FAILURE,
} from '@orbit/shared';
import { isSystemWorkspace } from '../workspaces/visible-workspace';
import { lastProviderByWorkspace, withProviderSeed } from '../workspaces/workspace-provider';
import type { TaskRunsWith } from '../workspaces/start-anchor';
import { generateToken, generateUserCode, sha256 } from '../common/crypto.util';
import { normalizeEffortForRuntimeModel } from '../common/runtime-provider';
import { statusAfterTurnCompleted } from '../common/session-scheduling';
import { LEGACY_STATUS_SELECT, legacySessionStatus, legacySessionStatusSql } from '../sessions/session-legacy-words';
import {
  isParked,
  sessionTurnStateSql,
  TURN_STATE_SELECT,
  turnStateFilter,
  turnStateOf,
  turnStateOfWord,
  type TurnStateFacts,
} from '../sessions/session-turn-state';
import { runnerQueuedReasons } from '../sessions/queued-reason-sql';
import {
  reportsSuccessWithNoEnd,
  RELEASED_SESSION_STATUSES,
  heldFilter,
  isHeld,
  isReleased,
} from '../common/session-release';
import { assertValidUpload, MAX_UPLOAD_BYTES } from '../attachments/attachments.media';
import { FileUploadCleanupInterceptor } from '../files/file-upload-cleanup.interceptor';
import { FILE_UPLOAD_STORAGE, type FileUpload } from '../files/file-upload-storage';
import { UploadFileDto } from '../files/file-tools.dto';
import { FilesService, streamable, type FileView } from '../files/files.service';
import {
  classifyTransactionFault,
  loggedRetry,
  RUNNER_POLL_TRANSACTION_MAX_WAIT_MS,
  withTransactionRetry,
} from '../common/transaction-retry';
import { TransactionSurface } from '../common/prisma-transaction-surface';
import { claimMachineSelect, sessionMachineCheckout, workspaceMachineEnv } from '../common/session-workspace-machine';
import { multiMachineReads, reconcileMachineDrift } from '../workspaces/workspace-machine';
import { PrismaService } from '../prisma/prisma.service';
import { settleSteerWithdrawal, STEER_WITHDRAW_DELIVERY_WINDOW_MS } from '../sessions/steer-withdraw';
import { accountsOfRunner, assertSessionServed, runnerHoldSql, sessionsServed, sessionsWorkedFor } from '../runners/added-runner';
import { ACCOUNT_ID_PATTERN } from '../runners/dto';
import {
  CLAUDE_ACCOUNT_SWAP_NO_ANSWER,
  CLAUDE_ACCOUNT_SWAP_TIMED_OUT,
  CLAUDE_ACCOUNT_SWAP_TOO_OLD,
  CLAUDE_ACCOUNT_SWAP_V1,
  claudeSwapHolds,
  swapForeignProcesses,
  swapWaitingOn,
} from '../runners/claude-account-swap';
import { AttemptBudgetMeterService } from '../projects/attempt-budget-meter.service';
import { ProjectAcceptanceService } from '../projects/project-acceptance.service';
import {
  appendCoordinatorDeliveryContext,
  buildCoordinatorDeliveryContextKey,
  coordinatorOpeningIsCurrent,
  wrapCoordinatorDeliveryContext,
} from '../projects/coordinator-opening';
import { modelRoutingEnabled } from '../common/model-routing-switch';
import { DISPATCH_PAUSED } from '../queue/dispatch-pause';
import { claimPermissionMode, claimPermissionModeLogLine, configTurnSubstitution } from '../queue/claim-permission-mode';
import { QueueService } from '../queue/queue.service';
import { sessionsLastRunElsewhere } from '../queue/ran-elsewhere';
import { approvalRequestEvent, RealtimeService, type RestatedSeqs } from '../realtime/realtime.service';
import { PushService } from '../push/push.service';
import { CreateTaskBatchItemDto } from '../tasks/dto';
import { TASK_CRITERION_SHAPE_ADVICE_CODE } from '../tasks/task-criterion-shape-advice';
import { recapAfterSettle } from '../sessions/recap';
import { enqueueTurnSuggestion } from '../sessions/turn-suggestion';
import {
  cardHasText,
  translatableText,
  translateApprovalCard,
  translateStoredEvents,
  type TranslationDeps,
} from '../sessions/reply-translation';
import { normalizeStoredRememberRules, reachesPastOneMcpTool } from '../sessions/remember-rules';
import {
  APPROVAL_ABANDONED_STATUS,
  reapApprovalsOfEndedJobs,
  reapApprovalsOfEndedTurns,
  reapApprovalsOfReplacedSupervisor,
  reapApprovalsOfReplacedSupervisors,
  reapApprovalsOfReturnedCalls,
  reapApprovalsOfReturnedCallsIn,
} from '../sessions/abandoned-approvals';
import { answersToAsker, assertOneDecider, cardDeciders } from '../sessions/card-deciders';
import { WORKSPACE_UPDATE_APPROVAL_TOOL_NAME, WORKSPACE_WRITE_APPROVAL_TOOL_NAMES, withoutEnvValuesInToolUse } from '../sessions/workspace-write-card-values';
import {
  CURRENT_WORK_INTERRUPTED,
  CURRENT_WORK_INTERRUPTED_REASON,
  CURRENT_WORK_RUNTIME_REJECTED,
  CURRENT_WORK_SESSION_FINALIZED,
  CURRENT_WORK_TARGET_COMPLETED,
  acknowledgedRuntimeTurnIds,
  requeueUnreadCurrentWorkSteers,
  stopOvertookTarget,
  terminalizePendingCurrentWorkSteers,
} from '../sessions/current-work-delivery';
import { fileSubagentWake, fileWorkflowWake, interruptOrphanedSubagentRuns, interruptOrphanedWorkflowRuns } from './subagent-wake';
import { orbitWorkflowLaunchReceipt, workflowClaimFields } from './workflow-run';
import { remoteSubagentHeartbeat, sessionOfRemoteSubagent } from './subagent-remote';
import { backgroundJobStopsFor } from './background-job-stops';
import { CLEARED_RUNNING_WORK } from '../sessions/running-work';
import { deadLetterQueuedWatchWakes } from '../watches/watch-wake-drain';
import { currentWatchRollout, watchClaimFields } from '../watches/watch-rollout';
import { followWikiDocsAfterSessionMerge } from '../wiki/wiki-docs-follow';
import { deliverIntegrationAftermath } from './integration-aftermath';
import { currentWikiRollout, wikiClaimFields } from '../wiki/wiki-rollout';
import { documentsClaimFields } from '../drive/drive-switch';
import { appendWikiChatNotes } from '../wiki/wiki-chat-notes';
import { appendDriveChatNotes } from '../drive/drive-chat-notes';
import { appendScheduleChangeNote } from '../schedules/schedule-change-conversation';
import { appendSchedulePageChatNote } from '../schedules/schedule-page-chat-note';
import {
  type TaskFailure,
  recordTaskFailure,
  returnQueuedTurns,
} from '../projects/project-open-item';
import { enqueueForDoneTask, settleDeliveredIdentityAfterFinish } from '../projects/project-integration-job';
import { queueLandingObservationAfterCommit } from '../projects/landing-observation';
import { settleTaskSegmentAfterReceipt } from '../projects/landing-session';
import { ProjectFuseService } from '../projects/project-fuse.service';
import { PullRequestDoorService } from '../github/pull-request-door.service';
import { PushAsMeService } from '../github/push-as-me.service';
import { ProjectPromotionService } from '../projects/project-promotion.service';
import { ProjectOpenItemService } from '../projects/project-open-item.service';
import { CoordinatorFactQueueService } from '../projects/coordinator-fact-queue.service';
import { CoordinatorEvidenceQueueService } from '../projects/coordinator-evidence-queue.service';
import { EvidenceReviewService } from '../tasks/evidence-review.service';
import {
  deliverAcceptanceFailureToCreator,
  deliverDispatchRefusalToCreator,
  deliverRunFailureToCreator,
} from '../tasks/task-failure-to-creator';
import {
  ACCEPTANCE_EXIT_CODE_MISSING,
  TASK_ACCEPTANCE_CLIENT_TURN_PREFIX,
  executableAcceptanceFailureReason,
} from '../tasks/executable-acceptance-round';
import { acceptanceRetryAt, clearUnavailableCheck, openUnavailableCheck } from '../tasks/acceptance-retry';
import { recordTaskAcceptanceRound } from '../tasks/task-acceptance-round';
import {
  postExecutableAcceptanceUnavailableComment,
  postRunFailureComment,
  postWorkNotOnBranchComment,
  reclaimStalledTask,
} from '../tasks/reclaim-stalled-task';
import {
  readDispatchRefusal,
  recordDispatchRefusal,
} from '../tasks/task-dispatch-refusal';
import { CurrentManagedRunnerInstance, CurrentRunner } from './current-runner.decorator';
import { NotifyDto } from './runner-notify.controller';
import {
  reclaimCarriesConfig, reclaimExecConfig, reclaimIds, reclaimPage, reclaimRuntimeIds, reclaimScope, reclaimStatusFilter,
} from './reclaim-runtime';
import { readAttachSessionIds, sessionNeededSql } from './session-needed';
import {
  RUNTIME_STARTED_EVENT_TYPES,
  RUNTIME_STARTED_SYSTEM_SUBTYPE,
  buildResumeContinuation,
  buildUpdateResumeContinuation,
} from './resume-continuation';
import { appendBackgroundJobsContext } from './background-jobs-context';
import { isReplyFileWakeTurn, ReplyFileWakeDto, type ReplyFileWakeReceipt, replyFileWakeTurnId } from './reply-file-wake';
import {
  appendBackgroundWakeContext,
  BACKGROUND_WAKE_TURN_PREFIX,
  BackgroundWakeDto,
  type BackgroundWakeReceipt,
  fileBackgroundJobWake,
  foldQueuedWakeTurnsInto,
  foldRequeuedWakeTurns,
  isBackgroundWakeTurn,
  jobExitFiled,
  sessionHasEnded,
  StaleBackgroundWake,
  takeJobOffNextTurnQueue,
  undeliveredWakeTurn,
} from './background-job-wake';
import { forwardedDescription, handoffSuccessorOf } from './handoff-wake-forward';
import { settleUnrunWakeTurns, signalDrainedWakeups, type DrainedWakeupDrop } from './wake-turn-withdraw';
import {
  appendScheduledWakeupContext,
  ScheduledWakeupDto,
  type ScheduledWakeupReceipt,
  scheduleWakeup,
  stopScheduledWakeups,
} from './scheduled-wakeup';
import { nextAutoRetryAt } from '../sessions/auto-retry.service';
import { harnessRetryAt, harnessRetryDecides } from '../sessions/harness-retry';
import { SessionNotSendable, SessionsService } from '../sessions/sessions.service';
import {
  assertEngineSession as assertEngineSessionRow,
  assertEngineSessionById as assertEngineSessionRowById,
  SESSION_KIND_LANDING,
} from '../sessions/engine-session';
import {
  appendSessionMessageContext,
  externalSenderOf,
  pendingMessageColumns,
  readBriefSender,
} from '../sessions/session-message';
import { orbitMessageOf } from '../sessions/orbit-message';
import { SessionRequestService } from '../sessions/session-request.service';
import {
  appendSessionRepliesContext,
  closeUnansweredRequests,
  closeUnreadSteerRequests,
  foldQueuedReplyTurnsInto,
  foldRequeuedReplyTurns,
  hasPendingWakeSource,
  holdTurnRepliesForRetry,
  holdUnreadSteerReplies,
  isSessionReplyTurn,
  readRequestForBlock,
  releaseUnreadSteerReplies,
  settleUnrunSessionRequests,
} from '../sessions/session-request';
import { readTurnCards } from '../sessions/turn-cards';
import { sentFromOf } from '../sessions/turn-sender-client';
import {
  reprojectAfterSettledChecks,
  settleChecksOfEndedRun,
} from '../projects/criterion-check-ended';
import { CRITERION_CHECK_REPORT_TOOL } from '../projects/project-criterion-confirmation.service';
import {
  recordOwnerConfirmationRequest,
  runStoppedWorking,
  unspentOwnerConfirmationClaim,
  waitingScheduledWakeup,
} from '../tasks/owner-confirmation-read';
import {
  abandonUnansweredReviews,
  recordOwnerConfirmationReview,
  storableBranchSha,
} from '../tasks/owner-confirmation-review';
import {
  appendConfirmationReturnContext,
  appendOwnerConfirmationReviewContext,
} from '../tasks/owner-confirmation-review-turn';
import { appendEvidenceReviewContext } from '../tasks/evidence-review';
import { OwnerConfirmationReviewService } from '../tasks/owner-confirmation-review.service';
import { OWNER_CONFIRMATION_UNSETTLED_STATUSES } from '../tasks/task-owner-confirmation';
import {
  withConfirmationAnswers,
  withTurnCard,
  withConfirmationReturn,
  withConfirmationReviewRequest,
  withControlPlaneNote,
  withCoordinatorDelivery,
  withOpenItemDelivery,
  withOwnerAnswer,
  withProjectStarted,
  withSessionMessage,
  withExternalSender,
  withSentFrom,
  withSessionReplies,
  withTaskStart,
} from './control-plane-note';
import { markFreeModelFailures } from './free-model-unavailable';
import {
  accountPoolRuntime,
  adminOnlyProviderRefusal,
  credentialHoldMessage,
  isBuiltinProvider,
  openCodeKeyRows,
  resolveProviderExec,
  usableProviderScope,
} from '../providers/custom-provider';
import { runtimeInitSessionId, sessionHandoffSeeded } from './runtime-init';
import { sessionHandoffSeedOf } from '../sessions/session-move';
import { bgLaunchConfirmed, bgLaunchKind } from './bg-launch-receipt';
import { enginePhaseAfter, enginePhaseSinceAfter, engineStreamedIn, engineTurnActiveAfter } from './engine-turn';
import { hasSessionActivity } from './session-activity';
import { stripNul } from './strip-nul';
import { bookedAfter, ownCost, ownModelUsage, reportsRunningTotals, runningTotalsBase } from './running-totals';
import { SessionNamingDto } from './session-naming';
import { normalizeToolOutputEvent } from './tool-output';
import type { KeyObject } from 'node:crypto';
import {
  admitLinkCallConnections,
  LINK_EVENTS_REVIVABLE_CAPABILITY,
  linkCallCutShort,
  readLinkEventBatch,
  refusedValueState,
  rejectionOf,
  SESSION_CLOSED_REVIVABLE,
  sessionRevivable,
  storedLinkCallSeqs,
  tombstoneRow,
  unstorableTombstone,
  type LinkEventBatch,
  type LinkEventCall,
  type LinkEventCallAnswer,
  type LinkEventCallResult,
  type LinkEventsAnswer,
  type LinkTombstone,
} from './link-events';
import {
  countRunEventSeqConflicts,
  describeRunEventSeqConflicts,
  runEventSeqConflicts,
  type RunEventDoor,
  type RunEventSeqConflict,
} from './run-event-seq-conflicts';
import {
  deriveTaskCompletionStatus,
  type TaskCompletionCriterionValue,
} from '../tasks/task-completion-criterion';
import {
  completionCriterionSnapshot,
  completionDigest,
  normalizeCompletionEvidence,
  type CompletionCriterionSnapshotInput,
} from '../tasks/task-completion-evidence.service';
import { AdmitsLinkCallItself, readAdmittedLinkRunner, RunnerAuthGuard, runnerLinkTokenRevoked } from './runner-auth.guard';
import { CurrentRunnerLink, type RunnerLinkContext } from './runner-link-call';
import { CalledByNamedCallers, RunnerLinkRequiredInterceptor, StaysOnHttps, upgradeRequired } from './runner-link-required';
import { cameThroughTrustedProxy, visitorAddress } from '../shared/public-surface.guard';
import { isRunnerLinkCall } from '../common/runner-link-call';
import {
  blockedRunnerRegion,
  claudeRegionSignInRefusal,
  recordRegionCheck,
  regionCheckAnswer,
  regionCheckRequestOf,
  regionFlipToAnnounce,
  regionMachineName,
} from '../runners/runner-region';
import { readRunnerLinkHints, readRunnerPersonWaiting, runnerLinkHintsOf, type RunnerLinkHints } from './runner-link-hints';
import {
  heartbeatAnswerHandsOut,
  LinkReportUnwritable,
  linkBeatDigests,
  MAX_SUPERVISED_SESSIONS,
  linkBeatVerdict,
  quietHeartbeatAnswer,
  readFactsHash,
  readLinkBeat,
  readLinkReconcilePending,
  reconcileHashOf,
  recordLinkReconcile,
  RUNNER_ROW_FACTS,
  writeDirectoryProbes,
  writeLinkBeatReports,
  type HeartbeatFactKind,
  type LinkBeatDigests,
  type LinkBeatRow,
} from './link-heartbeat';
import { countLinkHeartbeatFull, countLinkHeartbeatQuiet, countLinkHeartbeatReport } from './link-heartbeat-metrics';
import { RunnerReleaseFeed } from './runner-release-feed';
import { ReferenceExpansionService } from '../tasks/reference-expansion';
import { ListEventsService } from '../task-lists/list-events.service';
import { RunnerOrchestrationAuthorizer } from './runner-orchestration-authorizer';
import {
  isNoiseSystemEvent,
  NON_REPLAYABLE_EVENT_TYPES,
  replayableEventSql,
  TOMBSTONE_EVENT_TYPE,
} from '../common/system-noise';
import {
  engineSignIn, FORMER_DEFAULT_KEY, formerDefaultEmail, isInstallEngine, isKimiRegion, isLoginEngine, sanitizeRunnerEngines,
  usedRunnerEngines,
} from '../common/runner-engines';
import { antigravityGoogleLoginRefusal, antigravitySignInUnderWay } from '../common/antigravity-readiness';
import { RUNNER_OS_HEADER, withRunnerOs, withRunnerTools } from '../common/runner-platform';
import { loginCodeRelay } from '../runners/login-code-relay';
import { ACCOUNT_SIGN_OUT_V1, nextOwedSignOut, reportTeamSignIn } from '../runners/team-logins';
import { readDirProbeResult } from '../runners/dir-probe';
import { readWorktreeReclaimResult, WORKTREE_RECLAIM_TIMEOUT_MS, worktreeReclaimTimeoutResult } from '../runners/worktree-reclaim';
import { HelpAskProbes } from '../help/help-ask-probes';
import { readRunnerRepoHealth, sanitizeRunnerRepoHealth, workspacesWithChangedRepoHealth } from '../common/runner-repo-health';
import { sanitizeRunnerSelfUpdate } from '../common/runner-self-update';
import { sanitizeRuntimeDefaultModels } from '../common/runtime-model';
import { ALWAYS_ALLOWED_TOOLS, resolvePermissionMode } from '../common/permission-mode';
import { orchestrationEnabled } from '../common/orchestration-switch';
import { claimPromptSuggestions } from '../common/prompt-suggestions-switch';
import {
  AUTO_ALLOWED_MESSAGE,
  dispatchAllowedTools,
  ruleCoversApproval,
  ruleCoversBackgroundJobCard,
  serverMatchedRuntime,
} from '../common/permission-rules';
import {
  mergeFencesTurn,
  pendingWorktreeOperationMayBeExecuting,
  retireSessionInboxGeneration,
} from '../common/session-inbox-fence';
import {
  ADMIN_ONLY_PROVIDER_ERROR,
  ADVERTISED_RUNTIMES,
  GROK_RUNNER_UPGRADE_ERROR,
  CURSOR_RUNNER_UPGRADE_ERROR,
  PI_RUNNER_UPGRADE_ERROR,
  DSH_RUNNER_UPGRADE_ERROR,
  PROVIDER_UNAVAILABLE_ERROR,
  advertisedRunnerProviders,
  cursorRunnerRefusal,
  dshRuntimeUnavailable,
  runnerAdvertisesProvider,
  runnerKnowsEngine,
  withProviderDeclarations,
} from './runner-provider-support';
import { CreateRequestReceipts } from './create-request-receipts';
import { cardCoversProjectCreate, PROJECT_CREATE_APPROVAL_TOOL_NAME, projectCreatePayload } from '../projects/project-spinoff-approval';
import { coordinatorCreateAllowedBy } from './unstarted-project-create';
import { sessionCreateAllowedBy } from './session-create-allowance';
import {
  freezeSessionSourcePin,
  localAuthorityBindings, sessionSourceSnapshot,
} from '../projects/session-source';
import { providerDispatchWhereOn } from '../providers/custom-provider';
import { dispatchKeyRow, workspaceHoldsDshKey } from '../providers/engine-provider';
import { sessionProviderExec } from './session-provider-exec';
import { gatewayBooksSpend, withKeyGatewayToken } from '../providers/key-gateway';
import { ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { cursorKeyCheckRelay } from '../providers/cursor-key-check-relay';
import { CursorKeyCheckDto, CursorKeyCheckResultDto } from '../providers/dto';
import { ProvidersService } from '../providers/providers.service';
import { accountDisabled } from '../auth/disabled-accounts';
import {
  recordedEngine,
  SESSION_ENGINE_UNKNOWN_MESSAGE,
  sessionEngine,
  sessionEnginesOf,
  type SessionEngineFacts,
} from '../providers/session-engine';
import { storedBrowserState } from '../managed-runners/browser-state';
import { deleteRunnerWithWorkspaces } from '../runners/runner-deletion';
import { DELETE_APPROVAL_TOOL_NAMES, deleteCardInput } from './runner-delete-approval';
import { BROWSER_CLEAR_APPROVAL_TOOL_NAME, browserClearCardInput } from './runner-browser-clear-approval';
import {
  AGY_HOOKS_ALREADY_TRUSTED_MESSAGE, AGY_HOOKS_TRUST_TOOL_NAME, agyHooksAlreadyTrusted, agyHooksTrustCardInput,
  agyHookTrustAnswer,
} from '../sessions/agy-hook-trust';
import { refusedAgyConfigOf, tellParentOfAgyRefusal, tellParentOfAgyTrustCard } from '../sessions/agy-refusal-notice';
import { sanitizeMachineWrite, sanitizeWorkspaceWrite } from './runner-agents.controller';
import { workspaceWriteCardInput } from './runner-workspace-approval';
import { turnOutcomeOf } from './turn-outcome';
import { failedTurnReason, NO_FAILURE_REASON } from './failed-turn-reason';
import { isOrbitModelsStopCode, markOrbitModelsStops, orbitModelsStopFailure, orbitModelsStopOf } from './orbit-models-stop';
import { carryingTurnOf, recordCarryingTurnOutcome } from '../common/carrying-turn';
import { declaresSessionRelease, readRelease, sessionReleaseOffered } from './run-release';
import { authorizeManagedRunnerInstance, type ManagedRunnerInstance } from '../managed-runners/managed-runner-instance';
import { MANAGED_RUNNER_GATE, type ManagedRunnerGate } from '../managed-runners/managed-runner-gate';
import { clampManagedConcurrency, managedConcurrencyCeiling } from '../managed-runners/managed-runner-concurrency';
import { MANAGED_RUNNER_RUNTIME, type ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import { browserClaimFields, MANAGED_RUNNER_BROWSER_GATE, type ManagedRunnerBrowserGate } from '../managed-runners/managed-runner-browser-gate';
import { signInsOf, WHOSE_MACHINE } from '../managed-runners/team-machines';
import { MANAGED_RUNNER_SANDBOX_GATE, sandboxClaimFields, type ManagedRunnerSandboxGate } from '../managed-runners/managed-runner-sandbox-gate';
import { MANAGED_RUNNER_PREVIEW_GATE, previewClaimFields, type ManagedRunnerPreviewGate } from '../managed-runners/managed-runner-preview-gate';
import { MANAGED_RUNNER_SERVICES_GATE, servicesClaimFields, type ManagedRunnerServicesGate } from '../managed-runners/managed-runner-services-gate';
import { SERVICE_APPROVAL_TOOL_NAMES, serviceCardInput } from '../managed-runners/service-approval';
import type { ServiceLifecycle } from '../managed-runners/service-lifecycle';
import { SERVICE_LIFECYCLE } from '../managed-runners/service-sweep';
import { previewMountsFor, takePreviewMountRefusals } from '../managed-runners/preview-mounts';
import { SANDBOX_RUNTIME, type SandboxRuntime } from '../managed-runners/sandbox-worker';
import {
  managedRunnerHeartbeat,
  sanitizeManagedWorkload,
  storedWorkloadFor,
  type ManagedHeartbeatAnswer,
} from '../managed-runners/managed-runner-sleep';
import { probesOnBudget, readManagedRunnerStorage, type ManagedRunnerStorage } from '../managed-runners/managed-runner-storage';
import { markUpdateNowCuts, queueUpdateNowContinuation } from '../managed-runners/managed-runner-update-cut';
import {
  RUNNER_PRESENCE,
  RunnerPresenceService,
  durableBeatDue,
  recordRunnerBeat,
  runnerIsOnline,
  runnerPresentAt,
} from '../runners/runner-presence';
import { recordRunnerResources, sanitizeRunnerResources } from '../runners/runner-resources';
import { ownBackgroundJobSessionIds, ownQueuedSubagentRunIds, sanitizeBackgroundJobSessionIds, sanitizeQueuedSubagentRunIds, sanitizeSubagentSlots } from '../runners/runner-background-holders';
import { executingStatedAt, replaceExecutingSets, sanitizeExecuting } from '../runners/runner-executing-sets';
import {
  awaitsExecutableAcceptance,
  EXECUTABLE_ACCEPTANCE_PENDING_STATUSES,
  queueAcceptanceAfterLastWait,
  taskAcceptanceClientTurnId,
} from '../tasks/acceptance-after-wait';
import {
  CHECK_ONLY_REFUSED_MESSAGE,
  checkOnlyRefusesApproval,
  scheduleRunDeniesApproval,
  conditionRunApproval,
  conditionRunDiagnosticCommands,
  conditionRunShellCommand,
  checkOnlyRuleCoversApproval,
  runAccessLevel,
  runTrigger,
  scheduleRunAgentFields,
  scheduleRunAllowedTools,
  scheduleRunDisallowedTools,
} from '../schedules/schedule-access';
import { storableBranchCommits } from './branch-commits';
import {
  AcceptancePreflightDto,
  type AcceptancePreflightOutcome,
  appendAcceptancePreflightNote,
  recordAcceptancePreflight,
} from '../tasks/acceptance-preflight';
import {
  gitIdentityPausedLine,
  gitIdentityRefusal,
  pauseForGitIdentity,
  type PausedForGitIdentity,
} from '../owner-requests/git-identity';
import { ReadsNeither } from '../auth/owner-actor-reads.decorator';
import { personOf, preferencesHolderOf, spenderOf, WORK_PEOPLE, WORK_PREFERENCES, type SpendingWork } from '../auth/work-people';
import { enrollmentTokenMaker, recordForTeam } from '../accounts/team-audit';
import { checkRegisteredRunnerLimit, lockRegisteredRunnerAccount, recordRegisteredRunnerLimit } from '../accounts/billing-limits';
import { billingEnabled } from '../accounts/billing-switch';

// Must stay >= the runner's own loginRelayTimeout (login.go): the runner kills its CLI at that
// point, so anything still marked in-flight past this window has no process behind it.
export const LOGIN_RELAY_TIMEOUT_MS = 11 * 60_000;

// Cursor CLI's `agent login` waits on the one link it prints for about 27 minutes (1,632 s and 1,636 s
// measured, docs/cursor-runtime-contract.md §9) and then gives up by itself, which is what tells the
// runner the link expired. Its sign-in is not swept before that: this must stay >= the runner's own
// wait for it.
/** How long an account removal waits for the sessions it moved off the account to leave it: a running
 *  turn moves once it ends (RunnerApiController.applyAccountRemoveResult). */
const ACCOUNT_REMOVE_MOVE_TIMEOUT_MS = 6 * 60 * 60_000;
export const CURSOR_LOGIN_RELAY_TIMEOUT_MS = 30 * 60_000;

/** How long a sign-in of `engine` may stay in flight before it is swept as timed out. */
/** A runner's name as the owner reads it. */
async function runnerNameOf(tx: Prisma.TransactionClient, runnerId: string): Promise<string> {
  const runner = await tx.runner.findUnique({ where: { id: runnerId }, select: { name: true, displayName: true } });
  return runner?.displayName ?? runner?.name ?? 'this runner';
}

/** The project a session's task is filed under, or null: a paused write names it on the owner's request. */
async function taskProjectId(tx: Prisma.TransactionClient, taskId: string | null): Promise<string | null> {
  if (!taskId) return null;
  return (await tx.task.findUnique({ where: { id: taskId }, select: { projectId: true } }))?.projectId ?? null;
}

export function loginRelayTimeoutMs(engine: string | null | undefined): number {
  return engine === 'cursor' ? CURSOR_LOGIN_RELAY_TIMEOUT_MS : LOGIN_RELAY_TIMEOUT_MS;
}

/**
 * The sign-in link a runner reports, up to its first control character. A URL never holds one raw,
 * yet an older runner reported claude's link with the escapes that close it in the CLI's terminal
 * output still on — `…&state=…\x1b[39m\x1b]8;;` — and the Providers page copied them along. Dropping
 * only the control characters would keep the `[39m]8;;` they begin.
 */
function reportedLoginUrl(url: unknown): string | null {
  return typeof url === 'string' ? url.split(/\p{Cc}/u)[0] : null;
}

/**
 * Whether a reported sign-in link is an https page, the only thing a client is ever sent to for a
 * sign-in. Every engine's is: the runner reads nothing else out of a CLI's output (runner-go login.go,
 * antigravity_google_login.go, cursor_account_slot.go), so no other scheme has a real sign-in behind it.
 */
function isHttpsLoginUrl(url: string): boolean {
  try {
    return new URL(url).protocol === 'https:';
  } catch {
    return false;
  }
}

/** The failure of a sign-in whose link was not kept. Fixed words: it never repeats what was reported. */
export const LOGIN_LINK_REFUSED = "This runner reported a sign-in link that isn't https, so it was not opened. Check the machine, then try again.";

// Same contract for installs, against the runner's engineInstallTimeout (10 min) plus the
// heartbeat it takes to pick the request up.
const INSTALL_RELAY_TIMEOUT_MS = 12 * 60_000;
/** A session id, as an account removal's report names the sessions in the account. */
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The session ids a removal report names, kept only when they are ids, and a bounded number of them. */
function accountInUseSessionIds(body: AccountRemoveResult): string[] {
  if (!Array.isArray(body.sessionIds)) return [];
  return [...new Set(body.sessionIds.filter((id) => typeof id === 'string' && UUID_PATTERN.test(id)))].slice(0, 50);
}
// The checkout repair is seconds of local git, so this window only has to cover a runner that
// went away between the click and picking the request up.
const REPO_CLEANUP_TIMEOUT_MS = 3 * 60_000;
// The durable event batch is the one transaction whose size grows with what the runner queued
// while it could not reach us: a runner treats 5xx as retryable without a ceiling and flushes its
// whole backlog per POST, so a long outage backlogs thousands of events into a single batch whose
// compile, serialize and insert outlast the 5s interactive default long before the statement
// itself would. Expired means the batch can never commit, the runner retries the same giant
// batch, and the queue never drains — the 2026-09-15 wedge. Every write in this transaction is
// retry-idempotent (see the events() comment), so a long timeout costs nothing but the timeout
// itself. maxWait uses the same value: a batch that already burned its compile should queue for
// a pool slot instead of failing fast and paying the compile again.
const EVENTS_INGEST_TRANSACTION_TIMEOUT_MS = 120_000;
/**
 * What the events transaction reads of its Session under the row's lock (ingestEvents): read for each batch, or for
 * every session of a merged link call at once (ingestLinkEventCall).
 */
const INGEST_SESSION_SELECT = {
  requestedById: true,
  // Whose rows a control-plane turn's card may be read from (project-started.ts).
  ownerId: true,
  // The release column: a released session's events are refused (common/session-release.ts).
  finishedAt: true,
  runtimeSessionId: true,
  // A handoff not taken yet: the runner's `session_handoff` event clears it (sessionHandoffSeeded).
  seedFromRecord: true,
  // Read under the row lock so the three conditional writes this transaction used to
  // issue as separate guarded statements can be decided here instead. Nothing can move
  // them between this read and the single write ingestEvents makes: the row is held FOR UPDATE.
  cancelRequestedAt: true,
  runningBgShells: true,
  runningBgJobs: true,
  runningBgJobActivity: true,
  runningSubagents: true,
  // Beside the sets: whether this batch moved the engine's turn, and the batch stamp a moved set leaves
  // (`executingEventAt`, runners/runner-executing-sets.ts).
  engineTurnActive: true,
  executingEventAt: true,
  coordinatorContextEpoch: true,
  // Same one-shot-per-run reason as runtimeSessionId: the stamp ingestEvents takes is only taken
  // while this is still null, and the row is held FOR UPDATE across that decision.
  engineStartedAt: true,
  enginePhase: true,
  // Which task this run executes and which door created it — read only when a user turn in
  // this batch is the one that delivers the task's brief (`readTurnCards`).
  taskId: true,
  runSource: true,
  // That the platform wrote this session's opening prompt (0493): its opening turn's echo is then
  // Orbit's message on the row (`orbitMessageOf`), not the owner's.
  promptByOrbit: true,
  // The line an account-pool member switch owes the transcript, taken by the first
  // engine start a batch carries (QueueService.resolvePoolMember writes it).
  poolSwitchNotice: true,
  // What a turn's error event is read against when its runner sent no code (markFreeModelFailures).
  engine: true,
  provider: true,
  model: true,
} satisfies Prisma.SessionSelect;
type IngestSessionRow = Prisma.SessionGetPayload<{ select: typeof INGEST_SESSION_SELECT }>;
/** What one batch's ingest committed, and what is announced of it after the commit (announceIngest). */
interface IngestOutcome {
  session: IngestSessionRow;
  currentWorkAcknowledged: number;
  abandonedApprovals: string[];
  accountReload: boolean;
  events: NormalizedRunEvent[];
  durable: NormalizedRunEvent[];
  alreadyStored: number;
  /** The range of the batch's replayable seqs an earlier delivery stored, announced again (RestatedSeqs); null when none. */
  restated: RestatedSeqs | null;
  /** The batch's events not stored because their seq holds another event, and the door they came by. */
  seqConflicts: RunEventSeqConflict[];
  door: RunEventDoor;
  /** This batch changed the session's starting state or permission semantics, or the mode it runs in. */
  sessionUpdated: boolean;
  /** This batch emptied the session's running background jobs: the last job it was waiting on has ended. */
  lastBgJobEnded: boolean;
}
/**
 * A merged link call's own transaction, as each of its batches' ingest runs inside it (ingestLinkEventCall): the
 * session's row and stored seqs, read for every session of the call at once under the locks the call took, and the
 * call's run_event rows, which the ingest adds its own to rather than inserting them, for the call to insert every
 * session's in one statement once all are derived. With them, the ingest also hands the call its tool-call read-back
 * and its Session write rather than issuing them (IngestWrite), for the call to issue each for every batch at once.
 * Absent, it writes everything itself.
 */
interface MergedIngest {
  tx: Prisma.TransactionClient;
  session: IngestSessionRow;
  stored: Set<number>;
  runEvents?: Prisma.RunEventCreateManyInput[];
}
/**
 * What a batch's ingest reads back of its tool calls once its events are stored (ingestSteps): the calls its results
 * returned, whose cards it collects, and the calls whose launch rows it reads.
 */
interface ToolCallLookups {
  sessionId: string;
  /** The tool_use id each tool_result that names its call names, in the order of the batch. */
  returned: string[];
  launchCandidates: string[];
}
/** What a batch reads back of its tool calls: the launch rows, and the cards its returned calls collected. */
interface ToolCallReads {
  launchRows: Array<{ toolUseId: string | null; name: string; input: Prisma.JsonValue; output: Prisma.JsonValue }>;
  abandonedApprovals: string[];
}
/** What a batch's ingest hands the merged link call collecting its writes (MergedIngest.runEvents), in this order. */
type IngestWrite =
  | { step: 'tools'; lookups: ToolCallLookups }
  | { step: 'session'; data: Prisma.SessionUpdateInput };
/** A batch's ingest, as steps (ingestSteps): it yields its writes, and is answered its tool-call read-back. */
type IngestSteps = AsyncGenerator<IngestWrite, IngestOutcome, ToolCallReads | undefined>;
// A merged link call's transaction is run again without a batch whose ingest failed, at most this many times: past
// that, every batch it still holds is sent alone. So a call of many batches the database refuses values of costs three
// runs of it, never one per batch. A failure of its one run_event insert, which names no batch, spends one of them.
const LINK_CALL_RERUNS = 2;
// The merged transaction waits for no session another writer holds (SKIP LOCKED: that batch is sent alone and waits
// there). Anything else it would wait on, and any statement of it that runs long, is cut short, and every batch it
// holds is sent alone instead, so no session's other writers wait behind the call for longer than this.
const LINK_CALL_LOCK_TIMEOUT_MS = 1_000;
const LINK_CALL_STATEMENT_TIMEOUT_MS = 5_000;
// Its whole transaction, and its wait for a pool connection: a call is a few hundred milliseconds even at its largest
// (MAX_LINK_CALL_BATCHES), so a call past this is not going to commit.
const LINK_CALL_TRANSACTION_TIMEOUT_MS = 15_000;
/** A batch of a merged link call, read as linkEvents reads one (ingestLinkEventCall). */
interface LinkCallBatch {
  /** Where it is in the call, and so where its result goes. */
  index: number;
  connection: number;
  sessionId: string;
  read: LinkEventBatch;
}
/** The database failing, or a merged link call's transaction cut short: the call's failure, every batch's alike. */
function linkCallFault(error: unknown): boolean {
  const { family } = classifyTransactionFault(error);
  return family === 'TRANSIENT' || family === 'RESOURCE' || linkCallCutShort(error);
}
/**
 * A batch of a merged link call whose ingest failed: the call's transaction is run again without it. With no batch, the
 * call's one run_event insert failed, which cannot say whose rows it refused: the call is run again with each batch
 * inserting its own, so that the one that fails is found.
 */
class LinkCallBatchFailed extends Error {
  constructor(
    readonly batch: LinkCallBatch | null,
    /** The failure, kept apart from `cause` so that no retry reads it as the transaction's. */
    readonly failure: unknown,
  ) {
    super('a batch of a merged link call failed');
  }
}
// A first integration back-fills every other finished code task in the same transaction as the
// turn that starts the line. That work is proportional to the project's completed tasks, so the
// interactive 5s default expires before a large project's queue can commit. Keep the atomic
// boundary, but give this path the same bounded window as durable event ingestion.
const TURN_COMPLETE_TRANSACTION_TIMEOUT_MS = 120_000;
// The WASM query compiler and the wire bind cost grow super-linearly with the row count, and a
// backlogged batch holds thousands: one 32k-parameter createMany compiles for minutes, while 256
// rows stay in the milliseconds. Chunked inside the same transaction, so the retry-idempotency
// the whole batch relies on is unchanged.
const CREATE_MANY_CHUNK_ROWS = 256;

/**
 * Run one createMany in bounded chunks so no single compile can stall the event loop. Returns how many rows the chunks
 * inserted, or null when one of them does not say.
 */
async function chunkedCreateMany(
  insert: (data: never[]) => Promise<unknown>,
  data: never[],
): Promise<number | null> {
  let inserted: number | null = 0;
  for (let offset = 0; offset < data.length; offset += CREATE_MANY_CHUNK_ROWS) {
    const count = ((await insert(data.slice(offset, offset + CREATE_MANY_CHUNK_ROWS))) as { count?: unknown } | null)?.count;
    inserted = inserted !== null && typeof count === 'number' ? inserted + count : null;
  }
  return inserted;
}

/** A batch's ingest on its own (ingestSteps), which issues every write itself and so never yields. */
async function ingestAlone(steps: IngestSteps): Promise<IngestOutcome> {
  const step = await steps.next();
  if (!step.done) throw new Error(`an ingest on its own handed over its ${step.value.step} write`);
  return step.value;
}

/**
 * A batch's tool-call read-back on its own: the cards the returned calls collect, then the launch calls, read from
 * run_event (common/run-event-tool-calls.ts) under this transaction, which has already stored the batch's events.
 */
async function readBackToolCalls(tx: Prisma.TransactionClient, lookups: ToolCallLookups): Promise<ToolCallReads> {
  const { sessionId } = lookups;
  const abandonedApprovals = await reapApprovalsOfReturnedCalls(tx, sessionId, lookups.returned);
  const launchRows = (await toolCallsInSession(tx, sessionId, lookups.launchCandidates, { output: true }))
    .map(({ toolUseId, name, input, output }) => ({ toolUseId, name, input, output }));
  return { launchRows, abandonedApprovals };
}

/**
 * Every batch's tool-call read-back of a merged link call (ingestLinkEventCall), as readBackToolCalls reads it for a
 * batch alone but in one statement each for every batch: the time of a merged transaction goes to the database rather
 * than to a round trip, and to the apiserver's event loop in between, for each statement (task C2b found 72% of it
 * there).
 */
async function readBackCallToolCalls(tx: Prisma.TransactionClient, lookups: readonly ToolCallLookups[]): Promise<ToolCallReads[]> {
  const collected = await reapApprovalsOfReturnedCallsIn(tx, lookups.map((l) => ({ sessionId: l.sessionId, toolUseIds: l.returned })));
  // The launch calls, read from run_event, which the call stored every batch's events in before this.
  const launches = new Map<string, ToolCallReads['launchRows']>();
  const calls = await toolCallsOfKeys(
    tx,
    lookups.flatMap((l) => l.launchCandidates.map((toolUseId) => ({ sessionId: l.sessionId, toolUseId }))),
    { output: true },
  );
  for (const { sessionId, toolUseId, name, input, output } of calls) {
    launches.set(sessionId, [...(launches.get(sessionId) ?? []), { toolUseId, name, input, output }]);
  }
  return lookups.map((l) => ({ launchRows: launches.get(l.sessionId) ?? [], abandonedApprovals: collected.get(l.sessionId) ?? [] }));
}

/**
 * The Session columns an ingest writes (ingestSteps' `sessionData`), as writeCallSessions carries them: the column, and
 * how a value of it, sent as text, is read back as the column's type.
 */
const INGESTED_SESSION_COLUMNS: Record<string, { column: string; type: 'text' | 'uuid' | 'integer' | 'boolean' | 'timestamp' | 'text[]' | 'jsonb' }> = {
  coordinatorContextEpoch: { column: 'coordinator_context_epoch', type: 'integer' },
  coordinatorContextAckKey: { column: 'coordinator_context_ack_key', type: 'text' },
  poolSwitchNotice: { column: 'pool_switch_notice', type: 'text' },
  lastTurnAt: { column: 'last_turn_at', type: 'timestamp' },
  runtimeSessionId: { column: 'runtime_session_id', type: 'text' },
  seedFromRecord: { column: 'seed_from_record', type: 'jsonb' },
  engineStartedAt: { column: 'engine_started_at', type: 'timestamp' },
  lastAssistantText: { column: 'last_assistant_text', type: 'text' },
  lastToolUse: { column: 'last_tool_use', type: 'text' },
  contextTokens: { column: 'context_tokens', type: 'integer' },
  contextWindow: { column: 'context_window', type: 'integer' },
  engineTurnActive: { column: 'engine_turn_active', type: 'boolean' },
  executingEventAt: { column: 'executing_event_at', type: 'timestamp' },
  enginePhase: { column: 'engine_phase', type: 'text' },
  enginePhaseSince: { column: 'engine_phase_since', type: 'timestamp' },
  lastUserText: { column: 'last_user_text', type: 'text' },
  lastUserFromSessionId: { column: 'last_user_from_session_id', type: 'uuid' },
  lastUserFromTitle: { column: 'last_user_from_title', type: 'text' },
  lastUserFromOrbit: { column: 'last_user_from_orbit', type: 'jsonb' },
  lastUserFromExternalSource: { column: 'last_user_from_external_source', type: 'text' },
  lastUserFromExternalName: { column: 'last_user_from_external_name', type: 'text' },
  retryAt: { column: 'retry_at', type: 'timestamp' },
  retryAttempts: { column: 'retry_attempts', type: 'integer' },
  claudeAccount: { column: 'claude_account', type: 'text' },
  claudeAccountPinned: { column: 'claude_account_pinned', type: 'boolean' },
  runningBgShells: { column: 'running_bg_shells', type: 'text[]' },
  runningBgJobs: { column: 'running_bg_jobs', type: 'text[]' },
  runningSubagents: { column: 'running_subagents', type: 'text[]' },
  runningBgJobActivity: { column: 'running_bg_job_activity', type: 'jsonb' },
  agentTools: { column: 'agent_tools', type: 'jsonb' },
};

/** The newest runner-clock `ts` of a batch's events, or null when none parses. */
function newestEventTime(events: ReadonlyArray<{ ts?: unknown }>): Date | null {
  let newest: number | null = null;
  for (const e of events) {
    const at = typeof e.ts === 'string' ? Date.parse(e.ts) : Number.NaN;
    if (!Number.isNaN(at) && (newest === null || at > newest)) newest = at;
  }
  return newest === null ? null : new Date(newest);
}

/** A value of an ingested Session column as text, or undefined when it is not one writeCallSessions carries. */
function ingestedSessionValue(type: (typeof INGESTED_SESSION_COLUMNS)[string]['type'], value: unknown): string | null | undefined {
  switch (type) {
    case 'text':
    case 'uuid':
      return value === null || typeof value === 'string' ? value : undefined;
    case 'integer':
      return value === null || Number.isSafeInteger(value) ? (value === null ? null : String(value)) : undefined;
    case 'boolean':
      return typeof value === 'boolean' ? String(value) : undefined;
    case 'timestamp':
      return value === null ? null : value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString() : undefined;
    case 'text[]':
      return Array.isArray(value) && value.every((v) => typeof v === 'string') ? JSON.stringify(value) : undefined;
    case 'jsonb':
      // `Prisma.DbNull` is how a nullable one is cleared (`lastUserFromOrbit`): SQL NULL, not JSON null.
      if (value === Prisma.DbNull) return null;
      return value !== null && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype ? JSON.stringify(value) : undefined;
  }
}

/**
 * Every session's one write of a merged link call (ingestLinkEventCall), where alone each is its own statement
 * (ingestSteps): one UPDATE for each set of columns the sessions write, for the reason readBackCallToolCalls gives. Each
 * session is in exactly one of them, so its row is still written once (common/lock-order.ts, I3), and each one's SET
 * list is the columns its own write would have set, so a trigger on a column fires for it as it did. `updated_at` is
 * set as Prisma sets an `@updatedAt` column. A write of a field this does not carry is issued on its own, as alone.
 */
async function writeCallSessions(
  tx: Prisma.TransactionClient,
  writes: ReadonlyArray<{ sessionId: string; data: Prisma.SessionUpdateInput }>,
): Promise<void> {
  const sets = new Map<string, Array<{ sessionId: string; values: Array<string | null> }>>();
  for (const { sessionId, data } of writes) {
    const fields = Object.keys(data).sort();
    const values = fields.map((field) => {
      const column = INGESTED_SESSION_COLUMNS[field];
      return column ? ingestedSessionValue(column.type, (data as Record<string, unknown>)[field]) : undefined;
    });
    if (values.some((value) => value === undefined)) {
      await tx.session.update({ where: { id: sessionId }, data, select: { id: true } });
      continue;
    }
    const key = fields.join(',');
    sets.set(key, [...(sets.get(key) ?? []), { sessionId, values: values as Array<string | null> }]);
  }
  const updatedAt = new Date().toISOString();
  for (const [key, rows] of sets) {
    const columns = key.split(',').map((field, i) => {
      const { column, type } = INGESTED_SESSION_COLUMNS[field];
      const value = `u.v${i}`;
      const read = type === 'text' ? value
        : type === 'text[]' ? `ARRAY(SELECT e FROM jsonb_array_elements_text(${value}::jsonb) WITH ORDINALITY AS a(e, n) ORDER BY n)`
        : `${value}::${type === 'timestamp' ? 'timestamp(3)' : type}`;
      return { set: Prisma.raw(`"${column}" = ${read}`), values: Prisma.sql`${rows.map((row) => row.values[i])}::text[]` };
    });
    await tx.$executeRaw`
      UPDATE "session" AS s
         SET "updated_at" = ${updatedAt}::timestamp(3), ${Prisma.join(columns.map((c) => c.set))}
        FROM unnest(${rows.map((row) => row.sessionId)}::uuid[], ${Prisma.join(columns.map((c) => c.values))})
             AS u(id, ${Prisma.raw(columns.map((_, i) => `v${i}`).join(', '))})
       WHERE s."id" = u.id
    `;
  }
}
const DEVICE_TTL_MS = 10 * 60 * 1000;
const DEVICE_POLL_INTERVAL_S = 3;
// Interactive sessions (Route B): at-least-once lease.
const INBOX_LEASE_MS = 300_000;
/** A turn the inbox hands out, as dequeueTurn reads it: from the claim that leases it, or again for a resend. */
interface HandedTurn {
  id: string;
  seq: number;
  kind: string;
  content: string | null;
  clientTurnId: string;
  sendIntent: string | null;
  targetTurnId: string | null;
  coordinatorContextKey: string | null;
  senderSessionId: string | null;
  /** Who outside Orbit sent it (migration 0502): what the runner's delivery says to the agent. */
  externalSenderSource: string | null;
  externalSenderName: string | null;
  /** A person sent it (migration 1490): with no external sender, the owner's own words, whose references expand fully. */
  byPerson: boolean;
  /** A wiki chat's page and selection, as ids (migration 0476): what `appendWikiChatNotes` reads. */
  wikiContext: unknown;
  /** The app a config turn's change came from (migration 0595): what the actual-mode change it causes names. */
  senderClient: string | null;
  /** A Drive chat's folder and selection, as ids (migration 1680): what `appendDriveChatNotes` reads. */
  driveContext: unknown;
  /** A Scheduled page chat's workspace filter and selected schedule, as ids (migration 2248): what `appendSchedulePageChatNote` reads. */
  scheduleContext: unknown;
  quotedMessage: string | null;
}
// How many times one message may be handed to an engine with nothing under it answering before the
// control plane stops putting it back on the queue at once. A message that deserves another delivery
// deserves it promptly, and everything that legitimately needs one — an engine still starting, a
// conversation being resumed — answers or fails within its first two. What is left is an engine that
// is swallowing the message, and a fourth hand-over asks the same question the last three asked.
/** The subtype a runner completes a `setconfig` turn with (runner-go claude_setconfig.go subtypeSetConfig). */
const TURN_COMPLETE_SETCONFIG = 'setconfig';
const TURN_COMPLETE_DELIVERY_UNCONFIRMED = 'delivery_unconfirmed';
const TURN_COMPLETE_DELIVERY_FAILED = 'delivery_failed';

// See the delivery count in `turnComplete` for what it bounds and how it is spent.
const UNANSWERED_DELIVERY_BUDGET = 3;
// What a run whose message was swallowed is reported failed with, kept in the session's `error` — the
// list shows it under the title and the failure card reads it. Two halves: what the control plane
// watched happen (deliveries with no answer under any of them) and what it did about it (the ladder),
// because the person is the one who decides whether to wait for it.
function swallowedMessageError(reported: string | undefined): string {
  const sentence =
    `Nothing answered this message across ${UNANSWERED_DELIVERY_BUDGET} deliveries of it to the engine. ` +
    'It was left for a retry on the backoff ladder rather than handed over again at once.';
  const said = reported?.trim();
  return said ? `${sentence}\n\n${said}` : sentence;
}
/** Which merge recovery a session's ended turn may owe a check (SessionsService.checkAfterRepairTurn). */
interface RepairCheckAfter {
  /** The parent whose recovery a repair session's turn is checked against; null for any other session. */
  parentSessionId: string | null;
  /** This session's own recovery: a repair turn's check has been waiting for this session's turn to end. */
  owesCheck: boolean;
  /** A merge this session asked for of itself during its turn (SessionsService.mergeAfterOwnTurn): queued
   *  when the turn that ended succeeded, dropped when it did not; null when none was asked for. */
  merge: 'QUEUE' | 'DROP' | null;
}
// Read off the session row the settle locked. Only a repair session (startMergeRepair's server-owned
// source) triggers one — an ordinary child of the same parent, a task's run or anything else does not —
// and only for a turn that ended, which a finalize says only of a session it found running one.
function repairCheckAfter(
  session: {
    source: string; parentSessionId: string | null; mergeRepairTurnEndedAt: Date | null; mergeAfterTurnAt: Date | null;
  },
  turnEnded = true,
  turnSucceeded = true,
): RepairCheckAfter {
  return {
    parentSessionId: turnEnded && session.source === 'merge-repair' ? session.parentSessionId : null,
    owesCheck: session.mergeRepairTurnEndedAt != null,
    merge: session.mergeAfterTurnAt == null ? null : turnSucceeded ? 'QUEUE' : 'DROP',
  };
}
// Tool-permission approvals: `orbit mcp`'s permission tool, which holds no link, blocks on this
// long-poll over HTTPS until a human decides. DB-polled (approvals are low-frequency; no NOTIFY needed).
const APPROVAL_LONG_POLL_MS = 25_000;
const APPROVAL_POLL_INTERVAL_MS = 1_500;
// Spread over which quota retries are scattered past their reset. See retryPlanFor.
const QUOTA_RETRY_JITTER_MS = 60_000;
// The runtime tools whose call starts work that outlives it — see subStarted in the events ingest.
// Claude Code's own names: Agent (Task before 2.x) runs one sub-agent, Workflow a team of them; and
// Orbit's own SubAgent (docs/subagent-design.md §6.2), whatever engine the parent runs.
const RUNTIME_SUBAGENT_TOOLS = new Set(['Task', 'Agent', 'Workflow', 'mcp__orbit__delegate', 'mcp__orbit__workflow']);
const LEASE_GENERATION_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
// Session primary keys are UUIDv7, while older rows may still be UUIDv4. Keep
// entity-ID validation separate from the stricter runner-generated lease UUID
// validation above so adding a UUID version cannot take the heartbeat offline.
const SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The released words a runner may report at finalize (common/session-release.ts): the runner's verdict, not the column.
const TERMINAL: readonly string[] = [...RELEASED_SESSION_STATUSES];
// Events that count as the workspace *answering* the pending user message. Two things read it: the
// frontier reduction below clears the denormalized `lastUserText` the session list previews on one,
// and turn-complete settles the person's turn as ANSWERED on one. Deliberately narrow: a turn
// ending, a user interrupt, an error or a system/status handshake all end the turn without
// answering, and clearing on those left a session interrupted before its first reply with nothing
// to preview.
// A tool is not an answer either: while one is in flight the row shows it (`lastToolUse` outranks
// the message), but the gaps between tools are the workspace still working on that message, and
// clearing there dropped the row back to the PREVIOUS turn's reply for the rest of the turn —
// the one thing that reads as "already answered".
const ANSWERS_USER_TURN: ReadonlySet<RunEventType> = new Set([
  RunEventType.ASSISTANT,
  RunEventType.RESULT,
]);
/** The word a session answers a runner with now (sessions/session-legacy-words.ts), or undefined for no row. */
async function projectedWordOf(db: Prisma.TransactionClient, sessionId: string): Promise<RunStatus | undefined> {
  const row = await db.session.findUnique({ where: { id: sessionId }, select: LEGACY_STATUS_SELECT });
  return row ? legacySessionStatus(row) : undefined;
}

/**
 * Whether a session whose checkout `worktrees-removable` keeps is at rest on this runner, its next
 * message resuming it there. PENDING and RUNNING are not at rest: one of those is being handed to an
 * engine. An unassigned session is not this runner's to say that about. What `deriveSessionCapabilities`
 * calls a live session NOT_TERMINAL is a session a message simply reaches, and RUNNER_OFFLINE is this
 * reading no runner row, the asker being that runner; every other reason there refuses a resume.
 */
function restsResumableOn(
  runnerId: string,
  session: Omit<SessionCapabilityFields, 'assignedRunner'> & TurnStateFacts,
): boolean {
  if (session.assignedRunnerId !== runnerId) return false;
  const turn = turnStateOf(session);
  if (turn === 'QUEUED' || turn === 'IN_FLIGHT') return false;
  const { resumeBlockedReason: blocked } = deriveSessionCapabilities({ ...session, assignedRunner: null });
  return blocked === null || blocked === 'NOT_TERMINAL' || blocked === 'RUNNER_OFFLINE';
}
/** The end reasons of a session put aside rather than ended: moved to another workspace, or parked by an older server. */
const PUT_ASIDE_END_REASONS: readonly string[] = [SessionEndReason.MOVED, ...LEGACY_END_REASONS];
/**
 * Whether a session is over on this runner: released, by an explicit end or by the end of its run, with no retry armed to
 * go on by itself. Nobody is waiting on its checkout, though a message can still resume it. AWAITING_INPUT and
 * INTERRUPTED are held, not released, and are never this. A gate session answers to its candidate instead.
 */
function endedOn(
  runnerId: string,
  session: {
    assignedRunnerId: string | null; finishedAt: Date | null; retryAt: Date | null; endReason: string | null; openedBy: string;
  },
): boolean {
  return session.assignedRunnerId === runnerId
    && isReleased(session)
    && session.retryAt === null
    && !PUT_ASIDE_END_REASONS.includes(session.endReason ?? '')
    && session.openedBy !== 'POLICY_GATE';
}
const RUNNER_CAPABILITIES_HEADER = 'x-orbit-runner-capabilities';
// Distinct from the named-capability header above: this one advertises which built-in
// runtimes the runner binary can actually drive (runner 0.1.82+).
const RUNNER_PROVIDERS_HEADER = 'x-orbit-supported-providers';
/** Runner removes a Codex account slot the control plane names — its CODEX_HOME and the record
 *  beside it, and nothing else. One that does not would ignore the request and leave the account
 *  the page has already said goodbye to. */
export const CODEX_ACCOUNT_REMOVE_V1 = 'codex-account-remove/v1';
/** Claude Code's, the sibling of the one above: a runner that declares it removes a Claude account
 *  named by the control plane rather than the machine's one login. */
export const CLAUDE_ACCOUNT_REMOVE_V1 = 'claude-account-remove/v1';
/** Antigravity's, the same two again: a runner that declares them signs in, and removes, a Google
 *  account named by the control plane — its own Gemini directory — rather than its one Google sign-in. */
export { ANTIGRAVITY_ACCOUNT_LOGIN_V1 } from '../providers/account-move-capability';
export const ANTIGRAVITY_ACCOUNT_REMOVE_V1 = 'antigravity-account-remove/v1';
/** Kimi Code's, the same again: a runner that declares it removes a Kimi account named by the control
 *  plane — its own KIMI_CODE_HOME — rather than the machine's one Kimi login. */
export const KIMI_ACCOUNT_REMOVE_V1 = 'kimi-account-remove/v1';
/** Cursor CLI's, the same two again (docs/cursor-runtime-contract.md §16.1): a runner that declares them
 *  signs in, and removes, a Cursor CLI account named by the control plane — its own directory, signed in
 *  with `agent login` and the link it prints. Unlike any other engine's, Cursor CLI's sign-in goes only
 *  to a runner that declares cursor-account-login/v1, Default's included: an older one signs Claude Code
 *  in for an engine it does not know (src/runner-go/login.go). */
export const CURSOR_ACCOUNT_LOGIN_V1 = 'cursor-account-login/v1';
export const CURSOR_ACCOUNT_REMOVE_V1 = 'cursor-account-remove/v1';
export {
  CLAUDE_ACCOUNT_MOVE_V1,
  CODEX_ACCOUNT_MOVE_V1,
  CURSOR_ACCOUNT_MOVE_V1,
  KIMI_ACCOUNT_MOVE_V1,
} from '../providers/account-move-capability';

/** The refusal of a sign-in of Cursor CLI's own account, Default, to a runner that does not declare
 *  cursor-account-login/v1 (RunnersService.startLogin). A named account's is the one every engine's is
 *  (accountLoginTooOld). */
export const CURSOR_LOGIN_TOO_OLD = 'This runner is too old to sign in to Cursor CLI — update it, then try again.';

/** What each engine that keeps accounts is called when its runner is too old for one. */
const ACCOUNT_ENGINE_LABEL = {
  codex: 'Codex',
  claude: 'Claude',
  antigravity: 'Antigravity',
  kimi: 'Kimi',
  cursor: 'Cursor',
} as const satisfies Record<AccountEngine, string>;

/** What a runner too old to sign in a named account of `engine` is told. */
export function accountLoginTooOld(engine: AccountEngine): string {
  return `This runner is too old to sign in another ${ACCOUNT_ENGINE_LABEL[engine]} account — update it, then try again.`;
}
/** Runner guarantees a durable compaction boundary before the next Claude top-level turn. */
export const SESSION_CLAUDE_COORDINATOR_CONTEXT_V1 =
  'session-claude-coordinator-context-v1';
/** Runner guarantees a durable compaction boundary before the next Codex top-level turn. */
export const SESSION_CODEX_COORDINATOR_CONTEXT_V1 =
  'session-codex-coordinator-context-v1';
const COORDINATOR_CONTEXT_BOUNDARY_SUBTYPES = new Set([
  'compact_boundary',
  'compact_summary',
  'context_compacted',
]);

function supportsSparseCoordinatorContext(
  runtime: AgentProvider | null,
  capabilities: readonly string[],
): boolean {
  const capability = runtime === AgentProvider.CLAUDE
    ? SESSION_CLAUDE_COORDINATOR_CONTEXT_V1
    : runtime === AgentProvider.CODEX
      ? SESSION_CODEX_COORDINATOR_CONTEXT_V1
      : null;
  return capability != null && capabilities.includes(capability);
}

function taskAcceptanceExpectedExitCode(
  clientTurnId: string | null | undefined,
): number | null {
  if (!clientTurnId?.startsWith(TASK_ACCEPTANCE_CLIENT_TURN_PREFIX)) return null;
  const identity = clientTurnId.slice(TASK_ACCEPTANCE_CLIENT_TURN_PREFIX.length);
  const separator = identity.lastIndexOf(':');
  if (separator <= 0) return null;
  const encoded = identity.slice(separator + 1);
  if (!/^-?\d+$/.test(encoded)) return null;
  const expected = Number(encoded);
  return Number.isSafeInteger(expected) ? expected : null;
}

function isTaskAcceptanceClientTurnId(clientTurnId: string | null | undefined): boolean {
  return taskAcceptanceExpectedExitCode(clientTurnId) != null;
}

/**
 * The wall-clock budget this task declared for its acceptance command, or null for the runner's
 * own default.
 *
 * One column read, and deliberately nothing else: there is no admission to run, no ceiling to
 * check it against and nothing to record. A task that has since been deleted, or a session with no
 * task at all, answers null and the runner falls back to its default — which is what every task
 * that declares no budget gets anyway, so there is no failure mode here worth a refusal.
 */
async function acceptanceBudgetSeconds(
  tx: Prisma.TransactionClient,
  taskId: string | null,
): Promise<number | null> {
  if (!taskId) return null;
  const task = await tx.task.findUnique({
    where: { id: taskId },
    select: { acceptanceTimeoutSeconds: true },
  });
  return task?.acceptanceTimeoutSeconds ?? null;
}

/** Whether the runner's persisted heartbeat declares `provider`, which DeepSeek Harness (migration 0377)
 *  and Cursor CLI (0426) need beside the request's own declaration. */
async function persistedProviderSupport(
  db: Prisma.TransactionClient,
  runnerId: string,
  provider: AgentProvider,
): Promise<boolean> {
  const snapshot = await db.runner.findUnique({
    where: { id: runnerId }, select: { capabilities: true, capabilitiesReportedAt: true },
  });
  return !!snapshot?.capabilitiesReportedAt && snapshot.capabilities.includes(`provider:${provider}`);
}

/**
 * What a claim from a runner whose request names dsh must withhold dsh sessions for: the upgrade
 * notice when its persisted heartbeat does not declare dsh (P1b), else the install state its engine
 * report gives (dshRuntimeUnavailable), null when it can start one. Reclaim and lease takeover ask
 * only persistedProviderSupport: they hand back sessions this runner already runs.
 */
async function persistedDshRefusal(db: Prisma.TransactionClient, runnerId: string): Promise<string | null> {
  const snapshot = await db.runner.findUnique({
    where: { id: runnerId }, select: { capabilities: true, capabilitiesReportedAt: true, engines: true },
  });
  if (!snapshot?.capabilitiesReportedAt || !snapshot.capabilities.includes('provider:dsh')) return DSH_RUNNER_UPGRADE_ERROR;
  return dshRuntimeUnavailable(snapshot.engines);
}

/**
 * The notice Cursor CLI sessions wait with on a runner that has not declared Cursor CLI, by what its
 * persisted heartbeat says it knows (cursorRunnerRefusal): the CLI to install there, or a newer release.
 */
async function persistedCursorRefusal(db: Prisma.TransactionClient, runnerId: string): Promise<string> {
  return cursorRunnerRefusal(await db.runner.findUnique({
    where: { id: runnerId }, select: { capabilities: true, capabilitiesReportedAt: true, engines: true },
  }));
}

/**
 * Whether the session runs on DeepSeek Harness or Cursor CLI — by its recorded engine, whatever
 * credential it spends — which a runner may only lease when both its request and its persisted
 * heartbeat declare that engine (migrations 0377 and 0426); that declaration is made here for the lease
 * write to come. Answers the notice a lease write on it that still does not land is refused with, and
 * null for a session on any other engine.
 */
async function assertDeclaredLeaseSupport(
  tx: Prisma.TransactionClient,
  runnerId: string,
  session: SessionEngineFacts,
  providerHeader?: string,
): Promise<string | null> {
  if (!session.provider) return null;
  const engine = await sessionEngine(tx, session);
  const upgradeError = engine === AgentProvider.DSH
    ? DSH_RUNNER_UPGRADE_ERROR
    : engine === AgentProvider.GROK ? GROK_RUNNER_UPGRADE_ERROR
    : engine === AgentProvider.CURSOR ? CURSOR_RUNNER_UPGRADE_ERROR
    : engine === AgentProvider.PI ? PI_RUNNER_UPGRADE_ERROR : null;
  if (!engine || !upgradeError) return null;
  if (!runnerAdvertisesProvider(providerHeader, engine) || !await persistedProviderSupport(tx, runnerId, engine)) {
    throw new ConflictException(upgradeError);
  }
  if (engine === AgentProvider.DSH) {
    await tx.$executeRaw`SELECT set_config('orbit.runner_supports_dsh', '1', true)`;
  } else if (engine === AgentProvider.GROK) {
    await tx.$executeRaw`SELECT set_config('orbit.runner_supports_grok', '1', true)`;
  } else if (engine === AgentProvider.PI) {
    await tx.$executeRaw`SELECT set_config('orbit.runner_supports_pi', '1', true)`;
  } else {
    await tx.$executeRaw`SELECT set_config('orbit.runner_supports_cursor', '1', true)`;
  }
  return upgradeError;
}

/**
 * Whether a capabilities header (X-Orbit-Runner-Capabilities, comma-separated, any case) declares `capability`. Read
 * by the gates that still guard a runner that works over the link: claude-region/v1, which 0.1.237 to 0.1.241 do not
 * declare (drainRegionCheckRequest).
 */
export function runnerSupportsCapability(
  header: string | string[] | undefined,
  capability: string,
): boolean {
  const values = Array.isArray(header) ? header : header === undefined ? [] : [header];
  return values.some((value) =>
    value
      .split(',')
      .some((item) => item.trim().toLowerCase() === capability.toLowerCase()),
  );
}

/** A lease write that did not land on a session that is neither Harness's nor Cursor CLI's. The row is
 *  locked and the transaction declared what the database asks of it, so only a guard refusing it gets
 *  here; the runner retries as it does every refused takeover. */
const LEASE_WRITE_REFUSED = 'the inbox lease was not written; retry';

/** A batch takeover row's refusal, as the single route would have answered it: its status code, its
 *  message and the code it carries. Only a refusal (an HttpException) is a row's answer; anything else
 *  is a fault and is raised as it is. */
function takeoverRowRefusal(error: unknown): { statusCode: number; message: string; code?: string } {
  if (!(error instanceof HttpException)) throw error;
  const body = error.getResponse();
  if (typeof body === 'string') return { statusCode: error.getStatus(), message: body };
  const { message, code } = body as { message?: unknown; code?: unknown };
  return {
    statusCode: error.getStatus(),
    message: Array.isArray(message) ? message.join('; ') : String(message ?? error.message),
    ...(typeof code === 'string' ? { code } : {}),
  };
}

/** The repository operations' refusal as a status (contract `repoOps`): 409 for a claim that was taken
 *  over or a row already settled, 404 for one this runner cannot see, 400 for a body that is not a
 *  result. Anything else is a real fault and is raised as it is, so it is logged as one. */
function wikiRepoOpHttpError(error: unknown): unknown {
  if (error instanceof WikiRepoOpRefused) {
    return new HttpException(
      { code: error.refusal, message: error.message },
      WIKI_REPO_OP_REFUSAL_STATUS[error.refusal],
    );
  }
  return error;
}

/**
 * An integration-job refusal as HTTP (contract §2.3): 409 for a claim that moved on or a job already
 * written down, 404 for one this runner cannot see, 400 for a body that is not a result. Anything
 * else is a real fault and is raised as it is, so it is logged as one rather than answered as a
 * refusal the runner would stop on.
 */
function integrationJobHttpError(error: unknown): unknown {
  if (error instanceof IntegrationJobRefused) {
    return new HttpException(
      { code: error.refusal, message: error.message },
      INTEGRATION_RESULT_REFUSAL_STATUS[error.refusal],
    );
  }
  return error;
}

/** A heartbeat capability header is a declarative machine report, never an authorization token. */
export function parseRunnerCapabilities(
  header: string | string[] | undefined,
): string[] | undefined {
  if (header === undefined) return undefined;
  const values = Array.isArray(header) ? header : [header];
  return [...new Set(values.flatMap((value) => value.split(','))
    .map((value) => value.trim().toLowerCase())
    .filter((value) => value.length > 0 && value.length <= 120))]
    .sort()
    .slice(0, 128);
}

/**
 * A turn completion without what it merely reports: what decides the turn's outcome and how its
 * session resumes. An older runner sends no more than this, so the rest is optional everywhere it
 * is read, and the next turn reports it all again. `branchSha` stays because a confirmation request
 * is held to it and `storableBranchSha` already refuses what its column could not store.
 */
function settlingFields(dto: TurnCompleteRequest): TurnCompleteRequest {
  const { turnId, leaseOwner, status, result, error, shellExitCode, shellOutput, subtype, runtimeSessionId, branchSha } = dto;
  return {
    turnId, leaseOwner, status, result, error, shellExitCode, shellOutput, subtype, runtimeSessionId, branchSha,
    acceptanceEndReason: dto.acceptanceEndReason, acceptanceDurationMs: dto.acceptanceDurationMs,
    // Zero says no engine turn ran, which decides whether its message is still owed its delivery.
    // Any other count books as the one turn a completion is when it reports none.
    ...(dto.numTurns === 0 ? { numTurns: 0 } : {}),
    // Whether the turn's slot is kept for a follow-up (runner-update-drain-design.md §7.3) is the turn's settlement too.
    ...(dto.draining === true ? { draining: true } : {}),
  };
}

/** A fault on one log line: its code, and the last line of a message Prisma opens with a code frame. */
function faultLine(fault: unknown): string {
  if (!(fault instanceof Error)) return String(fault);
  const { code } = fault as Error & { code?: string };
  return `${code ?? fault.name}: ${fault.message.trim().split('\n').at(-1)}`;
}

export function parseLeaseGeneration(value?: string, field = 'leaseGeneration'): string | null {
  if (value == null || value === '') return null;
  if (!LEASE_GENERATION_RE.test(value)) {
    throw new BadRequestException(`${field} must be a UUID`);
  }
  return value.toLowerCase();
}

/** The inbox's `runningTurnId`: a conversation-turn id in either spelling, and empty for none. */
function parseRunningTurnId(value: string): string | null {
  if (value === '') return null;
  try {
    return toUuid(value);
  } catch {
    throw new BadRequestException('runningTurnId must be a turn id, or empty for none');
  }
}

function parseSupervisedSessionId(value: string): string {
  if (!SESSION_ID_RE.test(value)) {
    throw new BadRequestException('supervised session IDs must be UUIDs');
  }
  return value.toLowerCase();
}

/**
 * The task of a run released after a failed turn under the new protocol (SESSION_RELEASE_V1), told as the old
 * protocol's failed turn tells it in the write that releases its session: reclaimed FAILED with the project's exception
 * item, and the run-failure comment. Not while a retry is armed (the run goes on), and not after a reserved acceptance
 * turn, whose comparison judged the task at its turn report. Read under the release's Session lock, after its write.
 */
async function releaseTaskAfterFailedTurn(
  tx: Prisma.TransactionClient,
  sessionId: string,
  current: { taskId: string | null; retryAt: Date | null; error: string | null; failureCode: string | null },
): Promise<boolean> {
  if (!current.taskId || current.retryAt != null) return false;
  // Stopped by Orbit models, not failed: the task waits, and its read says why (tasks/orbit-models-hold.ts).
  if (isOrbitModelsStopCode(current.failureCode)) return reclaimStalledTask(tx, current.taskId);
  const failed = await tx.conversationTurn.findFirst({
    where: { sessionId, outcome: 'FAILED' },
    orderBy: { seq: 'desc' },
    select: { kind: true, clientTurnId: true, error: true },
  });
  if (failed?.kind === 'shell' && taskAcceptanceExpectedExitCode(failed.clientTurnId) != null) return false;
  const error = failed?.error || current.error || 'run failed';
  const reclaimed = await reclaimStalledTask(tx, current.taskId, TaskStatus.FAILED, {
    sessionId,
    how: 'RUN_FAILED',
    error,
  });
  await postRunFailureComment(tx, current.taskId, sessionId, error);
  return reclaimed;
}

/**
 * Did this run fail without ever producing anything? Every reason a session dies between getting
 * its checkout and its first turn — the engine isn't installed, isn't signed in, or the account's
 * quota is spent — lands here with no turns and an empty diff, and its branch holds nothing but
 * the fork point it started from.
 *
 * Such a run's checkout is a full second copy of the repo standing in for no work at all, and one
 * signed-out runtime makes that the shape of every session started while it lasts: an overnight
 * expiry left a headless caller minting a hundred of them, 1.5GB, for work that never started.
 *
 * Deliberately narrow. Zero turns is not on its own enough — a shell-first session can have
 * changed files before any turn ran — and neither is failure: a run that failed on its tenth turn
 * has work on its branch and a checkout someone may still resume into. Only both together, and
 * only when the runner reports nothing changed, mean there is provably nothing to keep. The branch
 * is left alone either way, so a resume re-creates the checkout from it (setupWorktree).
 */
function producedNothingBeforeFailing(
  numTurns: number,
  status: RunStatus,
  dto: RunFinalizeRequest,
): boolean {
  return status === RunStatus.FAILED && numTurns === 0 && !dto.changedFiles?.length;
}

/**
 * Whether a running-set survived a batch unchanged — the test that keeps an ordinary tool_result
 * out of the Session write. Order matters: these arrays are append-on-launch, so a set that has
 * the same members in a different order is a set the batch reordered and has to be stored.
 */
function sameIds(next: readonly string[], stored: readonly string[]): boolean {
  return next.length === stored.length && next.every((v, i) => v === stored[i]);
}

/**
 * Write off the CURRENT_WORK steers a Stop overtook before the engine read them (`stopOvertookTarget`):
 * not delivered, and not put back in the queue, where each would run as a turn of its own straight
 * after the Stop (owner, 2026-10-16). What rides on them is settled the way the Stop settles the same
 * things still queued behind the turn it stopped (`SessionsService.interrupt`): a background job's
 * wake goes with it, and an outcome handed back to this session is held for its next turn. A request
 * another session sent here was never read, so it is UNDELIVERED, and its asker is told after commit.
 */
async function settleStoppedCurrentWorkSteers(
  tx: Prisma.TransactionClient,
  sessionId: string,
  steers: { targetTurnIds: readonly string[] } | { turnIds: readonly string[] },
  reason: string,
): Promise<{ terminalizedTurnIds: string[]; requestsClosed: string[] }> {
  const { terminalizedTurnIds } = await terminalizePendingCurrentWorkSteers(tx, sessionId, {
    ...steers,
    includeInFlight: true,
    code: CURRENT_WORK_INTERRUPTED,
    reason,
  });
  if (terminalizedTurnIds.length === 0) return { terminalizedTurnIds, requestsClosed: [] };
  await settleUnrunWakeTurns(tx, sessionId, { steerTurnIds: terminalizedTurnIds });
  await holdUnreadSteerReplies(tx, sessionId, terminalizedTurnIds);
  const requestsClosed = await closeUnreadSteerRequests(tx, sessionId, terminalizedTurnIds);
  return { terminalizedTurnIds, requestsClosed };
}

/**
 * Whether a preview's failure is one the WRITE would answer the same way, and so has to reach the
 * caller instead of being swallowed into a card (`cardInput`).
 *
 * Only a refusal that is IDENTICAL on both doors may be rethrown, because a card's preview runs the
 * BATCH door's validation over a SINGLE door's body and the two are not the same door. The single
 * one legally carries `verification` — refused on the batch door by construction — so rethrowing
 * what the batch door says about it would refuse a create the write accepts.
 *
 * Today exactly one code is on that list, and widening it is a question about the two doors rather
 * than a convenience: a code may only join it when the batch door and the single door answer the
 * same body with it, byte for byte. The shape advice is a question put to the CALLER (use the
 * suggested criterion, or record why this task keeps the one it declares), it is computed from the
 * declaration alone and knows nothing about which door asked, and it is the one refusal the caller
 * answers only by calling again — so a card raised over it asks a person to approve a write that
 * will then be refused, and costs them a second press once the model has answered. Everything else
 * the preview can say stays where it is: the card is drawn without its pill and the question stands.
 */
function isTaskCriterionShapeAdvice(error: unknown): boolean {
  if (!(error instanceof HttpException)) return false;
  const body = error.getResponse();
  return typeof body === 'object'
    && body !== null
    && (body as { code?: unknown }).code === TASK_CRITERION_SHAPE_ADVICE_CODE;
}

/** `runner.findUnique` is the whole of the quota snapshot read, and was itself a drift point. */
export type QuotaRetryTransaction = TransactionSurface<{ runner: ['findUnique'] }>;

/** A runner as the accounts `session` may move among are read off it: with its requester's logins alone (runner-logins.ts). */
async function accountRunnerFor(tx: QuotaRetryTransaction, runnerId: string, session: LoginWork) {
  const runner = await tx.runner.findUnique({
    where: { id: runnerId },
    select: {
      planUsage: true, engines: true, accountNames: true, accountPauses: true, defaultRemoved: true, capabilities: true, ...RUNNER_LOGINS,
    },
  });
  return runner && loginsFor(runner, session);
}

/** The retry plan reads the session, then hands the same transaction to the quota snapshot read. */
export type RetryPlanTransaction = TransactionSurface<{ session: ['findUnique', 'findMany']; runEvent: ['findFirst'] }> & QuotaRetryTransaction;

/** A Codex or Kimi usage limit reads the workspace too: whether it leaves the account to Orbit. */
export type UsageLimitTransaction = TransactionSurface<{ workspace: ['findUnique']; session: ['findMany'] }> & QuotaRetryTransaction;

// The runner daemon's protocol. The link gateway forwards a runner's calls to these routes over the internal listener. A
// call to any of them that comes over HTTPS is answered 426 UPGRADE_REQUIRED, unless it names its caller, but for the seven
// marked StaysOnHttps (runner-link-required.ts).
@MachineProtocol()
@UseInterceptors(RunnerLinkRequiredInterceptor)
@Controller('runner')
@ReadsNeither()
export class RunnerApiController {
  private readonly logger = new Logger(RunnerApiController.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly realtime: RealtimeService,
    private readonly push: PushService,
    private readonly orchestration: RunnerOrchestrationAuthorizer,
    private readonly references: ReferenceExpansionService,
    private readonly listEvents?: ListEventsService,
    /**
     * Unit T5: the six-dimension attempt budget, charged where the spend is COMMITTED.
     *
     * Resolved by Nest from `ProjectsModule`, which this module imports; optional in the signature
     * for the ~40 specs that construct this controller directly, exactly as `listEvents` above is.
     * A spec that does not pass one is a spec about something else, and a budget that is not
     * charged on a turn is re-derived from the same columns on the next one.
     */
    private readonly attemptBudgets?: AttemptBudgetMeterService,
    /** Project EXECUTABLE criteria consume the Task's exact durable typed-attempt fact. */
    private readonly projectAcceptance?: ProjectAcceptanceService,
    /**
     * The exact Task=DONE commit made by an executable callback must release its dependents just
     * like the interactive completion doors in TasksService. Optional only for direct unit
     * fixtures; RunnerApiModule imports the one shared TasksService instance in production.
     */
    private readonly tasks?: TasksService,
    /**
     * The receipt writer, held for its post-commit delivery alone — the row itself is written by
     * `MergeReceiptService.fromRunnerMergeResult` inside `mergeResult`'s own transaction.
     *
     * Injected rather than reaching `CompletionInputRouter` directly (which this module CAN see,
     * through ProjectsModule's re-export) so that all three receipt writers knock on the delivery
     * doors through one method: three call sites deciding for themselves which doors a receipt
     * moves is how two of them end up moving different ones. Optional for the ~40 specs that
     * construct this controller directly, exactly as `tasks` above is.
     */
    private readonly mergeReceipts?: MergeReceiptService,
    /**
     * Files a background job's wake as a turn of its session (`backgroundWake`), through the same
     * createTurn every other turn takes. `@Optional()` for the specs that build this controller
     * through Nest without one; RunnerApiModule imports SessionsModule, so production always has it.
     */
    @Optional() private readonly sessions?: SessionsService,
    /**
     * Hands a project's exception items to the conversation that coordinates it, after the
     * transaction that opened them (contract §4.4). `@Optional()` for the same reason as the rest of
     * this list: the specs that build this controller by hand pass what their case is about.
     */
    @Optional() private readonly openItems?: ProjectOpenItemService,
    /**
     * The heartbeat's half of the integration queue (contract §2.2, §2.3). `@Optional()` for the
     * same reason as everything else down here: the specs that construct this controller directly
     * pass none, and a required parameter would make every one of them a compile error about a
     * queue they do not exercise. RunnerApiModule provides it, so production always has it — and
     * the two routes that need it say so rather than answering as though a runner had nothing to
     * report.
     */
    @Optional() private readonly integrationJobs?: IntegrationJobRelay,
    /**
     * The coordinator's spend fuse, read on the two facts an event batch can commit (contract §6.1
     * F5). `@Optional()` for the same reason as the rest of this list, and harmless when absent: a
     * reading not taken here is taken on the next batch that carries the same kind of spend.
     */
    @Optional() private readonly fuse?: ProjectFuseService,
    /**
     * Whether a landing has left the project branch ready to be offered to its owner (contract §3.4
     * M-F1, M-F4). `@Optional()` for the same reason as the rest of this list; a queue with no
     * promotion service simply offers nothing, and the next landing asks again.
     */
    @Optional() private readonly promotions?: ProjectPromotionService,
    /**
     * Hands a session request's outcome back to the session that asked, after the transaction that
     * wrote it (sessions/session-request.service.ts). `@Optional()` for the same reason as the rest of
     * this list; an outcome not handed off here is handed off by the request worker's next pass.
     */
    @Optional() private readonly sessionRequests?: SessionRequestService,
    /**
     * Hands a confirmation request to its reviewer after the transaction that recorded it, and picks
     * up a delivery a crash cut off (docs/owner-confirmation-review-contract.md §2 D2, D5).
     * `@Optional()` for the same reason as the rest of this list: a review not delivered here is
     * delivered after the reviewer's next completion, and its window runs out regardless.
     */
    @Optional() private readonly confirmationReviews?: OwnerConfirmationReviewService,
    /**
     * The heartbeat's half of the repository operations (contract `repoOps`, design §7). `@Optional()`
     * for the same reason as everything else in this list: the specs that construct this controller
     * directly pass none, and a required parameter would make every one of them a compile error about a
     * queue they do not exercise. A control plane built without it simply hands no repository work out —
     * the operations stay queued, and the space's health line says so.
     */
    @Optional() private readonly wikiRepoOps?: WikiRepoOps,
    /**
     * The managed runner switch (managed-runners/managed-runner-gate.ts), for the heartbeat's half of
     * idle sleep: off — or absent, in the specs that build this controller by hand — a managed
     * instance's workload is not stored and nothing about sleep is said or recorded. The instance
     * binding the runner guards enforce does not depend on it.
     */
    @Optional() @Inject(MANAGED_RUNNER_GATE) private readonly managedGate?: ManagedRunnerGate,
    /**
     * Hands a project's coordinator the evidence revisions that waited for it while it was paused
     * (projects/coordinator-evidence-queue.service.ts), when one of its turns ends. `@Optional()` for
     * the same reason as the rest of this list: what is not handed over here is still waiting on the
     * next turn end, and on the task service's tick.
     */
    @Optional() private readonly evidenceQueue?: CoordinatorEvidenceQueueService,
    /**
     * Told when a heartbeat's writes fail, so the reaper — which reads the same instance — does not
     * take that runner's silence for its death (runners/runner-presence.ts). `@Optional()` for the
     * same reason as the rest of this list; the presence row is written either way, and only the
     * reaper of a control plane built without it cannot hear about a failed one.
     */
    @Optional() private readonly presence?: RunnerPresenceService,
    /**
     * What /dl publishes, for the release a link heartbeat's answer states (runner-release-feed.ts). `@Optional()` for
     * the same reason as the rest of this list: without it, a link heartbeat states no release, and the runner asks
     * GET /runner/release over HTTPS as it always has.
     */
    @Optional() private readonly releases?: RunnerReleaseFeed,
    /**
     * Where a runner's answers about Cursor keys are kept (cursorKeyCheck, cursorKeyCheckResult). `@Optional()` for the
     * same reason as the rest of this list: a control plane built without it refuses those two answers.
     */
    @Optional() private readonly providers?: ProvidersService,
    /**
     * Where attachment bytes are kept and read (files/files.service.ts). `@Optional()` for the specs that
     * build this controller by hand; without Nest's instance it keeps them through its own, over the same
     * prisma and the same environment, so a directly-built controller stores and serves files as the
     * injected one does.
     */
    @Optional() files?: FilesService,
    @Optional() private readonly evidenceReviews?: EvidenceReviewService,
    /**
     * The owner-entered secrets a runner may hold (owner-requests/owner-secrets.service.ts), stated on every full
     * answer to a runner that declares owner-secret/v1. `@Optional()` for the same reason as the rest of this list;
     * without it the answer leaves both fields out, which states nothing.
     */
    @Optional() private readonly ownerSecrets?: OwnerSecretsService,
    /**
     * Main checkout reads and actions (workspaces/main-checkout.service.ts): the heartbeat's half of the relay and the
     * two answer routes. `@Optional()` like the rest: a control plane built without it hands none out, and the two
     * routes answer 503.
     */
    @Optional() private readonly mainCheckout?: MainCheckoutService,
    /**
     * GitHub workspaces' clones (github/github-workspace.service.ts, docs/github-workspace-design.md §5.4): the reports
     * a heartbeat brings are applied, and every full answer to a runner that declares clone-workdir/v1 lists what it is
     * to clone. `@Optional()` like the rest: without it nothing is applied and nothing is listed.
     */
    @Optional() private readonly githubWorkspaces?: GithubWorkspaceService,
    /**
     * A coordinator's handoff (projects/coordinator-handoff.service.ts): the end of its note turn is
     * settled from turnComplete. `@Optional()` like the rest: without it a note turn's end is settled
     * by the handoff sweep instead.
     */
    @Optional() private readonly coordinatorHandoffs?: CoordinatorHandoffService,
    @Optional() private readonly conditions?: ConditionsService,
    /** The browser switch, said on every reclaim as on a claim (browserClaimFields); absent in hand-built specs: off. */
    @Optional() @Inject(MANAGED_RUNNER_BROWSER_GATE) private readonly browserGate?: ManagedRunnerBrowserGate,
    @Optional() private readonly coordinatorFacts?: CoordinatorFactQueueService,
    /** Account health (docs/routing-account-health-design.md §6.3): told of every run's end; absent in hand-built specs. */
    @Optional() private readonly accountHealth?: AccountHealthService,
    /** docs/design/protected-branch-landing.md §4: the pull request door a landing waiting on GitHub is handed to. */
    @Optional() private readonly pullRequestDoor?: PullRequestDoorService,
    /** Push as me's outcomes on the workspace (docs/design/protected-branch-landing.md §5.5). */
    @Optional() private readonly pushAsMe?: PushAsMeService,
    /**
     * The managed runner runtime, for the profile a managed runner's concurrency ceiling is read from
     * (managed-runners/managed-runner-concurrency.ts). `@Optional()` like the rest: without it no ceiling is applied.
     */
    @Optional() @Inject(MANAGED_RUNNER_RUNTIME) private readonly managedRuntime?: ManagedRunnerRuntime | null,
    /** The sandbox switch, said on every reclaim as on a claim (sandboxClaimFields); absent in hand-built specs: off. */
    @Optional() @Inject(MANAGED_RUNNER_SANDBOX_GATE) private readonly sandboxGate?: ManagedRunnerSandboxGate,
  ) {
    this.files = files ?? new FilesService(prisma);
  }

  /**
   * Agent-First Landing Phase 1 (§7.2): candidate state machine & POLICY_GATE / LANDING_VERIFIER
   * end hooks. Property-injected so `RunnerApiController.length` and the trailing `managedRuntime` /
   * `sandboxGate` constructor indices remain stable for positional unit fixtures.
   */
  @Optional()
  @Inject(LandingCandidateService)
  private readonly landingCandidates?: LandingCandidateService;

  @Optional()
  @Inject(CreateRequestReceipts)
  private readonly createReceipts?: CreateRequestReceipts;

  /**
   * The guide's machine checks (docs/guide-in-ask-design.md §4.4): the heartbeat hands a waiting collection to a
   * runner that declares guide-probe/v1, and its redacted answer is stored for the person to read. Property-injected
   * for the same reason; with none, no collection is handed over.
   */
  @Optional()
  @Inject(HelpAskProbes)
  private readonly guideProbes?: HelpAskProbes;

  /** Agent-First Landing §6.4.1: a sandboxed SHELL step's sandbox, per claim. Property-injected for the same reason. */
  @Optional()
  @Inject(SandboxControl)
  private readonly sandboxControl?: SandboxControl;

  /** The preview switch, said on every reclaim as on a claim (previewClaimFields). Property-injected for the same reason. */
  @Optional()
  @Inject(MANAGED_RUNNER_PREVIEW_GATE)
  private readonly previewGate?: ManagedRunnerPreviewGate;

  /** The hosted services switch, said on every reclaim as on a claim (servicesClaimFields). Property-injected for the same reason. */
  @Optional()
  @Inject(MANAGED_RUNNER_SERVICES_GATE)
  private readonly servicesGate?: ManagedRunnerServicesGate;

  /** Hosted service lifecycle, used to verify and build server-side service confirmation cards (service-approval.ts). */
  @Optional()
  @Inject(SERVICE_LIFECYCLE)
  private readonly serviceLifecycle?: ServiceLifecycle | null;

  /** The sandboxes of this process, whose previews' mounts a Cloud runner is told (preview-mounts.ts). Property-injected for the same reason. */
  @Optional()
  @Inject(SANDBOX_RUNTIME)
  private readonly sandboxRuntime?: SandboxRuntime | null;

  private readonly files: FilesService;

  /** `orbit register` — exchange a one-time enrollment token for a runner credential. */
  @StaysOnHttps()
  @Post('register')
  async register(@Body() dto: RunnerRegisterRequest): Promise<RunnerRegisterResponse> {
    if (!dto?.enrollmentToken || !dto?.name) {
      throw new UnauthorizedException('enrollmentToken and name are required');
    }
    const enrollment = await this.prisma.enrollmentToken.findUnique({
      where: { tokenHash: sha256(dto.enrollmentToken) },
    });
    if (!enrollment) throw new UnauthorizedException('invalid enrollment token');
    if (enrollment.usedAt) throw new UnauthorizedException('enrollment token already used');
    if (enrollment.expiresAt && enrollment.expiresAt < new Date()) {
      throw new UnauthorizedException('enrollment token expired');
    }

    // One Runner for the machine, reused if it already exists. Workspaces are
    // registered separately, not here. The token is single-use.
    const ownerId = enrollment.ownerId;
    const runnerName = dto.name;
    const runnerToken = generateToken(32);
    // The directory `orbit register` ran in, when this registration says one (docs/first-workspace-contract.md §1).
    const registerDir = typeof dto.workDir === 'string' ? dto.workDir.trim() : '';
    const runnerData = {
      hostname: dto.hostname,
      labels: dto.labels ?? [],
      maxConcurrent: dto.maxConcurrent ?? 16,
      version: dto.version,
      tokenHash: sha256(runnerToken),
      // Not its status or last beat: as with a browser approval, only its own heartbeat says it is
      // there (RunnersService.approveDeviceEnrollment).
      ...(registerDir ? { registerDir } : {}),
    };
    const runner = await withTransactionRetry(this.prisma, async (tx) => {
      const now = new Date();
      if (billingEnabled()) await lockRegisteredRunnerAccount(tx, ownerId);
      // Never a managed runner: its identity and credential belong to its mapping, not to a name.
      const existing = await tx.runner.findFirst({
        where: { ownerId, name: runnerName, managedRunner: { is: null } },
        orderBy: { enrolledAt: 'desc' },
      });
      const recordLimit = billingEnabled() && !existing
        ? await checkRegisteredRunnerLimit(tx, ownerId, now)
        : false;
      const registered = existing
        ? await tx.runner.update({
            where: { id: existing.id },
            data: runnerData,
          })
        : await tx.runner.create({
            data: { ...runnerData, name: runnerName, ownerId },
          });
      if (recordLimit) await recordRegisteredRunnerLimit(tx, ownerId, registered.id);
      await tx.enrollmentToken.update({
        where: { id: enrollment.id },
        data: { usedAt: now },
      });
      await recordForTeam(tx, ownerId, () => enrollmentTokenMaker(tx, ownerId, enrollment.id), 'team.runner_registered', {
        runnerId: registered.id, name: registered.displayName || registered.name, replaced: !!existing,
      });
      return registered;
    }, loggedRetry(this.logger, 'runnerApi.register'));

    return { runnerId: runner.id, runnerToken, name: runner.name };
  }

  /**
   * `orbit register` (no token) — open a device-login session for browser approval, noting the
   * address it came from for the approval page.
   */
  @StaysOnHttps()
  @Post('device/start')
  async deviceStart(@Body() dto: DeviceStartRequest, @Req() req: Request): Promise<DeviceStartResponse> {
    if (!dto?.name) throw new BadRequestException('name is required');
    const deviceCode = generateToken(32);
    const userCode = await this.createDeviceSession(dto, deviceCode, visitorAddress(req) || null);
    return {
      deviceCode,
      userCode,
      interval: DEVICE_POLL_INTERVAL_S,
      expiresIn: DEVICE_TTL_MS / 1000,
    };
  }

  /** The CLI polls this until the user approves the session in the browser. */
  @StaysOnHttps()
  @Post('device/poll')
  @HttpCode(200)
  async devicePoll(@Body() dto: DevicePollRequest): Promise<DevicePollResponse> {
    if (!dto?.deviceCode) throw new BadRequestException('deviceCode is required');
    const session = await this.prisma.deviceEnrollment.findUnique({
      where: { deviceCodeHash: sha256(dto.deviceCode) },
    });
    if (!session) throw new NotFoundException('unknown device code');
    // A denial says so even past the ten minutes, so the CLI stops instead of timing out.
    if (session.status === 'DENIED') return { status: 'denied' };
    if (session.expiresAt < new Date()) return { status: 'expired' };
    if (session.status !== 'APPROVED' || !session.runnerId || !session.runnerToken) {
      return { status: 'pending' };
    }
    // Approved — hand the machine runner credential to the CLI exactly once, then
    // wipe the secret.
    await this.prisma.deviceEnrollment.update({
      where: { id: session.id },
      data: { runnerToken: null },
    });
    return {
      status: 'approved',
      runnerId: session.runnerId,
      runnerToken: session.runnerToken,
      name: session.name,
    };
  }

  /**
   * The replacement of §7.3 (docs/routing-account-health-design.md) for a run that ended FAILED: TasksService decides
   * whether its account refused it at admission and, within the bound, dispatches the task again. Never awaited by the
   * runner's request, and never in its way: a failure is logged.
   */
  private replaceRefusedRun(sessionId: string, notifyTaskId?: string | null): void {
    const replace = this.tasks?.replaceRefusedRun(sessionId);
    if (!replace) return;
    void replace
      .catch((error) => {
        this.logger.warn(`refused run ${sessionId} not replaced: ${(error as Error)?.message ?? error}`);
        return null;
      })
      .then(async (answer) => {
        if (answer?.ok || !notifyTaskId || !this.sessions) return;
        await deliverRunFailureToCreator(this.prisma, this.sessions, notifyTaskId, sessionId)
          .catch((error) => this.logger.warn(
            `task failure of ${notifyTaskId} not handed to its creating session: `
            + `${error instanceof Error ? error.message : error}`,
          ));
      });
  }

  /** Insert a device session, regenerating the short code on the rare collision. */
  private async createDeviceSession(dto: DeviceStartRequest, deviceCode: string, requesterIp: string | null): Promise<string> {
    const expiresAt = new Date(Date.now() + DEVICE_TTL_MS);
    for (let attempt = 0; attempt < 5; attempt++) {
      const userCode = generateUserCode();
      try {
        await this.prisma.deviceEnrollment.create({
          data: {
            deviceCodeHash: sha256(deviceCode),
            userCode,
            name: dto.name,
            hostname: dto.hostname,
            labels: dto.labels ?? [],
            maxConcurrent: dto.maxConcurrent ?? 16,
            version: dto.version,
            agents: [],
            workDir: dto.workDir,
            requesterIp,
            expiresAt,
          },
        });
        return userCode;
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') continue;
        throw e;
      }
    }
    throw new Error('could not allocate a unique user code');
  }

  /** `orbit status` — the runner's own record + derived online flag + its workspaces. */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Get('me')
  async me(
    @CurrentRunner()
    runner: {
      id: string;
      ownerId: string;
      name: string;
      status: string;
      lastHeartbeatAt: Date | null;
      version: string | null;
      labels: string[];
      maxConcurrent: number;
    },
  ) {
    // The guard read the runner's own record; its latest beat, and when it was last heard, are in its presence row.
    const beats = {
      status: runner.status,
      lastHeartbeatAt: runner.lastHeartbeatAt,
      presence: await this.prisma.runnerPresence.findUnique({
        where: { runnerId: runner.id },
        select: RUNNER_PRESENCE,
      }),
    };
    const workspaces = await this.prisma.workspace.findMany({
      where: { runnerId: runner.id, deletedAt: null },
      select: {
        id: true,
        ownerId: true,
        name: true,
        agentKey: true,
        workDir: true,
      },
      orderBy: { name: 'asc' },
    });
    // `orbit status` prints a provider per workspace, and the column is gone (migration 0088), so
    // derive it the same way every other workspace payload does rather than dropping the field —
    // a runner in the field reads it (RunnerWorkspace.Provider) and would just print nothing.
    const seeded = withProviderSeed(
      workspaces,
      await lastProviderByWorkspace(this.prisma, workspaces.map((a) => a.id)),
    );
    // The account's own only: a team this runner is added to may hold projects its person does not see.
    const runsWith = await this.workspaceRunsWith(
      runner.ownerId, workspaces.filter((a) => a.ownerId === runner.ownerId).map((a) => a.id),
    );
    return {
      id: runner.id,
      name: runner.name,
      status: runner.status,
      online: runnerIsOnline(beats),
      lastHeartbeatAt: runnerPresentAt(beats),
      version: runner.version,
      labels: runner.labels,
      maxConcurrent: runner.maxConcurrent,
      workspaces: seeded.map((a) => ({
        id: a.id,
        name: a.name,
        provider: a.provider,
        agentKey: a.agentKey ?? undefined,
        workDir: a.workDir ?? undefined,
        ...runsWith.get(a.id),
      })),
    };
  }

  /**
   * What `orbit status` says each workspace's unattended work starts on, by the resolution dispatch
   * makes (SessionsService.taskRunsWith), so the two cannot disagree: `runsWith` for a task outside any
   * project, and per open project with open work assigned here, what an unpinned task of it runs on —
   * read off one such task with its pins set aside. Absent when it could not be read: a status line,
   * never a reason to fail the call.
   */
  private async workspaceRunsWith(
    ownerId: string,
    workspaceIds: string[],
  ): Promise<Map<string, { runsWith: TaskRunsWith; projects: Array<{ id: string; title: string; runsWith: TaskRunsWith }> }>> {
    const out = new Map<string, { runsWith: TaskRunsWith; projects: Array<{ id: string; title: string; runsWith: TaskRunsWith }> }>();
    const sessions = this.sessions;
    if (!sessions || workspaceIds.length === 0) return out;
    try {
      const open = await this.prisma.task.findMany({
        where: {
          ownerId,
          assigneeId: { in: workspaceIds },
          status: { in: [TaskStatus.OPEN, TaskStatus.IN_PROGRESS] },
          project: { status: 'OPEN' },
        },
        distinct: ['assigneeId', 'projectId'],
        select: { id: true, assigneeId: true, project: { select: { id: true, title: true } } },
        orderBy: [{ assigneeId: 'asc' }, { projectId: 'asc' }],
        take: 200,
      });
      for (const workspaceId of workspaceIds) {
        const projects = [];
        for (const row of open) {
          if (row.assigneeId !== workspaceId || !row.project) continue;
          projects.push({
            id: row.project.id,
            title: row.project.title,
            runsWith: await sessions.taskRunsWith(ownerId, { id: row.id, workspaceId }),
          });
        }
        out.set(workspaceId, { runsWith: await sessions.taskRunsWith(ownerId, { workspaceId }), projects });
      }
    } catch (e) {
      this.logger.warn(`runner status: runsWith not read: ${(e as Error)?.message ?? e}`);
    }
    return out;
  }

  /** `orbit unregister` — the runner deletes itself from the control plane. */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Post('deregister')
  @HttpCode(200)
  async deregister(@CurrentRunner() runner: { id: string }) {
    await deleteRunnerWithWorkspaces(this.prisma, runner.id);
    return { ok: true };
  }

  /**
   * The Claude region check (docs/claude-region-check-contract.md §3, §4): which country this runner's Claude connection
   * to Anthropic comes out in, as Cloudflare saw this request. The runner sends it through the proxy Claude uses for
   * api.anthropic.com, so it is not part of the daemon protocol and stays on HTTPS (D14), answering while
   * RUNNER_LINK_REQUIRED is on.
   *
   * The country, and Ukraine's region, come only from CF-IPCountry and cf-region-code, and only when the hop nginx saw
   * is a proxy TRUSTED_PROXIES names (cameThroughTrustedProxy). Any other request is unknown, and so is a link call,
   * whose connection is the link's rather than Claude's. The answer is kept in runner.region, which nothing else writes
   * (recordRegionCheck), and never with an address.
   */
  @UseGuards(RunnerAuthGuard)
  @StaysOnHttps()
  @Get('region-check')
  async regionCheck(
    @CurrentRunner() runner: { id: string },
    @Req() req: Request,
    /** `1` when the check went through the proxy Claude uses; anything else is direct. */
    @Query('viaProxy') viaProxy?: string,
  ): Promise<ClaudeRegionCheckResponse> {
    const answer = regionCheckAnswer({
      trusted: !isRunnerLinkCall(req) && cameThroughTrustedProxy(req),
      country: req.headers['cf-ipcountry'],
      regionCode: req.headers['cf-region-code'],
      viaProxy: viaProxy === '1',
    });
    const region = await recordRegionCheck(this.prisma, runner.id, answer, new Date());
    // A confirmed flip is news the owner hears once (§10, board 04 "push (flip)"): the blocked check that takes
    // blockedChecks to 2. One blocked check alone is not one, and the checks after it, unknown ones included, are the
    // same flip. A connection that goes back and forth is news once a day (REGION_FLIP_QUIET_MS).
    if (region && regionFlipToAnnounce(answer.verdict, region)) void this.push.notifyClaudeRegionBlocked(runner.id, region.name);
    return answer;
  }

  private async queuedGateSnapshot(runnerId: string): Promise<Map<string, string | null> | undefined> {
    try {
      return await runnerQueuedReasons(this.prisma, runnerId);
    } catch (error) {
      this.logger.warn(`runner ${runnerId}: queued gates not read around this heartbeat (${(error as Error)?.message ?? error})`);
      return undefined;
    }
  }

  private async publishQueuedGateChanges(
    runnerId: string,
    before: ReadonlyMap<string, string | null>,
  ): Promise<void> {
    const after = await this.queuedGateSnapshot(runnerId);
    if (!after) return;
    for (const sessionId of new Set([...before.keys(), ...after.keys()])) {
      if ((before.get(sessionId) ?? null) !== (after.get(sessionId) ?? null)) {
        this.realtime.publishSessionUpdated(sessionId);
      }
    }
  }

  // A beat the link gateway forwarded is admitted in the statement that answers it (linkHeartbeat).
  @UseGuards(RunnerAuthGuard)
  @AdmitsLinkCallItself()
  @Post('heartbeat')
  async heartbeat(
    // `lastHeartbeatAt` is the runner's own record of its beats, as the guard read the row: what
    // decides whether this beat rewrites it (durableBeatDue).
    @CurrentRunner() runner: { id: string; version: string | null; lastHeartbeatAt?: Date | null },
    @Body() dto: RunnerHeartbeatRequest,
    @Headers(RUNNER_CAPABILITIES_HEADER) capabilities?: string | string[],
    @Headers(RUNNER_PROVIDERS_HEADER) providerHeader?: string,
    @Headers(RUNNER_OS_HEADER) osHeader?: string,
    /** A managed runner's authorized instance: its workload is stored and its sleep is negotiated here. */
    @CurrentManagedRunnerInstance() managedInstance?: ManagedRunnerInstance,
    /** Set when the link gateway forwarded this beat (runner-link-call.ts): presence records it as LINK. */
    @CurrentRunnerLink() link?: RunnerLinkContext,
    /** The headers a process declares, as the link gateway forwards them from its Hello. */
    @Headers() headers?: Record<string, string | string[] | undefined>,
  ): Promise<RunnerHeartbeatResponse & { linkHints?: RunnerLinkHints }> {
    if (link?.admission) {
      return this.linkHeartbeat(runner.id, dto, { capabilities, providerHeader, osHeader, all: headers ?? {} }, link, link.admission);
    }
    return this.reconcileHeartbeat(runner, dto, capabilities, providerHeader, osHeader, managedInstance, link);
  }

  /**
   * A heartbeat the link gateway forwarded, which RunnerAuthGuard left to this route to admit (AdmitsLinkCallItself):
   * admitted, recorded in runner_presence and read in one statement, then answered from that statement unless
   * something says the beat must reconcile in full (link-heartbeat.ts). The body's own refusals come first, as the
   * full reconcile makes them, so a refused body writes nothing.
   */
  private async linkHeartbeat(
    runnerId: string,
    dto: RunnerHeartbeatRequest,
    headers: { capabilities?: string | string[]; providerHeader?: string; osHeader?: string; all: Record<string, string | string[] | undefined> },
    link: RunnerLinkContext,
    admission: NonNullable<RunnerLinkContext['admission']>,
  ): Promise<RunnerHeartbeatResponse & { linkHints?: RunnerLinkHints }> {
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    if ((dto?.supervisedSessionIds?.length ?? 0) > MAX_SUPERVISED_SESSIONS) {
      throw new BadRequestException('too many supervised session IDs');
    }
    const supervised = leaseOwner
      ? [...new Set((dto?.supervisedSessionIds ?? []).map((id) => parseSupervisedSessionId(id)))]
      : [];
    const named = [
      ...new Set(
        [
          ...(dto?.supervisedSessionIds ?? []),
          ...(dto?.sessions ?? []).map((s) => s?.sessionId),
          ...(dto?.expiredCommitErrors ?? []).map((e) => e?.sessionId),
        ]
          .filter((id): id is string => typeof id === 'string' && SESSION_ID_RE.test(id))
          .map((id) => id.toLowerCase()),
      ),
    ];
    const digests = linkBeatDigests(dto, { capabilities: headers.capabilities, providers: headers.providerHeader, os: headers.osHeader });
    const queuedSubagentRunIds = sanitizeQueuedSubagentRunIds(dto?.queuedSubagentRunIds);
    let row: LinkBeatRow | null;
    try {
      row = await readLinkBeat(this.prisma, {
        runnerId,
        ownerId: admission.ownerId,
        credential: admission.credential,
        processId: leaseOwner,
        gatewayId: link.gatewayId ?? null,
        namedSessionIds: named,
        supervisedSessionIds: supervised,
        planUsageDigest: digests.facts.planUsage ?? null,
        resources: sanitizeRunnerResources(dto?.resources),
        backgroundJobSessionIds: sanitizeBackgroundJobSessionIds(dto?.backgroundJobSessionIds),
        subagentSlots: sanitizeSubagentSlots(dto?.subagentSlots),
        queuedSubagentRunIds,
      });
    } catch (error) {
      // Nothing recorded this beat: the reaper must not read the silence it leaves as the runner's.
      this.presence?.beatNotRecorded(error);
      throw error;
    }
    if (!row || !row.credentialHeld) throw runnerLinkTokenRevoked();
    if (row.ownerDisabled) throw accountDisabled();
    this.notifySubagentQueueChanged(row.prevQueuedSubagentRunIds ?? [], queuedSubagentRunIds);
    if (row.managed) {
      // A managed runner is admitted with its instance, as RunnerAuthGuard admits it, and reconciles in full.
      const admitted = await readAdmittedLinkRunner(this.prisma, { runnerId, credential: admission.credential });
      const instance = await authorizeManagedRunnerInstance(this.prisma, admitted.id, headers.all);
      countLinkHeartbeatFull('MANAGED');
      return this.reconcileHeartbeat(admitted, dto, headers.capabilities, headers.providerHeader, headers.osHeader, instance, link);
    }
    if (row.landingNamed) assertEngineSessionRow({ sessionKind: 'LANDING' });
    await this.recordExecuting(runnerId, leaseOwner, dto);
    let verdict = linkBeatVerdict(runnerId, row, digests, supervised.length);
    let unwritable = false;
    if (verdict.answer === 'REPORT') {
      // A beat whose checkout report changed is written here, not by the full reconcile: read what it overwrites, so
      // the owner's clients are told which workspaces' checkouts moved, as reconcileHeartbeat tells them.
      const reposChanged = verdict.reports.includes('repos') && dto?.repos != null;
      const priorRepoHealth = reposChanged
        ? (await this.prisma.runner.findUnique({ where: { id: runnerId }, select: { repoHealth: true } }))?.repoHealth
        : undefined;
      try {
        const written = await writeLinkBeatReports(this.prisma, {
          runnerId,
          leaseOwner,
          dto,
          reports: verdict.reports,
          digests,
          storedFacts: readFactsHash(row.factsHash) ?? {},
          storedPlanUsage: row.planUsage,
          now: new Date(),
        });
        // A probed workspace an N-1 replica wrote around its machine row (docs/workspace-machines-design.md §3.3).
        if (written.machineDrift.length > 0) await reconcileMachineDrift(this.prisma, written.machineDrift);
        // The plan usage it overwrote was read with the beat (planUsageRead): a plan that changed makes trials due.
        if (written.planUsageStored && row.planUsageRead && verdict.reports.includes('planUsage')) {
          await this.makePlanChangeTrialsDue(runnerId, admission.ownerId, row.planUsage, dto?.planUsage);
        }
        for (const sessionId of written.diskHoldChangedSessions) {
          this.realtime.publishSessionUpdated(sessionId);
        }
        if (reposChanged) {
          await this.announceRepoHealth(runnerId, workspacesWithChangedRepoHealth(priorRepoHealth, sanitizeRunnerRepoHealth(dto.repos) ?? []));
        }
      } catch (error) {
        if (!(error instanceof LinkReportUnwritable)) throw error;
        // What one statement cannot write, the full reconcile writes, and refuses, as an HTTPS beat does.
        verdict = { answer: 'FULL', reason: 'INPUTS' };
        unwritable = true;
      }
    }
    if (verdict.answer === 'FULL') countLinkHeartbeatFull(unwritable ? 'REPORT_UNWRITABLE' : verdict.reason);
    else if (verdict.answer === 'REPORT') countLinkHeartbeatReport(verdict.reports);
    else countLinkHeartbeatQuiet();
    if (verdict.answer !== 'FULL') {
      // Whichever apiserver process holds them (cursor-key-check-relay.ts): the gateway forwards a beat to any.
      const cursorKeyChecks = await cursorKeyCheckRelay.takeAnywhere(runnerId);
      return quietHeartbeatAnswer(row, {
        cursorKeyChecks, linkHints: this.linkHintsOf(runnerId, row, supervised, dto?.version || row.runnerVersion), draining: dto?.draining === true,
        sessionRelease: sessionReleaseOffered(),
      });
    }
    // The full reconcile reads the runner row the guard would have read; the beat statement admitted it.
    const current = await this.prisma.runner.findUnique({ where: { id: runnerId } });
    if (!current) throw runnerLinkTokenRevoked();
    return this.reconcileHeartbeat(current, dto, headers.capabilities, headers.providerHeader, headers.osHeader, undefined, link, {
      row,
      digests,
    });
  }

  /**
   * What the beat states is executing in each session the process supervises, replacing those sessions' inferred sets
   * (runners/runner-executing-sets.ts); nothing for a beat that carries none. Advisory, as the background-job holders
   * are: a write that fails leaves the sets as they were, and the next beat states them again.
   */
  private async recordExecuting(runnerId: string, leaseOwner: string | null, dto: RunnerHeartbeatRequest): Promise<void> {
    const entries = sanitizeExecuting(dto?.executing);
    if (!entries) return;
    try {
      const moved = await replaceExecutingSets(this.prisma, { runnerId, leaseOwner, entries, statedAt: executingStatedAt(dto?.executingAt) });
      for (const sessionId of moved) this.realtime.publishSessionUpdated(sessionId);
      // A beat that took the last job off a session is a wait that ended with no turn to say so: the acceptance
      // round a completion held back for it is owed now (tasks/acceptance-after-wait.ts), and the check reads the
      // rest itself, so a session whose beat moved something else answers nothing.
      for (const sessionId of moved) await this.queueAcceptanceAfterLastWait(sessionId);
    } catch (error) {
      this.logger.warn(`runner ${runnerId}: executing sets not recorded this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
  }

  /**
   * When a runner's FIFO SubAgent queue membership or order moved, nudge the parent sessions owning any
   * affected run so focused viewers re-read GET /sessions/:id/subagents without waiting for the next event.
   */
  private notifySubagentQueueChanged(prev: readonly string[], next: readonly string[]): void {
    if (prev.length === next.length && prev.every((id, i) => id === next[i])) return;
    const affected = [...new Set([...prev, ...next])];
    if (affected.length === 0 || !this.prisma.subagentRun?.findMany) return;
    void this.prisma.subagentRun.findMany({
      where: { id: { in: affected } },
      select: { sessionId: true },
    }).then((rows) => {
      for (const sessionId of new Set(rows.map((r) => r.sessionId))) {
        this.realtime.publishQueuedTurnsChanged(sessionId);
      }
    }).catch(() => undefined);
  }

  /** What a link heartbeat's answer says waits for the runner: the beat statement's HintState, and this process's own. */
  private linkHintsOf(runnerId: string, row: LinkBeatRow, supervised: readonly string[], runnerVersion?: string | null): RunnerLinkHints {
    const watchers = this.realtime.linkWatchersOf(supervised);
    const release = this.releases?.assignedTo(runnerId, {
      acceptBetaUpdates: row.acceptBetaUpdates === true,
      runnerVersion: runnerVersion ?? row.runnerVersion ?? null,
    });
    return { ...runnerLinkHintsOf(row), ...(watchers ? { watchers } : {}), ...(release ? { release } : {}) };
  }

  /**
   * The full reconcile: what every HTTPS heartbeat does, and what a link heartbeat does when linkHeartbeat says so.
   * With `linkBeat` the beat statement has already admitted the caller, refused a landing session and written its
   * presence row, so this does neither again; it leaves the runner row as it is when nothing written there changed
   * (only its own record of the beat, when that is due); and it records what it covered (recordLinkReconcile).
   */
  /**
   * The plan usage stored for `runnerId` before a heartbeat overwrites it, while the runner has a blocked account
   * (account_health); undefined otherwise, when no plan change could make a trial due, and when the read fails: the
   * heartbeat is never in its way.
   */
  private async planUsageUnderBlock(runnerId: string): Promise<unknown> {
    try {
      const blocked = await this.prisma.accountHealth.findFirst({
        where: { runnerId, clearedAt: null, state: 'BLOCKED' }, select: { id: true },
      });
      if (!blocked) return undefined;
      return (await this.prisma.runner.findUnique({ where: { id: runnerId }, select: { planUsage: true } }))?.planUsage ?? null;
    } catch (error) {
      this.logger.warn(`runner ${runnerId}: plan usage before this heartbeat not read: ${(error as Error)?.message ?? error}`);
      return undefined;
    }
  }

  /**
   * To each workspace's own account, which on a member's runner may be a team it is added to. The runner names the
   * workspaces, so only those with a machine on it are told. Never in the heartbeat's way.
   */
  private async announceRepoHealth(runnerId: string, workspaceIds: string[]): Promise<void> {
    if (workspaceIds.length === 0) return;
    const rows = await this.prisma.workspace.findMany({
      where: { id: { in: workspaceIds }, machines: { some: { runnerId, deletedAt: null } } }, select: { id: true, ownerId: true },
    }).catch((error: Error) => {
      this.logger.warn(`repo health not announced: ${error.message}`);
      return [];
    });
    for (const { id, ownerId } of rows) this.realtime.publishWorkspaceRepoHealthChanged(ownerId, id);
  }

  /**
   * §6.3 of docs/routing-account-health-design.md: a usage reading whose plan differs from the last one may be the
   * owner's fix for a block on that account (changedPlans), so its trial is due now, as after a fresh sign-in. The
   * ladder is kept. Never in the heartbeat's way: a failure is logged.
   */
  private async makePlanChangeTrialsDue(runnerId: string, ownerId: string, before: unknown, after: unknown): Promise<void> {
    try {
      for (const { engine, account } of changedPlans(before, after)) {
        await makeTrialDue(this.prisma, ownerId, { runnerId, engine, account });
      }
    } catch (error) {
      this.logger.warn(`runner ${runnerId}: trials not made due after a plan change: ${(error as Error)?.message ?? error}`);
    }
  }

  private async reconcileHeartbeat(
    runner: { id: string; version: string | null; lastHeartbeatAt?: Date | null },
    dto: RunnerHeartbeatRequest,
    capabilities?: string | string[],
    providerHeader?: string,
    osHeader?: string,
    managedInstance?: ManagedRunnerInstance,
    link?: RunnerLinkContext,
    linkBeat?: { row: LinkBeatRow; digests: LinkBeatDigests },
  ): Promise<RunnerHeartbeatResponse & { linkHints?: RunnerLinkHints }> {
    const heartbeatLeaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    // Idle sleep (managed-runners/managed-runner-sleep.ts), only for an authorized managed instance
    // while the switch is on. Its report is stored as sent, or as NULL when it sends none: a runner
    // that stops reporting is one nothing may put to sleep. Every other runner's row is left alone.
    const managedSleepOn = !!managedInstance && this.managedGate?.enabled === true;
    const managedWorkload = managedSleepOn ? sanitizeManagedWorkload(dto?.managedWorkload) : null;
    const beatAt = new Date();
    const reportedCapabilities = parseRunnerCapabilities(capabilities);
    if ((dto?.supervisedSessionIds?.length ?? 0) > MAX_SUPERVISED_SESSIONS) {
      throw new BadRequestException('too many supervised session IDs');
    }
    const supervisedSessionIds = heartbeatLeaseOwner
      ? [
          ...new Set(
            (dto?.supervisedSessionIds ?? []).map((id) => parseSupervisedSessionId(id)),
          ),
        ]
      : [];
    // The three session ids this body may carry. None of them may name a LANDING row: the platform
    // drives those and no runner hosts, reports on or changes one (§2.9 LS6). Checked before the
    // runner row and any session row is written, so a body naming one changes nothing at all. The
    // raw field is read rather than the parsed one: a heartbeat without a lease owner ignores the
    // field downstream, but naming a landing in it is still refused.
    if (!linkBeat) {
      await this.assertNoLandingSessionNamed([
        ...(dto?.supervisedSessionIds ?? []),
        ...(dto?.sessions ?? []).map((s) => s?.sessionId),
        ...(dto?.expiredCommitErrors ?? []).map((e) => e?.sessionId),
      ], (runner as { ownerId?: string }).ownerId);
    }
    // Disk probes and Cloud Runner memory readings can change a hold without touching the Session row.
    // Quiet/report link beats handle disk-hold flips inside writeLinkBeatReports (and non-managed runners
    // have no memory gate); full reconciles (HTTPS, managed runners, FULL link beats) snapshot here.
    const gates = dto?.resources != null || (dto?.agentDirProbes?.length ?? 0) > 0
      ? await this.queuedGateSnapshot(runner.id)
      : undefined;
    try {
      // The reports a link beat's full reconcile could not write, which it leaves unrecorded for the next beat to write.
    const unwritten = new Set<HeartbeatFactKind>();
    const reportedEngines = dto?.engines == null ? null : (sanitizeRunnerEngines(dto.engines) ?? []);
    // Whether each engine is signed in, as the runner list says it: an engine whose Default the owner
    // removed from Orbit is signed in or out by the accounts that remain (usedRunnerEngines), so the
    // Default nobody uses signing out is no news. Read off the row this runner authenticated with.
    const defaultRemoved = (runner as { defaultRemoved?: unknown }).defaultRemoved;
    const signInsOf = (engines: unknown) => usedRunnerEngines({ engines, accountNames: null, defaultRemoved });
    const signIns = reportedEngines && signInsOf(reportedEngines);
    // Read the engine health this heartbeat is about to overwrite, but only when the incoming
    // report actually claims a signed-out engine — otherwise there is no transition to find and
    // every beat would pay for the lookup.
    const priorEngines = signIns?.some((e) => e.installed && engineSignIn(e) === 'no')
      ? signInsOf(
          (
            await this.prisma.runner.findUnique({
              where: { id: runner.id },
              select: { engines: true },
            })
          )?.engines,
        )
      : null;
    // §6.3 of docs/routing-account-health-design.md: an engine newly signed in may be the fix for a block on it, so its
    // trial is due now. The engines as they stood before this beat, read only while this runner has a blocked account
    // and the beat reports an engine signed in: one indexed read otherwise.
    const ownerOfRunner = (runner as { ownerId?: string }).ownerId;
    const healthPriorEngines = ownerOfRunner && signIns?.some((e) => e.installed && e.auth === 'yes')
      && (await this.prisma.accountHealth.findFirst({
        where: { runnerId: runner.id, clearedAt: null, state: 'BLOCKED' }, select: { id: true },
      }))
      ? priorEngines ?? signInsOf((await this.prisma.runner.findUnique({ where: { id: runner.id }, select: { engines: true } }))?.engines)
      : null;
    // The beat is two writes, in this order: the runner row — what this heartbeat reports, and the
    // runner's own record of its beats once that is RUNNER_DURABLE_BEAT_EVERY_MS old — then its
    // presence row (runners/runner-presence.ts), which every reading of "online" asks. Presence
    // follows the row, so a beat whose report the database refused is not heard, as when the beat was
    // one column of that one write. Either failing is told to the presence service before the error
    // reaches the runner: the reaper must not read the silence it leaves as the runner's.
    // A link beat's presence row was written by the beat statement before any of this: its silence is not in question.
    const beatLost = (error: unknown): never => {
      if (!linkBeat) this.presence?.beatNotRecorded(error);
      throw error;
    };
    // A link beat's full reconcile leaves the runner row as it is when nothing the heartbeat writes there changed
    // since the last write: only the runner's own record of its beats, once that is due (link-heartbeat.ts).
    const storedFacts = linkBeat ? readFactsHash(linkBeat.row.factsHash) : null;
    const runnerRowUnchanged = !!linkBeat && !!storedFacts && !managedSleepOn
      && RUNNER_ROW_FACTS.every((kind) => storedFacts[kind] === linkBeat.digests.facts[kind]);
    // The checkout health this beat overwrites, read only when it reports one and the row is written: a change is told
    // to the owner's clients below, which is how a Main checkout bar follows an action without a reload.
    const priorRepoHealth =
      dto?.repos != null && !runnerRowUnchanged
        ? 'repoHealth' in runner
          ? (runner as { repoHealth?: unknown }).repoHealth
          : (await this.prisma.runner.findUnique({ where: { id: runner.id }, select: { repoHealth: true } }))?.repoHealth
        : undefined;
    const updated = runnerRowUnchanged
      ? durableBeatDue(runner.lastHeartbeatAt, beatAt)
        ? await this.prisma.runner.update({ where: { id: runner.id }, data: { lastHeartbeatAt: beatAt } }).catch(beatLost)
        : (runner as Runner)
      : await this.prisma.runner.update({
      where: { id: runner.id },
      data: {
        status: dto?.status ?? 'ONLINE',
        version: dto?.version ?? runner.version ?? undefined,
        lastHeartbeatAt: durableBeatDue(runner.lastHeartbeatAt, beatAt) ? beatAt : undefined,
        // Refresh the `/` autocomplete catalog; older runners omit these (leave as-is).
        // Cast: a typed interface[] isn't structurally an InputJsonValue (no index sig).
        // Stripped (see strip-nul): these are read off the machine's disk — a command or skill
        // file that turns out to be binary would otherwise fail every heartbeat this runner
        // sends, and a runner that cannot heartbeat goes OFFLINE and stays there.
        availableCommands: stripNul(dto?.commands ?? undefined) as Prisma.InputJsonValue | undefined,
        availableSkills: stripNul(dto?.skills ?? undefined) as Prisma.InputJsonValue | undefined,
        // Runtime model catalog; older runners omit it (leave as-is).
        modelCatalog: stripNul(dto?.modelCatalog ?? undefined) as Prisma.InputJsonValue | undefined,
        // Capabilities belong to THIS authenticated process heartbeat, not to the machine forever.
        // Omission is an old/downgraded process and clears the prior process's declaration; keeping
        // the stale snapshot could admit CURRENT_WORK that the poller now owning the lease cannot
        // acknowledge. Inbox dequeue rechecks the request header as the second fence. The OS the
        // process names rides the same snapshot (runner-platform.ts).
        capabilities: withRunnerTools(
          withRunnerOs(withProviderDeclarations(reportedCapabilities ?? [], providerHeader), osHeader), dto?.hostTools),
        capabilitiesReportedAt: new Date(),
        // What Codex rate-limit reset admission reads about the process sending this heartbeat
        // (docs/codex-rate-limit-reset-contract.md §4). Overwritten every beat, so a runner too old
        // to send a leaseOwner or a draining flag writes NULL: no active lease, not draining.
        heartbeatLeaseOwner,
        heartbeatDraining: typeof dto?.draining === 'boolean' ? dto.draining : null,
        // Per-engine health for Infrastructure. Sanitized on the way in as well as out, so a
        // malformed report can't be stored as a claim about this machine; an older runner omits
        // the field entirely and keeps whatever was last known.
        engines:
          reportedEngines == null
            ? undefined
            : (reportedEngines as unknown as Prisma.InputJsonValue),
        // Whether that process is root, which withdraws Bypass on this machine (see
        // ROOT_REFUSED_PERMISSION_MODES). Omitted by a runner too old to report it, which keeps
        // the stored value — NULL there means "never told us" and stays unrestricted.
        runsAsRoot: dto?.runsAsRoot ?? undefined,
        // Where this runner's updates of itself stand. Written by every beat, and as NULL when the
        // beat omits it: unlike `engines` or `repos`, absence is not "no news" but a binary that
        // does not report it — an older release, or one a rollback put back — and the state a
        // newer binary reported must not outlive it. A report this server can't read is NULL too.
        selfUpdate:
          (sanitizeRunnerSelfUpdate(dto?.selfUpdate) as unknown as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
        // The managed runner browser (managed-runners/browser-state.ts), with this beat's time. Written by every beat,
        // to NULL when it omits it, like selfUpdate: absence is a runner with no browser, not "no news".
        browserState: (storedBrowserState(dto?.browser, beatAt) as unknown as Prisma.InputJsonValue | null) ?? Prisma.DbNull,
        // The directory this machine clones into, under which a workspace created from a git URL
        // gets its checkout. An empty string is treated as no report, exactly like the omission an
        // older runner sends: NULL here means "this machine never told us where it clones", and
        // the answer to that is to leave it off the clone targets — not to store a root nobody
        // named and then write a checkout to it.
        reposRoot: dto?.reposRoot || undefined,
        // Runtime-owned default snapshot. Omission means an older runner and preserves the
        // previous value; an explicit {} clears stale values so catalog/static fallback applies.
        runtimeDefaultModels:
          dto?.runtimeDefaultModels == null
            ? undefined
            : (sanitizeRuntimeDefaultModels(dto.runtimeDefaultModels) as Prisma.InputJsonValue),
        // State of the shared checkouts this machine's workspaces work in, so the UI can warn once
        // that a wedged checkout is blocking every merge here. Omitted by older runners (keep the
        // last snapshot); sanitized in as well as out, since it drives a claim about a machine.
        repoHealth:
          dto?.repos == null
            ? undefined
            : ((sanitizeRunnerRepoHealth(dto.repos) ?? []) as unknown as Prisma.InputJsonValue),
        ...(managedSleepOn
          ? {
            managedWorkload: managedWorkload
              ? (storedWorkloadFor(managedWorkload, managedInstance!, dto?.draining === true, beatAt) as unknown as Prisma.InputJsonValue)
              : Prisma.DbNull,
          }
          : {}),
      },
    }).catch(beatLost);
    if (dto?.repos != null && !runnerRowUnchanged) {
      // Advisory like every realtime nudge: a dropped one leaves the bar to the next read of the workspace list.
      await this.announceRepoHealth(runner.id, workspacesWithChangedRepoHealth(priorRepoHealth, updated.repoHealth));
    }
    // Heard over HTTPS, or forwarded by the link gateway: either way this beat sent its facts in full
    // above, so none of the hashes a link heartbeat may carry instead. A forwarded beat names the gateway
    // node holding the connection (X-Orbit-Link-Gateway-Id). A link beat the beat statement recorded is
    // not recorded twice.
    if (!linkBeat) {
      // Advisory like the reading below: a read that fails keeps none, and the list counts turns alone until the next beat.
      const backgroundJobSessionIds = await ownBackgroundJobSessionIds(
        this.prisma, runner.id, sanitizeBackgroundJobSessionIds(dto?.backgroundJobSessionIds),
      ).catch(() => []);
      const queuedSubagentRunIds = await ownQueuedSubagentRunIds(
        this.prisma, runner.id, sanitizeQueuedSubagentRunIds(dto?.queuedSubagentRunIds),
      ).catch(() => []);
      const prevPresence = this.prisma.runnerPresence?.findUnique
        ? await this.prisma.runnerPresence.findUnique({
            where: { runnerId: runner.id },
            select: { queuedSubagentRunIds: true },
          }).catch(() => null)
        : null;
      await recordRunnerBeat(this.prisma, {
        runnerId: runner.id,
        processId: heartbeatLeaseOwner,
        gatewayId: link?.gatewayId ?? null,
        linkState: link ? 'LINK' : 'HTTP',
        backgroundJobSessionIds,
        subagentSlots: sanitizeSubagentSlots(dto?.subagentSlots),
        queuedSubagentRunIds,
        at: beatAt,
      }).catch(beatLost);
      this.notifySubagentQueueChanged(prevPresence?.queuedSubagentRunIds ?? [], queuedSubagentRunIds);
      await this.recordExecuting(runner.id, heartbeatLeaseOwner, dto);
      // The machine's reading, on the row the beat just wrote. Advisory: a reading lost is the page's dash until the next.
      const resources = sanitizeRunnerResources(dto?.resources);
      if (resources) {
        await recordRunnerResources(this.prisma, runner.id, resources).catch((error) =>
          this.logger.warn(`runner ${runner.id}: resources not recorded this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`),
        );
      }
    }
    // Whether this instance's mapping is draining to sleep, and what it is told about it. Advisory
    // like the relays below: a read that fails hands out this beat's work as usual, and the instance,
    // busy, then declines the sleep it would have been asked for.
    let managedBeat: ManagedHeartbeatAnswer = { draining: false };
    if (managedSleepOn) {
      try {
        managedBeat = await managedRunnerHeartbeat(this.prisma, managedInstance!, managedWorkload, beatAt);
        // This beat, recorded above, is what a STARTING mapping waits for to be READY: the manager looks now, not
        // up to a poll interval later (lifecycle.pollIntervalSeconds). Another replica's manager finds it at its next pass.
        if (managedBeat.starting && this.managedRuntime?.available) this.managedRuntime.worker.kick();
      } catch (error) {
        // Until the mapping can be read again, keep the safe startup concurrency.
        managedBeat.concurrencyCap = 1;
        this.logger.warn(`runner ${runner.id}: managed sleep state not read this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
      }
    }
    // What a managed instance is told of its storage (managed-runners/managed-runner-storage.ts): on Docker the
    // volume's budget as the channel last measured it, and the floor, which defaults to a quarter of the volume when
    // the owner set none. Like idle sleep, only while the switch is on: off, management is frozen, and a measurement
    // nothing renews would hide everything written since. A read that fails answers as for any other runner, and
    // the next beat says it again.
    let managedStorage: ManagedRunnerStorage | null = null;
    if (managedSleepOn) {
      try {
        managedStorage = await readManagedRunnerStorage(this.prisma, managedInstance!, updated.minFreeDiskMb);
      } catch (error) {
        this.logger.warn(`runner ${runner.id}: managed storage not read this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
      }
    }
    // A process draining by itself, or a managed instance its manager is draining to sleep, is handed
    // no new heartbeat work: it stays queued for the next instance, or for this one once the drain is
    // called off.
    const draining = dto?.draining === true || managedBeat.draining;
    // Latest provider plan-usage snapshot; older runners omit it (leave as-is). Written on its own by
    // compare-and-set, so the Codex reset block in it only moves forwards: a block relayed by another
    // process, an older read, an old process or a late heartbeat never takes a newer one back.
    let planUsageStored = true;
    // A link beat's full reconcile leaves a plan usage the runner reported unchanged where it is: its compare-and-set
    // would rewrite the runner row with the value it holds (link-heartbeat.ts).
    const planUsageUnchanged = !!linkBeat && !!storedFacts && storedFacts.planUsage === linkBeat.digests.facts.planUsage;
    if (dto?.planUsage != null && !planUsageUnchanged) {
      planUsageStored = false;
      // What it overwrites, for a plan that changed (makePlanChangeTrialsDue): read only while this runner has a
      // blocked account, one indexed read otherwise.
      const planUsageBefore = ownerOfRunner ? await this.planUsageUnderBlock(runner.id) : undefined;
      try {
        planUsageStored = await storeHeartbeatPlanUsage(this.prisma, runner.id, dto.planUsage, heartbeatLeaseOwner);
        if (!planUsageStored) {
          this.logger.warn(`runner ${runner.id}: planUsage not stored after ${PLAN_USAGE_CAS_ATTEMPTS} compare-and-set attempts; the next heartbeat reports it again`);
        } else if (planUsageBefore !== undefined) {
          await this.makePlanChangeTrialsDue(runner.id, ownerOfRunner!, planUsageBefore, dto.planUsage);
        }
      } catch (error) {
        // Advisory telemetry, like the live diffs below: never fail the heartbeat for it.
        this.logger.warn(`runner ${runner.id}: planUsage not stored (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
      }
      if (!planUsageStored) unwritten.add('planUsage');
    }
    // Codex rate-limit reset (docs/codex-rate-limit-reset-contract.md §6.2, §6.5): this runner's active
    // operations expired, settled, claimed or redelivered for the process THIS heartbeat speaks for —
    // its leaseOwner, its draining flag and the capabilities its own header declared — against the block
    // the compare-and-set above left stored. A renewed claim also acknowledges the usage report to a
    // reset waiting to finish its refresh, so a failed store must wait for the next heartbeat. Old
    // runners without usage still run it, so their deadlines settle. On its own try, so a failure here
    // costs only the reset step, which the next heartbeat hands over again from the row.
    let codexRateLimitResetRequest: RunnerHeartbeatResponse['codexRateLimitResetRequest'];
    try {
      if (planUsageStored) {
        codexRateLimitResetRequest = await dispatchCodexResetCommand(this.prisma, {
          runnerId: runner.id,
          leaseOwner: heartbeatLeaseOwner,
          draining,
          capabilities: reportedCapabilities,
        });
      }
    } catch (error) {
      this.logger.warn(`runner ${runner.id}: codex reset relay skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
    // The platform's own git work, claimed the same way and for the same reason: the claim is a
    // compare-and-set on a row, so a job named here is already RUNNING and is nobody else's to take
    // (contract §2.3 J-T2). On its own try, like the relay above — a failure costs this beat's jobs:
    // one still queued is claimed by a later beat, and one this beat had already claimed is handed
    // to this process again once its lease has run out without a report (J-T3a).
    let integrationJobs: RunnerHeartbeatResponse['integrationJobs'];
    try {
      const claimed = (await this.integrationJobs?.dispatch({
        runnerId: runner.id,
        leaseOwner: heartbeatLeaseOwner,
        draining,
        capabilities: reportedCapabilities,
      })) ?? [];
      if (claimed.length > 0) integrationJobs = claimed;
    } catch (error) {
      this.logger.warn(`runner ${runner.id}: integration jobs skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
    const sessionMoveRequests = heartbeatLeaseOwner && reportedCapabilities?.includes(SESSION_MACHINE_MOVE_V1)
      ? await sessionMoveHeartbeat(this.prisma, runner.id, heartbeatLeaseOwner, dto?.sessionMoveResults, draining)
      : [];
    // The repository operations this process has just claimed (contract `repoOps`, design §7). The
    // same shape as the integration queue above and for the same reason — the claim is a
    // compare-and-set on a row, so an operation named here is already RUNNING and is nobody else's —
    // and on its own try, so a failure costs this beat's operations and not the heartbeat itself.
    // Main checkout reads and actions (docs/main-checkout-git-contract.md §10), claimed once each, the same way and
    // on their own try: a failure costs this beat's requests, which a later beat claims while they have not expired.
    let mainCheckoutRequests: RunnerHeartbeatResponse['mainCheckoutRequests'];
    try {
      const claimed = (await this.mainCheckout?.dispatch({
        runnerId: runner.id,
        capabilities: reportedCapabilities,
        draining,
      })) ?? [];
      if (claimed.length > 0) mainCheckoutRequests = claimed;
    } catch (error) {
      this.logger.warn(`runner ${runner.id}: main checkout requests skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
    let wikiRepoOps: RunnerHeartbeatResponse['wikiRepoOps'];
    try {
      const claimed = (await this.wikiRepoOps?.dispatch({
        runnerId: runner.id,
        leaseOwner: heartbeatLeaseOwner,
        draining,
        capabilities: reportedCapabilities,
      })) ?? [];
      if (claimed.length > 0) wikiRepoOps = claimed;
    } catch (error) {
      this.logger.warn(`runner ${runner.id}: repository operations skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
    // Remote SubAgent runs this runner is the target of (docs/subagent-design.md §10.2, §10.3): the ones to claim —
    // none to a draining process, whose successor takes them — and the claimed ones whose parent stopped or ended.
    // Reads only, on its own try: a failure costs this beat's lists, and the next beat lists them again.
    let remoteSubagents: Awaited<ReturnType<typeof remoteSubagentHeartbeat>> = { remoteSubagentRuns: [], stopSubagentRunIds: [] };
    try {
      remoteSubagents = await remoteSubagentHeartbeat(this.prisma, runner.id);
    } catch (error) {
      this.logger.warn(`runner ${runner.id}: remote SubAgent runs skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
    // The bg_run jobs the owner asked to stop from the app, listed while each still runs; only to a runner that
    // carries them out (BG_OWNER_STOP_V1), which the stop route already refuses to queue for any other.
    let stopBackgroundJobs: BackgroundJobStopCommand[] = [];
    if (runnerSupportsCapability(capabilities, BG_OWNER_STOP_V1)) {
      try {
        stopBackgroundJobs = await backgroundJobStopsFor(this.prisma, runner.id);
      } catch (error) {
        this.logger.warn(`runner ${runner.id}: background job stops skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
      }
    }
    // The previews of this runner's sessions that are to have their files, with what it answered to the last list taken
    // first (preview-mounts.ts). The whole list, an empty one too, and only to a Cloud runner that declares
    // preview-mount/v1. A read that failed sends none: the runner takes no list for "no change", and an empty one for
    // "none is wanted".
    let previewMounts: PreviewMount[] | undefined;
    if (managedInstance && ownerOfRunner && this.sandboxRuntime && runnerSupportsCapability(capabilities, PREVIEW_MOUNT_V1)) {
      const reader = { id: runner.id, ownerId: ownerOfRunner };
      try {
        for (const { sandboxId, reason } of await takePreviewMountRefusals(this.prisma, reader, dto?.previewMountRefusals)) {
          this.logger.log(`runner ${runner.id}: sandbox ${sandboxId} has its preview without its session's files (${reason})`);
          void this.sandboxRuntime.lifecycle.previews.startReady(sandboxId);
        }
      } catch (error) {
        this.logger.warn(`runner ${runner.id}: preview mount refusals not taken this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
      }
      try {
        previewMounts = await previewMountsFor(this.prisma, this.sandboxRuntime.lifecycle.previewMounts, reader, new Date());
      } catch (error) {
        this.logger.warn(`runner ${runner.id}: preview mounts skipped this heartbeat (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
      }
    }
    // An engine that was signed in and now isn't: tell the owner while it is still news, rather
    // than letting them find out from the next session that refuses to start. Only the yes -> no
    // edge counts — 'unknown' means the probe couldn't answer, which is not a claim of a sign-out,
    // and an engine that was already signed out was reported last beat too. Signed in means any of
    // its accounts (engineSignIn): Default signing out while another account is still signed in is
    // no news, and the last account signing out is, once.
    if (priorEngines) {
      for (const current of signIns ?? []) {
        if (!current.installed || engineSignIn(current) !== 'no') continue;
        if (!isLoginEngine(current.engine)) continue;
        const was = priorEngines.find((prior) => prior.engine === current.engine);
        if (!was || engineSignIn(was) !== 'yes') continue;
        // A runner signing Antigravity into another Google account sets the one it had aside until
        // that attempt ends, so its probe reads `no` mid-sign-in — not news to whoever is signing in.
        if (current.engine === 'antigravity' && antigravitySignInUnderWay(updated)) continue;
        void this.push.notifyEngineSignedOut(runner.id, current.engine);
      }
    }
    if (healthPriorEngines && ownerOfRunner) {
      for (const current of signIns ?? []) {
        if (!current.installed || current.auth !== 'yes') continue;
        if (healthPriorEngines.find((was) => was.engine === current.engine)?.auth === 'yes') continue;
        await makeTrialDue(this.prisma, ownerOfRunner, { runnerId: runner.id, engine: current.engine }).catch((error) =>
          this.logger.warn(`runner ${runner.id}: trials not made due after ${current.engine} signed in: ${(error as Error)?.message ?? error}`));
      }
    }
    // A finished install stops being news the moment the probe confirms it: clear the slot so the
    // row goes back to speaking from engine health (which then says "signed out", with the sign-in
    // that actually comes next) rather than sitting on a terminal status nobody has to act on.
    //
    // A finished update is the opposite: its summary — what moved, what was skipped and why — is
    // the answer to the button the user pressed, and exists nowhere else. It stays until dismissed.
    if (updated.installStatus === 'done' && updated.installMode !== 'update' && dto?.engines) {
      const reported = sanitizeRunnerEngines(dto.engines) ?? [];
      if (reported.some((e) => e.engine === updated.installEngine && e.installed)) {
        await this.prisma.runner.update({
          where: { id: runner.id },
          data: {
            installStatus: null,
            installEngine: null,
            installCommand: null,
            installMessage: null,
            installAt: null,
            // Retire the whole slot, mode included — the same set cancelInstall clears. A
            // leftover mode is invisible today (installStateOf gates it on the status), which
            // is exactly what would make it outlive the next reader who doesn't.
            installMode: null,
          },
        });
      }
    }
    // A cold supervisor never polls /inbox, so endpoint-level 409 fencing alone
    // cannot tell an overlapping old process to detach it. Echo every locally
    // supervised id and cancel anything that is no longer both open and owned by
    // this exact process. Legacy heartbeats omit leaseOwner and skip this fence.
    let ownershipLostSessionIds: string[] = [];
    if (heartbeatLeaseOwner && supervisedSessionIds.length) {
      try {
        const matching = await this.prisma.session.findMany({
          where: {
            id: { in: supervisedSessionIds },
            assignedRunnerId: runner.id,
            ...heldFilter(),
            sessionKind: 'CONVERSATION',
            inboxLeaseOwner: heartbeatLeaseOwner,
          },
          select: { id: true },
        });
        const matchingIds = new Set(matching.map((session) => session.id));
        ownershipLostSessionIds = supervisedSessionIds.filter((id) => !matchingIds.has(id));
      } catch {
        // Do not cancel on an indeterminate DB read; the next heartbeat retries.
      }
    }
    // Of those lost leases, the ones that are a release rather than a takeover: runs held for this runner while it was
    // lost and released by the replacement that took their place (sessions/lost-runner-run.ts). Only to a runner that
    // declares SESSION_RELEASED_V1, which WIP-commits each before it detaches; any other runner detaches them as it
    // always has. A read that fails names none, and the runner then detaches them as a takeover, committing nothing.
    const releasedSessionIds = ownershipLostSessionIds.length > 0 && runnerSupportsCapability(capabilities, SESSION_RELEASED_V1)
      ? await readReleasedLostRuns(this.prisma, runner.id, ownershipLostSessionIds).catch(() => [])
      : [];
    // Persist each running session's live worktree diff so the composer's status bar can
    // appear mid-turn, not just at turn-complete. The `status in OPEN` guard stops a
    // straggler heartbeat from overwriting a just-finalized session's committed diff;
    // the try/catch keeps a DB hiccup here from failing the heartbeat (→ reads as offline).
    if (dto?.sessions?.length) {
      try {
        await Promise.all(
          dto.sessions.map(async (s) => {
            const branchMerged = await this.reconcileReportedBranchMerged(
              s.sessionId,
              runner.id,
              s.branchMerged,
              s.branchSha,
              heartbeatLeaseOwner ?? undefined,
            );
            await this.prisma.session.updateMany({
              where: {
                id: s.sessionId,
                assignedRunnerId: runner.id,
                ...heldFilter(),
                sessionKind: 'CONVERSATION',
                ...(heartbeatLeaseOwner ? { inboxLeaseOwner: heartbeatLeaseOwner } : {}),
              },
              data: {
                ...(s.isolationStatus === 'worktree' ? { moveSyncRef: null, moveSyncSha: null } : {}),
                isolationStatus: s.isolationStatus,
                ...(s.baseSha !== undefined ? { baseSha: s.baseSha } : {}),
                changedFiles: (s.changedFiles ?? []) as unknown as Prisma.InputJsonValue,
                // Drives the status bar's Commit-vs-Merge action (older runners omit it →
                // left untouched, so the bar falls back to the session lifecycle).
                ...(s.worktreeDirty !== undefined ? { worktreeDirty: s.worktreeDirty } : {}),
                // Candidate branches for the "Merge to…" dropdown (older runners omit it).
                ...(s.mergeTargets !== undefined ? { mergeTargets: s.mergeTargets } : {}),
                // Where a merge with no target would go (older runners omit it).
                ...(s.defaultMergeTarget !== undefined ? { mergeDefaultTarget: s.defaultMergeTarget } : {}),
                // Whether the branch already landed in main → bar shows "✓ In main", not a
                // redundant Merge button (older runners omit it → left untouched).
                ...(branchMerged !== undefined ? { branchMerged } : {}),
                // The worktree's actual HEAD branch → the bar flags divergence from the tracked
                // `branch` and offers Adopt (older runners omit it → left untouched).
                ...(s.worktreeBranch !== undefined ? { worktreeBranch: s.worktreeBranch } : {}),
                // The branch tip a confirmation review is held to (0370): written when reported.
                ...(storableBranchSha(s.branchSha) ? { branchSha: s.branchSha } : {}),
              },
            });
            if (s.branchMerged === true) {
              await this.clearLandedMergeFailure(s.sessionId, runner.id, heartbeatLeaseOwner ?? undefined);
            }
          }),
        );
      } catch {
        // Next heartbeat retries; the status bar tolerates a one-cycle lag.
        unwritten.add('sessions');
      }
    }
    // Commits this runner reported as failed that no longer fail for the reason they gave: the
    // index lock they met is gone, or the branch has moved since. Only that exact settled attempt
    // is cleared — a newer click (pending) or a later failure carries another operation id — so the
    // bar offers Commit afresh instead of repeating a reason that has stopped being true.
    const expiredCommitErrors = (dto?.expiredCommitErrors ?? [])
      .slice(0, 100)
      .filter((e) => SESSION_ID_RE.test(e?.sessionId ?? '') && SESSION_ID_RE.test(e?.operationId ?? ''));
    if (expiredCommitErrors.length > 0) {
      try {
        await Promise.all(
          expiredCommitErrors.map((e) =>
            this.prisma.session.updateMany({
              where: {
                id: e.sessionId.toLowerCase(),
                assignedRunnerId: runner.id,
                commitStatus: 'error',
                commitOperationId: e.operationId.toLowerCase(),
              },
              data: {
                commitStatus: null,
                commitError: null,
                commitResultMessage: null,
                commitOperationId: null,
                commitOperationOwner: null,
              },
            }),
          ),
        );
      } catch {
        // Advisory: the error stays until the next click, as it always did.
        unwritten.add('expiredCommitErrors');
      }
    }
    // Record what the runner found at each workspace's working directory, so the config form can
    // report a bad path at edit time. Scoped to this runner's own workspaces: a probe names an
    // workspace id, and only the machine that runs it can say anything about its disk. Never the
    // owner's Drive-chat workspace (docs/drive-chat-runs-on-cloud.md S7d): its directory is the
    // mounted drive, whose top-level .git is no repository of the workspace's and whose quota is no
    // free disk, so whatever a runner not yet updated reports of it is not written, and its disk gate
    // never holds a chat (runner-disk-gate.ts).
    if (dto?.agentDirProbes?.length) {
      try {
        // With this runner's machine row of each workspace, in the same statement
        // (docs/workspace-machines-design.md §3.3), as a link beat writes them (writeDirectoryProbes); a probed
        // workspace an N-1 replica wrote around its machine row is folded together after it.
        // A Docker managed instance's statfs sees the host, so its figures are restated against its volume.
        const probes = probesOnBudget(dto.agentDirProbes, managedStorage?.storageBudget);
        const drift = await writeDirectoryProbes(this.prisma, runner.id, probes);
        await reconcileMachineDrift(this.prisma, drift);
      } catch {
        // Advisory telemetry — never fail the heartbeat (that would read as offline).
        unwritten.add('agentDirProbes');
      }
    }
    // What the runner read for its conditions (docs/condition-triggers-design.md §4.2): stored and evaluated for a
    // condition whose workspace this runner serves, refused for any other (conditions.service.ts intake).
    if (this.conditions && Array.isArray(dto?.conditionSamples) && dto.conditionSamples.length > 0) {
      try {
        await this.conditions.intake({ id: runner.id, ownerId: updated.ownerId }, dto.conditionSamples);
      } catch (error) {
        this.logger.warn(`condition samples of runner ${runner.id} were not taken: ${error instanceof Error ? error.message : String(error)}`);
        unwritten.add('conditionSamples');
      }
    }
    // Where each clone the runner was asked for stands (§5.4): moves this runner's own GitHub workspaces only, before
    // the answer below lists what is still to clone, so a clone reported done is not handed out again.
    if (this.githubWorkspaces && Array.isArray(dto?.cloneReports) && dto.cloneReports.length > 0) {
      try {
        await this.githubWorkspaces.applyCloneReports({ id: runner.id, ownerId: updated.ownerId }, dto.cloneReports);
      } catch {
        // A report not applied is sent again by the runner until its clone is no longer listed.
        unwritten.add('cloneReports');
      }
    }
    let cloneRequests: RunnerHeartbeatResponse['cloneRequests'];
    if (this.githubWorkspaces && runnerSupportsCapability(capabilities, CLONE_WORKDIR_CAPABILITY)) {
      // A read that fails leaves the field out, which the runner reads as "nothing stated", never as "stop every clone".
      cloneRequests = await this.githubWorkspaces.cloneRequestsFor(runner.id).catch(() => undefined);
    }
    let cancelSessionIds: string[] = [];
    let keepWorkSessionIds: string[] = [];
    let mergeRequests: RunnerHeartbeatResponse['mergeRequests'] = [];
    let commitRequests: RunnerHeartbeatResponse['commitRequests'] = [];
    let artifactRequests: RunnerHeartbeatResponse['artifactRequests'] = [];
    let loginRequest: RunnerHeartbeatResponse['loginRequest'];
    let codexAccountRemoveRequest: RunnerHeartbeatResponse['codexAccountRemoveRequest'];
    let accountRemoveRequest: RunnerHeartbeatResponse['accountRemoveRequest'];
    let claudeAccountSwapRequest: RunnerHeartbeatResponse['claudeAccountSwapRequest'];
    let installRequest: RunnerHeartbeatResponse['installRequest'];
    let agentDirs: RunnerHeartbeatResponse['agentDirs'] = [];
    let conditionProbes: RunnerHeartbeatResponse['conditionProbes'];
    let repoCleanupRequest: RunnerHeartbeatResponse['repoCleanupRequest'];
    let worktreeReclaimRequest: RunnerHeartbeatResponse['worktreeReclaimRequest'];
    let claudeHistoryRequest: RunnerHeartbeatResponse['claudeHistoryRequest'];
    let dirProbeRequest: RunnerHeartbeatResponse['dirProbeRequest'];
    let guideProbeRequest: RunnerHeartbeatResponse['guideProbeRequest'];
    let refreshModelCatalog: RunnerHeartbeatResponse['refreshModelCatalog'];
    let checkSelfUpdate: RunnerHeartbeatResponse['checkSelfUpdate'];
    let postponeSelfUpdateUntil: RunnerHeartbeatResponse['postponeSelfUpdateUntil'];
    let selfUpdateNow: RunnerHeartbeatResponse['selfUpdateNow'];
    let clearBrowserProfile: RunnerHeartbeatResponse['clearBrowserProfile'];
    let openBrowser: RunnerHeartbeatResponse['openBrowser'];
    let cloudBrowserSignIns: RunnerHeartbeatResponse['cloudBrowserSignIns'];
    let regionCheckRequest: RunnerHeartbeatResponse['regionCheckRequest'];
    let forkSnapshotsOpen: RunnerHeartbeatResponse['forkSnapshotsOpen'];
    try {
      cancelSessionIds = await this.realtime.drainCancellations(runner.id);
      // Manual git mutations are fail-closed: a runner must advertise its process owner,
      // or requests stay pending instead of executing an unfenced operation.
      if (heartbeatLeaseOwner) {
        // A claimed request whose owning process died between claim and result would
        // otherwise stay pending forever, fencing takeover/messages/resume for its session.
        await this.realtime.failAbandonedWorktreeOperations(runner.id, heartbeatLeaseOwner);
        // A draining process still heartbeats (so the reaper spares its sessions) but no
        // longer dispatches git work. Claiming for it would pin the session to an epoch
        // that is about to be replaced, which is what the staleness backstop then has to
        // clean up minutes later — the successor process claims these instead.
        if (!draining) {
          mergeRequests = await this.realtime.drainMergeRequests(
            runner.id, heartbeatLeaseOwner, runnerSupportsCapability(capabilities, MERGE_PINNED_COMMIT_CAPABILITY));
          // docs/design/protected-branch-landing.md §4.6: how each Merge reaches a protected target, for a runner that
          // can land one through a pull request. A failure costs only the fallback: the merge goes out as before.
          if (this.pullRequestDoor && mergeRequests.length > 0) {
            const drained = mergeRequests;
            mergeRequests = await this.pullRequestDoor
              .withMergeLanding(
                drained,
                runnerSupportsCapability(capabilities, SESSION_MERGE_PULL_REQUEST_CAPABILITY),
                runnerSupportsCapability(capabilities, PUSH_AS_ME_CAPABILITY),
              )
              .catch((error) => {
                this.logger.warn(`runner ${runner.id}: merge landing modes not read (${(error as Error)?.message})`);
                return drained;
              });
          }
          commitRequests = await this.realtime.drainCommitRequests(runner.id, heartbeatLeaseOwner);
        }
      }
      artifactRequests = await this.realtime.drainArtifactRequests(runner.id);
      loginRequest = await this.drainLoginRequest(runner.id, capabilities, osHeader, !!link, providerHeader);
      const removeRequest = await this.drainAccountRemoveRequest(runner.id, capabilities);
      // Codex rides the field a control plane older than accounts-per-engine reads; every other
      // engine names itself. An old runner handed the generic field would remove a path under its
      // own codex-accounts that never existed and report done. A sign-out always names its engine:
      // only a runner that reads the engine-named field declares one.
      if ((removeRequest?.engine === 'codex' && removeRequest.action !== 'sign-out') || removeRequest === undefined) {
        // The codex-named field keeps the shape it always had: an older runner reads only account and
        // attempt, and the engine it is about is the field's own name. `moves` rides along for a runner
        // that carries sessions with no engine running (runner-go account_cold_move.go); an older one
        // ignores it.
        codexAccountRemoveRequest =
          removeRequest === undefined
            ? undefined
            : {
                account: removeRequest.account,
                attempt: removeRequest.attempt,
                ...(removeRequest.moves ? { moves: removeRequest.moves } : {}),
              };
      } else {
        accountRemoveRequest = removeRequest;
      }
      claudeAccountSwapRequest = await this.drainClaudeAccountSwapRequest(runner.id, capabilities);
      installRequest = await this.drainInstallRequest(runner.id);
      repoCleanupRequest = await this.drainRepoCleanupRequest(runner.id);
      worktreeReclaimRequest = await this.drainWorktreeReclaimRequest(runner.id, capabilities);
      claudeHistoryRequest = await this.drainClaudeHistoryRequest(runner.id);
      dirProbeRequest = await this.drainDirProbeRequest(runner.id);
      // The guide's checks go only to a process that says it runs them and redacts what it collects: an older
      // runner is never asked, and the person is told it needs an update (HelpAskProbes.offer).
      if (this.guideProbes && runnerSupportsCapability(capabilities, GUIDE_PROBE_CAPABILITY)) {
        guideProbeRequest = await this.guideProbes.drain(runner.id);
      }
      // The directories to stat before the next heartbeat. Sent every cycle rather than on
      // change, so an edited path is picked up without any invalidation to get wrong, and the
      // runner never has to hold a workspace list of its own. After the relays on purpose: it is
      // a plain listing rather than a one-slot relay, and everything after a throw in this try is
      // skipped until the next heartbeat.
      agentDirs = (
        await this.prisma.workspaceMachine.findMany({
          where: { runnerId: runner.id, deletedAt: null, workDir: { not: '' }, workspace: { deletedAt: null } },
          select: { workspaceId: true, workDir: true },
          take: 200,
        })
      ).map((a) => ({ agentId: a.workspaceId, workDir: a.workDir }));
      // The conditions of this runner's workspaces, the whole list on every full answer, like agentDirs; only to a
      // runner that declares condition-probe/v1. A read that fails leaves the field out: "keep what you have".
      if (this.conditions && runnerSupportsCapability(capabilities, CONDITION_PROBE_CAPABILITY)) {
        conditionProbes = await this.conditions.probesFor(runner.id).catch(() => undefined);
      }
      // Last, after everything this beat owes the runner anyway. It is the one entry here whose
      // request survives being skipped — the timestamp stays on the row until a beat claims it —
      // so a hiccup while draining it costs a heartbeat, where a hiccup IN it, drained earlier,
      // would have cost the directory listing behind it.
      refreshModelCatalog = await this.drainModelCatalogRefresh(runner.id);
      // The same kind of request, kept on the row the same way, so it goes last beside it.
      checkSelfUpdate = await this.drainSelfUpdateRequest(runner.id);
      postponeSelfUpdateUntil = await this.drainSelfUpdatePostpone(runner.id);
      selfUpdateNow = await this.drainSelfUpdateNow(runner.id);
      // The owner's Clear saved logins (managed-runners/browser-state.ts), claimed the same way; only a runner that
      // declares browser-clear/v1 is handed it, and one that does not keeps it on the row.
      if (runnerSupportsCapability(capabilities, BROWSER_CLEAR_V1)) {
        clearBrowserProfile = await this.drainBrowserClearRequest(runner.id);
      }
      // A session's browser_open (managed-runners/browser-state.ts#open), claimed the same way, by a runner that
      // declares browser-open/v1 only.
      if (runnerSupportsCapability(capabilities, BROWSER_OPEN_V1)) {
        openBrowser = await this.drainBrowserOpenRequest(runner.id);
      }
      // The account's other runners' sign-ins the owner chose to finish in this runner's browser
      // (docs/runner-browser-engine-sign-in-design.md §9): the whole list, to a runner that declares it.
      if (runnerSupportsCapability(capabilities, LOGIN_CLOUD_BROWSER_V1)) {
        cloudBrowserSignIns = await this.cloudBrowserSignIns(runner.id, updated.ownerId);
      }
      // The owner's Check again, redelivered rather than claimed: a beat that skips it costs nothing, so it is last.
      regionCheckRequest = await this.drainRegionCheckRequest(runner.id, capabilities);
      // A listing, read on every full beat like agentDirs; a beat that fails before it states nothing, which the
      // runner reads as "delete nothing".
      forkSnapshotsOpen = await this.forkSnapshotsOpen({ id: runner.id, ownerId: updated.ownerId }, capabilities);
    } catch {
      // A transient DB hiccup shouldn't fail the heartbeat; all arrive next cycle.
    }
    // Which of those cancels are a coordinator handing over (RealtimeService.keepingWork), read apart: a read that
    // fails leaves the field out and drops nothing else, and the runner still learns it from the session's end turn.
    // A read that answers nothing at all is read as none kept, as one that throws is.
    keepWorkSessionIds = await Promise.resolve()
      .then(() => this.realtime.keepingWork(cancelSessionIds))
      .then((ids) => (Array.isArray(ids) ? ids : []))
      .catch(() => []);
    // The sessions a supervisor is needed for that this process does not supervise (session-needed.ts,
    // readAttachSessionIds), to a runner that supervises by need, and which says what it supervises with a lease owner:
    // an attach takes over a lease. Read apart, as the kept work is: a read that fails leaves the list out, which the
    // runner reads as nothing to attach, and the next full reconcile lists them again.
    const attachSessionIds = heartbeatLeaseOwner && runnerSupportsCapability(capabilities, SESSION_ATTACH_V1)
      ? await readAttachSessionIds(this.prisma, runner.id, supervisedSessionIds)
        .catch(() => [])
      : [];
    // The secrets this runner may hold (design §6.3). A read that fails leaves both fields out, which the runner reads
    // as "nothing stated" — never as "remove everything".
    let secretReconcile: Awaited<ReturnType<OwnerSecretsService['reconcileFor']>> | undefined;
    if (this.ownerSecrets && runnerSupportsCapability(capabilities, OWNER_SECRET_CAPABILITY)) {
      secretReconcile = await this.ownerSecrets.reconcileFor(runner.id).catch(() => undefined);
    }
    // Cursor API keys somebody is waiting on a check of (cursor-key-check-relay.ts), held in an apiserver
    // process's memory: handed over each once. A beat the link gateway forwarded may reach any process, and takes
    // them from whichever holds them.
    const cursorKeyChecks = link
      ? await cursorKeyCheckRelay.takeAnywhere(runner.id)
      : cursorKeyCheckRelay.take(runner.id);
    // A beat the link gateway forwarded is also answered with what waits for the runner (runner-link-hints.ts), which
    // the gateway states in HeartbeatAck.hints, and with the release the runner is assigned, which it states in
    // HeartbeatAck.release. Read last, and only for a link call; a read that fails leaves it out, and the gateway then
    // states nothing rather than that nothing waits.
    // A link beat's full reconcile reuses what its beat statement read of them.
    const linkHints = linkBeat
      ? this.linkHintsOf(runner.id, linkBeat.row, supervisedSessionIds, updated.version)
      : link
      ? await readRunnerLinkHints(this.prisma, runner.id).then(
          async (waiting): Promise<RunnerLinkHints> => {
            const watchers = this.realtime.linkWatchersOf(supervisedSessionIds);
            const acceptBetaUpdates =
              this.releases && updated.ownerId && this.prisma.user?.findUnique
                ? acceptsBetaUpdates(
                    (await this.prisma.user.findUnique({ where: { id: updated.ownerId }, select: { preferences: true } }))?.preferences,
                  )
                : false;
            const release = this.releases?.assignedTo(runner.id, {
              acceptBetaUpdates,
              runnerVersion: updated.version ?? null,
            });
            return { ...waiting, ...(watchers ? { watchers } : {}), ...(release ? { release } : {}) };
          },
          () => undefined,
        )
      : undefined;
    // Hand back the authoritative max-concurrent (the editable DB value) so the runner
    // syncs its self-gate to a UI/API change without needing a restart. The free-space floor
    // rides along for the same reason: the runner reclaims its own session checkouts under disk
    // pressure, and that has to be the floor the owner set here, not a second number. A managed
    // runner's floor is the owner's too when set; otherwise its storage answer's default. A managed runner's
    // max-concurrent is at most what its memory allows (managed-runners/managed-runner-concurrency.ts), whatever the
    // row says: a row stored before the ceiling, or above it, is not what its daemon runs. Its own memory: the size its
    // mapping holds, read with the sleep state above, or the profile's, and never more than the size its running instance
    // was built at, which a raised size reaches only when the instance is recreated. Only while the switch is on, as for its storage.
    const memoryCeiling = managedSleepOn ? managedConcurrencyCeiling(this.managedRuntime, managedBeat.size ?? null) : null;
    const managedCeiling = managedBeat.concurrencyCap === undefined
      ? memoryCeiling?.ceiling
      : Math.min(managedBeat.concurrencyCap, memoryCeiling?.ceiling ?? Infinity);
    const maxConcurrent = Math.min(clampManagedConcurrency(updated.maxConcurrent, memoryCeiling), managedCeiling ?? Infinity);
    // Read off the link beat's own statement when it has one; an HTTPS beat asks here.
    const personWaiting = linkBeat?.row.personWaiting ?? await readRunnerPersonWaiting(this.prisma, runner.id);
    // Run now is not capped past maxConcurrent, except by a managed runner's memory or recovery ceiling.
    const answer: RunnerHeartbeatResponse & { linkHints?: RunnerLinkHints } = {
      cancelSessionIds,
      ...(keepWorkSessionIds.length > 0 ? { keepWorkSessionIds } : {}),
      leaseLostSessionIds: ownershipLostSessionIds,
      // Only to a runner that declares SESSION_RELEASED_V1, and only when it names one.
      ...(releasedSessionIds.length > 0 ? { releasedSessionIds } : {}),
      // Only to a runner that declares session-attach/v1, and only when it names one: every other runner's answer keeps
      // its shape.
      ...(attachSessionIds.length > 0 ? { attachSessionIds } : {}),
      maxConcurrent,
      burstConcurrent: managedCeiling === undefined ? RUNNER_BURST_UNBOUNDED : Math.max(0, managedCeiling - maxConcurrent),
      minFreeDiskMb: managedStorage ? managedStorage.minFreeDiskMb : updated.minFreeDiskMb,
      mergeRequests,
      commitRequests,
      artifactRequests,
      loginRequest,
      codexAccountRemoveRequest,
      accountRemoveRequest,
      claudeAccountSwapRequest,
      installRequest,
      agentDirs,
      ...(conditionProbes ? { conditionProbes } : {}),
      repoCleanupRequest,
      worktreeReclaimRequest,
      refreshModelCatalog,
      checkSelfUpdate,
      // To a draining beat: this server takes a claim scoped to named sessions (GET sessions/claim?drainScope=),
      // which is what a runner draining for an update claims with. A runner that sees no such word sends none.
      ...(dto?.draining === true ? { drainScopedClaims: true } : {}),
      // This server takes a full runner's claim scope and its returned claims (GET sessions/claim?fullScope=,
      // return-slot reason runner_full). A word about this server, said on every answer: a runner that has not heard
      // it yet waits with a claim it cannot start instead of giving it back.
      capacityClaims: true,
      // A person waits on a session queued for this runner: its next free slot goes to a claim, not a queued SubAgent.
      ...(personWaiting ? { personWaiting: true } : {}),
      // While the operator's switch says every replica serves it (run-release.ts sessionReleaseOffered): a runner may
      // report a failed turn and its release as two reports. Absent, a runner declares nothing.
      ...(sessionReleaseOffered() ? { sessionReleaseV1: true } : {}),
      postponeSelfUpdateUntil,
      selfUpdateNow,
      ...(clearBrowserProfile ? { clearBrowserProfile } : {}),
      ...(openBrowser ? { openBrowser } : {}),
      ...(cloudBrowserSignIns ? { cloudBrowserSignIns } : {}),
      // Only when a claim holds a command for this process: an older runner's response stays the shape
      // it always was, and a direct caller comparing responses sees no new key.
      ...(codexRateLimitResetRequest ? { codexRateLimitResetRequest } : {}),
      // Same reasoning as the reset command above: present only while somebody is actually waiting
      // on an answer, so a runner that never asked sees the response shape it always had.
      ...(claudeHistoryRequest ? { claudeHistoryRequest } : {}),
      // The same, for the directory probe: only on the beat that hands one over.
      ...(dirProbeRequest ? { dirProbeRequest } : {}),
      ...(guideProbeRequest ? { guideProbeRequest } : {}),
      // Present only when this beat claimed something, for the same reason.
      ...(integrationJobs ? { integrationJobs } : {}),
      ...(wikiRepoOps ? { wikiRepoOps } : {}),
      // Present only while this runner has remote SubAgent runs to claim or to stop.
      ...(!draining && remoteSubagents.remoteSubagentRuns.length > 0 ? { remoteSubagentRuns: remoteSubagents.remoteSubagentRuns } : {}),
      ...(remoteSubagents.stopSubagentRunIds.length > 0 ? { stopSubagentRunIds: remoteSubagents.stopSubagentRunIds } : {}),
      ...(stopBackgroundJobs.length > 0 ? { stopBackgroundJobs } : {}),
      // Only to a Cloud runner that declared preview-mount/v1, an empty list included; none when it could not be read.
      ...(previewMounts ? { previewMounts } : {}),
      ...(sessionMoveRequests.length ? { sessionMoveRequests } : {}),
      ...(mainCheckoutRequests ? { mainCheckoutRequests } : {}),
      // Only to the instance being drained to sleep: every other runner's response keeps its shape.
      ...(managedBeat.sleep ? { managedSleep: managedBeat.sleep } : {}),
      // Only to a managed instance whose volume the channel has measured: every other runner's response keeps its shape.
      ...(managedStorage?.storageBudget ? { storageBudget: managedStorage.storageBudget } : {}),
      // Present only when this beat hands a key over, for the same reason.
      ...(cursorKeyChecks.length > 0 ? { cursorKeyChecks } : {}),
      // Only while the owner's Check again waits, and only to a process that declared claude-region/v1.
      ...(regionCheckRequest ? { regionCheckRequest } : {}),
      // Only to a process that declared task-fork/v1: an older runner's response keeps its shape.
      ...(forkSnapshotsOpen ? { forkSnapshotsOpen } : {}),
      // Only to a runner that declared owner-secret/v1: ids and expiries, never a value.
      ...(secretReconcile ?? {}),
      // Only to a runner that declared clone-workdir/v1: every GitHub workspace it is to clone, URLs without a credential.
      ...(cloneRequests ? { cloneRequests } : {}),
      // Only on a link call, which the gateway takes it out of: an HTTPS response keeps its shape.
      ...(linkHints ? { linkHints } : {}),
    };
      if (linkBeat) await this.recordLinkBeatReconcile(runner.id, linkBeat, answer, unwritten);
      return answer;
    } finally {
      if (gates) await this.publishQueuedGateChanges(runner.id, gates);
    }
  }

  /**
   * What a link beat's full reconcile covered, in its presence row (recordLinkReconcile): the digests of the reports
   * it wrote, and — when it handed out nothing and left nothing in flight (readLinkReconcilePending) — the delivery
   * inputs and change count it reconciled against, which let the next beats answer from the row. A report it could not
   * write is left out, so the next beat writes it again. A record that cannot be written leaves the last one standing,
   * and the next beat compares with that: the answer has gone out either way.
   */
  private async recordLinkBeatReconcile(
    runnerId: string,
    linkBeat: { row: LinkBeatRow; digests: LinkBeatDigests },
    answer: RunnerHeartbeatResponse,
    unwritten: ReadonlySet<HeartbeatFactKind>,
  ): Promise<void> {
    try {
      const pending = unwritten.size > 0 || heartbeatAnswerHandsOut(answer) || (await readLinkReconcilePending(this.prisma, runnerId));
      const facts = { ...linkBeat.digests.facts };
      for (const kind of unwritten) delete facts[kind];
      await recordLinkReconcile(this.prisma, {
        runnerId,
        facts,
        reconcileHash: pending ? null : reconcileHashOf(linkBeat.digests.delivery, linkBeat.row.changes ?? '0'),
      });
    } catch (error) {
      this.logger.warn(`runner ${runnerId}: this link heartbeat's reconcile was not recorded; the next one reconciles again (${(error as { code?: string })?.code ?? (error as Error)?.name})`);
    }
  }

  /** The queue, or the reason a request about one cannot be answered without it. */
  private integrationQueue(): IntegrationJobRelay {
    if (!this.integrationJobs) {
      throw new HttpException(
        { code: 'INTEGRATION_QUEUE_UNAVAILABLE', message: 'this control plane runs no integration queue' },
        503,
      );
    }
    return this.integrationJobs;
  }

  /**
   * The account of the job this runner holds, which is a team's on a runner added to it. The runner's own for any other
   * job, so another account's is answered as one that does not exist.
   */
  private async accountOfJob(runner: { id: string; ownerId?: string }, jobId: string): Promise<string | undefined> {
    const held = await this.prisma.projectIntegrationJob.findFirst({ where: { id: jobId, runnerId: runner.id }, select: { ownerId: true } });
    return held?.ownerId ?? runner.ownerId;
  }

  /**
   * A claimed integration job is still being worked on (contract §2.3, §2.2 J-T4): the phase it
   * reached, the check in flight, and the lease renewal that keeps another runner from taking it
   * over. Fenced on (leaseOwner, claimGeneration) and on the runner token, and answered with
   * `cancelRequested` — the stop signal a v2 runner reads between reports and before its push.
   * A fence miss is 409 STALE_CLAIM (claim taken over, released or abandoned), 409 ALREADY_FINAL
   * (job written down) or 404 (another account's job); all three tell the runner to stop.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('integration-jobs/:jobId/progress')
  @HttpCode(200)
  async integrationJobProgress(
    @CurrentRunner() runner: { id: string; ownerId?: string },
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() body: IntegrationJobProgressRequest,
  ) {
    try {
      return await this.integrationQueue().progress(runner.id, jobId, body, await this.accountOfJob(runner, jobId));
    } catch (error) {
      throw integrationJobHttpError(error);
    }
  }

  /**
   * One chunk of a running check's output (contract §2.2 J-T4's output route, §2.9 LS2): the runner
   * streams what the check prints while it runs, fenced on the claim it names, and the control plane
   * keeps a bounded head and tail per check.
   *
   * Only a v2 claim uploads. The fence is the progress route's — a claim that was taken over,
   * released or abandoned is 409 STALE_CLAIM, a job already written down is 409 ALREADY_FINAL, and
   * another account's job is 404 — and each of those is a stop signal for the uploader rather than a
   * transient failure. The body is refused 400 when it is not a chunk.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('integration-jobs/:jobId/output')
  @HttpCode(200)
  async integrationJobOutput(
    @CurrentRunner() runner: { id: string; ownerId?: string },
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() body: IntegrationJobOutputRequest,
  ): Promise<IntegrationJobOutputResponse> {
    try {
      return await this.integrationQueue().output(jobId, runner.id, body, await this.accountOfJob(runner, jobId));
    } catch (error) {
      throw integrationJobHttpError(error);
    }
  }

  /**
   * A claimed integration job given back by the process that holds it (§2.2 J-T11): a stopping runner,
   * for a job it never started or one it stopped before its push. Fenced like a result, so a claim
   * that has moved on gets 409 STALE_CLAIM and a job already written down 409 ALREADY_FINAL.
   *
   * Released, the job is QUEUED for the next heartbeat that asks for work, and this runner — the one
   * its workspace routes it to — is woken for it: a wake nobody is parked for is held for the next
   * poll, so a process that comes straight back claims it at once rather than at its first 30 s tick.
   * A job somebody asked to stop ends CANCELLED instead, with the result route's aftermath.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('integration-jobs/:jobId/release')
  @HttpCode(200)
  async integrationJobRelease(
    @CurrentRunner() runner: { id: string; ownerId?: string },
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() body: IntegrationJobReleaseRequest,
  ): Promise<IntegrationJobReleaseResponse> {
    let applied: Awaited<ReturnType<IntegrationJobRelay['release']>>;
    try {
      applied = await this.integrationQueue().release(jobId, runner.id, body, await this.accountOfJob(runner, jobId));
    } catch (error) {
      throw integrationJobHttpError(error);
    }
    if (applied.answer.released) {
      this.realtime.notifyRunnerWake(runner.id);
    } else {
      await this.afterIntegrationResult(applied.after, null);
    }
    return applied.answer;
  }

  /**
   * The sandbox a sandboxed `SHELL` step's claim runs in (agent-first-landing.md §6.4.1): created on the first call of
   * a claim, the same one answered on later calls until it is RUNNING or FAILED, another with `fresh`. Fenced on
   * (leaseOwner, claimGeneration) as a progress report is, with the same 409 STALE_CLAIM / ALREADY_FINAL and 404.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('integration-jobs/:jobId/sandbox')
  @HttpCode(200)
  async integrationJobSandbox(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() body: LandingStepSandboxRequest,
  ): Promise<LandingStepSandboxResponse> {
    try {
      const ownerId = await this.accountOfJob(runner, jobId) ?? runner.ownerId;
      return await landingStepSandboxForClaim(this.prisma, this.sandboxControl, { jobId, runnerId: runner.id, ownerId, body });
    } catch (error) {
      throw integrationJobHttpError(error);
    }
  }

  /**
   * The candidate a `LAND_CANDIDATE` claim carried onto its moved target, recorded before it is pushed there
   * (parallel-landing-queue.md §3.9). Fenced on (leaseOwner, claimGeneration) as a progress report is, with the same
   * 409 STALE_CLAIM / ALREADY_FINAL and 404; 409 FAST_CARRY_REFUSED when the candidate may not be carried, which the
   * runner answers by reporting TARGET_MOVED. Asked again for the same carry it answers the same.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('integration-jobs/:jobId/fast-carry-attest')
  @HttpCode(200)
  async integrationJobFastCarryAttest(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() body: LandingFastCarryAttestRequest,
  ): Promise<LandingFastCarryAttestResponse> {
    if (!this.landingCandidates) throw new ServiceUnavailableException('landing candidates are not available');
    try {
      const ownerId = await this.accountOfJob(runner, jobId) ?? runner.ownerId;
      return await this.landingCandidates.attestFastCarry({ jobId, runnerId: runner.id, ownerId, body });
    } catch (error) {
      throw integrationJobHttpError(error);
    }
  }

  /**
   * What one claimed integration job came to (§2.2 J-T5 to J-T7).
   *
   * Everything the result implies is written in the transaction that writes the state: the receipt
   * for a landing, the exception item for a failure. What follows the commit — delivering that item
   * and dispatching the tasks the landing released — happens here, after it, and is re-derivable
   * from the committed rows by the next receipt or the 60-second sweep if this process dies first.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('integration-jobs/:jobId/result')
  @HttpCode(200)
  async integrationJobResult(
    @CurrentRunner() runner: { id: string; ownerId?: string },
    @Param('jobId', PublicIdPipe) jobId: string,
    @Body() body: IntegrationJobResultRequest,
  ): Promise<IntegrationJobResultResponse> {
    let applied: Awaited<ReturnType<IntegrationJobRelay['applyResult']>>;
    try {
      applied = await this.integrationQueue().applyResult(jobId, runner.id, body, await this.accountOfJob(runner, jobId));
    } catch (error) {
      throw integrationJobHttpError(error);
    }
    await this.afterIntegrationResult(applied.after, applied.answer.openItemId);
    // docs/design/protected-branch-landing.md §5.5: a Push as me landing's outcome stays on its workspace.
    if (applied.answer.accepted) await this.pushAsMe?.afterJobResult(jobId);
    return applied.answer;
  }

  /** What follows a committed job result: the result route's, and a release that ended a job (J-T12). */
  private async afterIntegrationResult(
    after: Awaited<ReturnType<IntegrationJobRelay['applyResult']>>['after'],
    openItemId: string | null,
  ): Promise<void> {
    await deliverIntegrationAftermath({
      prisma: this.prisma,
      logger: this.logger,
      promotions: this.promotions,
      mergeReceipts: this.mergeReceipts,
      openItems: this.openItems,
      push: this.push,
      landingCandidates: this.landingCandidates,
      tasks: this.tasks,
      realtime: this.realtime,
    }, after, openItemId);
    // docs/design/protected-branch-landing.md §4.1 step 5: a landing that now waits on its pull request is opened
    // on GitHub after the commit. The door logs its own failures; the re-read opens a row left OPENING (§4.7).
    if (after?.pullRequestIds?.length) await this.pullRequestDoor?.advance(after.pullRequestIds);
    // §4.8: an attempt stopped after it pushed its landing branch leaves the branch to no pull request.
    if (after?.abandonedLandingRef) await this.pullRequestDoor?.deleteAbandonedBranch(after.abandonedLandingRef);
  }

  /** The repository-operation queue, or the reason a request about one cannot be answered without it. */
  private wikiRepoQueue(): WikiRepoOps {
    if (!this.wikiRepoOps) {
      throw new HttpException(
        { code: 'WIKI_REPO_OP_QUEUE_UNAVAILABLE', message: 'this control plane runs no wiki repository queue' },
        503,
      );
    }
    return this.wikiRepoOps;
  }

  /**
   * A claimed repository operation is still being worked on (contract `repoOps.routes.progress`): the lease
   * renewal that keeps a long snapshot from being taken over, fenced on (leaseOwner, claimGeneration) and on
   * the runner token. A process whose claim was taken over gets 409 STALE_CLAIM and stops, rather than
   * renewing a row that is no longer its.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('wiki/repo-ops/:id/progress')
  @HttpCode(200)
  async wikiRepoOpProgress(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) opId: string,
    @Body() body: WikiRepoOpProgressRequest,
  ): Promise<{ accepted: true }> {
    try {
      await this.wikiRepoQueue().progress({
        id: opId,
        runnerId: runner.id,
        leaseOwner: String(body?.leaseOwner ?? ''),
        claimGeneration: Number(body?.claimGeneration ?? -1),
      });
    } catch (error) {
      throw wikiRepoOpHttpError(error);
    }
    return { accepted: true };
  }

  /**
   * One fragment of a snapshot too large for one request body (contract `repoOps.routes.fragments`). Fenced
   * like the progress route; the fragments are staged on the operation and become the space's snapshot only
   * when the result arrives and the whole payload checks out.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('wiki/repo-ops/:id/fragments')
  @HttpCode(200)
  async wikiRepoOpFragment(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) opId: string,
    @Body() body: WikiRepoOpFragmentRequest,
  ): Promise<{ accepted: true; received: number }> {
    try {
      const stored = await this.wikiRepoQueue().storeWikiRepoOpFragment({
        id: opId,
        runnerId: runner.id,
        leaseOwner: String(body?.leaseOwner ?? ''),
        claimGeneration: Number(body?.claimGeneration ?? -1),
        index: Number(body?.index ?? -1),
        total: Number(body?.total ?? 0),
        sha: String(body?.sha ?? '').toLowerCase(),
        content: typeof body?.content === 'string' ? body.content : '',
      });
      return { accepted: true, received: stored.received };
    } catch (error) {
      throw wikiRepoOpHttpError(error);
    }
  }

  /**
   * What one claimed repository operation came to (contract `repoOps.routes.result`).
   *
   * Everything a succeeded snapshot implies is written in the same transaction as the state — the payload
   * becoming the space's snapshot, its staged fragments dropped — so a reader never sees a settled snapshot
   * whose bytes are not all there. The notification that wakes the job waiting on it is written in that
   * transaction too, and Postgres delivers it at COMMIT.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('wiki/repo-ops/:id/result')
  @HttpCode(200)
  async wikiRepoOpResult(
    @CurrentRunner() runner: { id: string; ownerId?: string },
    @Param('id', PublicIdPipe) opId: string,
    @Body() body: WikiRepoOpResultRequest,
  ): Promise<WikiRepoOpResultResponse> {
    try {
      // As accountOfJob: the operation's own account when it is this runner's.
      const held = await this.prisma.wikiRepoOp.findFirst({ where: { id: opId, runnerId: runner.id }, select: { ownerId: true } });
      return await this.wikiRepoQueue().applyWikiRepoOpResult({
        id: opId,
        runnerId: runner.id,
        ownerId: held?.ownerId ?? runner.ownerId,
        body,
      });
    } catch (error) {
      throw wikiRepoOpHttpError(error);
    }
  }

  /**
   * What one claimed Codex rate-limit reset step came to (docs/codex-rate-limit-reset-contract.md §6.3,
   * §6.5): 200 with the receipt when the result was applied or restated a fact already recorded, and
   * otherwise the refusal as 400 / 404 / 409 `{ code }`, after which the claim that sent it stops.
   * Scoped by the runner token alone — another runner's operation is not found — and not gated on the
   * capability header: a result answers a claim this machine already holds, whatever its process
   * declares now. The body is typed for what it claims to be and carries no public id; nothing trusts
   * that claim before `codexResetResultViolations` has checked it.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('codex-rate-limit-reset-result')
  @HttpCode(200)
  async codexRateLimitResetResult(
    @CurrentRunner() runner: { id: string },
    @Body() body: CodexRateLimitResetResultRequest,
  ) {
    const answer = await receiveCodexResetResult(this.prisma, runner.id, body);
    if (answer.status !== 200) throw new HttpException(answer.body, answer.status);
    return answer.body;
  }

  /**
   * Whether this runner should re-read its runtime CLIs' model lists on this beat.
   *
   * Claimed, not redelivered — unlike the repairs above, and for the opposite reason: there is no
   * outcome to wait for. The refreshed catalog comes back as `modelCatalog` on a later heartbeat,
   * so a request that is handed over and then lost costs the user one press, while a request left
   * pending until an outcome arrived would re-trigger the CLI spawns on every beat forever.
   *
   * The clear IS the claim: one conditional UPDATE, so two heartbeats racing each other hand the
   * request to exactly one of them instead of both re-reading the same lists.
   */
  private async drainModelCatalogRefresh(runnerId: string): Promise<true | undefined> {
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, modelCatalogRefreshAt: { not: null } },
      data: { modelCatalogRefreshAt: null },
    });
    return claimed.count > 0 ? true : undefined;
  }

  /**
   * Whether this runner should check for a release of itself on this beat: the owner pressed
   * Update Runner Now (RunnersService.requestSelfUpdate).
   *
   * Claimed, not redelivered, for drainModelCatalogRefresh's reason: the answer is the
   * `selfUpdate` state later heartbeats carry — the new version, or `waitingForIdle` while a turn
   * runs — so a redelivered request would re-run the check on every beat. The clear is the claim.
   */
  /**
   * The owner's Clear saved logins (managed-runners/browser-state.ts), handed to one beat: the clear of the column is
   * the claim, predicated on the time read, so a second press written between the read and the clear stays for the
   * next beat. The runner's `browser.profileClearedAt` is the answer.
   */
  /** A session's browser_open, claimed by the beat that hands it over: what it asks for, or undefined. */
  private async drainBrowserOpenRequest(runnerId: string): Promise<RunnerHeartbeatResponse['openBrowser']> {
    const row = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: { browserOpenRequestedAt: true, browserOpenRequest: true },
    });
    const at = row?.browserOpenRequestedAt;
    if (!at) return undefined;
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, browserOpenRequestedAt: at },
      data: { browserOpenRequestedAt: null, browserOpenRequest: Prisma.DbNull },
    });
    if (claimed.count === 0) return undefined;
    const asked = (row.browserOpenRequest ?? {}) as { sessionId?: unknown; url?: unknown };
    const sessionId = typeof asked.sessionId === 'string' ? asked.sessionId : '';
    return typeof asked.url === 'string' && asked.url !== '' ? { sessionId, url: asked.url } : { sessionId };
  }

  /**
   * The sign-ins of the account's other runners that the owner chose to finish in this runner's browser (§9 of
   * docs/runner-browser-engine-sign-in-design.md): each runner whose `login_browser` is set, with its link while it
   * waits, or `done` once it is signed in, within its relay's timeout. Only for the account's own managed runner; any
   * other is told nothing. A team's is told of its member's own sign-ins alone.
   */
  private async cloudBrowserSignIns(runnerId: string, ownerId: string): Promise<CloudBrowserSignIn[] | undefined> {
    const managed = await this.prisma.managedRunner.findFirst({ where: { runnerId, ownerId, teamShared: false }, select: WHOSE_MACHINE });
    if (!managed) return undefined;
    const now = Date.now();
    const rows = await this.prisma.runner.findMany({
      where: {
        ownerId,
        ...signInsOf(managed),
        id: { not: runnerId },
        loginBrowser: { not: null },
        loginStatus: { in: ['awaiting_code', 'awaiting_approval', 'done'] },
        loginAt: { gte: new Date(now - CURSOR_LOGIN_RELAY_TIMEOUT_MS) },
      },
      select: { id: true, loginStatus: true, loginEngine: true, loginUrl: true, loginAt: true },
    });
    return rows.flatMap((r): CloudBrowserSignIn[] => {
      if (!r.loginAt || now - r.loginAt.getTime() > loginRelayTimeoutMs(r.loginEngine)) return [];
      const head = { runnerId: r.id, attempt: r.loginAt.toISOString(), engine: (r.loginEngine as LoginEngine) ?? 'claude' };
      if (r.loginStatus === 'done') return [{ ...head, done: true }];
      return r.loginUrl ? [{ ...head, url: r.loginUrl }] : [];
    });
  }

  private async drainBrowserClearRequest(runnerId: string): Promise<true | undefined> {
    const row = await this.prisma.runner.findUnique({ where: { id: runnerId }, select: { browserClearRequestedAt: true } });
    const at = row?.browserClearRequestedAt;
    if (!at) return undefined;
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, browserClearRequestedAt: at },
      data: { browserClearRequestedAt: null },
    });
    return claimed.count > 0 ? true : undefined;
  }

  private async drainSelfUpdateRequest(runnerId: string): Promise<true | undefined> {
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, selfUpdateRequestedAt: { not: null } },
      data: { selfUpdateRequestedAt: null },
    });
    return claimed.count > 0 ? true : undefined;
  }

  /**
   * The owner's Later (RunnersService.postponeSelfUpdate): the time this runner is to put its waiting
   * release off until, handed to one beat. Claimed like drainSelfUpdateRequest — the clear is the claim,
   * predicated on the time read, so a second Later written between the read and the clear stays for
   * the next beat — and the runner's `postponed` report is the answer.
   */
  private async drainSelfUpdatePostpone(runnerId: string): Promise<string | undefined> {
    const row = await this.prisma.runner.findUnique({ where: { id: runnerId }, select: { selfUpdatePostponeUntil: true } });
    const until = row?.selfUpdatePostponeUntil;
    if (!until) return undefined;
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, selfUpdatePostponeUntil: until },
      data: { selfUpdatePostponeUntil: null },
    });
    return claimed.count > 0 ? until.toISOString() : undefined;
  }

  /**
   * The owner's Update Now (RunnersService.updateSelfNow), handed to one beat. Claimed like
   * drainSelfUpdatePostpone — the clear is the claim, predicated on the time read, so a second press
   * written between the read and the clear stays for the next beat — and the runner's `restarting`
   * report is the answer.
   */
  private async drainSelfUpdateNow(runnerId: string): Promise<true | undefined> {
    const row = await this.prisma.runner.findUnique({ where: { id: runnerId }, select: { selfUpdateNowRequestedAt: true } });
    const at = row?.selfUpdateNowRequestedAt;
    if (!at) return undefined;
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, selfUpdateNowRequestedAt: at },
      data: { selfUpdateNowRequestedAt: null },
    });
    return claimed.count > 0 ? true : undefined;
  }

  /**
   * The snapshots this runner's open forked tasks start from (docs/task-fork-from-session-design.md §2.6, SR55): the
   * distinct `fork_sha` of every OPEN or IN_PROGRESS task forked on this runner. The runner deletes each keep-alive ref
   * whose snapshot is not listed, so a task that closed lets its snapshot go. Only to a process that declares
   * task-fork/v1; undefined otherwise, which deletes nothing. Reads only, through `task_fork_snapshot_idx` (1130),
   * which holds only forked tasks: the owner's status index is no entry when one owner holds nearly every task.
   */
  private async forkSnapshotsOpen(
    runner: { id: string; ownerId: string },
    capabilities: string | string[] | undefined,
  ): Promise<string[] | undefined> {
    if (!runnerSupportsCapability(capabilities, TASK_FORK_V1)) return undefined;
    const accounts = await accountsOfRunner(this.prisma, runner);
    const rows = await this.prisma.task.findMany({
      where: { ownerId: { in: accounts }, status: { in: ['OPEN', 'IN_PROGRESS'] }, forkRunnerId: runner.id, forkSha: { not: null } },
      select: { forkSha: true },
      distinct: ['forkSha'],
    });
    return rows.map((r) => r.forkSha as string);
  }

  /**
   * The owner's Check again while it waits (docs/claude-region-check-contract.md §7): `{ requestedAt }` on every beat of
   * a process that declares claude-region/v1, until a check at or after it reaches GET /runner/region-check, which
   * clears it (recordRegionCheck), or until REGION_CHECK_REQUEST_TTL_MS has passed. Redelivered rather than claimed, so
   * an answer lost on the way loses nothing: the runner checks once per requestedAt. A process without the capability
   * is handed nothing, since it would not check: 0.1.242 was the first runner to declare it, and the runners of the
   * link before it (0.1.237 to 0.1.241) still work with this server. Reads only.
   */
  private async drainRegionCheckRequest(
    runnerId: string,
    /** The capabilities header as it arrived, read through runnerSupportsCapability. */
    capabilities: string | string[] | undefined,
  ): Promise<ClaudeRegionCheckRequest | undefined> {
    if (!runnerSupportsCapability(capabilities, CLAUDE_REGION_V1)) return undefined;
    const r = await this.prisma.runner.findUnique({ where: { id: runnerId }, select: { regionCheckRequestedAt: true } });
    return regionCheckRequestOf(r?.regionCheckRequestedAt, new Date());
  }

  /** The on-demand reclaim this runner should perform. Redelivery is deduplicated by operationId. */
  private async drainWorktreeReclaimRequest(
    runnerId: string,
    capabilities: string | string[] | undefined,
  ): Promise<WorktreeReclaimCommand | undefined> {
    if (!runnerSupportsCapability(capabilities, WORKTREE_RECLAIM_CAPABILITY)) return undefined;
    const row = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: {
        worktreeReclaimId: true, worktreeReclaimStatus: true,
        worktreeReclaimIncludeIdle: true, worktreeReclaimAt: true,
      },
    });
    if (row?.worktreeReclaimStatus !== 'pending' || !row.worktreeReclaimId) return undefined;
    const requestedAt = row.worktreeReclaimAt;
    if (requestedAt && Date.now() - requestedAt.getTime() > WORKTREE_RECLAIM_TIMEOUT_MS) {
      await this.prisma.runner.updateMany({
        where: { id: runnerId, worktreeReclaimId: row.worktreeReclaimId, worktreeReclaimStatus: 'pending' },
        data: {
          worktreeReclaimStatus: 'failed',
          worktreeReclaimResult: worktreeReclaimTimeoutResult(row.worktreeReclaimId) as unknown as Prisma.InputJsonValue,
        },
      });
      return undefined;
    }
    return {
      operationId: row.worktreeReclaimId,
      includeIdle: row.worktreeReclaimIncludeIdle === true,
      ...(requestedAt ? { requestedAt: requestedAt.toISOString() } : {}),
    };
  }

  /**
   * The checkout repair this runner should run, if one is in flight.
   *
   * `pending` is re-delivered every heartbeat until the runner reports an outcome — the repair is
   * idempotent (a clean checkout is a no-op) and short, so redelivery is cheaper than a claim
   * protocol. An abandoned request is swept on the same principle as the sign-in/install relays:
   * past the window nothing is running it, and leaving it pending would block the next attempt.
   */
  private async drainRepoCleanupRequest(runnerId: string): Promise<RepoCleanupCommand | undefined> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: { repoCleanupStatus: true, repoCleanupRoot: true, repoCleanupAt: true },
    });
    if (r?.repoCleanupStatus !== 'pending' || !r.repoCleanupRoot) return undefined;
    const started = r.repoCleanupAt?.getTime() ?? 0;
    if (started && Date.now() - started > REPO_CLEANUP_TIMEOUT_MS) {
      await this.prisma.runner.update({
        where: { id: runnerId },
        data: {
          repoCleanupStatus: 'failed',
          repoCleanupMessage: 'Clean-up timed out — the runner never picked it up. Try again.',
        },
      });
      return undefined;
    }
    return { root: r.repoCleanupRoot, requestedAt: r.repoCleanupAt?.toISOString() ?? '' };
  }

  /**
   * The directory this runner should report local Claude Code history for, if anyone is asking.
   *
   * Handed over ONCE rather than redelivered until answered, unlike the relays above. What waits
   * on this is a person with a form open: an unanswered request should expire quietly — retyping
   * the path asks again — instead of being retried forever at a runner too old to know the field,
   * or scanned twice because the answer's own POST crossed the next heartbeat.
   *
   * The hand-over is a compare-and-set on the state it was read in, so two API replicas draining
   * the same moment give the scan to one runner process rather than both.
   */
  private async drainClaudeHistoryRequest(
    runnerId: string,
  ): Promise<RunnerHeartbeatResponse['claudeHistoryRequest']> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: { claudeHistoryStatus: true, claudeHistoryPath: true, claudeHistoryAt: true },
    });
    if (r?.claudeHistoryStatus !== 'pending' || !r.claudeHistoryPath) return undefined;
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, claudeHistoryStatus: 'pending', claudeHistoryPath: r.claudeHistoryPath },
      data: { claudeHistoryStatus: 'scanning' },
    });
    if (claimed.count === 0) return undefined;
    return { workDir: r.claudeHistoryPath, requestedAt: r.claudeHistoryAt?.toISOString() ?? '' };
  }

  /**
   * The path this runner should report on, if anyone is asking (docs/first-workspace-contract.md §2.3).
   *
   * Handed over ONCE, as the Claude history scan above is and for its reasons: what waits on it is a person choosing a
   * folder, and an unanswered question is asked again by asking again rather than retried at a runner that may never
   * answer. The hand-over is a compare-and-set on the state it was read in — `pending`, about that path — so two API
   * replicas draining at the same moment give it to one runner process.
   */
  private async drainDirProbeRequest(runnerId: string): Promise<RunnerHeartbeatResponse['dirProbeRequest']> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: { dirProbeStatus: true, dirProbePath: true, dirProbeAt: true },
    });
    if (r?.dirProbeStatus !== 'pending' || !r.dirProbePath) return undefined;
    const claimed = await this.prisma.runner.updateMany({
      where: { id: runnerId, dirProbeStatus: 'pending', dirProbePath: r.dirProbePath },
      data: { dirProbeStatus: 'probing' },
    });
    if (claimed.count === 0) return undefined;
    return { path: r.dirProbePath, requestedAt: r.dirProbeAt?.toISOString() ?? '' };
  }

  /**
   * Runner → control plane: how the checkout repair went.
   *
   * The reported state also corrects the stored health snapshot for that root, so the warning
   * clears the moment the repair lands instead of lingering until the runner's next scan (a minute
   * of a banner insisting merges are blocked when they aren't).
   */
  @UseGuards(RunnerAuthGuard)
  @Post('repo-cleanup-result')
  @HttpCode(200)
  async repoCleanupResult(
    @CurrentRunner() runner: { id: string },
    @Body() body: RunnerRepoCleanupResult,
  ) {
    const status = body?.status;
    if (status !== 'done' && status !== 'failed') {
      throw new BadRequestException('Unknown repo cleanup status');
    }
    const current = await this.prisma.runner.findUnique({
      where: { id: runner.id },
      select: { repoHealth: true },
    });
    const reports = readRunnerRepoHealth(current?.repoHealth);
    const repaired =
      body.root && body.state
        ? reports.map((r) => (r.root === body.root ? { ...r, state: body.state!, paths: [] } : r))
        : reports;
    await this.prisma.runner.update({
      where: { id: runner.id },
      data: {
        repoCleanupStatus: status,
        repoCleanupBranch: body.rescueBranch ?? null,
        repoCleanupMessage: body.message ?? null,
        repoHealth: repaired as unknown as Prisma.InputJsonValue,
      },
    });
    return { ok: true };
  }

  /** Runner → control plane: the structured outcome of an on-demand reclaim. */
  @UseGuards(RunnerAuthGuard)
  @Post('worktree-reclaim-result')
  @HttpCode(200)
  async worktreeReclaimResult(
    @CurrentRunner() runner: { id: string },
    @Body() body: WorktreeReclaimResult,
  ): Promise<{ accepted: boolean }> {
    const result = readWorktreeReclaimResult(body);
    if (!result) throw new BadRequestException('Malformed worktree reclaim result');
    const stored = await this.prisma.runner.updateMany({
      where: {
        id: runner.id,
        worktreeReclaimId: result.operationId,
        worktreeReclaimStatus: 'pending',
      },
      data: {
        worktreeReclaimStatus: result.status,
        worktreeReclaimResult: result as unknown as Prisma.InputJsonValue,
      },
    });
    if (stored.count === 0) {
      const current = await this.prisma.runner.findFirst({
        where: { id: runner.id, worktreeReclaimId: result.operationId },
        select: { id: true },
      });
      if (!current) throw new NotFoundException('worktree reclaim operation not found');
    }
    return { accepted: stored.count === 1 };
  }

  /** The main checkout relay, or the reason an answer to it cannot be taken without it. */
  private mainCheckoutRelay(): MainCheckoutService {
    if (!this.mainCheckout) {
      throw new HttpException({ code: 'MAIN_CHECKOUT_RELAY_UNAVAILABLE', message: 'this control plane runs no main checkout relay' }, 503);
    }
    return this.mainCheckout;
  }

  /** Runner → control plane: the snapshot (and patches) a main checkout read asked for (contract §10). */
  @UseGuards(RunnerAuthGuard)
  @Post('main-checkout/:id/snapshot')
  @HttpCode(200)
  mainCheckoutSnapshot(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) id: string,
    @Body() body: MainCheckoutSnapshotAnswer,
  ): Promise<{ accepted: boolean }> {
    return this.mainCheckoutRelay().snapshotAnswer(runner.id, id, body);
  }

  /** Runner → control plane: how a main checkout action went (contract §6, §10). A repeat, or a result after the
   *  control plane already finished the request, is accepted and changes nothing it decided. */
  @UseGuards(RunnerAuthGuard)
  @Post('main-checkout/:id/result')
  @HttpCode(200)
  mainCheckoutResult(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) id: string,
    @Body() body: MainCheckoutActionResult,
  ): Promise<{ accepted: boolean }> {
    return this.mainCheckoutRelay().actionResult(runner.id, id, body);
  }

  /**
   * Runner → control plane: what Claude Code history that machine holds under the directory it was
   * asked about.
   *
   * Stored only while the relay still names that same path. Someone typing a directory asks about
   * several in a row, and an answer that arrives after the field moved on must be dropped rather
   * than become the verdict on what is there now — offering to import a different project's
   * conversations is the one mistake this feature cannot make.
   *
   * The body is re-read rather than trusted: it crosses the runner boundary, which nothing
   * validates on the way in, and it is rendered as a number of conversations and a list of titles.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('claude-history-result')
  @HttpCode(200)
  async claudeHistoryResult(
    @CurrentRunner() runner: { id: string },
    @Body() body: RunnerClaudeHistoryResult,
  ) {
    const workDir = typeof body?.workDir === 'string' ? body.workDir.trim() : '';
    if (!workDir) throw new BadRequestException('workDir is required');
    const count = (value: unknown): number =>
      typeof value === 'number' && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
    const text = (value: unknown, max: number): string | undefined =>
      typeof value === 'string' && value.trim() ? value.trim().slice(0, max) : undefined;
    // Filled to the cap with entries that could actually be imported, rather than capped first and
    // then filtered: an entry with no session id is one no import could ever be keyed on, and a
    // body padded with them must not shrink the answer below what one scan is allowed to carry.
    // Bounded either way — it stops at the cap however long the list is.
    const transcripts: ClaudeHistoryTranscript[] = [];
    for (const t of Array.isArray(body?.transcripts) ? body.transcripts : []) {
      if (transcripts.length >= CLAUDE_HISTORY_MAX_TRANSCRIPTS) break;
      const claudeSessionId = text(t?.claudeSessionId, 64);
      if (!claudeSessionId) continue;
      const title = text(t?.title, 200);
      transcripts.push({
        claudeSessionId,
        ...(title ? { title } : {}),
        lastActiveAt: text(t?.lastActiveAt, 40) ?? '',
        messages: count(t?.messages),
      });
    }
    const result: RunnerClaudeHistoryResult = {
      workDir,
      windowDays: count(body?.windowDays),
      conversations: Math.max(count(body?.conversations), transcripts.length),
      bytes: count(body?.bytes),
      events: count(body?.events),
      transcripts,
      ...(text(body?.error, 500) ? { error: text(body?.error, 500) } : {}),
    };
    const stored = await this.prisma.runner.updateMany({
      where: { id: runner.id, claudeHistoryPath: workDir },
      data: {
        claudeHistoryStatus: result.error ? 'failed' : 'done',
        claudeHistoryResult: result as unknown as Prisma.InputJsonValue,
      },
    });
    return { ok: true, applied: stored.count > 0 };
  }

  /**
   * Runner → control plane: what is at the path it was asked about (docs/first-workspace-contract.md §2.4).
   *
   * Stored only while the relay still names that path, as the Claude history answer is: someone choosing a folder asks
   * about several in a row, and an answer that arrives after they moved on is dropped rather than made the verdict on
   * the one in the field now. A probe that could not look answers too, with its `error`, and is `done` all the same.
   * The body is re-read rather than trusted (readDirProbeResult).
   */
  @UseGuards(RunnerAuthGuard)
  @Post('dir-probe-result')
  @HttpCode(200)
  async dirProbeResult(
    @CurrentRunner() runner: { id: string },
    @Body() body: RunnerDirProbeResult,
  ) {
    const answer = readDirProbeResult(body);
    if (!answer) throw new BadRequestException('path and result are required');
    const stored = await this.prisma.runner.updateMany({
      where: { id: runner.id, dirProbePath: answer.path },
      data: { dirProbeStatus: 'done', dirProbeResult: answer as unknown as Prisma.InputJsonValue },
    });
    return { ok: true, applied: stored.count > 0 };
  }

  /**
   * POST /runner/guide-probe-result — what this runner collected for the guide (docs/guide-in-ask-design.md §4.4),
   * redacted before it left the machine. Stored only for the collection this runner was handed and has not answered,
   * and only what was asked for: the body is re-read against the request rather than trusted
   * (HelpAskProbes.store). It is held for the person to read; the model sees none of it until they send it.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('guide-probe-result')
  @HttpCode(200)
  async guideProbeResult(
    @CurrentRunner() runner: { id: string },
    @Body() body: RunnerGuideProbeResult,
  ) {
    if (!this.guideProbes) return { ok: true, applied: false };
    return this.guideProbes.store(runner.id, body);
  }

  /**
   * The engine install this runner should be running, if one is in flight.
   *
   * `pending` re-delivers every heartbeat until the runner's first report moves the row to
   * `installing` — the runner's own guard makes the repeat a no-op. An abandoned install is swept
   * here for the same reason sign-ins are: the runner's installer times out on its own, so a row
   * still in flight past that window has no process behind it and would block the next attempt.
   *
   * Cursor CLI's install is judged again on the runner as this heartbeat has just described it
   * (runnerKnowsEngine), which the start (RunnersService.startInstall) could only check against the
   * last one: a process that does not know Cursor CLI is never handed it, and the install is settled
   * as failed with the words that say to update it rather than left to time out.
   */
  private async drainInstallRequest(runnerId: string): Promise<InstallCommand | undefined> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: {
        installStatus: true,
        installEngine: true,
        installAt: true,
        installMode: true,
        capabilities: true,
        capabilitiesReportedAt: true,
        engines: true,
      },
    });
    if (!r?.installStatus) return undefined;
    const update = r.installMode === 'update';
    const started = r.installAt?.getTime() ?? 0;
    if (started && Date.now() - started > INSTALL_RELAY_TIMEOUT_MS) {
      if (r.installStatus === 'pending' || r.installStatus === 'installing') {
        await this.prisma.runner.update({
          where: { id: runnerId },
          data: {
            installStatus: 'failed',
            installMessage: update
              ? 'Update timed out — start it again, or run `orbit engine-update` on that machine.'
              : 'Install timed out — start it again, or run the command by hand.',
          },
        });
      }
      return undefined;
    }
    if (r.installStatus !== 'pending') return undefined;
    // An update names no engine — it does every CLI already on the machine, like the engine-update loop.
    if (update) return { attempt: r.installAt?.toISOString() ?? '', mode: 'update' };
    if (!isInstallEngine(r.installEngine)) return undefined;
    if ((r.installEngine === 'grok' || r.installEngine === 'cursor' || r.installEngine === 'pi') && !runnerKnowsEngine(r, r.installEngine)) {
      // On the install this read, so one started since is never the one settled.
      await this.prisma.runner.updateMany({
        where: { id: runnerId, installStatus: 'pending', installEngine: r.installEngine, installAt: r.installAt },
        data: {
          installStatus: 'failed',
          installMessage: r.installEngine === 'grok' ? GROK_RUNNER_UPGRADE_ERROR : r.installEngine === 'pi' ? PI_RUNNER_UPGRADE_ERROR : CURSOR_RUNNER_UPGRADE_ERROR,
        },
      });
      return undefined;
    }
    return { engine: r.installEngine, attempt: r.installAt?.toISOString() ?? '', mode: 'install' };
  }

  /** Runner → control plane: one step of the engine-install relay, scoped to the runner itself. */
  @UseGuards(RunnerAuthGuard)
  @Post('install-result')
  @HttpCode(200)
  async installResult(@CurrentRunner() runner: { id: string }, @Body() body: InstallResult) {
    const status = body?.status;
    if (status !== 'installing' && status !== 'done' && status !== 'failed') {
      throw new BadRequestException('Unknown install status');
    }
    await this.prisma.runner.update({
      where: { id: runner.id },
      data: {
        installStatus: status,
        // The command survives the outcome: on failure it is what the user runs by hand.
        installCommand: body.command ?? undefined,
        installMessage: body.message ?? null,
      },
    });
    return { ok: true };
  }

  /**
   * The next step of this runner's sign-in relay, if one is in flight.
   *
   * `pending` re-delivers `start` every heartbeat until the runner's first status report moves
   * the row to `awaiting_code` — the runner's own guard makes the repeat a no-op. A pasted code
   * is delivered exactly once and cleared immediately: it is single-use, so re-sending it after
   * the CLI consumed it would only ever fail, and holding it longer keeps a credential at rest
   * for no reason.
   *
   * An abandoned relay is swept here rather than by a timer: the runner kills its own CLI after
   * loginRelayTimeout, so a row still `pending`/`awaiting_code` past that window has no process
   * behind it and would otherwise block sign-in forever.
   *
   * A `cancelling` row is an Antigravity sign-in the user dismissed (RunnersService.cancelLogin):
   * its `cancel` is handed over once, and the row is cleared by the same compare-and-set that
   * claims it, so a sign-in started since is never the one taken away.
   */
  private async drainLoginRequest(
    runnerId: string,
    /** The capabilities header as it arrived. */
    capabilities: string | string[] | undefined,
    /** The OS header as it arrived (runner-platform.ts). */
    osHeader?: string,
    /** Whether the link gateway forwarded the beat, which may reach any apiserver process. */
    overLink = false,
    providerHeader?: string,
  ): Promise<LoginCommand | undefined> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: {
        loginStatus: true,
        loginEngine: true,
        loginAccount: true,
        loginAccountName: true,
        loginRegion: true,
        loginCode: true,
        loginAt: true,
        loginBrowser: true,
        // Whose sign-in it is, and whose browser this runner has, on a team's.
        loginById: true,
        managedRunner: { select: { assignedToId: true } },
        // Whether a Claude sign-in may go out at all (the region check, below), and the machine its refusal names.
        name: true,
        displayName: true,
        region: true,
      },
    });
    if (!r?.loginStatus) return undefined;
    const attempt = r.loginAt?.toISOString() ?? '';
    if (r.loginStatus === 'cancelling') {
      const { count } = await this.prisma.runner.updateMany({
        where: { id: runnerId, loginStatus: 'cancelling', loginAt: r.loginAt },
        data: { loginStatus: null, loginEngine: null, loginAt: null },
      });
      return count > 0 ? { action: 'cancel', engine: r.loginEngine as LoginEngine, attempt } : undefined;
    }
    const started = r.loginAt?.getTime() ?? 0;
    if (started && Date.now() - started > loginRelayTimeoutMs(r.loginEngine)) {
      loginCodeRelay.drop(runnerId);
      if (r.loginStatus === 'pending' || r.loginStatus === 'awaiting_code' || r.loginStatus === 'awaiting_approval') {
        await this.prisma.runner.update({
          where: { id: runnerId },
          data: {
            loginStatus: 'failed',
            loginCode: null,
            loginUserCode: null,
            loginMessage: 'Sign-in timed out — start it again.',
          },
        });
      }
      return undefined;
    }
    // NULL predates the relay driving anything but claude.
    const engine = (r.loginEngine as LoginCommand['engine']) ?? 'claude';
    if (engine === 'grok' && !runnerAdvertisesProvider(providerHeader, AgentProvider.GROK)) return undefined;
    if (r.loginStatus === 'pending') {
      const account = r.loginAccount ?? undefined;
      const accountName = r.loginAccountName ?? undefined;
      // Kimi's site, only ever stored for Kimi (RunnersService.startLogin) and handed over only for it.
      const region = engine === 'kimi' && isKimiRegion(r.loginRegion) ? r.loginRegion : undefined;
      // Antigravity's Google sign-in is judged again on the process polling now — the relay it
      // declares and the OS it names — which the start (RunnersService.startLogin) could only
      // check against the last heartbeat's.
      // Claude's sign-in talks to Anthropic, so a process whose Claude connection is in a region Anthropic does not
      // offer Claude in is sent none (docs/claude-region-check-contract.md §12): the sign-in fails with board 04's
      // sentence. Judged on what this process declares, as the rest is; one without claude-region/v1 is never gated.
      const regionBlocked = engine === 'claude'
        ? blockedRunnerRegion({ region: r.region, capabilities: parseRunnerCapabilities(capabilities) }, new Date())
        : null;
      const refusal = regionBlocked
        ? claudeRegionSignInRefusal(regionMachineName(r), regionBlocked.name)
        : engine === 'antigravity'
          ? antigravityGoogleLoginRefusal({ capabilities: withRunnerOs(parseRunnerCapabilities(capabilities) ?? [], osHeader) })
          : null;
      if (refusal) {
        await this.prisma.runner.update({
          where: { id: runnerId },
          data: { loginStatus: 'failed', loginMessage: refusal },
        });
        return undefined;
      }
      return {
        action: 'start',
        engine,
        attempt,
        // Only when named, so a start for the runner's own login is the shape it always was.
        ...(account ? { account } : {}),
        ...(accountName ? { accountName } : {}),
        ...(region ? { region } : {}),
        ...(r.loginById ? { team: true } : {}),
      };
    }
    // Antigravity's code never touched the row: it is in an apiserver process's memory, bound to the attempt
    // it was pasted for, and this is the one heartbeat that hands it over (login-code-relay.ts). An HTTPS beat
    // reaches the main process, where the paste did; one the link gateway forwarded may reach any, and takes
    // it from whichever holds it, for this attempt.
    const heldCode =
      engine !== 'antigravity' || r.loginStatus !== 'awaiting_code'
        ? undefined
        : overLink
          ? await loginCodeRelay.takeAnywhere(runnerId, attempt)
          : loginCodeRelay.take(runnerId, attempt);
    // With the account it is for, as the stored code below goes: a sign-in adding an Antigravity account
    // runs in that account's own directory, and the runner routes the paste by account.
    if (heldCode) {
      return { action: 'code', engine, code: heldCode, attempt, ...(r.loginAccount ? { account: r.loginAccount } : {}) };
    }
    if (r.loginStatus === 'awaiting_code' && r.loginCode) {
      await this.prisma.runner.update({
        where: { id: runnerId },
        data: { loginCode: null },
      });
      // The account the code belongs to travels with it: with more than one Claude account, a
      // sign-in can be waiting in any of them, and the runner routes the paste by this pair
      // (loginAccountKey). An older control plane names none, and the runner falls back to the
      // engine's own login. So does the attempt, so that a code pasted for a sign-in since replaced
      // is never typed into its successor.
      return {
        action: 'code',
        engine,
        code: r.loginCode,
        attempt,
        ...(r.loginAccount ? { account: r.loginAccount } : {}),
      };
    }
    // The owner's Use the runner's browser (docs/runner-browser-engine-sign-in-design.md): redelivered until the
    // runner's report on the attempt says what became of it (loginResult), and only to a process that declares it. On a
    // team's, another member's sign-in is finished in the browser of their own machine (cloudBrowserSignIns).
    if (
      r.loginBrowser === 'requested'
      && (r.loginById === null || r.loginById === r.managedRunner?.assignedToId)
      && (r.loginStatus === 'awaiting_code' || r.loginStatus === 'awaiting_approval')
      && (parseRunnerCapabilities(capabilities) ?? []).includes(LOGIN_RUNNER_BROWSER_V1)
    ) {
      return { action: 'browser', engine, attempt, ...(r.loginAccount ? { account: r.loginAccount } : {}) };
    }
    return undefined;
  }

  /**
   * The account removal this runner still owes, if one is in flight.
   *
   * Redelivered every heartbeat until the runner's report moves the row on, exactly like the
   * sign-in relay's start, and for the same reason: the request reaches the machine on its next
   * check-in and nothing else carries it. A process that does not declare account removal has no
   * such operation at all, so asking it to carry one out would leave the account on the machine
   * while the page said it was gone — it is refused here, in words the person who pressed the
   * button can read.
   *
   * An abandoned request is swept here rather than by a timer: a runner offline past the window has
   * not removed anything, and the row would otherwise stay `pending` forever.
   *
   * With none in flight, a process that can (`account-sign-out/v1`) is handed the next login a member
   * who left the team still has on the machine, to sign out.
   */
  private async drainAccountRemoveRequest(
    runnerId: string,
    /** The capabilities header as it arrived. */
    capabilities: string | string[] | undefined,
  ): Promise<AccountRemoveCommand | undefined> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: {
        accountRemoveEngine: true,
        codexAccountRemoveAccount: true,
        codexAccountRemoveStatus: true,
        codexAccountRemoveAt: true,
        codexAccountRemoveSessions: true,
        accountRemoveAction: true,
        accountRemoveForce: true,
      },
    });
    if (r?.codexAccountRemoveStatus !== 'pending') {
      return r && runnerSupportsCapability(capabilities, ACCOUNT_SIGN_OUT_V1) ? nextOwedSignOut(this.prisma, runnerId, r) : undefined;
    }
    const started = r.codexAccountRemoveAt?.getTime() ?? 0;
    // A removal waiting on its sessions to move to another account waits out their turns, too.
    const moving = (r.codexAccountRemoveSessions?.length ?? 0) > 0;
    if (started && Date.now() - started > (moving ? ACCOUNT_REMOVE_MOVE_TIMEOUT_MS : LOGIN_RELAY_TIMEOUT_MS)) {
      await this.prisma.runner.update({
        where: { id: runnerId },
        data: {
          codexAccountRemoveStatus: 'failed',
          codexAccountRemoveMessage: moving
            ? 'Its sessions did not leave this account in time — try again once their turns finish.'
            : 'This runner did not answer — try again.',
          codexAccountRemoveSessions: [],
        },
      });
      return undefined;
    }
    const account = r.codexAccountRemoveAccount;
    if (!account) return undefined;
    // A row written before accounts-per-engine meant Codex.
    const engine = (r.accountRemoveEngine as LoginCommand['engine']) ?? 'codex';
    const attempt = r.codexAccountRemoveAt?.toISOString() ?? '';
    // A sign-out (RunnersService.signOutDefault, nextOwedSignOut) moves no session: the runner refuses
    // while any runs on the account, or signs out under them when it is forced.
    if (r.accountRemoveAction === 'sign-out') {
      return { engine, account, action: 'sign-out', attempt, ...(r.accountRemoveForce ? { force: true } : {}) };
    }
    const moves = moving ? await this.accountRemoveMoves(runnerId, engine, account, r.codexAccountRemoveSessions ?? []) : [];
    return { engine, account, attempt, ...(moves.length > 0 ? { moves } : {}) };
  }

  /**
   * Where each session a removal moved off `account` now is: the account its row names for `engine`,
   * which moveOffRemovedAccount wrote. A session with no engine running takes its reload only at its
   * next claim, so the runner carries it there itself (runner-go account_cold_move.go). Only this
   * runner's sessions, and only those moved to another account.
   */
  private async accountRemoveMoves(runnerId: string, engine: string, account: string, sessionIds: string[]): Promise<AccountRemoveMove[]> {
    if (!isAccountEngine(engine) || sessionIds.length === 0) return [];
    const column = ACCOUNT_CHOICE[engine];
    const rows = (await this.prisma.session.findMany({
      where: { id: { in: sessionIds }, assignedRunnerId: runnerId },
      select: { id: true, [column]: true },
    })) as unknown as Array<{ id: string } & Record<string, unknown>>;
    return rows.flatMap((row) => {
      const to = row[column];
      return typeof to === 'string' && to !== account ? [{ sessionId: row.id, account: to }] : [];
    });
  }

  /**
   * Runner → control plane: what one account removal came to.
   *
   * A report names the request it is about. One about a request this row has moved past — the
   * person asked again, or cancelled by starting something else — changes nothing.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('codex-account-remove-result')
  @HttpCode(200)
  async codexAccountRemoveResult(@CurrentRunner() runner: { id: string }, @Body() body: CodexAccountRemoveResult) {
    // A report on the codex-named route an older control plane reads. A report that names another
    // engine is refused rather than applied: it arrived on the wrong route, and writing it would
    // close out a removal it never carried out.
    if (body?.engine !== undefined && body.engine !== 'codex') {
      throw new BadRequestException('Unknown engine for this route');
    }
    return this.applyAccountRemoveResult(runner.id, body, 'codex');
  }

  /**
   * Runner → control plane: what one account removal came to, naming its engine.
   *
   * The same report the codex-named route takes, for every engine whose store a removal can be in —
   * including Codex, whose requests a current control plane hands over on the engine-tagged field —
   * and for a sign-out of Grok, which keeps one login and no store.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('account-remove-result')
  @HttpCode(200)
  async accountRemoveResult(@CurrentRunner() runner: { id: string }, @Body() body: AccountRemoveResult) {
    const engine = body?.engine;
    if (!isLoginEngine(engine)) {
      throw new BadRequestException('Unknown engine');
    }
    return this.applyAccountRemoveResult(runner.id, body, engine);
  }

  /**
   * Apply one removal report to the row that asked for it, if that row is still the one it is about.
   *
   * A report names the request it answers (account, attempt, engine) and changes nothing when the
   * row has moved past it — the person asked again, or cancelled by starting something else.
   */
  private async applyAccountRemoveResult(
    runnerId: string,
    body: AccountRemoveResult,
    engine: LoginEngine,
  ) {
    const status = body?.status;
    if (status !== 'done' && status !== 'failed') {
      throw new BadRequestException('Unknown removal status');
    }
    if (body.account !== undefined && !ACCOUNT_ID_PATTERN.test(String(body.account))) {
      throw new BadRequestException('Unknown account');
    }
    const attempt = body.attempt ? new Date(body.attempt) : undefined;
    if (attempt && Number.isNaN(attempt.getTime())) {
      throw new BadRequestException('attempt must be the request this reports on');
    }
    // Of the ids a refusal names, only sessions this runner runs are kept: a machine's report must not put
    // another account's session ids on its row, even though the page reads only the viewer's back.
    const named = status === 'failed' ? accountInUseSessionIds(body) : [];
    let sessionIds = named.length === 0 ? [] : (await this.prisma.session.findMany({
      where: { id: { in: named }, assignedRunnerId: runnerId },
      select: { id: true },
    })).map((row) => row.id).sort((x, y) => named.indexOf(x) - named.indexOf(y));
    // The removal this report is about, engine included: a report from a runner that carried out a
    // Claude removal must not close out a Codex one. A row asked for before this build (no engine
    // stored) therefore matches nothing — the relay's window then fails it with "This runner did not
    // answer — try again", which for a request the previous build handed over is the honest outcome,
    // and the person who pressed it can press it again.
    const asked = {
      id: runnerId,
      codexAccountRemoveStatus: 'pending',
      accountRemoveEngine: engine,
      ...(body.account ? { codexAccountRemoveAccount: body.account } : {}),
      ...(attempt ? { codexAccountRemoveAt: attempt } : {}),
    };
    // A sign-out leaves the account where it is: its sessions are not moved off it — the refusal lists
    // them, and the person decides — and its Orbit name stays.
    const row = await this.prisma.runner.findFirst({
      where: asked,
      select: { codexAccountRemoveAccount: true, accountRemoveAction: true },
    });
    const signOut = row?.accountRemoveAction === 'sign-out';
    // Sessions in the account do not keep it: each moves to another of the runner's accounts, and the
    // removal stays pending — redelivered every heartbeat — until the last has left (an idle one at its
    // reload, a running one after its turn). Only those that cannot leave refuse it.
    if (sessionIds.length > 0 && this.sessions && isAccountEngine(engine) && !signOut) {
      if (row?.codexAccountRemoveAccount) {
        const stuck = await this.sessions.moveOffRemovedAccount(runnerId, engine, row.codexAccountRemoveAccount, sessionIds);
        if (stuck.length === 0) {
          const { count } = await this.prisma.runner.updateMany({
            where: asked,
            data: { codexAccountRemoveMessage: null, codexAccountRemoveSessions: sessionIds },
          });
          return { ok: true, applied: count > 0 };
        }
        sessionIds = stuck;
      }
    }
    const { count } = await this.prisma.runner.updateMany({
      where: asked,
      data: {
        codexAccountRemoveStatus: status,
        // Only a failure carries one; a success clears whatever the last one said.
        codexAccountRemoveMessage: status === 'failed' ? (body.message ?? null) : null,
        // The sessions a refusal names, which the page lists (accountRemoveSessionsOf reads only those
        // this runner runs for the viewer); a success, or any other refusal, names none.
        codexAccountRemoveSessions: sessionIds,
      },
    });
    // The name the account was given in Orbit goes with it (RunnersService.renameAccount), and so does
    // its mark as a former Default: nothing would show them again, and a slot added later under the
    // same id must not inherit them.
    if (count > 0 && status === 'done' && body.account && !signOut) {
      await this.prisma.$executeRaw`
        UPDATE "runner"
           SET "account_names" = "account_names" #- ARRAY[${engine}::text, ${body.account}::text]
                                 #- ARRAY[${FORMER_DEFAULT_KEY}::text, ${engine}::text, ${body.account}::text]
         WHERE "id" = ${runnerId}::uuid
           AND ("account_names" #> ARRAY[${engine}::text, ${body.account}::text] IS NOT NULL
                OR "account_names" #> ARRAY[${FORMER_DEFAULT_KEY}::text, ${engine}::text, ${body.account}::text] IS NOT NULL)`;
    }
    // On a team's runner the account is no longer anybody's. One its member signed out is still theirs, to sign in again.
    if (count > 0 && status === 'done' && row?.codexAccountRemoveAccount) {
      const slot = row.codexAccountRemoveAccount;
      await this.prisma.runnerLogin.deleteMany({
        where: { runnerId, engine, slot, ...(signOut && slot !== DEFAULT_ACCOUNT ? { userId: null } : {}) },
      });
    }
    return { ok: true, applied: count > 0 };
  }

  /**
   * The Set as default swap a runner is handed on its heartbeat (docs/claude-default-swap-contract.md §5): redelivered
   * while it is `pending`, like the removal's. Swept here rather than by a timer: past the relay window with no answer
   * from the runner, or past 6 hours once it has answered (it waits out turns in progress), the swap fails with the
   * words the page shows. A runner that no longer declares claude-account-swap/v1 would never answer, so it fails at
   * once. A failure changes no record of either account.
   */
  private async drainClaudeAccountSwapRequest(
    runnerId: string,
    capabilities: string | string[] | undefined,
  ): Promise<ClaudeAccountSwapCommand | undefined> {
    const r = await this.prisma.runner.findUnique({
      where: { id: runnerId },
      select: {
        claudeAccountSwapAccount: true, claudeAccountSwapStatus: true, claudeAccountSwapAt: true, claudeAccountSwapForeign: true,
      },
    });
    if (r?.claudeAccountSwapStatus !== 'pending' || !r.claudeAccountSwapAccount || !r.claudeAccountSwapAt) return undefined;
    const fail = async (message: string) => {
      await this.prisma.runner.updateMany({
        where: { id: runnerId, claudeAccountSwapStatus: 'pending', claudeAccountSwapAt: r.claudeAccountSwapAt },
        data: {
          claudeAccountSwapStatus: 'failed',
          claudeAccountSwapMessage: message,
          claudeAccountSwapWaiting: [],
          claudeAccountSwapForeign: Prisma.DbNull,
        },
      });
      await this.releaseClaudeAccountSwap(runnerId);
      return undefined;
    };
    if (capabilities !== undefined && !runnerSupportsCapability(capabilities, CLAUDE_ACCOUNT_SWAP_V1)) {
      return fail(CLAUDE_ACCOUNT_SWAP_TOO_OLD);
    }
    // `claude_account_swap_foreign` is written (as a list, empty or not) by every pending report, so a non-null one
    // says the runner has answered and is waiting out turns.
    const answered = r.claudeAccountSwapForeign !== null;
    if (Date.now() - r.claudeAccountSwapAt.getTime() > (answered ? ACCOUNT_REMOVE_MOVE_TIMEOUT_MS : LOGIN_RELAY_TIMEOUT_MS)) {
      return fail(answered ? CLAUDE_ACCOUNT_SWAP_TIMED_OUT : CLAUDE_ACCOUNT_SWAP_NO_ANSWER);
    }
    return { account: r.claudeAccountSwapAccount, attempt: r.claudeAccountSwapAt.toISOString() };
  }

  /** Once a swap is no longer pending, the work it held goes out: the claims it held, and each held session's inbox. */
  private async releaseClaudeAccountSwap(runnerId: string, sessionIds?: readonly string[]): Promise<void> {
    const held = sessionIds ?? (await this.prisma.session.findMany({
      where: {
        assignedRunnerId: runnerId, provider: 'claude', providerBuiltin: true, sessionKind: 'CONVERSATION',
        ...heldFilter(),
      },
      select: { id: true },
    })).map((row) => row.id);
    for (const id of held) this.realtime.notifyInbox(id);
    this.queue.notifySessionQueued(runnerId);
  }

  /**
   * Runner → control plane: where one Set as default swap stands (docs/claude-default-swap-contract.md §5). The same
   * body every time, the latest wins, and a report about a swap the row has moved past (another account or attempt,
   * or one no longer pending) changes nothing.
   *
   * `pending` names what the swap waits on. `failed` ends it and changes no record of either account. `done` ends it
   * and, in the same transaction, swaps every record Orbit keys by the two account ids (SessionsService
   * .applyClaudeAccountSwap); it is applied once.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('claude-account-swap-result')
  @HttpCode(200)
  async claudeAccountSwapResult(@CurrentRunner() runner: { id: string }, @Body() body: ClaudeAccountSwapResult) {
    const status = body?.status;
    if (status !== 'pending' && status !== 'done' && status !== 'failed') {
      throw new BadRequestException('Unknown swap status');
    }
    if (!ACCOUNT_ID_PATTERN.test(String(body.account ?? '')) || body.account === 'default') {
      throw new BadRequestException('Unknown account');
    }
    const attempt = new Date(String(body.attempt ?? ''));
    if (Number.isNaN(attempt.getTime())) throw new BadRequestException('attempt must be the request this reports on');
    const asked = {
      id: runner.id,
      claudeAccountSwapStatus: 'pending',
      claudeAccountSwapAccount: body.account,
      claudeAccountSwapAt: attempt,
    };
    if (status === 'pending') {
      // Only sessions this runner runs are kept, as for the removal's.
      const named = swapWaitingOn(body.waitingOn);
      const waiting = named.length === 0 ? [] : (await this.prisma.session.findMany({
        where: { id: { in: named }, assignedRunnerId: runner.id },
        select: { id: true },
      })).map((row) => row.id).sort((x, y) => named.indexOf(x) - named.indexOf(y));
      const { count } = await this.prisma.runner.updateMany({
        where: asked,
        data: {
          claudeAccountSwapWaiting: waiting,
          claudeAccountSwapForeign: swapForeignProcesses(body.foreignProcesses) as unknown as Prisma.InputJsonValue,
        },
      });
      return { ok: true, applied: count > 0 };
    }
    if (status === 'failed') {
      const { count } = await this.prisma.runner.updateMany({
        where: asked,
        data: {
          claudeAccountSwapStatus: 'failed',
          claudeAccountSwapMessage: typeof body.message === 'string' && body.message
            ? body.message.replace(/\p{Cc}/gu, ' ').slice(0, 500)
            : 'The runner could not set this account as the default.',
          claudeAccountSwapWaiting: [],
          claudeAccountSwapForeign: Prisma.DbNull,
        },
      });
      if (count > 0) await this.releaseClaudeAccountSwap(runner.id);
      return { ok: true, applied: count > 0 };
    }
    if (!this.sessions) throw new HttpException('sessions are not available', 503);
    const defaultMoved = body.now ? Boolean(body.now.accountAccountUuid) : true;
    const applied = await this.sessions.applyClaudeAccountSwap(
      runner.id, body.account, attempt, formerDefaultEmail(body.now?.accountEmail), defaultMoved,
    );
    if (applied) {
      this.queue.notifySessionQueued(runner.id);
      // The page shows the exchanged accounts at once, as for a sign-in.
      this.realtime.notifyRunnerWake(runner.id);
    }
    return { ok: true, applied: applied !== null };
  }

  /**
   * Runner → control plane: one step of the sign-in relay. Authenticated as the runner, and
   * scoped to it, so a runner can only ever move its own row. On a team's runner it records whose
   * the account signing in is, too (reportTeamSignIn).
   */
  @UseGuards(RunnerAuthGuard)
  @Post('login-result')
  @HttpCode(200)
  async loginResult(
    @CurrentRunner() runner: { id: string; ownerId?: string; loginById?: string | null; loginEngine?: string | null },
    @Body() body: LoginResult,
  ) {
    const status = body?.status;
    if (status !== 'awaiting_code' && status !== 'awaiting_approval' && status !== 'done' && status !== 'failed') {
      throw new BadRequestException('Unknown login status');
    }
    if (body.account !== undefined && !ACCOUNT_ID_PATTERN.test(String(body.account))) {
      throw new BadRequestException('Unknown account');
    }
    // A report names the start it is about. One about a start this row has moved past — the user
    // cancelled, or asked for another sign-in, which the runner may still be running beside this
    // one's successor — changes nothing. That includes an Antigravity sign-in whose cancel is still
    // on its way to the runner (`cancelling` keeps its attempt until then). An older runner names
    // none and is taken as it comes.
    const attempt = body.attempt ? new Date(body.attempt) : undefined;
    if (attempt && Number.isNaN(attempt.getTime())) {
      throw new BadRequestException('attempt must be the start this reports on');
    }
    const linked = status === 'awaiting_code' || status === 'awaiting_approval';
    const link = linked ? reportedLoginUrl(body.url) : null;
    // A link that is not an https page ends the sign-in here, unkept, whatever else the report says.
    const refused = link !== null && !isHttpsLoginUrl(link);
    const waiting = linked && !refused;
    // A failure may name the page its CLI asks the person to open before trying again (Google's account
    // verification). One that is not an https page is dropped, and the failure still says why.
    const failureLink = status === 'failed' ? reportedLoginUrl(body.url) : null;
    // When the link stops working, and why a sign-in failed: only what each can be is kept — a real
    // instant, and a reason this control plane knows — and nothing else rides on them. A runner newer
    // than this has its report taken all the same, without them.
    const expiresAt = typeof body.expiresAt === 'string' ? new Date(body.expiresAt) : null;
    const reason = LOGIN_FAILURE_REASONS.find((known) => known === body.reason) ?? null;
    // What the runner did with the owner's Use the runner's browser: kept while the link waits, and a waiting report
    // that says nothing of it (a rejected code's) leaves it as it was. Gone with the link.
    const browser = LOGIN_BROWSER_OUTCOMES.find((known) => known === body.browser) ?? null;
    const report: Prisma.RunnerUpdateManyArgs = {
      where: { id: runner.id, ...(attempt ? { loginAt: attempt, loginStatus: { not: 'cancelling' } } : {}) },
      data: {
        loginStatus: refused ? 'failed' : status,
        // A retry after a rejected code republishes the same still-valid URL, so just take
        // what the runner reported (reportedLoginUrl); clear any code still queued behind it either way.
        loginUrl: waiting ? link : failureLink !== null && isHttpsLoginUrl(failureLink) ? failureLink : null,
        // Only the device flow carries one, and it dies with the attempt it belongs to.
        loginUserCode: waiting && status === 'awaiting_approval' ? (body.userCode ?? null) : null,
        loginCode: null,
        loginMessage: refused ? LOGIN_LINK_REFUSED : (body.message ?? null),
        // How long the link at loginUrl lasts, kept while it waits and dropped with it.
        loginExpiresAt: waiting && expiresAt && !Number.isNaN(expiresAt.getTime()) ? expiresAt : null,
        loginReason: status === 'failed' ? reason : null,
        // Kept with `done` too: the Orbit Cloud runner closes the tab of another runner's sign-in once it reads that
        // runner signed in (cloudBrowserSignIns). Every reader shows it only while a link waits (loginStateOf).
        ...(waiting ? (browser ? { loginBrowser: browser } : {}) : status === 'done' && !refused ? {} : { loginBrowser: null }),
        // Which account is signing in. For a new one this is the first the control plane hears of
        // the slot the runner added for it.
        ...(body.account ? { loginAccount: body.account } : {}),
      },
    };
    const { loginById, ownerId } = runner;
    const engine = runner.loginEngine ?? 'claude';
    // Grok keeps one login, its Default. Any other engine's Default is nobody's on a team's runner.
    const slot = !isAccountEngine(engine) ? DEFAULT_ACCOUNT : body.account === DEFAULT_ACCOUNT ? undefined : body.account;
    const count = loginById && ownerId
      ? await reportTeamSignIn(this.prisma, this.logger, { id: runner.id, ownerId, loginById }, report,
        attempt && slot && (waiting || status === 'done') ? { engine, slot, done: status === 'done' } : null)
      : (await this.prisma.runner.updateMany(report)).count;
    // Whatever the runner says about the sign-in settles any code still held for it, as it clears
    // `login_code` above: an Antigravity code waits in memory, never in the row (login-code-relay.ts).
    if (count > 0) loginCodeRelay.drop(runner.id);
    return { ok: true, applied: count > 0 };
  }

  /**
   * What Cursor CLI on this runner answered `agent models` with, asked with a Cursor key the runner was
   * handed on a heartbeat to check (`cursorKeyChecks`): settles the check somebody is waiting on — a key
   * being connected, or a saved one checked again (ProvidersService.answerCursorKeyCheck). Only a check
   * handed to this runner, about the key it was handed, and once: anything else is `accepted: false`.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('cursor-key-check-result')
  @HttpCode(200)
  cursorKeyCheckResult(@CurrentRunner() runner: { id: string }, @Body() dto: CursorKeyCheckResultDto) {
    if (!this.providers) throw new Error('Cursor key checks are kept by ProvidersService, which this controller was built without');
    return this.providers.answerCursorKeyCheck(runner.id, dto);
  }

  /**
   * Mark pending work on a runtime this runner has not advertised (ADVERTISED_RUNTIMES: OpenCode,
   * Antigravity) visibly, before carrying on without it. `providerWhere` is the sessions that run on
   * it (providerDispatchWhereOn): those whose recorded engine it is, and — for a row without one — the
   * built-in slug and the configured rows that borrowed the runtime. The conditional update repeats
   * the scheduling predicates, so a capable claim/cancel racing this check can never have its
   * now-live/ended row stamped with a stale upgrade error. A notice that has to be read (Cursor CLI's,
   * persistedCursorRefusal) is read only once there is a row to mark, not on every claim.
   */
  private async markProviderUpgradeRequired(
    runnerId: string,
    providerWhere: Prisma.SessionWhereInput,
    notice: string | (() => Promise<string>),
    candidates?: Array<{ id: string; error: string | null }>,
  ): Promise<boolean> {
    const pending =
      candidates ??
      (await this.prisma.session.findMany({
        where: {
          assignedRunnerId: runnerId,
          AND: [turnStateFilter(['QUEUED'])],
          sessionKind: 'CONVERSATION',
          ...providerWhere,
          cancelRequestedAt: null,
        },
        select: { id: true, error: true },
      }));
    if (pending.length === 0) return false;
    const upgradeError = typeof notice === 'string' ? notice : await notice();
    const unmarked = pending
      .filter((session) => session.error !== upgradeError)
      .map((session) => session.id);
    if (unmarked.length > 0) {
      const marked = await this.prisma.session.updateMany({
        where: {
          id: { in: unmarked },
          assignedRunnerId: runnerId,
          AND: [turnStateFilter(['QUEUED'])],
          sessionKind: 'CONVERSATION',
          ...providerWhere,
          cancelRequestedAt: null,
        },
        data: { error: upgradeError },
      });
      if (marked.count > 0) {
        for (const id of unmarked) this.realtime.publishSessionCreated(id);
      }
    }
    return true;
  }

  // ── Interactive sessions (Route B) ──

  /**
   * Returns one claimed session, or null when nothing is available, at once (runner-link-call.ts). A claim
   * sent again under the request id of one that claimed is answered with that claim's session
   * (QueueService.trySessionClaim).
   */
  @UseGuards(RunnerAuthGuard)
  @Get('sessions/claim')
  async claim(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Headers(RUNNER_PROVIDERS_HEADER) providerHeader?: string,
    @Res({ passthrough: true }) res?: Response,
    /** A managed runner's authorized instance: the claim re-checks it where work is handed out. */
    @CurrentManagedRunnerInstance() managedInstance?: ManagedRunnerInstance,
    @CurrentRunnerLink() link?: RunnerLinkContext,
    /**
     * A runner draining for an update names the only sessions it claims for, comma-separated: those whose
     * engine is running a turn on it (runner-go drainClaimScope). It sends one only to a server whose
     * heartbeat answer says `drainScopedClaims`. Ids that are not UUIDs are dropped; none left claims none.
     */
    @Query('drainScope') drainScope?: string,
    /**
     * A full runner's claim scope (ClaimingRunner.fullScope), comma-separated, empty for none: the sessions an
     * ordinary claim may take. It sends one only to a server whose heartbeat answer says `capacityClaims`.
     */
    @Query('fullScope') fullScopeParam?: string,
    /**
     * The sessions whose engine runs on this runner now, comma-separated (ClaimingRunner.residentEngines): a claim of
     * one does not record its mode over what that engine reported. Ids that are not UUIDs are dropped.
     */
    @Query('residentEngines') residentEnginesParam?: string,
  ): Promise<ClaimedSession | null> {
    const onlySessionIds = drainScope === undefined ? undefined : parseDrainScope(drainScope);
    if (onlySessionIds?.length === 0) return null;
    const fullScope = fullScopeParam === undefined ? undefined : parseDrainScope(fullScopeParam);
    const residentEngines = residentEnginesParam === undefined ? undefined : parseDrainScope(residentEnginesParam);
    // The claim outlives the request otherwise: a runner that stopped — a self-update re-exec, a
    // restart, its own claim timeout — leaves it going here, and the session it claims is answered
    // to nobody (see claimSessionForRunner). The response closing before anything was written to
    // it is the connection going away.
    let hungUp: AbortSignal | undefined;
    if (res) {
      const hangUp = new AbortController();
      res.once('close', () => hangUp.abort());
      hungUp = hangUp.signal;
    }
    const supportedProviders = advertisedRunnerProviders(providerHeader);
    const dshRefusal = supportedProviders.includes(AgentProvider.DSH)
      ? await persistedDshRefusal(this.prisma, runner.id)
      : null;
    if (dshRefusal === DSH_RUNNER_UPGRADE_ERROR) {
      supportedProviders.splice(supportedProviders.indexOf(AgentProvider.DSH), 1);
    }
    // Cursor CLI likewise only on a runner whose persisted heartbeat declares it too (migration 0426).
    if (
      supportedProviders.includes(AgentProvider.CURSOR) &&
      !(await persistedProviderSupport(this.prisma, runner.id, AgentProvider.CURSOR))
    ) {
      supportedProviders.splice(supportedProviders.indexOf(AgentProvider.CURSOR), 1);
    }
    if (
      supportedProviders.includes(AgentProvider.GROK) &&
      !(await persistedProviderSupport(this.prisma, runner.id, AgentProvider.GROK))
    ) {
      supportedProviders.splice(supportedProviders.indexOf(AgentProvider.GROK), 1);
    }
    if (
      supportedProviders.includes(AgentProvider.PI) &&
      !(await persistedProviderSupport(this.prisma, runner.id, AgentProvider.PI))
    ) {
      supportedProviders.splice(supportedProviders.indexOf(AgentProvider.PI), 1);
    }
    // Declared but not startable on this machine (not installed, or a platform or version the
    // runner rejects). The declaration stays as sent; the queue holds the dsh rows instead, and
    // they wait with that notice until a heartbeat reports the CLI ready, rather than failing.
    const dshUnavailable = dshRefusal === DSH_RUNNER_UPGRADE_ERROR ? null : dshRefusal;
    for (const { provider, upgradeError } of ADVERTISED_RUNTIMES) {
      if (supportedProviders.includes(provider)) continue;
      // Explain the stall on the OpenCode/Antigravity rows themselves — a Gemini key's included,
      // which runs on Antigravity under a slug of its own — and then carry on: the claim SQL (plus
      // migration 0080's and 0367's triggers, 0372's for the borrowed slugs) already keeps them away
      // from a legacy runner, so failing the request would only strand this runner's other work.
      const providerWhere = await providerDispatchWhereOn(this.prisma, runner.ownerId, provider);
      const notice = provider === AgentProvider.CURSOR ? () => persistedCursorRefusal(this.prisma, runner.id) : upgradeError;
      await this.markProviderUpgradeRequired(runner.id, providerWhere, notice);
    }
    const job = await this.queue.claimSessionForRunner(
      {
        id: runner.id,
        supportedProviders,
        ...(dshUnavailable ? { dshUnavailable } : {}),
        ...(managedInstance ? { managedInstance } : {}),
        ...(link?.requestId ? { claimRequestId: link.requestId } : {}),
        ...(onlySessionIds ? { onlySessionIds } : {}),
        ...(fullScope ? { fullScope } : {}),
        ...(residentEngines ? { residentEngines } : {}),
      },
      hungUp,
    );
    if (job?.allowOrchestration) {
      job.orchestrationToken = await this.orchestration.issue(runner.id, job.sessionId);
    }
    // A claimed session may already have a warm process whose inbox poller waits for a hint.
    // Hint it only after the authoritative PENDING->RUNNING transition acquired a slot.
    if (job) this.realtime.notifyInbox(job.sessionId);
    return job;
  }

  /**
   * The long poll this path was is gone: a hint tells a runner to beat. A process of 0.1.246 still asks here once as it
   * starts, over HTTPS and then over the link, and its wake loop ends for the life of the process on a 404. Any other
   * answer leaves the loop waiting for hints, so this is the refusal every daemon route answers over HTTPS, on both
   * doors. Until no runner of that age is left, this route costs nothing to keep.
   */
  @Get('wake')
  wake(): never {
    throw upgradeRequired();
  }

  /** Retain every open checkout on restart; the payload status tells the runner which is active. */
  @UseGuards(RunnerAuthGuard)
  @Get('sessions/reclaim')
  async reclaim(
    // runsAsRoot rides the authenticated row (RunnerAuthGuard loads it whole): the claim below has
    // to withdraw Bypass for the machine that is about to spawn the process, not for some other.
    @CurrentRunner() runner: { id: string; ownerId: string; runsAsRoot?: boolean | null; capabilities?: string[] | null },
    @Headers(RUNNER_PROVIDERS_HEADER) providerHeader?: string,
    /**
     * The sessions whose engine runs on this runner now, comma-separated (runner-go residentEngineSessionIDs): their
     * reclaim does not record its mode over what that engine reported (claimRecordsMode).
     */
    @Query('residentEngines') residentEnginesParam?: string,
    /**
     * A page of the snapshot (reclaimPage): at most `limit` sessions, in ascending id order, after the session `after`
     * names. A runner over the link asks for pages because the whole snapshot of a runner holding a few thousand open
     * sessions is more than one link frame may carry (8 MiB), and the gateway refuses to relay it. Without `limit` the
     * answer is the whole snapshot, as an older runner reads it.
     */
    @Query('after', PublicIdPipe) after?: string,
    @Query('limit') limitParam?: string,
    /**
     * What the process asking declares, read off this request rather than the runner's last heartbeat: a runner that
     * restarted into another binary reclaims before it beats. RECLAIM_COLD_CONFIG_ON_CLAIM_V1 has its cold rows sent
     * without tools, prompts or env (reclaimExecConfig).
     */
    @Headers(RUNNER_CAPABILITIES_HEADER) capabilitiesHeader?: string | string[],
    /**
     * Only the open rows whose status is one of these held words, comma-separated (reclaimStatusFilter): a restarting
     * runner reads the rows somebody may be waiting on before the rest, and checks for a late claim with the RUNNING
     * rows alone. Without it, every open row. Pages the same way, by id.
     */
    @Query('status') statusParam?: string,
    /**
     * `needed`: only the open rows a supervisor is needed for (sessionNeededSql), answered with `scope: "needed"`
     * (reclaimScope). Pages the same way, by id.
     */
    @Query('scope') scopeParam?: string,
    /** Exactly these sessions, comma-separated, at most 200, if open and this runner's (reclaimIds). Pages the same way. */
    @Query('ids') idsParam?: string,
  ): Promise<ReclaimResponse> {
    const runnerDeclares = parseRunnerCapabilities(capabilitiesHeader);
    const residentEngines = new Set(residentEnginesParam === undefined ? [] : parseDrainScope(residentEnginesParam));
    const page = reclaimPage(after, limitParam);
    const statusFilter = reclaimStatusFilter(statusParam);
    const scope = reclaimScope(scopeParam);
    const named = reclaimIds(idsParam);
    if (scope && (statusFilter || named)) throw new BadRequestException('scope is read alone, without status or ids');
    // The needed rows of the page, in one statement that reads P (sessionNeededSql) over the runner's open rows and
    // answers their ids alone; the rows themselves are read below by id, as any page's are. It decides the page, so
    // a row released between the two reads does not end the paging early.
    const needed = scope ? await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s."id"::text AS "id"
      FROM "session" s
      WHERE s."assigned_runner_id" = ${runner.id}::uuid
        AND s."kind" = 'CONVERSATION'
        ${page?.after ? Prisma.sql`AND s."id" > ${page.after}::uuid` : Prisma.empty}
        AND ${sessionNeededSql('s')}
      ORDER BY s."id"
      ${page ? Prisma.sql`LIMIT ${page.limit + 1}` : Prisma.empty}
    ` : undefined;
    const neededPage = needed && page && needed.length > page.limit ? needed.slice(0, page.limit) : needed;
    const idFilter = neededPage
      ? { in: neededPage.map((row) => row.id) }
      : page?.after || named
        ? { ...(page?.after ? { gt: page.after } : {}), ...(named ? { in: named } : {}) }
        : undefined;
    const read = await this.prisma.session.findMany({
      where: {
        // Its own account's, and a team's on a runner added to it: also once it is taken back, for the turn that finishes here.
        assignedRunnerId: runner.id,
        ...heldFilter(),
        // A reclaim re-hands live work to a runner that lost contact; a LANDING is never work a
        // runner holds (§2.9 LS6).
        sessionKind: 'CONVERSATION',
        ...(idFilter ? { id: idFilter } : {}),
        ...(statusFilter ? { AND: [statusFilter] } : {}),
      },
      ...(page ? { orderBy: { id: 'asc' as const }, ...(neededPage ? {} : { take: page.limit + 1 }) } : {}),
      include: {
        // Same standing "always allow" grants the claim path sends: a reclaimed session must
        // not start re-asking about calls this workspace already approved permanently.
        workspace: { include: { permissionRules: { orderBy: { createdAt: 'asc' } } } },
        workspaceMachine: { select: claimMachineSelect },
        // A scheduled task's run: its level decides the tools it may and may not call (§6.2, schedule-access.ts).
        scheduleRun: { select: { accessLevel: true, trigger: true, schedule: { select: { accessLevel: true } } } },
        task: {
          select: {
            codeless: true,
            project: {
              select: {
                codebases: {
                  where: LIVE_BINDING_WHERE,
                  select: { integrationRef: true },
                  take: 1,
                },
              },
            },
          },
        },
        // `engines` for the Codex account the workspace chose, resolved as the claim resolves it — and what
        // decides where a session on a Default its owner removed from Orbit runs instead.
        assignedRunner: {
          select: {
            runtimeDefaultModels: true, modelCatalog: true, engines: true, defaultRemoved: true, accountPauses: true,
            planUsage: true, ...RUNNER_LOGINS, managedRunner: { select: WHOSE_MACHINE },
          },
        },
        // The account-level permission default and orchestration switch, which replaced the
        // per-workspace ones.
        ...WORK_PREFERENCES,
      },
    });
    // One row past the page says another page follows; it is not part of this one, so a snapshot whose size is a whole
    // number of pages ends without asking for an empty one.
    const sessions = !neededPage && page && read.length > page.limit ? read.slice(0, page.limit) : read;
    const hasMore = neededPage ? neededPage !== needed : sessions !== read;
    const supportsDsh = runnerAdvertisesProvider(providerHeader, AgentProvider.DSH)
      && await persistedProviderSupport(this.prisma, runner.id, AgentProvider.DSH);
    const supportsGrok = runnerAdvertisesProvider(providerHeader, AgentProvider.GROK)
      && await persistedProviderSupport(this.prisma, runner.id, AgentProvider.GROK);
    const supportsCursor = runnerAdvertisesProvider(providerHeader, AgentProvider.CURSOR)
      && await persistedProviderSupport(this.prisma, runner.id, AgentProvider.CURSOR);
    const supportsPi = runnerAdvertisesProvider(providerHeader, AgentProvider.PI)
      && await persistedProviderSupport(this.prisma, runner.id, AgentProvider.PI);
    // The engine each session runs on: its own, else — for a row an older replica wrote — the old
    // rules'. Everything below that asks which CLI rebuilds a session asks this, never its slug.
    // Asked once per credential for a page, not once per row (sessionEnginesOf).
    const engines = await sessionEnginesOf(this.prisma, sessions);
    const undrivable = new Set<string>();
    for (const { provider, upgradeError } of ADVERTISED_RUNTIMES) {
      if (
        provider === AgentProvider.DSH ? supportsDsh
          : provider === AgentProvider.GROK ? supportsGrok
          : provider === AgentProvider.CURSOR ? supportsCursor
          : provider === AgentProvider.PI ? supportsPi
            : runnerAdvertisesProvider(providerHeader, provider)
      ) continue;
      // Every session on the runtime, whatever credential it spends: this runner would rebuild a
      // Gemini key's session — or a DeepSeek key's Harness one — as Claude just the same.
      const onProvider = sessions.filter((session) => engines.get(session.id) === provider);
      if (onProvider.length === 0) continue;
      await this.markProviderUpgradeRequired(
        runner.id,
        await providerDispatchWhereOn(this.prisma, runner.ownerId, provider),
        provider === AgentProvider.CURSOR ? () => persistedCursorRefusal(this.prisma, runner.id) : upgradeError,
        onProvider
          .filter(
            (session) =>
              turnStateOf(session) === 'QUEUED' && session.cancelRequestedAt == null,
          )
          .map((session) => ({ id: session.id, error: session.error })),
      );
      // Omit the rows rather than failing the request. A 426 is not retryable on the runner, so
      // refusing here shuts the whole process down over one session it merely cannot drive. The
      // checkouts stay safe: worktree GC asks `sessions/worktrees-removable`, which keeps every
      // non-terminal session, and the claim SQL never hands an OpenCode or Antigravity row to a
      // runner that has not advertised it.
      for (const session of onProvider) undrivable.add(session.id);
    }
    const reclaimable = undrivable.size > 0
      ? sessions.filter((session) => !undrivable.has(session.id))
      : sessions;
    // How to ASK each authority, read once for the whole response rather than per session: the
    // frozen identity travels on each session row, and only the remote's local name and the
    // `RUNNER_LOCAL` machine come from the binding (§3.2 freezes neither). A binding that has been
    // deleted since is simply absent here, and `sessionSourceSnapshot` falls back to `origin` —
    // deleting a binding must not rewrite a snapshot frozen against it (SR29).
    const sourceBindings = new Map<string, { remoteName: string; authorityRunnerId: string | null }>();
    const bindingIds = [
      ...new Set(sessions.map((s) => s.sourceCodebaseId).filter((id): id is string => !!id)),
    ];
    if (bindingIds.length > 0) {
      for (const binding of await this.prisma.projectCodebase.findMany({
        where: { id: { in: bindingIds } },
        select: { id: true, remoteName: true, authorityRunnerId: true },
      })) {
        sourceBindings.set(binding.id, binding);
      }
    }
    // A commit only one machine has (a fork's snapshot, an unlanded verification subject) is not a binding's to answer for.
    const localBindings = await localAuthorityBindings(this.prisma, sessions);
    // Reclaim never mutates lifecycle/lease ownership. The runner takes each row over with an
    // expected-owner CAS after receiving the snapshot; therefore a timed-out, delayed request
    // cannot retire a generation activated from a newer response. The only writes below are an
    // unset-only model snapshot, which prevents a rolling-upgrade session from drifting again, and
    // the account-pool member a pool session is rebuilt on, recorded as the claim records it.
    const watchRollout = currentWatchRollout();
    const wikiRollout = currentWikiRollout();
    const out: ReclaimSession[] = [];
    // The newest event seq of every session on the page, in one query. Raw SQL, never `runEvent.aggregate`: Prisma
    // compiles an aggregate to a MAX over an OFFSET subquery the planner cannot flatten, so it scans every event a
    // session has; the grouped max reads one index tuple per session (cf. QueueService.buildSession).
    const maxSeqs = new Map<string, number>();
    if (reclaimable.length > 0) {
      const ids = reclaimable.map((s) => s.id);
      for (const row of await this.prisma.$queryRaw<Array<{ session_id: string; max: number | bigint }>>`
        SELECT ids."id"::text AS "session_id",
          (SELECT coalesce(max(e."seq"), 0) FROM "run_event" e WHERE e."session_id" = ids."id") AS "max"
        FROM unnest(${ids}::uuid[]) AS ids("id")
      `) {
        maxSeqs.set(row.session_id, Number(row.max));
      }
    }
    const ranElsewhere = await sessionsLastRunElsewhere(
      this.prisma,
      reclaimable.filter((s) => s.engine == null || s.engine === AgentProvider.CLAUDE).map((s) => s.id),
      runner.id,
    );
    // A legacy session may be visible to reclaim before its first claim stamps the active pair.
    // Read those pairs once per page. Reclaim is a snapshot and does not stamp them.
    const unstampedWorkspaces = [...new Set(reclaimable.flatMap(s =>
      s.workspaceMachineId == null && s.workspaceId != null ? [s.workspaceId] : [],
    ))];
    const activeMachines = new Map(unstampedWorkspaces.length === 0 ? [] : (await this.prisma.workspaceMachine.findMany({
      where: { workspaceId: { in: unstampedWorkspaces }, runnerId: runner.id, deletedAt: null },
      select: { ...claimMachineSelect, workspaceId: true },
    })).map(m => [m.workspaceId, m]));
    // The credential row of each (owner, slug, built-in, workspace holds a DeepSeek key) a page's sessions share.
    const baseKeyRows = new Map<string, ReturnType<typeof dispatchKeyRow>>();
    // A team's session still on a member's own runner that was closed or taken back (added-runner.ts): it keeps its cold row,
    // which carries none of the team's keys and starts no agent, and is left out where the row would carry them.
    const served = await sessionsServed(
      this.prisma, runner.id, reclaimable.filter((s) => s.ownerId !== runner.ownerId).map((s) => s.id),
    );
    for (const s of reclaimable) {
      // The projector's word (sessions/session-legacy-words.ts): a held row's, exactly the stored word's.
      const status = legacySessionStatus(s);
      const isServed = s.ownerId === runner.ownerId || served.has(s.id);
      if (!isServed && reclaimCarriesConfig(status, runnerDeclares)) continue;
      const workspace = s.workspace;
      const machine = s.workspaceMachineId == null && s.workspaceId != null
        ? activeMachines.get(s.workspaceId)
        : s.workspaceMachine;
      const workspaceEnv = workspaceMachineEnv(workspace?.env, machine?.env);
      const taskIntegrationRef = s.task && !s.task.codeless
        ? s.task.project?.codebases[0]?.integrationRef
        : null;
      const declared = s.provider ?? null;
      // Custom provider borrows a built-in runtime — resolve the runner-facing provider, model,
      // and injected env so a resumed session keeps talking to the configured endpoint. Owner
      // scope mirrors the claim path: a personal provider resolves only for its owner's sessions, a
      // shared one only for an admin's (usableProviderScope), and an account pool is rebuilt on the
      // member the claim would choose, not the runner's login — a
      // shared pool, or a Codex pool of the owner's own login, on the gateway with a token of its own, as
      // the claim builds it.
      const declaredIsBuiltin = isBuiltinProvider(declared, s.providerBuiltin);
      // As on the claim (QueueService.buildSession): the key the slug names or a retired name of one,
      // and a legacy built-in dsh session's default DeepSeek key when its workspace holds no key itself.
      // Claude Code on an OpenAI key is rebuilt on a token minted for this reclaim, as the claim mints one.
      const keyRow = await withKeyGatewayToken(this.prisma, s, engines.get(s.id), await (() => {
        const cacheKey = `${s.ownerId}\u0000${declared ?? ''}\u0000${s.providerBuiltin ? 1 : 0}\u0000${workspaceHoldsDshKey(workspaceEnv) ? 1 : 0}`;
        let pending = baseKeyRows.get(cacheKey);
        if (!pending) {
          pending = dispatchKeyRow(
            this.prisma, { ownerId: s.ownerId, provider: declared, providerBuiltin: s.providerBuiltin }, workspaceEnv,
          );
          baseKeyRows.set(cacheKey, pending);
        }
        return pending;
      })());
      const poolModelContext = {
        runtimeDefaultModels: s.assignedRunner?.runtimeDefaultModels,
        modelCatalog: s.assignedRunner?.modelCatalog,
      };
      const customRow = declaredIsBuiltin
        ? keyRow
        : (keyRow ??
          (await this.queue.resolveLoginPool(this.prisma, s, declared!, false, engines.get(s.id), poolModelContext)) ??
          (await this.queue.resolvePoolMember(this.prisma, s, declared!)) ??
          (await this.queue.resolveSharedPool(this.prisma, s, declared!, false, poolModelContext)));
      // As on the claim: a Claude pool of the owner's own that none of its members can run is rebuilt on
      // the Claude default, as the line resolvePoolMember owed says; any other slug no enabled row holds
      // is left out, unavailable.
      const poolFallback = !declaredIsBuiltin && !customRow
        && (await accountPoolRuntime(this.prisma, s.ownerId, declared!)) === AgentProvider.CLAUDE;
      // Orbit models are a built-in value with a row of their own, which is missing while they are off.
      if ((!declaredIsBuiltin && !poolFallback && (!customRow?.enabled
        || !['claude', 'codex', 'kimi', 'antigravity', 'dsh'].includes(customRow.runtime)))
        || (declared === ORBIT_MODELS_PROVIDER_SLUG && !customRow)) {
        // The same sentence the queue holds it with (QueueService.pausedPendingSessions), or the two would
        // take turns rewriting it.
        const adminOnly = !customRow && await adminOnlyProviderRefusal(this.prisma, s.ownerId, declared!);
        await this.markProviderUpgradeRequired(runner.id, { id: s.id },
          adminOnly ? ADMIN_ONLY_PROVIDER_ERROR : PROVIDER_UNAVAILABLE_ERROR,
          turnStateOf(s) === 'QUEUED' ? [{ id: s.id, error: s.error }] : []);
        continue;
      }
      const openCodeKeys = declared === AgentProvider.OPENCODE ? await openCodeKeyRows(this.prisma, s.ownerId) : undefined;
      // Rebuilt on the engine it runs on (above), with its credential injected the way that engine
      // reads it — never on the engine the credential would pick.
      const engine = engines.get(s.id) ?? undefined;
      const theirRunner = s.assignedRunner && loginsFor(s.assignedRunner, s);
      const resolveExec = (sessionModel: string | null) =>
        resolveProviderExec({
          engine,
          declaredProvider: poolFallback ? AgentProvider.CLAUDE : declared,
          declaredProviderBuiltin: poolFallback || s.providerBuiltin,
          customRow,
          openCodeKeys,
          sessionModel,
          usesRuntimeDefaultModel: s.usesRuntimeDefaultModel,
          runtimeDefaultModels: s.assignedRunner?.runtimeDefaultModels,
          workspaceModel: workspace?.model,
          modelCatalog: s.assignedRunner?.modelCatalog,
          workspaceEnv,
          sessionEnv: s.env,
          codexAccount: s.codexAccount ?? workspace?.codexAccount,
          claudeAccount: s.claudeAccount ?? workspace?.claudeAccount,
          antigravityAccount: s.antigravityAccount ?? workspace?.antigravityAccount,
          kimiAccount: s.kimiAccount ?? workspace?.kimiAccount,
          cursorAccount: s.cursorAccount ?? workspace?.cursorAccount,
          runner: theirRunner,
        });
      let exec: ReturnType<typeof resolveExec>;
      try {
        exec = resolveExec(s.model);
      } catch (error) {
        // A credential it cannot run on — a key whose protocol was changed under it, or whose model list was
        // emptied, a login that is not its requester's — is left out with the reason the claim holds it with
        // (QueueService.pausedPendingSessions).
        const refusal = (error as { getResponse?: () => { code?: string; message?: string } }).getResponse?.();
        const held = credentialHoldMessage(refusal);
        if (!held) throw error;
        await this.markProviderUpgradeRequired(runner.id, { id: s.id }, held,
          turnStateOf(s) === 'QUEUED' ? [{ id: s.id, error: s.error }] : []);
        continue;
      }
      // Same materialization as the claim path: an unset model is snapshotted, and one the runtime
      // has retired is refreshed to what this session now actually runs.
      if (s.model === null || s.model.trim() === '' || exec.retiredPin) {
        const materialized = await this.prisma.$executeRaw`
          UPDATE "session"
          SET "model" = ${exec.model}
          WHERE "id" = ${s.id}::uuid
            AND "model" IS NOT DISTINCT FROM ${s.model}
        `;
        if (materialized === 0) {
          // A simultaneous Session config edit owns the value. Return that winner to the runner
          // rather than the stale inherited default from the reclaim snapshot.
          const winner = await this.prisma.session.findUniqueOrThrow({
            where: { id: s.id },
            select: { model: true },
          });
          exec = resolveExec(winner.model);
        }
      }
      const provider = exec.provider;
      // The model as the runner is handed it (an OpenCode session on a key names it OpenCode's way).
      const runnerModel = exec.runnerModel ?? exec.model;
      const permissionMode = resolvePermissionMode(s.permissionMode, preferencesHolderOf(s));
      const runtime = reclaimRuntimeIds({
        provider,
        sessionId: s.id,
        runtimeSessionId: s.runtimeSessionId,
      });
      if (!runtime) continue;
      // As the claim hands it (QueueService.buildSession, claim-permission-mode.ts): the mode asked for but for the
      // substitutions that are not predictions, each logged and recorded. The root check is this runner's own report.
      const claimedMode = claimPermissionMode(provider, permissionMode, runAccessLevel(s.scheduleRun), runner.runsAsRoot, runTrigger(s.scheduleRun));
      const handedPermissionMode = claimedMode.mode;
      if (claimedMode.substitution) {
        this.logger.log(claimPermissionModeLogLine({
          sessionId: s.id,
          provider,
          model: runnerModel,
          mode: handedPermissionMode,
          substitution: claimedMode.substitution,
        }));
      }
      // The reclaim re-spawns the engine in this mode: until it says otherwise, the session's actual mode, as a
      // claim's is (actual-permission-mode.ts). Not over what a Claude engine the runner still runs reported.
      // Only when it differs from the one recorded: a pass over sessions whose mode has not moved writes nothing.
      if (claimRecordsMode(provider, residentEngines.has(s.id)) && s.actualPermissionMode !== handedPermissionMode) {
        await recordActualPermissionMode(this.prisma, s.id, handedPermissionMode, 'CLAIM', null, claimedMode.substitution);
      }
      // The stored session model wins over Runtime/ModelProvider defaults, so a resumed process
      // keeps the model it was created with; cross-provider ids are still coerced safely.
      const workspaceCfg: AgentExecConfig = {
        provider,
        model: runnerModel,
        appendSystemPrompt: workspace?.appendSystemPrompt ?? undefined,
        systemPrompt: workspace?.systemPrompt ?? undefined,
        // A scheduled run is held to the level it started with (runAccessLevel, design §6.2).
        allowedTools: scheduleRunAllowedTools(
          dispatchAllowedTools(provider, ALWAYS_ALLOWED_TOOLS, workspace?.permissionRules ?? []),
          runAccessLevel(s.scheduleRun),
          provider,
          workspace?.permissionRules ?? [],
          runner.capabilities,
          runTrigger(s.scheduleRun),
        ),
        disallowedTools: scheduleRunDisallowedTools(
          (workspace?.disallowedTools as string[] | null) ?? [],
          runAccessLevel(s.scheduleRun),
          provider,
        ),
        // A CHECK_ONLY run's Plan runs Codex in its read-only sandbox (design §6.2); absent for every other session.
        ...scheduleRunAgentFields(runAccessLevel(s.scheduleRun), runTrigger(s.scheduleRun)),
        permissionMode: handedPermissionMode,
        // Whether the fast lane is actually on. Policed HERE rather than where it was picked,
        // for the same reason an OpenCode variant is: the constraint is about the model this
        // session dispatches with, which a create request that named none does not know. A
        // session carrying the flag onto a model with no fast lane runs without it — both engines
        // would drop the setting in silence anyway (Claude ignores the key, Codex omits a tier its
        // catalogue does not advertise), and the runner would have sent something that does
        // nothing. For Codex the catalogue is this runner's own report, the same row the picker
        // drew the pill from.
        fastMode:
          s.fastMode &&
          fastModeAvailable(provider, runnerModel, s.assignedRunner?.modelCatalog as RunnerModelCatalog | null),
        // cf. the claim path: a reclaimed engine is spawned again, so it is asked again.
        promptSuggestions: claimPromptSuggestions({
          owner: preferencesHolderOf(s),
          provider,
          runSource: s.runSource,
          spawnDepth: s.spawnDepth,
          env: exec.env,
        }),
        // Per-session effort wins; otherwise use the workspace's effort setting.
        // Same dispatch-time variant check as the queue claim: an OpenCode variant is only
        // valid against the assigned runner's reported catalog for this model, and a configured
        // model that declares its levels is held to them.
        effort: normalizeEffortForRuntimeModel(
          provider,
          s.effort ?? workspace?.effort,
          runnerModel,
          s.assignedRunner?.modelCatalog,
          exec.reasoningLevels,
        ),
        // Includes a custom provider's injected baseUrl/key (else just the workspace's env).
        env: exec.env,
      };
      // Reclaim must still return a cancelled/deleted live runtime so the runner can drain it,
      // but orchestration discovery and credential issuance use the authorizer's exact live
      // eligibility conditions. This prevents tools from appearing only to fail every call.
      const allowOrchestration =
        isServed &&
        s.assignedRunnerId === runner.id &&
        s.deletedAt === null &&
        s.cancelRequestedAt === null &&
        isHeld(s) &&
        workspace?.deletedAt === null &&
        orchestrationEnabled(preferencesHolderOf(s));
      out.push({
        sessionId: s.id,
        status,
        provider,
        runtimeSessionId: runtime.runtimeSessionId,
        leaseOwner: s.inboxLeaseOwner ?? undefined,
        title: s.title,
        sessionUuid: runtime.sessionUuid,
        maxSeq: maxSeqs.get(s.id) ?? 0,
        // cf. the claim path: a transcript the runner holds from before the session ran on another is not resumed.
        ...(provider === AgentProvider.CLAUDE && ranElsewhere.has(s.id) ? { ranElsewhere: true } : {}),
        // cf. the claim path: a handoff its new conversation has not taken yet is seeded again.
        ...(s.seedFromRecord != null ? { seedFromRecord: sessionHandoffSeedOf(s.seedFromRecord) } : {}),
        // cf. the claim path: non-null = import PENDING, and the runner performs the import step
        // inside this claim before the spawn (a runner restarted mid-import resumes it here).
        importSourceCwd: s.importSourceCwd ?? undefined,
        // …and, cf. the claim path, an import this control plane settles without an engine: a
        // runner that comes back to an unfinished import finishes it and goes cold the same way.
        importOnly: s.importSourceCwd != null,
        // A row the runner keeps cold, sent to a runner that takes its config from the claim, holds no secrets.
        agent: reclaimExecConfig(workspaceCfg, status, runnerDeclares),
        workDir: machine?.workDir || undefined,
        branch: s.branch ?? undefined,
        ...(s.moveSyncRef ? { moveSyncRef: s.moveSyncRef, moveSyncSha: s.moveSyncSha! } : {}),
        // cf. the claim path: the folder below workDir a no-worktree session runs in.
        ...(s.workSubdir ? { workSubdir: s.workSubdir } : {}),
        // cf. the claim path: a codeless run with no branch yet goes back to its detached checkout.
        ...codelessClaimFields(s, workspace, runner.capabilities),
        autoInitGit: machine?.autoInitGit ?? undefined,
        // cf. the claim path: a folder Orbit made the workspace in is made on the machine if it is missing.
        ...(machine?.autoCreateWorkDir ? { createWorkDir: true } : {}),
        // cf. the claim path: the owner's Drive-chat workspace, whose workDir is the mounted drive.
        ...(isSystemWorkspace(workspace) ? { driveChat: true } : {}),
        // cf. the claim path: the branch this session merges into (including a project task's
        // integration line), so a restarted runner still judges "already merged" against it.
        mergeTarget: s.mergeTarget
          ?? (taskIntegrationRef
            ? branchName(taskIntegrationRef)
            : workspace?.defaultMergeTarget ?? undefined),
        agentId: s.workspaceId ?? undefined,
        taskId: s.taskId ?? undefined,
        allowOrchestration,
        orchestrationToken: allowOrchestration
          ? await this.orchestration.issue(runner.id, s.id)
          : undefined,
        // cf. the claim path: a reclaimed session is spawned again, and Watch may have been switched since its claim.
        ...watchClaimFields(watchRollout, s.ownerId),
        // And the wiki, on the same rule (wiki/wiki-rollout.ts).
        ...wikiClaimFields(wikiRollout, s.ownerId),
        // And Drive (drive/drive-switch.ts), which may have been switched since the session was first claimed.
        ...documentsClaimFields(),
        // And the browser switch (managed-runner-browser-gate.ts), read as the claim path reads it.
        ...browserClaimFields(this.browserGate, s),
        // And the sandbox switch, on the same rule (managed-runner-sandbox-gate.ts).
        ...sandboxClaimFields(this.sandboxGate),
        // And the preview switch, on the same rule (managed-runner-preview-gate.ts).
        ...previewClaimFields(this.previewGate),
        // And the hosted services switch, on the same rule (managed-runner-services-gate.ts).
        ...servicesClaimFields(this.servicesGate),
        // cf. the claim path: the Agent's Workflows switch, which may have moved since the session was first claimed.
        ...workflowClaimFields(workspace),
        // cf. the claim path: whether the machine's own login is the requester's.
        ...machineLoginClaimFields(theirRunner),
        // cf. the claim path: a scheduled run's session lists schedule_run_report.
        ...(s.scheduleRunId ? { scheduleRun: true } : {}),
        // cf. the claim path: isolated Agent-First Landing sessions enforce strict role isolation on reclaim too.
        ...(s.openedBy === 'POLICY_GATE' || s.openedBy === 'LANDING_VERIFIER' ? { openedBy: s.openedBy } : {}),
        // Read, never re-derived (SR29). A session already PINNED comes back on the SHA its first
        // claim froze, whatever the binding's configuration or the ref's tip have done since —
        // that is what makes a runner restart a continuation of the same run rather than a new one
        // that happens to have the same id.
        source: sessionSourceSnapshot(
          s,
          localBindings.get(s.id)
            ?? (s.sourceCodebaseId ? (sourceBindings.get(s.sourceCodebaseId) ?? null) : null),
        ),
      });
    }
    // The cursor is the last row read, not the last row answered: a row left out above (an engine this runner cannot
    // drive, a provider no longer usable) must not end the paging early, nor be read again.
    const nextAfter = !hasMore ? undefined : neededPage ? neededPage[neededPage.length - 1].id : sessions[sessions.length - 1].id;
    return { sessions: out, ...(nextAfter ? { nextAfter } : {}), ...(scope ? { scope } : {}) };
  }

  /**
   * §6.3 step 3: the runner reports the commit it resolved (or the gate's refusal), and this freezes
   * it by compare-and-set. `freezeSessionSourcePin` holds the argument and the statements; this
   * route is the door, the one side effect the door owes its clients, and — since a refusal used to
   * leave the task untouched and say so nowhere — the record of a refused start on the task.
   *
   * The refusal is recorded INSIDE this transaction, on the door's own client, for the reason the
   * checkout's refusal is recorded in the finalize's: a refusal committed without its record is the
   * silent state this whole path exists to close, and the compare-and-set cannot be won twice, so
   * nothing would ever come back to write the missing half. The run itself is closed in the same
   * transaction the refusal is frozen in (`freezeSessionSourcePin`, so a refused session never stays
   * RUNNING with its claim held), and the task records the refusal (`recordDispatchRefusal`).
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/source/pin')
  @HttpCode(200)
  async pinSessionSource(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: SourcePinRequest,
  ): Promise<SourcePinResponse> {
    const { ownerId } = await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    const settledBox: { work: { ownerId: string; taskId: string } | null } = { work: null };
    const outcome = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        settledBox.work = null;
        const frozen = await freezeSessionSourcePin(
          tx,
          { sessionId, runnerId: runner.id, ownerId },
          dto,
        );
        if (frozen.refused) {
          const at = new Date();
          await recordDispatchRefusal(
            tx,
            frozen.refused.taskId,
            frozen.refused.run,
            { code: frozen.refused.code, reason: frozen.refused.reason },
            at,
          );
          // The refusal ended the run, and that finish may be the one a DONE task's identity was
          // waiting for (§10.5 O-L4 3). Here rather than in the freeze, after the task's record.
          const finished = await tx.session.findUnique({
            where: { id: sessionId },
            select: { id: true, ownerId: true, taskId: true, startsTaskWork: true },
          });
          const settled = await settleDeliveredIdentityAfterFinish(tx, finished);
          if (finished?.taskId && (settled === 'FROZEN' || settled === 'IDENTITY_UNKNOWN')) {
            settledBox.work = { ownerId: finished.ownerId, taskId: finished.taskId };
          }
        }
        return frozen;
      },
      loggedRetry(this.logger, 'runnerApi.pinSessionSource'),
    );
    // Only the winner changed anything, so only the winner announces it. A loser publishing would
    // make the same freeze look like two events to every connected client.
    if (outcome.wonRace) this.realtime.publishSessionUpdated(sessionId);
    // The bookkeeping leaves with the delivery rather than with the answer: what this route returns
    // is §6.3 step 3's wire fact about the session, and which task was written because of it is the
    // control plane's own business. And only the winner recorded one — the task row moved
    // (publishTaskChanged) and the project's coordinator is told, because a start that never became
    // a run is the one thing a project's timeline would otherwise never mention.
    const { refused, droppedWakeups, ...response } = outcome;
    // The one-shot wakeups the refused run's drain dropped: their owners are told once, now it has committed.
    signalDrainedWakeups(this.push, this.logger, droppedWakeups ?? []);
    // §12.15 P-M1: the refused run's finish decided the route a DONE task's work had left open.
    const settledWork = settledBox.work;
    if (settledWork) {
      await this.tasks?.dispatchDependentsOfSettledWork(settledWork.ownerId, settledWork.taskId).catch((error) =>
        this.logger.warn(`dependents of task ${settledWork.taskId} not dispatched after its work settled: ${
          error instanceof Error ? error.message : error}`));
    }
    if (refused) {
      this.realtime.publishTaskChanged(sessionId, refused.taskId);
      await this.tasks?.deliverDispatchRefusalAfterCommit(refused.taskId);
    }
    return response;
  }

  /** The capabilities this runner last declared, for mergeFencesTurn: a plain read of its row. */
  private async runnerCapabilitiesIn(tx: Prisma.TransactionClient, runnerId: string): Promise<string[] | undefined> {
    return (await tx.runner.findUnique({ where: { id: runnerId }, select: { capabilities: true } }))?.capabilities;
  }

  /** Hand inbox activation authority from the owner observed in claim/reclaim to this process. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/takeover-leases')
  @HttpCode(200)
  async takeoverLeases(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: TakeoverTurnLeasesRequest,
    @Headers(RUNNER_PROVIDERS_HEADER) providerHeader?: string,
  ): Promise<TakeoverTurnLeasesResponse> {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    if (!leaseOwner) throw new BadRequestException('leaseOwner is required');
    const expectedLeaseOwner = parseLeaseGeneration(dto?.expectedLeaseOwner ?? undefined);
    // Retried whole. Every fence this evaluates — the lease owner, the generation, the session's
    // status — is re-read under the row lock inside the closure, so a re-run judges the state the
    // winning transaction left rather than replaying a takeover decided against a discarded
    // snapshot. `dto` and the parsed generations are computed above and identical on every attempt.
    const taken = await withTransactionRetry(this.prisma, async (tx) => {
      const owned = await tx.$queryRaw<
        Array<{
          id: string;
          provider: string;
          providerBuiltin: boolean;
          engine: string | null;
          ownerId: string;
          moveSyncId: string | null;
          inboxLeaseGeneration: string | null;
          inboxLeaseOwner: string | null;
          status: string;
          turnState: string | null;
          finishedAt: Date | null;
          mergeStatus: string | null;
          mergeOperationId: string | null;
          mergeOperationOwner: string | null;
          mergeRequestedAt: Date | null;
          commitStatus: string | null;
          commitOperationId: string | null;
          commitOperationOwner: string | null;
          commitRequestedAt: Date | null;
        }>
      >`
        SELECT CASE WHEN "end_reason" = 'moved' AND "cancel_requested_at" IS NOT NULL THEN (
                 SELECT m."operation_id" FROM "session_machine_move" m
                  WHERE m."session_id" = ${sessionId}::uuid AND m."runner_id" = ${runner.id}::uuid
                    AND m."phase" = 'release' AND m."expires_at" > now()
               ) END AS "moveSyncId", id, provider, "provider_builtin" AS "providerBuiltin", engine, "owner_id" AS "ownerId", "inbox_lease_generation" AS "inboxLeaseGeneration",
               "inbox_lease_owner" AS "inboxLeaseOwner", ${legacySessionStatusSql('"session"')} AS "status", ${sessionTurnStateSql('"session"')} AS "turnState", "finished_at" AS "finishedAt",
               "merge_status" AS "mergeStatus",
               "merge_operation_id" AS "mergeOperationId",
               "merge_operation_owner" AS "mergeOperationOwner",
               "merge_requested_at" AS "mergeRequestedAt",
               "commit_status" AS "commitStatus",
               "commit_operation_id" AS "commitOperationId",
               "commit_operation_owner" AS "commitOperationOwner",
               "commit_requested_at" AS "commitRequestedAt"
        FROM "session"
        WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runner.id}::uuid
        FOR UPDATE
      `;
      if (owned.length === 0) {
        throw new ForbiddenException('session does not belong to this runner');
      }
      const declared = await assertDeclaredLeaseSupport(tx, runner.id, owned[0], providerHeader);
      if (!isHeld(owned[0])) {
        throw new ConflictException('session is no longer open');
      }
      // The branch of a session it stopped taking the work of is not pushed for the switch: it only lets the session go.
      if (owned[0].moveSyncId && !(await sessionsWorkedFor(tx, runner.id, [sessionId])).has(sessionId)) owned[0].moveSyncId = null;
      // The word answered: the projector's for the locked row (its SQL twin, sessions/session-legacy-words.ts).
      const word = owned[0].status as RunStatus;
      const currentOwner = owned[0].inboxLeaseOwner;
      if (currentOwner === leaseOwner) {
        return { status: word, moveSyncId: owned[0].moveSyncId, orphanedApprovals: [], interruptedSubagents: [] as string[], interruptedWorkflows: [] as string[] };
      }
      if (
        (pendingWorktreeOperationMayBeExecuting(
          owned[0].mergeStatus,
          owned[0].mergeOperationId,
          owned[0].mergeOperationOwner,
          owned[0].mergeRequestedAt,
        ) && mergeFencesTurn(await this.runnerCapabilitiesIn(tx, runner.id))) ||
        pendingWorktreeOperationMayBeExecuting(
          owned[0].commitStatus,
          owned[0].commitOperationId,
          owned[0].commitOperationOwner,
          owned[0].commitRequestedAt,
        )
      ) {
        // A different process may still be mutating this checkout/repository.
        // Claimed modern operations and ambiguous legacy NULL/NULL attempts are
        // deliberately fail-closed; never rotate their supervisor owner.
        throw new ConflictException('wait for the pending worktree operation to finish');
      }
      if (currentOwner !== expectedLeaseOwner) {
        throw new ConflictException('inbox lease owner changed; refresh the session snapshot');
      }

      const fence = owned[0].inboxLeaseGeneration ?? randomUUID();
      await tx.$executeRaw`
        INSERT INTO "inbox_lease_generation"
          ("generation", "session_id", "lease_owner", "retired_at")
        VALUES (${fence}::uuid, ${sessionId}::uuid, ${currentOwner}::uuid, now())
        ON CONFLICT ("generation") DO UPDATE
          SET "retired_at" = COALESCE("inbox_lease_generation"."retired_at", now())
        WHERE "inbox_lease_generation"."session_id" = EXCLUDED."session_id"
      `;
      // Rotating the owner means a different process now supervises this session, so the one
      // that launched its background shells and sub-workspaces is gone and took them with it. Clear
      // the running sets here as well as on a runtime handshake (see bgReset): `init`/`resumed`
      // only fire when an engine actually starts, which for a session that parks and is never
      // resumed is never — leaving it reading "N background processes running" for the rest of
      // its life. Takeover is the one point where the handoff is observable without the user
      // having to touch the session. The one background process a predecessor hands on — a
      // runner-hosted job, across a self-update — comes back through the `running` report the new
      // process sends when it adopts the job (see bgRunning in events).
      //
      // engineTurnActive is the same kind of claim about the predecessor's engine process, and
      // dies with it for the same reason. A runner killed mid-turn (crash, restart, self-update)
      // emits no turn_end, so the flag stays true and the session reads as generating forever —
      // it is what makes a parked session count toward the running set in the UI.
      //
      // Declared first: this replica judges the session by its recorded engine (migration 0414). The
      // database refuses a lease write on a session with one from a transaction that does not say so
      // — an older replica's, which would run it on the engine its slug suggests (§5.2).
      await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
      const acquired = await tx.$executeRaw`
        UPDATE "session"
        SET "inbox_lease_generation" = ${fence}::uuid,
            "inbox_lease_owner" = ${leaseOwner}::uuid,
            "running_bg_shells" = '{}'::text[],
            "running_bg_jobs" = '{}'::text[],
            "running_bg_job_activity" = '{}'::jsonb,
            "running_subagents" = '{}'::text[],
            "engine_turn_active" = false
        WHERE id = ${sessionId}::uuid
      `;
      // Checked on every engine, not only Harness: a refused write that this transaction then
      // committed around — the generation retired, the in-flight turn expired, the approvals reaped —
      // would leave the session naming the previous owner, and its runner letting go of it.
      if (acquired !== 1) throw new ConflictException(declared ?? LEASE_WRITE_REFUSED);
      await tx.$executeRaw`
        UPDATE "conversation_turn"
        SET "lease_deadline_at" = now() - interval '1 second'
        WHERE "session_id" = ${sessionId}::uuid
          AND kind IN ('message', 'shell')
          AND status = 'IN_FLIGHT'
      `;
      // The pending approval cards are the same kind of claim about the predecessor: the poll loops
      // that would carry their answers back ran inside it. Unlike the background shells, a card
      // keeps a person in front of it — it stays on screen, pressable, and answering it does
      // nothing at all — so it is collected here rather than left for the turn to end, which for a
      // turn that is about to be RE-DELIVERED to the new process may be hours away or never.
      // Only with a predecessor to have lost: see reapApprovalsOfReplacedSupervisor.
      const orphanedApprovals = currentOwner
        ? await reapApprovalsOfReplacedSupervisor(tx, sessionId)
        : [];
      // The SubAgents the predecessor hosted went with it, as its background shells did, and none of them will
      // report an end: each still RUNNING ends INTERRUPTED here, owing the parent a wake that says why
      // (subagent-wake.ts), filed once this commits. A predecessor that stopped in good order reported them
      // itself, and none is left RUNNING.
      const interruptedSubagents = currentOwner ? await interruptOrphanedSubagentRuns(tx, sessionId) : [];
      const interruptedWorkflows = currentOwner ? await interruptOrphanedWorkflowRuns(tx, sessionId) : [];
      return { status: word, moveSyncId: owned[0].moveSyncId, orphanedApprovals, interruptedSubagents, interruptedWorkflows };
    }, loggedRetry(this.logger, 'runnerApi.takeoverLeases'));
    if (taken.interruptedSubagents.length > 0 && this.sessions) {
      for (const runId of taken.interruptedSubagents) {
        try {
          await fileSubagentWake(this.prisma, this.sessions, runId);
        } catch (error) {
          // The wake sweep files it on its next pass.
          this.logger.warn(`the wake for interrupted SubAgent run ${runId} was not filed yet: ${(error as Error).message}`);
        }
      }
    }
    if (this.sessions) {
      for (const runId of taken.interruptedWorkflows) {
        try {
          await fileWorkflowWake(this.prisma, this.sessions, runId);
        } catch (error) {
          this.logger.warn(`the wake for interrupted workflow run ${runId} was not filed yet: ${(error as Error).message}`);
        }
      }
    }
    // After commit, and one frame per card: a client holds these from the `approval_request` it was
    // sent live, and nothing it can see changes at a takeover, so without this the card it is
    // drawing stays answerable-looking until the session is next opened from scratch.
    for (const id of taken.orphanedApprovals) {
      this.realtime.publish(sessionId, {
        seq: 0,
        type: RunEventType.APPROVAL_RESOLVED,
        payload: { id, status: APPROVAL_ABANDONED_STATUS },
        ts: new Date().toISOString(),
      });
    }
    this.realtime.notifyInbox(sessionId);
    return { ok: true, status: taken.status, ...(taken.moveSyncId ? { moveSyncId: taken.moveSyncId } : {}) };
  }

  /**
   * The takeover above for every session a reclaim handed back, in one request and one transaction.
   *
   * Each row is judged by the same fences, read under the same row lock, and answered with what the
   * single route would answer: its status, or the 403/409 it would refuse with — and one row's
   * refusal refuses none of the others. The writes are set-based: one locking read, one lease
   * write, one generation insert, one turn expiry and one approval reap for the whole batch, so a
   * restart's few hundred takeovers cost a handful of statements instead of a request each.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/takeover-leases')
  @HttpCode(200)
  async takeoverLeasesBatch(
    @CurrentRunner() runner: { id: string },
    @Body() dto: BatchTakeoverTurnLeasesRequest,
    @Headers(RUNNER_PROVIDERS_HEADER) providerHeader?: string,
  ): Promise<BatchTakeoverTurnLeasesResponse> {
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    if (!leaseOwner) throw new BadRequestException('leaseOwner is required');
    const rows = dto?.sessions;
    if (!Array.isArray(rows) || rows.length === 0) throw new BadRequestException('sessions is required');
    if (rows.length > BATCH_TAKEOVER_TURN_LEASES_MAX) {
      throw new BadRequestException(`at most ${BATCH_TAKEOVER_TURN_LEASES_MAX} sessions per takeover`);
    }
    const asked = rows.map((row) => {
      let sessionId: string;
      try {
        if (typeof row?.sessionId !== 'string' || row.sessionId === '') throw new Error('no id');
        sessionId = toUuid(row.sessionId);
      } catch {
        throw new BadRequestException('invalid sessionId');
      }
      return { sessionId, expectedLeaseOwner: parseLeaseGeneration(row?.expectedLeaseOwner ?? undefined) };
    });
    const ids = asked.map((row) => row.sessionId);
    if (new Set(ids).size !== ids.length) throw new BadRequestException('a session is named twice');

    // The single route's first refusal, on the caller's own account: a landing is the platform's (§2.9 LS6).
    const refusedBeforeLock = new Map<string, BatchTakeoverTurnLeasesResult['error']>();
    const ownerId = (runner as { ownerId?: string }).ownerId;
    const kinds = await this.prisma.session.findMany({
      where: { id: { in: ids }, ...(ownerId ? { ownerId } : {}) },
      select: { id: true, sessionKind: true },
    });
    for (const row of kinds) {
      try {
        assertEngineSessionRow(row);
      } catch (error) {
        refusedBeforeLock.set(row.id, takeoverRowRefusal(error));
      }
    }

    const taken = await withTransactionRetry(this.prisma, async (tx) => {
      const answers = new Map<string, BatchTakeoverTurnLeasesResult>();
      const lockable = ids.filter((id) => !refusedBeforeLock.has(id));
      // Locked in id order, as every batch takes them, so two batches cannot deadlock on each other.
      const locked = lockable.length === 0 ? [] : await tx.$queryRaw<
        Array<{
          id: string;
          provider: string;
          providerBuiltin: boolean;
          engine: string | null;
          ownerId: string;
          inboxLeaseGeneration: string | null;
          inboxLeaseOwner: string | null;
          status: string;
          turnState: string | null;
          finishedAt: Date | null;
          mergeStatus: string | null;
          mergeOperationId: string | null;
          mergeOperationOwner: string | null;
          mergeRequestedAt: Date | null;
          commitStatus: string | null;
          commitOperationId: string | null;
          commitOperationOwner: string | null;
          commitRequestedAt: Date | null;
        }>
      >`
        SELECT id, provider, "provider_builtin" AS "providerBuiltin", engine, "owner_id" AS "ownerId", "inbox_lease_generation" AS "inboxLeaseGeneration",
               "inbox_lease_owner" AS "inboxLeaseOwner", ${legacySessionStatusSql('"session"')} AS "status", ${sessionTurnStateSql('"session"')} AS "turnState", "finished_at" AS "finishedAt",
               "merge_status" AS "mergeStatus",
               "merge_operation_id" AS "mergeOperationId",
               "merge_operation_owner" AS "mergeOperationOwner",
               "merge_requested_at" AS "mergeRequestedAt",
               "commit_status" AS "commitStatus",
               "commit_operation_id" AS "commitOperationId",
               "commit_operation_owner" AS "commitOperationOwner",
               "commit_requested_at" AS "commitRequestedAt"
        FROM "session"
        WHERE id = ANY(${lockable}::uuid[]) AND "assigned_runner_id" = ${runner.id}::uuid
        ORDER BY id
        FOR UPDATE
      `;
      const byId = new Map(locked.map((row) => [row.id, row]));
      // Read only when some row's merge is pending: the common takeover reads no runner.
      const mergeFences = locked.some((row) => row.mergeStatus === 'pending')
        && mergeFencesTurn(await this.runnerCapabilitiesIn(tx, runner.id));
      const writes: Array<{ id: string; fence: string; predecessor: string | null; status: RunStatus; declared: string | null }> = [];
      for (const { sessionId, expectedLeaseOwner } of asked) {
        const refused = refusedBeforeLock.get(sessionId);
        if (refused) {
          answers.set(sessionId, { sessionId, error: refused });
          continue;
        }
        const row = byId.get(sessionId);
        if (!row) {
          answers.set(sessionId, { sessionId, error: { statusCode: 403, message: 'session does not belong to this runner' } });
          continue;
        }
        let declared: string | null;
        try {
          declared = await assertDeclaredLeaseSupport(tx, runner.id, row, providerHeader);
        } catch (error) {
          answers.set(sessionId, { sessionId, error: takeoverRowRefusal(error) });
          continue;
        }
        const conflict = (message: string) => answers.set(sessionId, { sessionId, error: { statusCode: 409, message } });
        if (!isHeld(row)) {
          conflict('session is no longer open');
          continue;
        }
        const currentOwner = row.inboxLeaseOwner;
        if (currentOwner === leaseOwner) {
          answers.set(sessionId, { sessionId, status: row.status as RunStatus });
          continue;
        }
        if (
          (mergeFences && pendingWorktreeOperationMayBeExecuting(row.mergeStatus, row.mergeOperationId, row.mergeOperationOwner, row.mergeRequestedAt)) ||
          pendingWorktreeOperationMayBeExecuting(row.commitStatus, row.commitOperationId, row.commitOperationOwner, row.commitRequestedAt)
        ) {
          conflict('wait for the pending worktree operation to finish');
          continue;
        }
        if (currentOwner !== expectedLeaseOwner) {
          conflict('inbox lease owner changed; refresh the session snapshot');
          continue;
        }
        writes.push({ id: sessionId, fence: row.inboxLeaseGeneration ?? randomUUID(), predecessor: currentOwner, status: row.status as RunStatus, declared });
      }

      const orphanedApprovals: Array<{ sessionId: string; id: string }> = [];
      const interruptedSubagents: string[] = [];
      const interruptedWorkflows: string[] = [];
      if (writes.length > 0) {
        // The single route's writes, once for the batch. The lease write goes first here so a row a
        // guard refuses (it skips the row rather than raising) retires nothing and reaps nothing —
        // what the single route gets by rolling its whole transaction back.
        await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
        const acquiredRows = await tx.$queryRaw<Array<{ id: string }>>`
          UPDATE "session" AS s
          SET "inbox_lease_generation" = w.fence,
              "inbox_lease_owner" = ${leaseOwner}::uuid,
              "running_bg_shells" = '{}'::text[],
              "running_bg_jobs" = '{}'::text[],
              "running_bg_job_activity" = '{}'::jsonb,
              "running_subagents" = '{}'::text[],
              "engine_turn_active" = false
          FROM unnest(${writes.map((w) => w.id)}::uuid[], ${writes.map((w) => w.fence)}::uuid[]) AS w(id, fence)
          WHERE s.id = w.id
          RETURNING s.id
        `;
        const acquired = new Set(acquiredRows.map((row) => row.id));
        const landed = writes.filter((w) => acquired.has(w.id));
        for (const w of writes) {
          answers.set(w.id, acquired.has(w.id)
            ? { sessionId: w.id, status: w.status }
            : { sessionId: w.id, error: { statusCode: 409, message: w.declared ?? LEASE_WRITE_REFUSED } });
        }
        if (landed.length > 0) {
          await tx.$executeRaw`
            INSERT INTO "inbox_lease_generation"
              ("generation", "session_id", "lease_owner", "retired_at")
            SELECT g.fence, g.session_id, g.owner, now()
            FROM unnest(${landed.map((w) => w.fence)}::uuid[], ${landed.map((w) => w.id)}::uuid[],
                        ${landed.map((w) => w.predecessor)}::uuid[]) AS g(fence, session_id, owner)
            ON CONFLICT ("generation") DO UPDATE
              SET "retired_at" = COALESCE("inbox_lease_generation"."retired_at", now())
            WHERE "inbox_lease_generation"."session_id" = EXCLUDED."session_id"
          `;
          await tx.$executeRaw`
            UPDATE "conversation_turn"
            SET "lease_deadline_at" = now() - interval '1 second'
            WHERE "session_id" = ANY(${landed.map((w) => w.id)}::uuid[])
              AND kind IN ('message', 'shell')
              AND status = 'IN_FLIGHT'
          `;
          const replaced = landed.filter((w) => w.predecessor).map((w) => w.id);
          if (replaced.length > 0) {
            orphanedApprovals.push(...await reapApprovalsOfReplacedSupervisors(tx, replaced));
            // The single route's SubAgent and workflow interrupts, once for the batch: the predecessor that hosted them is
            // gone, and none of them will report an end. Without this a restart's idle sessions kept their runs RUNNING with
            // no wake for the parent (design §11.3 item 4), and no sweep ends a local run.
            interruptedSubagents.push(...await interruptOrphanedSubagentRuns(tx, replaced));
            interruptedWorkflows.push(...await interruptOrphanedWorkflowRuns(tx, replaced));
          }
        }
      }
      return { results: ids.map((id) => answers.get(id)!), orphanedApprovals, interruptedSubagents, interruptedWorkflows };
    }, loggedRetry(this.logger, 'runnerApi.takeoverLeasesBatch'));

    // As the single route files them; the wake sweep files any not filed here (ScheduledWakeupWorker).
    if (this.sessions) {
      for (const runId of taken.interruptedSubagents) {
        try {
          await fileSubagentWake(this.prisma, this.sessions, runId);
        } catch (error) {
          this.logger.warn(`the wake for interrupted SubAgent run ${runId} was not filed yet: ${(error as Error).message}`);
        }
      }
      for (const runId of taken.interruptedWorkflows) {
        try {
          await fileWorkflowWake(this.prisma, this.sessions, runId);
        } catch (error) {
          this.logger.warn(`the wake for interrupted workflow run ${runId} was not filed yet: ${(error as Error).message}`);
        }
      }
    }

    for (const { sessionId, id } of taken.orphanedApprovals) {
      this.realtime.publish(sessionId, {
        seq: 0,
        type: RunEventType.APPROVAL_RESOLVED,
        payload: { id, status: APPROVAL_ABANDONED_STATUS },
        ts: new Date().toISOString(),
      });
    }
    for (const row of taken.results) if (row.status) this.realtime.notifyInbox(row.sessionId);
    return { ok: true, results: taken.results };
  }

  /** Activate one freshly reserved engine as this session's sole inbox consumer. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/activate-leases')
  @HttpCode(200)
  async activateLeases(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: ActivateTurnLeasesRequest,
    @Headers(RUNNER_PROVIDERS_HEADER) providerHeader?: string,
  ): Promise<ActivateTurnLeasesResponse> {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    const generation = parseLeaseGeneration(dto?.leaseGeneration);
    if (!generation) throw new BadRequestException('leaseGeneration is required');
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    if (!leaseOwner) throw new BadRequestException('leaseOwner is required');

    // Idempotency fast path: if this exact generation is already installed, skip the
    // FOR UPDATE lock. A reclaim storm may call takeover-leases on the same session
    // hundreds of times per minute; each call would otherwise acquire a row lock that
    // starves the claim queue's FOR UPDATE SKIP LOCKED, preventing new PENDING
    // sessions from ever being claimed. Read on this runner's sessions only, as the lock
    // below is: a session of another runner is one this one has never heard of.
    const preflight = await this.prisma.session.findFirst({
      where: { id: sessionId, assignedRunnerId: runner.id },
      select: { inboxLeaseOwner: true, inboxLeaseGeneration: true, finishedAt: true, provider: true, providerBuiltin: true, engine: true, ownerId: true },
    });
    const preflightEngine = preflight ? await sessionEngine(this.prisma, preflight) : undefined;
    if (
      preflight &&
      preflightEngine !== AgentProvider.DSH &&
      preflightEngine !== AgentProvider.CURSOR &&
      preflightEngine !== AgentProvider.GROK &&
      preflightEngine !== AgentProvider.PI &&
      isHeld(preflight) &&
      preflight.inboxLeaseOwner === leaseOwner &&
      preflight.inboxLeaseGeneration === generation
    ) {
      // Still answered with the handover: this path is also where a RETRY of a committed
      // activation lands (the generation is installed, the response never arrived), and a
      // stranded steer that is only reported on the attempt that installs the generation is
      // one that is never reported at all.
      return { ok: true, abandonedSteers: await this.abandonedSteers(sessionId, generation) };
    }

    // Retried whole, for the same reason as the takeover above: the ownership fence is re-read
    // under the row lock on each attempt, and nothing outside the closure moves between them.
    await withTransactionRetry(this.prisma, async (tx) => {
      const owned = await tx.$queryRaw<
        Array<{
          id: string;
          provider: string;
          providerBuiltin: boolean;
          engine: string | null;
          ownerId: string;
          inboxLeaseGeneration: string | null;
          inboxLeaseOwner: string | null;
          finishedAt: Date | null;
        }>
      >`
        SELECT id, provider, "provider_builtin" AS "providerBuiltin", engine, "owner_id" AS "ownerId", "inbox_lease_generation" AS "inboxLeaseGeneration",
               "inbox_lease_owner" AS "inboxLeaseOwner", "finished_at" AS "finishedAt"
        FROM "session"
        WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runner.id}::uuid
        FOR UPDATE
      `;
      if (owned.length === 0) {
        throw new ForbiddenException('session does not belong to this runner');
      }
      const declared = await assertDeclaredLeaseSupport(tx, runner.id, owned[0], providerHeader);
      if (!isHeld(owned[0])) {
        throw new ConflictException('session is no longer open');
      }
      if (owned[0].inboxLeaseOwner !== leaseOwner) {
        throw new ConflictException('this runner process does not own inbox activation');
      }
      const current = owned[0].inboxLeaseGeneration;
      if (current && current !== generation) {
        const currentState = await tx.$queryRaw<Array<{ retiredAt: Date | null }>>`
          SELECT "retired_at" AS "retiredAt"
          FROM "inbox_lease_generation"
          WHERE "generation" = ${current}::uuid AND "session_id" = ${sessionId}::uuid
        `;
        // Missing metadata is an unknown active consumer, not permission to replace it.
        if (currentState.length === 0 || currentState[0].retiredAt === null) {
          throw new ConflictException('another inbox generation is active');
        }
      }

      // Register before making the generation current. ON CONFLICT makes a lost committed
      // response idempotent, while the verification below rejects a generation that release
      // tombstoned before this delayed activation reached the Session lock.
      await tx.$executeRaw`
        INSERT INTO "inbox_lease_generation"
          ("generation", "session_id", "lease_owner")
        VALUES (${generation}::uuid, ${sessionId}::uuid, ${leaseOwner}::uuid)
        ON CONFLICT ("generation") DO NOTHING
      `;
      const registered = await tx.$queryRaw<
        Array<{
          sessionId: string;
          leaseOwner: string | null;
          retiredAt: Date | null;
        }>
      >`
        SELECT "session_id" AS "sessionId", "lease_owner" AS "leaseOwner",
               "retired_at" AS "retiredAt"
        FROM "inbox_lease_generation"
        WHERE "generation" = ${generation}::uuid
      `;
      if (
        registered.length !== 1 ||
        registered[0].sessionId !== sessionId ||
        registered[0].leaseOwner !== leaseOwner ||
        registered[0].retiredAt !== null
      ) {
        throw new ConflictException('inbox generation has already been retired or reused');
      }
      // Declared first, as on the takeover: this replica reads the session's recorded engine.
      await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
      // An engine activating is the slot a full runner's claim waited for (returnSlot, reason runner_full): that wait,
      // if the session names it, is over.
      const acquired = await tx.$executeRaw`
        UPDATE "session"
        SET "inbox_lease_generation" = ${generation}::uuid,
            "engine_phase_since" = CASE WHEN "engine_phase" = 'waiting_for_slot' THEN NULL ELSE "engine_phase_since" END,
            "engine_phase" = CASE WHEN "engine_phase" = 'waiting_for_slot' THEN NULL ELSE "engine_phase" END
        WHERE id = ${sessionId}::uuid
      `;
      // A predecessor may have leased after reclaim but before this activation acquired the
      // Session lock. Make every non-current executable turn visible
      // now, rather than letting it block the new engine for the normal five-minute deadline.
      if (acquired !== 1) throw new ConflictException(declared ?? LEASE_WRITE_REFUSED);
      await tx.$executeRaw`
        UPDATE "conversation_turn"
        SET "lease_deadline_at" = now() - interval '1 second'
        WHERE "session_id" = ${sessionId}::uuid
          AND kind IN ('message', 'shell')
          AND status = 'IN_FLIGHT'
          AND "lease_generation" IS DISTINCT FROM ${generation}::uuid
      `;
    }, loggedRetry(this.logger, 'runnerApi.activateLeases'));
    // A steer is deliberately NOT included above: expiring its lease would re-deliver it, and
    // the one thing mid-turn delivery must never do is write a message the engine may already
    // have acted on a second time. It is handed to the incoming process to report instead.
    return { ok: true, abandonedSteers: await this.abandonedSteers(sessionId, generation) };
  }

  /**
   * The mid-turn messages a dying process left leased, for the process replacing it to answer.
   *
   * A steer is delivered exactly once and never re-leased, so a runner that died holding one
   * leaves a row nothing else will ever come back for: not the inbox (which only hands out a
   * PENDING steer), not the lease expiry above, and not the completion of the turn it was aimed
   * at (which only re-files a steer that was still PENDING). Without this the message is simply
   * gone — no event, no queue entry, no failure — which is the single outcome mid-turn sending
   * is not allowed to produce.
   *
   * Reported rather than settled here, and read rather than written, because activation is
   * retried on transport errors: a response nobody received has to leave these rows exactly as
   * they were, so the next attempt hands the same ones over again. The runner settles each one
   * (`subtype: 'steer'`, FAILED) once it has said so on the event stream, which is what takes it
   * out of this set.
   *
   * They are reported as FAILED and not re-filed: whether the message reached the engine before
   * the process died is not knowable from here, and Codex does not de-duplicate
   * (docs/codex-turn-steer-contract.md §4.3b).
   */
  private async abandonedSteers(sessionId: string, generation: string | null): Promise<AbandonedSteer[]> {
    const stranded = await this.prisma.conversationTurn.findMany({
      where: {
        sessionId,
        kind: 'steer',
        status: 'IN_FLIGHT',
        ...(generation ? { NOT: { leaseGeneration: generation } } : {}),
      },
      select: { id: true, content: true },
      orderBy: { seq: 'asc' },
    });
    if (stranded.length === 0) return [];
    // Whether the dead process got as far as putting a bubble in the transcript decides what the
    // report has to do: amend the one that is there, or open one. Emitting a second `user` event
    // for a turn that already has one shows the same message twice.
    const announced = await this.prisma.runEvent.findMany({
      where: { sessionId, turnId: { in: stranded.map((t) => t.id) }, type: RunEventType.USER },
      select: { turnId: true },
    });
    const hasBubble = new Set(announced.map((e) => e.turnId));
    return stranded.map((t) => ({
      turnId: t.id,
      content: t.content ?? '',
      announced: hasBubble.has(t.id),
    }));
  }

  /** Expire input leases abandoned when a warm runtime is evicted. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/release-leases')
  @HttpCode(200)
  async releaseLeases(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto?: ReleaseTurnLeasesRequest,
  ): Promise<{ ok: true }> {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    const generation = parseLeaseGeneration(dto?.leaseGeneration);
    if (!generation) throw new BadRequestException('leaseGeneration is required');
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    if (!leaseOwner) throw new BadRequestException('leaseOwner is required');
    // Retried whole. A release is idempotent by construction — it clears an ownership this
    // transaction re-reads under the row lock — so a re-run against a fresh snapshot either
    // clears it or finds it already clear, which is the same answer.
    await withTransactionRetry(this.prisma, async (tx) => {
      // Use the same Session row lock as dequeueTurn. Whichever request arrives
      // last observes the other's generation, so a delayed release from a dead
      // process can never expire its replacement's lease.
      const owned = await tx.$queryRaw<
        Array<{
          id: string;
          inboxLeaseGeneration: string | null;
          inboxLeaseOwner: string | null;
        }>
      >`
        SELECT id, "inbox_lease_generation" AS "inboxLeaseGeneration",
               "inbox_lease_owner" AS "inboxLeaseOwner" FROM "session"
        WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runner.id}::uuid
        FOR UPDATE
      `;
      if (owned.length === 0) {
        throw new ForbiddenException('session does not belong to this runner');
      }
      // Upsert a tombstone even when release beats activation to the lock. A delayed
      // activate(G1) then observes retired_at and cannot make G1 current again.
      await tx.$executeRaw`
        INSERT INTO "inbox_lease_generation"
          ("generation", "session_id", "lease_owner", "retired_at")
        VALUES (${generation}::uuid, ${sessionId}::uuid, ${leaseOwner}::uuid, now())
        ON CONFLICT ("generation") DO UPDATE
          SET "retired_at" = COALESCE("inbox_lease_generation"."retired_at", now())
        WHERE "inbox_lease_generation"."session_id" = EXCLUDED."session_id"
      `;
      await tx.$executeRaw`
        UPDATE "conversation_turn"
        SET "lease_deadline_at" = now() - interval '1 second'
        WHERE "session_id" = ${sessionId}::uuid
          AND kind IN ('message', 'shell')
          AND status = 'IN_FLIGHT'
          AND "lease_generation" = ${generation}::uuid
      `;
    }, loggedRetry(this.logger, 'runnerApi.releaseLeases'));
    this.realtime.notifyInbox(sessionId);
    return { ok: true };
  }

  /**
   * A runner draining for an update gives back a slot under which no turn runs (docs/runner-update-drain-design.md
   * §7.3): the claim it took for an engine running a turn of its own, once that turn has ended, or a claim whose queued
   * message the draining inbox holds. The session goes back to the queue behind the update (PENDING, so it reads
   * runner_updating) with its engine and inbox lease as they are, or idle when nothing is queued. A message or shell
   * turn in flight keeps the slot, and so does the runner: the answer is the status, RUNNING. The runner is recorded as
   * draining, as a draining turn completion records it.
   *
   * With reason runner_full it is a full runner's claim instead (ReturnSlotRequest.reason), and not a drain: nothing is
   * recorded of the runner. A claim it cannot take back — a message already handed out under it, or the inbox lease
   * another process of the runner holds — keeps its slot, and while no engine has spoken for the run the wait is named
   * on the session (enginePhase waiting_for_slot), so its row reads queued behind the full runner rather than starting.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/return-slot')
  @HttpCode(200)
  async returnSlot(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto?: ReturnSlotRequest,
  ): Promise<ReturnSlotResponse> {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner, 'leaseOwner');
    // A full runner gives back a claim it cannot start (ReturnSlotRequest.reason): not a drain.
    const full = dto?.reason === 'runner_full';
    // Retried whole: whether anything runs is re-read under the session lock on every attempt.
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      // A claim a full runner never started has no inbox lease owner yet: its engine never activated one. Another
      // process's lease does not refuse a full runner's return; it keeps the claim where it is (below).
      const owned = full
        ? await this.lockSessionLeaseOwnerOrNone(tx, sessionId, runner.id, leaseOwner)
        : (await this.lockSessionLeaseOwner(tx, sessionId, runner.id, leaseOwner), true);
      const row = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
        select: { ...LEGACY_STATUS_SELECT, cancelRequestedAt: true, engineStartedAt: true, enginePhase: true },
      });
      // Only a slot holds anything to give back: a dispatched turn (IN_FLIGHT). The answer is the projected word.
      if (turnStateOf(row) !== 'IN_FLIGHT' || row.cancelRequestedAt) {
        return { status: legacySessionStatus(row), returned: false };
      }
      const executable = (status: string) => tx.conversationTurn.count({
        where: { sessionId, kind: { in: ['message', 'shell'] }, status },
      });
      if (!owned || await executable('IN_FLIGHT') > 0) {
        // The full runner keeps the claim and waits for its slot: said on the session while nothing has started.
        if (full && row.engineStartedAt === null && row.enginePhase !== 'waiting_for_slot') {
          await tx.session.update({
            where: { id: sessionId }, data: { enginePhase: 'waiting_for_slot', enginePhaseSince: new Date() },
          });
          return { status: RunStatus.RUNNING, returned: false, named: true };
        }
        return { status: RunStatus.RUNNING, returned: false };
      }
      // Back in the queue behind the update, or parked.
      const turnState = await executable('PENDING') > 0 ? 'QUEUED' as const : null;
      const status = turnState === 'QUEUED' ? RunStatus.PENDING : RunStatus.AWAITING_INPUT;
      await tx.session.update({
        where: { id: sessionId },
        // A full runner's return also ends a waiting_for_slot phase it may have named under the claim.
        data: { turnState, engineTurnActive: false, ...(full ? { enginePhase: null, enginePhaseSince: null } : {}) },
      });
      return { status, returned: true };
    }, loggedRetry(this.logger, 'runnerApi.returnSlot'));
    if (!full) await this.recordRunnerDraining(runner.id);
    if (outcome.returned || ('named' in outcome && outcome.named)) {
      this.realtime.publishSessionUpdated(sessionId);
      // Back in the queue: the runner claims it again once a slot is free, which this hint lets it ask for.
      if (full) this.queue.notifySessionQueued(runner.id);
    }
    return { ok: true, status: outcome.status, returned: outcome.returned };
  }

  /** What a draining turn completion and a slot return say of their runner, written where its heartbeat writes it. */
  private async recordRunnerDraining(runnerId: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "runner" SET "heartbeat_draining" = true
      WHERE "id" = ${runnerId}::uuid AND "heartbeat_draining" IS DISTINCT FROM true`;
  }

  /** Replace a missing/stale in-process proof without restarting the session runtime. */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/orchestration-credential')
  @HttpCode(200)
  async refreshOrchestrationCredential(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('id', PublicIdPipe) sessionId: string,
  ): Promise<OrchestrationCredentialResponse> {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    return { orchestrationToken: await this.orchestration.reissue(runner, sessionId) };
  }

  /** The next user turn to feed the live claude process. */
  @UseGuards(RunnerAuthGuard)
  @Get('sessions/:id/inbox')
  async inbox(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Query('leaseGeneration') leaseGeneration?: string,
    /** This poller understands `steer` — a message written into the turn already running. */
    @Query('acceptsSteer') acceptsSteer?: string,
    /** …and knowing the kind is not the same as being able to deliver it for THIS session's
     *  engine. Every runner that speaks `steer` at all can write one into a claude turn;
     *  codex needs `turn/steer`. The declaration is re-read from the poller
     *  on every fetch rather than trusted from the heartbeat snapshot createTurn used: this
     *  is the process that will actually execute the turn. */
    @Headers(RUNNER_CAPABILITIES_HEADER) capabilities?: string | string[],
    /** On a link call, the message or shell turn this process is running in the session, and empty
     *  for none: a turn its own generation leased that it is not running is one whose answer was lost,
     *  and is handed to it again now rather than when the lease runs out (dequeueTurn). */
    @Query('runningTurnId') runningTurnId?: string,
    /** `1` while the runner drains for an update (docs/runner-update-drain-design.md §7.1): no message, shell or
     *  reload is handed out, and the control turns still are. Absent is a runner that does not say. */
    @Query('draining') draining?: string,
    @CurrentRunnerLink() link?: RunnerLinkContext,
  ): Promise<RunInboxResponse> {
    const generation = parseLeaseGeneration(leaseGeneration);
    if (!generation) throw new BadRequestException('leaseGeneration is required');
    const declared = parseRunnerCapabilities(capabilities) ?? [];
    const redelivery = link && runningTurnId !== undefined
      ? { leaseOwner: link.leaseOwner, runningTurnId: parseRunningTurnId(runningTurnId) }
      : undefined;
    // A link call's request id, which every resend of the call keeps: a fetch sent again under the id of one that
    // handed a turn out is answered with that turn (dequeueTurn).
    const resend = link?.requestId ? { leaseOwner: link.leaseOwner, requestId: link.requestId } : undefined;
    // It answers at once: a hint says when there is something to fetch.
    const turn = await this.dequeueTurn(
      sessionId, runner.id, generation, acceptsSteer === '1', declared, redelivery, resend, draining === '1');
    return turn ?? { turnId: '', seq: 0, kind: 'message' };
  }

  /**
   * Fetch one of a turn's image attachments as raw bytes, for the runner to base64-encode
   * into a claude `image` content block (the ids/mimes arrive on the inbox). Runner-scoped
   * (not the user-JWT /api/attachments/:id): the session must be one this runner owns, and the
   * file one that session may read (`FilesService.readableInSession`): its own, or one cited by
   * evidence it judges. So a runner can't read another tenant's blobs. Streamed from the file
   * store, or from the row for one stored before it. A remote SubAgent's `file_fetch` reads as its parent's session by
   * naming its run (sessionOfRemoteSubagent, docs/subagent-design.md §10.2).
   */
  @UseGuards(RunnerAuthGuard)
  @StaysOnHttps()
  @Get('sessions/:id/attachments/:attId')
  async attachment(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Param('attId', PublicIdPipe) attId: string,
    @Res({ passthrough: true }) res?: Response,
    @Query('subagentRunId', PublicIdPipe) subagentRunId?: string,
  ): Promise<StreamableFile> {
    const session = (await sessionOfRemoteSubagent(this.prisma, runner, sessionId, subagentRunId))
      ?? (await this.assertSessionServed(sessionId, runner));
    const file = await this.files.open(await this.files.readableInSession(session, attId));
    if (!file) throw new NotFoundException('attachment not found');
    return streamable(file, res);
  }

  /**
   * Persist a runner-produced artifact (currently assistant markdown images) as a normal
   * session attachment. The browser cannot read `/root/...` paths from the runner, so the
   * runner uploads bytes here and rewrites the transcript markdown to `orbit-attachment:<id>`.
   * The upload streams to a temporary file (FILE_UPLOAD_STORAGE) and is kept in the file store
   * once the session is this runner's; FileUploadCleanupInterceptor removes it on any refusal.
   */
  @UseGuards(RunnerAuthGuard)
  @StaysOnHttps()
  @Post('sessions/:id/attachments')
  @UseInterceptors(
    FileUploadCleanupInterceptor,
    FileInterceptor('file', { storage: FILE_UPLOAD_STORAGE, limits: { fileSize: MAX_UPLOAD_BYTES }, defParamCharset: 'utf8' }),
  )
  async uploadAttachment(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @UploadedFileParam() file: FileUpload | undefined,
  ): Promise<{ id: string }> {
    const session = await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    assertValidUpload(file);
    return this.files.createAttachment(file as FileUpload, { ownerId: session.ownerId, sessionId });
  }

  /**
   * A file an agent keeps with `file_upload` (docs/drive-design.md §2.3). A route of its own rather than fields on
   * the one above: an older server takes those fields, ignores them and answers 200, while this path answers it 404,
   * which the runner reports. It streams and cleans up exactly as the one above does, and FilesService.uploadFile says
   * what `taskId` may be. A remote SubAgent keeps its file under its parent's session by naming its run
   * (sessionOfRemoteSubagent, docs/subagent-design.md §10.2).
   */
  @UseGuards(RunnerAuthGuard)
  @StaysOnHttps()
  @Post('sessions/:id/files')
  @KeepsPublicIdTwin()
  @UseInterceptors(
    FileUploadCleanupInterceptor,
    FileInterceptor('file', { storage: FILE_UPLOAD_STORAGE, limits: { fileSize: MAX_UPLOAD_BYTES }, defParamCharset: 'utf8' }),
  )
  async uploadFile(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @UploadedFileParam() file: FileUpload | undefined,
    @Body() dto: UploadFileDto,
    @Query('subagentRunId', PublicIdPipe) subagentRunId?: string,
  ): Promise<FileView> {
    const session = (await sessionOfRemoteSubagent(this.prisma, runner, sessionId, subagentRunId))
      ?? (await this.assertSessionServed(sessionId, runner));
    assertValidUpload(file);
    return this.files.uploadFile(file as FileUpload, session, dto);
  }

  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/artifacts/result')
  async artifactResult(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: ArtifactResultRequest,
  ): Promise<{ ok: true }> {
    const session = await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    if (!dto?.requestId) throw new BadRequestException('requestId is required');
    await withTransactionRetry(this.prisma, async (tx) => {
      const turn = await tx.conversationTurn.findFirst({
        where: { id: dto.requestId, sessionId, kind: 'artifact' },
        select: { id: true, status: true, content: true, createdAt: true },
      });
      if (!turn) return;
      const request = readWorktreeArtifactRequest(turn.content);
      if (!request) {
        // Legacy callers locate an unlinked upload by basename and only need an acknowledgement.
        await tx.conversationTurn.updateMany({
          where: { id: dto.requestId, sessionId, kind: 'artifact' },
          data: { status: 'ANSWERED', answeredAt: new Date() },
        });
        return;
      }
      if (turn.status !== 'PENDING') return;
      if (!['uploaded', 'missing', 'error'].includes(dto.status)) {
        throw new BadRequestException('invalid artifact result status');
      }
      if (dto.status === 'uploaded' && (!dto.attachmentId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(dto.attachmentId))) {
        throw new BadRequestException('attachmentId is required');
      }
      const completed = await tx.conversationTurn.updateMany({
        where: { id: turn.id, sessionId, kind: 'artifact', status: 'PENDING' },
        data: {
          status: 'ANSWERED', answeredAt: new Date(),
          content: JSON.stringify({
            source: request.source, path: request.path,
            result: { status: dto.status, ...(dto.status === 'error' && dto.errorCode === 'too_large' ? { errorCode: dto.errorCode } : {}) },
          }),
        },
      });
      if (completed.count === 0) return;
      if (dto.status === 'uploaded') {
        const linked = await tx.attachment.updateMany({
          where: {
            id: dto.attachmentId, ownerId: session.ownerId, sessionId, turnId: null,
            createdAt: { gte: turn.createdAt },
          },
          data: { turnId: turn.id },
        });
        if (linked.count !== 1) throw new BadRequestException('attachment does not belong to this file request');
      }
    }, loggedRetry(this.logger, 'runnerApi.artifactResult'));
    // Whoever opened the file is waiting on this answer (SessionsService.getWorktreeFileForOwner): wake them now
    // rather than at their next check. A legacy request has nobody waiting, and a wake costs nothing.
    this.realtime.notifyWaiters(worktreeFileAnswerKey(dto.requestId));
    return { ok: true };
  }

  /**
   * Atomically lease the next deliverable turn for a session: interrupt/end before
   * message, and PENDING or an expired IN_FLIGHT lease (at-least-once). Executable
   * messages are gated on the claim path having already set the Session to RUNNING.
   */
  private async dequeueTurn(
    sessionId: string,
    runnerId: string,
    leaseGeneration: string,
    /** Whether this poller can act on a steer at all — see the inbox route. */
    acceptsSteer = false,
    /** What that poller declared it can do, which decides whether "a steer" means one for
     *  THIS session's engine. Absent is a runner that declared nothing: claude steers as it
     *  always has, and every gated runtime withholds. */
    declaredCapabilities: readonly string[] = [],
    /** A link poller's word about what it is running — see the inbox route — and the process the
     *  link call came from. Absent, only an expired lease is handed out again. */
    redelivery?: { leaseOwner: string; runningTurnId: string | null },
    /** A link call's request id and the process it came from: a fetch sent again under the id of one
     *  that handed a turn out is answered with that turn. */
    resend?: { leaseOwner: string; requestId: string },
    /** The fetch says its runner is draining for an update: it is held as the dispatch pause holds, except that
     *  nothing is put back in the queue — the session keeps its engine while the runner drains (§7.1). */
    draining = false,
  ): Promise<RunInboxResponse | null> {
    let pauseRequeued = false;
    // Requeued because the engine is resident on a Default its owner removed from Orbit, not for a pause.
    let defaultRequeued = false;
    // Requeued because the runner dispatch pause holds the turn this run would start next.
    let dispatchRequeued = false;
    // Requeued because this runner, a member's own, does not take that turn (runners/added-runner.ts).
    let notTaken = false;
    // A reload answered without being handed out, its environment one nothing can build any more: the
    // poll goes on to what was queued behind it.
    let reloadRefused = false;
    // A turn a runner stop cut before its engine spoke, handed out again: its run's wait restarts here.
    let restartRedelivered = false;
    // Messages queued behind the turn this fetch started went into it (joinStartingTurn).
    let joinedStartingTurn = false;
    // A reload handed out recorded the mode it carries as the one running: the clients read it off the session.
    let reloadModeRecorded = false;
    // Retried whole. This is the inbox claim: it selects a queued turn under the Session row lock
    // and marks it in flight. A deadlock victim's claim never happened — the row is still queued —
    // so a re-run claims from the state that actually exists rather than reporting a turn it does
    // not own. The response is built from the winning attempt's read, and nothing is sent to the
    // runner until this returns.
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      pauseRequeued = false;
      defaultRequeued = false;
      dispatchRequeued = false;
      notTaken = false;
      reloadRefused = false;
      restartRedelivered = false;
      reloadModeRecorded = false;
      // More than one inbox poller can briefly exist around a warm activation or runner
      // restart. Serialize them on the Session row so their NOT EXISTS(in-flight) checks
      // cannot both lease different messages from the same snapshot.
      const owned = await tx.$queryRaw<
        Array<{
          id: string;
          inboxLeaseGeneration: string | null;
          inboxLeaseOwner: string | null;
          status: string;
          turnState: string | null;
          finishedAt: Date | null;
          ownerId: string;
          provider: string;
          providerBuiltin: boolean;
          engine: string | null;
          taskId: string | null;
          /** The runner dispatch pause (queue/dispatch-pause.ts), read with the lock. */
          dispatchPaused?: boolean;
          /** Why this runner, a member's own, does not take the session's next turn; null when it does. */
          runnerHold?: string | null;
          /** A Set as default swap of Claude accounts is pending on this runner (claude-account-swap.ts). */
          claudeSwapPending?: boolean;
          /** The newest link fetch that handed a turn out, and that turn (migration 0448). */
          inboxRequestId?: string | null;
          inboxRequestTurnId?: string | null;
        }>
      >`
        SELECT id, "inbox_lease_generation" AS "inboxLeaseGeneration",
               "inbox_lease_owner" AS "inboxLeaseOwner", ${legacySessionStatusSql('"session"')} AS "status", ${sessionTurnStateSql('"session"')} AS "turnState", "finished_at" AS "finishedAt",
               "owner_id" AS "ownerId", provider, "provider_builtin" AS "providerBuiltin", engine
               , "task_id" AS "taskId", ${DISPATCH_PAUSED} AS "dispatchPaused"
               , ${runnerHoldSql(Prisma.sql`${runnerId}::uuid`, '"session"')} AS "runnerHold"
               , "inbox_request_id" AS "inboxRequestId", "inbox_request_turn_id" AS "inboxRequestTurnId"
               , EXISTS (SELECT 1 FROM "runner" r WHERE r.id = "session"."assigned_runner_id"
                          AND r."claude_account_swap_status" = 'pending') AS "claudeSwapPending"
        FROM "session"
        WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runnerId}::uuid
        FOR UPDATE
      `;
      if (owned.length === 0) {
        throw new ForbiddenException('session does not belong to this runner');
      }
      if (!isHeld(owned[0])) {
        throw new ConflictException('session is no longer open');
      }
      if (owned[0].inboxLeaseGeneration !== leaseGeneration) {
        // Once takeover/activation has replaced a poller's generation, returning an empty
        // answer would let the dead engine keep looping indefinitely. Tell it explicitly
        // that its ownership was lost.
        throw new ConflictException('inbox lease generation is no longer current');
      }
      const active = await tx.$queryRaw<Array<{ generation: string }>>`
        SELECT "generation"
        FROM "inbox_lease_generation"
        WHERE "generation" = ${leaseGeneration}::uuid
          AND "session_id" = ${sessionId}::uuid
          AND "lease_owner" IS NOT DISTINCT FROM ${owned[0].inboxLeaseOwner}::uuid
          AND "retired_at" IS NULL
      `;
      if (active.length === 0) {
        throw new ConflictException('inbox lease generation is missing or retired');
      }
      // Set as default for Claude Code (claude-account-swap.ts): while a swap is pending, a session on either of its
      // accounts is handed no turn — it would start in the folder that is about to change. What waits stays queued and
      // is delivered once the swap ends, when each such session is hinted.
      if (owned[0].claudeSwapPending && await claudeSwapHolds(tx, runnerId, sessionId)) return null;
      // A link poller of the process that holds this session's inbox lease, polling under the
      // generation the running turn was leased to, says it is not running that turn: the answer that
      // carried it was lost on its way (a connection that dropped, a gateway that never relayed it).
      // It is handed out again now, as an expired lease is to the process that replaced its own,
      // rather than after INBOX_LEASE_MS. The runner drops a turn it is already running by its id
      // (src/runner-go/session.go, `inflight`), so a second copy runs nothing twice.
      const redeliverOwnLease =
        redelivery != null
        && owned[0].inboxLeaseOwner != null
        && owned[0].inboxLeaseOwner === redelivery.leaseOwner;
      // "Can this poller act on a steer" is not a property of the poller alone: it is this
      // runner's word about the runtime this session actually executes on. A binary that
      // knows the kind but not this engine's mid-turn call refuses every steer it is handed,
      // so withholding one here is what keeps a half-upgraded fleet on the behaviour it has
      // today. A legacy steer is re-filed after the turn; explicit CURRENT_WORK instead reaches
      // a visible failed-delivery terminal. Asked of the session's own engine — the column, which
      // dispatch and createTurn read too — so a configured (BYOK) session is judged by the CLI that
      // runs it rather than by its slug, and an edit of its key cannot change the answer.
      const engine = await sessionEngine(tx, owned[0]);
      // Legacy steer predates routing-v1 and retains its provider-specific behaviour. Explicit
      // CURRENT_WORK is narrower: only an exact-target primitive may dequeue it, otherwise a
      // Claude stdin frame could cross the target result boundary and become the next turn.
      const deliverLegacySteer =
        acceptsSteer && supportsMidTurnSteer(engine ?? '', declaredCapabilities);
      const deliverCurrentWorkSteer =
        acceptsSteer
        && supportsTargetBoundCurrentWorkSteer(engine ?? '', declaredCapabilities);
      // A withdraw is answered by the claude loop's own arm for it, so it goes only to a poller that
      // declares that arm for the engine this session actually runs on (sessions/steer-withdraw.ts).
      const deliverWithdraw = supportsSteerWithdraw(engine ?? '', declaredCapabilities);
      // Only runtimes whose runner can durably report history compaction may stop repeating the
      // coordinator block on every turn.
      const sparseCoordinatorContext = supportsSparseCoordinatorContext(engine, declaredCapabilities);
      // A link fetch of the process that holds this session's inbox lease, under a lease generation:
      // the one whose hand-out a resend of it can be answered with (below), and so the one that records it.
      const ownFetch = resend != null
        && owned[0].inboxLeaseOwner != null
        && owned[0].inboxLeaseOwner === resend.leaseOwner
        ? resend
        : null;
      // That fetch sent again — its answer lost on the way back, or a gateway retrying it on another
      // replica — is answered with the turn it handed out, whatever its kind, and dequeues nothing
      // (§5.6). A control turn was answered as it was handed out and a steer is never leased again, so
      // nothing else would ever hand either out again. Only while it can still be handed out as it was:
      // a message, shell or steer still leased to this generation, not settled, withdrawn or put back
      // in the queue since; a withdraw still fresh, as below. Decided under the session lock, so a fetch
      // and its resend running at once hand out one turn between them, and before the pauses below,
      // which hold work that has not started: this was handed out already. Otherwise the fetch is
      // served as a new one.
      const resent = ownFetch && ownFetch.requestId === owned[0].inboxRequestId && owned[0].inboxRequestTurnId
        ? await tx.$queryRaw<HandedTurn[]>`
            SELECT id, seq, kind, content, "client_turn_id" AS "clientTurnId",
                   "send_intent" AS "sendIntent",
                   "target_turn_id" AS "targetTurnId",
                   "coordinator_context_key" AS "coordinatorContextKey",
                   "sender_session_id" AS "senderSessionId",
                   "external_sender_source" AS "externalSenderSource",
                   "external_sender_name" AS "externalSenderName",
                   "by_person" AS "byPerson",
                   "wiki_context" AS "wikiContext",
                   "sender_client" AS "senderClient",
                   "drive_context" AS "driveContext",
                   "schedule_context" AS "scheduleContext", "quoted_message" AS "quotedMessage"
            FROM "conversation_turn" turn
            WHERE turn.id = ${owned[0].inboxRequestTurnId}::uuid
              AND turn."session_id" = ${sessionId}::uuid
              AND turn."lease_generation" = ${leaseGeneration}::uuid
              AND CASE
                WHEN turn.kind IN ('message', 'shell', 'steer') THEN turn.status = 'IN_FLIGHT'
                WHEN turn.kind = 'withdraw' THEN ${deliverWithdraw}::boolean
                  AND turn."created_at" > now() - (${STEER_WITHDRAW_DELIVERY_WINDOW_MS} * interval '1 millisecond')
                ELSE true
              END
          `
        : [];
      // A message or shell turn handed back this way is leased again from now, as the re-delivery below leases
      // it: the same delivery, its lease counted from when the process has the turn.
      if (resent[0]?.kind === 'message' || resent[0]?.kind === 'shell') {
        await tx.$executeRaw`
          UPDATE "conversation_turn"
          SET "lease_deadline_at" = now() + (${INBOX_LEASE_MS} * interval '1 millisecond')
          WHERE id = ${resent[0].id}::uuid
        `;
      }
      // The pause may have been requested after the claim but before inbox delivery. Only
      // executable work that has not started is held; control messages and the active turn stay.
      // So may the Default a resident engine runs on have been removed from Orbit by its owner: its
      // next message waits for the claim that moves the session off it (QueueService.accountsForClaim),
      // and the turn it is running finishes there. And so may the login it runs on be no longer its
      // requester's, who left the team or signed it out there: it waits until they have one (runner-logins.ts).
      if (resent.length === 0 && turnStateOf(owned[0]) === 'IN_FLIGHT') {
        if (owned[0].providerBuiltin && isAccountEngine(owned[0].provider)) {
          // Pause writes this same row. Hold the read until the lease commits, so a pause
          // either precedes this turn or waits for its delivery and lets that turn finish.
          await tx.$queryRaw`SELECT id FROM "runner" WHERE id = ${runnerId}::uuid FOR SHARE`;
        }
        const candidates = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT s.id FROM "session" s JOIN "runner" r ON r.id = s."assigned_runner_id"
          WHERE s.id = ${sessionId}::uuid
            AND (r."account_pauses" IS NOT NULL OR cardinality(r."default_removed") > 0 OR NOT s."provider_builtin"
              OR s."requested_by_id" IS DISTINCT FROM s."owner_id")
            AND EXISTS (SELECT 1 FROM "conversation_turn" t WHERE t."session_id" = s.id
              AND t.kind = 'message' AND (t.status = 'PENDING'
                OR (t.status = 'IN_FLIGHT' AND t."lease_deadline_at" < now())))
            AND NOT EXISTS (SELECT 1 FROM "conversation_turn" t WHERE t."session_id" = s.id
              AND t.kind IN ('message', 'shell') AND t.status = 'IN_FLIGHT'
              AND (t."lease_deadline_at" IS NULL OR t."lease_deadline_at" > now()
                OR t."lease_generation" = ${leaseGeneration}::uuid))
        `;
        if (candidates.length) {
          const session = await tx.session.findUniqueOrThrow({
            where: { id: sessionId },
            include: {
              workspace: {
                select: {
                  env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
                },
              },
              workspaceMachine: { select: { env: true } },
              assignedRunner: { select: { engines: true, accountPauses: true, defaultRemoved: true, planUsage: true, ...RUNNER_LOGINS } },
            },
          });
          const now = new Date();
          const runner = session.assignedRunner && loginsFor(session.assignedRunner, session);
          const until = runner ? sessionAccountPausedUntil(session, session.workspace, runner, now) : null;
          const pooledUntil = !isBuiltinProvider(session.provider, session.providerBuiltin) && session.provider
            ? await this.queue.pausedPoolMemberUntil(session.ownerId, session.provider, session, now, tx)
            : null;
          const offDefault = !!runner && onRemovedDefault(session, session.workspace, runner);
          const noLogin = runner?.noLoginFor ? await this.queue.loginHold(session, engine, runner, now, tx) : null;
          const hold = noLogin ?? (until || pooledUntil ? `Account paused until ${(until ?? pooledUntil)!.toISOString()}` : null);
          if (hold || offDefault) {
            // Requeueing alone leaves a warm runner holding its local active-turn permit forever.
            // Retire this process under the same lock, then return a committed ownership-loss 409
            // below. The runner detaches without finalizing; a later claim takes a fresh generation.
            const fence = leaseGeneration;
            await tx.$executeRaw`
              INSERT INTO "inbox_lease_generation"
                ("generation", "session_id", "lease_owner", "retired_at")
              VALUES (${fence}::uuid, ${sessionId}::uuid, ${owned[0].inboxLeaseOwner}::uuid, now())
              ON CONFLICT ("generation") DO UPDATE
                SET "retired_at" = COALESCE("inbox_lease_generation"."retired_at", now())
              WHERE "inbox_lease_generation"."session_id" = EXCLUDED."session_id"
            `;
            // An expired delivery would otherwise be retried by the lease query below.
            // Preserve it for the next claim, after this account becomes available.
            await tx.conversationTurn.updateMany({
              where: { sessionId, kind: 'message', status: 'IN_FLIGHT', leaseDeadlineAt: { lt: now } },
              data: { status: 'PENDING', deliveredAt: null, leaseDeadlineAt: null, leaseGeneration: null },
            });
            // A lease write the database allows only to a transaction that reads the session's
            // engine (migration 0414) — which this one does, above.
            await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
            await tx.session.update({
              where: { id: sessionId },
              data: {
                turnState: 'QUEUED',
                ...(hold ? { error: hold } : {}),
                inboxLeaseGeneration: fence,
                inboxLeaseOwner: null,
                engineTurnActive: false,
              },
            });
            pauseRequeued = true;
            defaultRequeued = !hold;
            notTaken = !!noLogin;
            return null;
          }
        }
        // The runner dispatch pause (queue/dispatch-pause.ts) hands out no turn that would start. A run
        // with nothing in flight and its next message or shell queued — claimed just before the switch,
        // or holding the slot a finished turn passed to its follow-up — would otherwise sit RUNNING with
        // no turn, keeping its runner's slot, and an engine that starts its process with the first
        // message (agy, OpenCode) would be ended by the reaper's startup watchdog. It goes back to the
        // queue the way the account pause above puts a run back, and a claim hands it out again once the
        // pause is off. A turn in flight keeps its run, its lease expired or not: an expired one is the
        // turn a replacement process takes up below. A draining fetch is not put back here: its session
        // keeps its engine and background jobs while the runner drains (runner-update-drain-design.md §7.1).
        //
        // The same for a turn this runner does not take: its person took it back from the team while the last turn ran, or
        // it is not open and the message is another member's. The session waits, saying so, as the claim leaves it.
        if (owned[0].dispatchPaused || owned[0].runnerHold) {
          const held = await tx.$queryRaw<Array<{ id: string }>>`
            SELECT s.id FROM "session" s
            WHERE s.id = ${sessionId}::uuid
              AND s."cancel_requested_at" IS NULL
              AND EXISTS (SELECT 1 FROM "conversation_turn" t WHERE t."session_id" = s.id
                AND t.kind IN ('message', 'shell') AND t.status = 'PENDING')
              AND NOT EXISTS (SELECT 1 FROM "conversation_turn" t WHERE t."session_id" = s.id
                AND t.kind IN ('message', 'shell') AND t.status = 'IN_FLIGHT')
          `;
          if (held.length) {
            // As above: retire this process under the same lock, then a committed ownership-loss 409.
            const fence = owned[0].inboxLeaseGeneration ?? randomUUID();
            await tx.$executeRaw`
              INSERT INTO "inbox_lease_generation"
                ("generation", "session_id", "lease_owner", "retired_at")
              VALUES (${fence}::uuid, ${sessionId}::uuid, ${owned[0].inboxLeaseOwner}::uuid, now())
              ON CONFLICT ("generation") DO UPDATE
                SET "retired_at" = COALESCE("inbox_lease_generation"."retired_at", now())
              WHERE "inbox_lease_generation"."session_id" = EXCLUDED."session_id"
            `;
            await tx.$executeRaw`SELECT set_config('orbit.claim_reads_session_engine', '1', true)`;
            await tx.session.update({
              where: { id: sessionId },
              data: {
                turnState: 'QUEUED',
                ...(owned[0].runnerHold ? { error: owned[0].runnerHold } : {}),
                inboxLeaseGeneration: fence,
                inboxLeaseOwner: null,
                engineTurnActive: false,
              },
            });
            pauseRequeued = true;
            dispatchRequeued = !!owned[0].dispatchPaused;
            notTaken = !!owned[0].runnerHold;
            return null;
          }
        }
      }
      // What more of the session a runner that does not take it (runnerHold) is not given: a reload, a steer.
      const withheld = owned[0].runnerHold != null;
      const rows = resent.length > 0 ? resent : await tx.$queryRaw<HandedTurn[]>`
        UPDATE "conversation_turn"
          SET status = 'IN_FLIGHT',
              -- The same engine deduplicates a re-delivery of its running turn. Keep
              -- that turn's start time, including whether it preceded an account pause.
              "delivered_at" = CASE
                WHEN status = 'IN_FLIGHT' AND "lease_generation" IS NOT DISTINCT FROM ${leaseGeneration}::uuid
                  THEN "delivered_at"
                ELSE now()
              END,
              "lease_deadline_at" = now() + (${INBOX_LEASE_MS} * interval '1 millisecond'),
              "lease_generation" = ${leaseGeneration}::uuid
        WHERE id = (
          SELECT turn.id FROM "conversation_turn" turn
          WHERE turn."session_id" = ${sessionId}::uuid
            AND (
              -- interrupt/end land immediately, even mid-message (interrupt is the point).
              -- diff is read-only and runtime-independent, so it may land while idle too.
              -- setconfig is here for the same reason: model and permission mode are said to a
              -- resident engine rather than built into it, so nothing about the frame needs the
              -- engine to be idle, and waiting for it would be the whole delay this kind exists
              -- to remove. Its spawn-only sibling reload stays gated below: that one really
              -- does have to replace the process the running turn is executing in.
              (turn."kind" IN ('interrupt', 'end', 'diff', 'setconfig')
                AND (turn."status" = 'PENDING' OR (turn."status" = 'IN_FLIGHT' AND turn."lease_deadline_at" < now())))
              -- notice is a main checkout result line (docs/main-checkout-git-contract.md §10.3) the
              -- runner writes as a system event under its own numbering: no engine, no turn, so it
              -- lands at once like the control turns above, and is answered as it is handed out.
              OR (turn."kind" = 'notice' AND turn."status" = 'PENDING')
              -- withdraw lands at once for the same reason interrupt does: the steer it names is
              -- waiting inside the running turn, and somebody is waiting on the answer. Only while
              -- fresh: past the window it is past the point the request that filed it waits to,
              -- and a withdrawal done after they were told it was not would take their words away
              -- with nobody holding them (sessions/steer-withdraw.ts).
              OR (turn."kind" = 'withdraw' AND turn."status" = 'PENDING' AND ${deliverWithdraw}::boolean
                AND turn."created_at" > now() - (${STEER_WITHDRAW_DELIVERY_WINDOW_MS} * interval '1 millisecond'))
              -- A reload is ordered between executable turns, but does not itself consume
              -- an active-turn slot. A cold runtime can leave it queued until the next claim.
              -- It replaces the engine's process, so the runner dispatch pause holds it, and so does a
              -- fetch that says its runner is draining for an update, or whose runner it is withheld from.
              OR (turn."kind" = 'reload' AND turn."status" = 'PENDING' AND NOT EXISTS (
                SELECT 1 FROM "conversation_turn" inflight
                WHERE inflight."session_id" = ${sessionId}::uuid
                  AND inflight."kind" IN ('message', 'shell')
                  AND inflight."status" = 'IN_FLIGHT'
              ) AND NOT (${DISPATCH_PAUSED} OR ${draining || withheld}::boolean))
              -- A steer is the mirror image of an executable turn: it is deliverable
              -- BECAUSE one is already running, and it is written into that turn instead of
              -- waiting for its result. It neither occupies the single in-flight slot (the
              -- NOT EXISTS below counts message/shell only) nor is gated by it. Only a live
              -- lease counts as running — an expired one belongs to an engine that stopped
              -- answering, and there is nothing resident to steer.
              --
              -- Delivered once and never re-leased: an expired steer lease means the runner
              -- died holding it, and re-writing a message the engine may already have acted
              -- on is the one thing mid-turn delivery must not do. A legacy steer left PENDING
              -- when its turn ends is re-filed; explicit CURRENT_WORK is terminalized visibly. So is one
              -- withheld from the runner.
              OR (turn."kind" = 'steer' AND turn."status" = 'PENDING' AND NOT ${withheld}::boolean
                AND (
                  (turn."send_intent" IS NULL AND ${deliverLegacySteer}::boolean)
                  OR (turn."send_intent" = 'CURRENT_WORK' AND ${deliverCurrentWorkSteer}::boolean)
                )
                AND EXISTS (
                  SELECT 1 FROM "session" active
                  WHERE active.id = ${sessionId}::uuid
                    AND ${sessionTurnStateSql('active')} = 'IN_FLIGHT'
                    AND active."cancel_requested_at" IS NULL
                )
                AND EXISTS (
                  SELECT 1 FROM "conversation_turn" inflight
                  WHERE inflight."session_id" = ${sessionId}::uuid
                    AND inflight."kind" = 'message'
                    AND inflight."status" = 'IN_FLIGHT'
                    AND inflight."lease_deadline_at" > now()
                    -- New CURRENT_WORK steers name the exact turn observed while createTurn held
                    -- this Session lock. Null retains only the rolling legacy row shape.
                    AND (turn."target_turn_id" IS NULL OR turn."target_turn_id" = inflight.id)
                ))
              -- User executable turns are deliverable only after claim changed the Session
              -- to RUNNING. An AWAITING_INPUT process may remain warm, but its inbox cannot
              -- bypass maxConcurrent merely because it is already resident.
              OR (turn."kind" IN ('message', 'shell')
                AND EXISTS (
                  SELECT 1 FROM "session" active
                  WHERE active.id = ${sessionId}::uuid
                    AND ${sessionTurnStateSql('active')} = 'IN_FLIGHT'
                    AND active."cancel_requested_at" IS NULL
                )
                AND (
                  (turn."status" = 'IN_FLIGHT' AND turn."lease_deadline_at" < now())
                  -- A PENDING one starts a turn, which the runner dispatch pause holds, as does a draining
                  -- fetch. The expired lease above is a turn already running, handed to the process that
                  -- replaced its own.
                  OR (turn."status" = 'PENDING' AND NOT EXISTS (
                    SELECT 1 FROM "conversation_turn" inflight
                    WHERE inflight."session_id" = ${sessionId}::uuid
                      AND inflight."kind" IN ('message', 'shell')
                      AND inflight."status" = 'IN_FLIGHT'
                  ) AND NOT (${DISPATCH_PAUSED} OR ${draining}::boolean))
                  -- The turn this link poller's own generation leased and it says it is not running
                  -- (redeliverOwnLease): a turn already running, like the expired lease above, so the
                  -- dispatch pause does not hold it either — a cut-over waits for it to finish.
                  OR (${redeliverOwnLease}::boolean AND turn."status" = 'IN_FLIGHT'
                    AND turn."lease_generation" = ${leaseGeneration}::uuid
                    AND turn.id IS DISTINCT FROM ${redelivery?.runningTurnId ?? null}::uuid)
                ))
            )
          ORDER BY (CASE WHEN turn."kind" IN ('interrupt', 'end', 'diff', 'withdraw') THEN 0 WHEN turn."kind" = 'setconfig' THEN 1 WHEN turn."kind" IN ('reload', 'steer') THEN 2 ELSE 3 END), turn."seq" ASC
          FOR UPDATE SKIP LOCKED
          LIMIT 1
        )
        RETURNING id, seq, kind, content, "client_turn_id" AS "clientTurnId",
                  "send_intent" AS "sendIntent",
                  "target_turn_id" AS "targetTurnId",
                  "coordinator_context_key" AS "coordinatorContextKey",
                  "sender_session_id" AS "senderSessionId",
                  "external_sender_source" AS "externalSenderSource",
                  "external_sender_name" AS "externalSenderName",
                  "by_person" AS "byPerson",
                  "wiki_context" AS "wikiContext",
                  "sender_client" AS "senderClient",
                  "drive_context" AS "driveContext",
                   "schedule_context" AS "scheduleContext", "quoted_message" AS "quotedMessage"
      `;
      if (rows.length === 0) return null;
      const t = rows[0];
      // A message that starts a turn takes in the messages sent while it was starting: they become
      // steers aimed at it, handed over on the next fetch as any steer is. Only where an exact-target
      // steer can be delivered; elsewhere they stay queued, each its own next turn, as before.
      joinedStartingTurn = resent.length === 0 && t.kind === 'message' && deliverCurrentWorkSteer
        && (await joinStartingTurn(tx, sessionId, t)) > 0;
      // M4: taking a notice up is its terminal outcome, in the turn delivery transaction.
      if (isRunNotifyTurn(t.clientTurnId)) {
        await tx.sessionRequest.updateMany({
          where: { toSessionId: sessionId, id: t.clientTurnId!.slice('run-notify:v1:'.length).split(':')[0], kind: 'RUN_NOTIFY', state: 'OPEN' },
          data: { state: 'READ', closedAt: new Date() },
        });
      }
      let attachments: TurnAttachment[] | undefined;
      // Who outside Orbit sent it, on the first delivery of a message only: the runner says so to the agent after the
      // words (docs/feishu-bot-design.md §8.2). A re-delivery's continuation is the platform's words, as below.
      let externalSender: ExternalMessageFrom | undefined;
      let resumesStartedTurn = false;
      let content = t.content ?? undefined;
      if (t.kind === 'message' || t.kind === 'steer') {
        // Context derived from the Session is expanded at delivery, never written over the text
        // the person sent. Besides giving #references their tenant, this is where an existing
        // conversation promoted by project_create acquires the same user-level coordinator
        // opening as a dedicated project-page conversation. Reading it per delivery covers a warm
        // provider, a queued follow-up that skips claim, and runner reclaim with one path.
        const sessionContext = await tx.session.findUnique({
          where: { id: sessionId },
          select: {
            ownerId: true,
            prompt: true,
            titleBeforeProjectManagement: true,
            coordinatorContextEpoch: true,
            coordinatorContextAckKey: true,
            // The project owner's smart model selection (common/model-routing-switch.ts) picks which
            // instruction text is delivered, and so is part of the context key — read here and in
            // turnComplete alike, so both sides compute the same key.
            coordinatorForProject: {
              select: { id: true, ...WORK_PREFERENCES, ...PROJECT_FOLDER_SELECT },
            },
            // A wiki chat's messages carry its notes (appendWikiChatNotes, below).
            wikiChatSpaceId: true,
            // A Drive chat's messages carry `<orbit_drive_chat>` (appendDriveChatNotes, below), which says whether the
            // drive is mounted where the session runs.
            openedBy: true,
            assignedRunnerId: true,
            // Whether this conversation's opening prompt is the owner's words (a task run's is Orbit's).
            taskId: true,
            // A schedule's change conversation names its schedule on every message (appendScheduleChangeNote).
            changeScheduleId: true,
            // A Scheduled page chat's messages carry `<orbit_schedules>` (appendSchedulePageChatNote).
            scheduleChatAt: true,
          },
        });
        // A message turn that already produced runtime output is a lease re-delivery.
        // Resume with a continuation nudge instead of replaying its side effects. A steer is
        // never re-delivered (its lease is not reclaimable above), so it never takes this.
        const runtimeStarted = t.kind !== 'steer' && (await tx.runEvent.findFirst({
          where: {
            turnId: t.id,
            OR: [
              { type: { in: [...RUNTIME_STARTED_EVENT_TYPES] } },
              {
                type: 'system',
                payload: {
                  path: ['subtype'],
                  equals: RUNTIME_STARTED_SYSTEM_SUBTYPE,
                },
              },
            ],
          },
          select: { id: true },
        }));
        if (runtimeStarted) {
          resumesStartedTurn = true;
          // The owner's Update Now cut it (the runner's interrupt names runner_update): say so, and
          // which release, so the engine and the transcript both read it as the update's (D4).
          const updateCut = await tx.runEvent.findFirst({
            where: { turnId: t.id, type: 'interrupt', payload: { path: ['reason'], equals: RUNNER_UPDATE_INTERRUPT_REASON } },
            select: { payload: true },
            orderBy: { seq: 'desc' },
          });
          if (updateCut) {
            const target = (updateCut.payload as { targetVersion?: unknown } | null)?.targetVersion;
            content = buildUpdateResumeContinuation(t.content, typeof target === 'string' && target ? target : null);
          } else {
            content = buildResumeContinuation(t.content);
          }
        } else {
          // A runner restart or the owner's Update Now cut this turn before its engine said anything
          // (interrupt runner_restart / runner_update), and this is the new process taking it again.
          // The Starting notice counts from run_claimed_at, which the reclaim leaves at the first
          // claim: counted from there, the runner's downtime would read as a start that takes minutes.
          // The run's wait starts again from this delivery (task 34wNtnf94bNWNz0bmcieV); only while
          // the engine has still not spoken, which is what the notice shows.
          if (t.kind === 'message') {
            const cut = await tx.runEvent.findFirst({
              where: {
                turnId: t.id,
                type: 'interrupt',
                OR: [RUNNER_RESTART_INTERRUPT_REASON, RUNNER_UPDATE_INTERRUPT_REASON].map((reason) => ({
                  payload: { path: ['reason'], equals: reason },
                })),
              },
              select: { id: true },
            });
            if (cut) {
              restartRedelivered = (await tx.$executeRaw`
                UPDATE "session" SET "run_claimed_at" = now()
                WHERE id = ${sessionId}::uuid AND ${sessionTurnStateSql('"session"')} = 'IN_FLIGHT' AND "engine_started_at" IS NULL
              `) > 0;
            }
          }
          externalSender = externalSenderOf(t) ?? undefined;
          const atts = await tx.attachment.findMany({
            where: { turnId: t.id },
            select: { id: true, mimeType: true, fileName: true },
            orderBy: { createdAt: 'asc' },
          });
          if (atts.length > 0) {
            attachments = atts.map((a) => ({
              id: a.id,
              mimeType: a.mimeType,
              fileName: a.fileName ?? undefined,
            }));
          }
          // `#`-references become context here, at delivery, rather than when the message was
          // stored: the transcript keeps what the person typed, and the summary is computed at
          // the moment the run receives it. A 500-task list's counts move every minute, so one
          // expanded at send time would arrive already stale with no way for the agent to tell.
          //
          // Only on the first delivery of a message turn. A re-delivery is replaced wholesale by
          // buildResumeContinuation above, and interrupt/end/diff/shell turns are instructions to
          // the runner rather than text a model reads.
          // Scoped to the session's owner, not the runner: a reference resolves only against
          // what the person sending it may already see, so a stray id from elsewhere expands to
          // nothing rather than leaking another tenant's list into a prompt.
          //
          // The owner's own words also name sessions and projects — as a chip, a pasted URL or a bare
          // id (docs/composer-references-design.md §3.1). `by_person` marks them, except the opening
          // prompt of a conversation the owner opened, which its writer does not mark. A guest's or
          // Feishu sender's turn is a person's too, but not the owner's: theirs expand as before.
          if (sessionContext) {
            const ownersOpening =
              (t.clientTurnId ?? '').startsWith('initial') &&
              sessionContext.openedBy === 'PERSON' &&
              sessionContext.taskId == null &&
              t.senderSessionId == null;
            const byOwner = (t.byPerson === true || ownersOpening) && t.externalSenderSource == null;
            content =
              (await this.references.expand(sessionContext.ownerId, content, {
                byOwner,
                sessionId,
                turnId: t.id,
                runnerId: sessionContext.assignedRunnerId,
              })) ?? content;
          }
          // A wiki chat's message (wiki contract `chat.notes`): its first carries the chat's standing
          // rules, and any carries the page and the selection it was sent with, read now from the ids
          // its door kept — the sentences and footnotes as the document holds them at this delivery.
          // After the words, so the echo is recorded with them as the control plane's note. Not
          // best-effort: the page and the selection are part of what the owner said, and a failed read
          // rolls the claim back, leaving the turn queued for the next poll.
          if (sessionContext?.wikiChatSpaceId) {
            content = await appendWikiChatNotes(tx, {
              ownerId: sessionContext.ownerId,
              spaceId: sessionContext.wikiChatSpaceId,
              sessionId,
              turn: { seq: t.seq, kind: t.kind, wikiContext: t.wikiContext },
            }, content);
          }
          // A Drive chat's message: `<orbit_drive_chat>` with the folder the owner had open and the items they
          // selected, read now from the ids its door kept, and the standing guidance on the first message and the
          // first after its text changed. Not best-effort, as the wiki chat's notes are not.
          if (sessionContext?.openedBy === 'DRIVE_CHAT') {
            content = await appendDriveChatNotes(tx, {
              ownerId: sessionContext.ownerId,
              sessionId,
              runnerId: sessionContext.assignedRunnerId,
              turn: { seq: t.seq, kind: t.kind, driveContext: t.driveContext },
            }, content);
          }
          // A schedule's change conversation (scheduled-tasks-design.md §8.2): each message carries the schedule it
          // changes, read now, after the person's words. Not on a steer, which joins a turn that already has it.
          if (t.kind === 'message' && sessionContext?.changeScheduleId) {
            content = await appendScheduleChangeNote(
              tx,
              { ownerId: sessionContext.ownerId, scheduleId: sessionContext.changeScheduleId },
              content,
            );
          }
          // A Scheduled page chat's message: `<orbit_schedules>` with the counts and the page's view (scheduled-chat-design.md
          // §4.2), after the person's words. Not on a steer, which joins a turn that already has it.
          if (t.kind === 'message' && sessionContext?.scheduleChatAt) {
            content = await appendSchedulePageChatNote(
              tx,
              { ownerId: sessionContext.ownerId, context: t.scheduleContext },
              content,
            );
          }
          // A Feishu reply names the message it was made to (feishu/feishu-quoted-message.ts), after the person's words.
          content = appendQuotedMessage(content, t.quotedMessage);
          // A task run's opening message carries what its runner found missing from the acceptance command's
          // programs before delivering it (tasks/acceptance-preflight.ts), after the brief.
          if (t.kind === 'message') {
            content = await appendAcceptancePreflightNote(tx, sessionId, sessionContext?.taskId, t.clientTurnId, content);
          }
          // Another Orbit session's message says so, in a block after its words (session-message.ts,
          // contract §2.2): without it the recipient reads another agent as the account owner. After
          // the words and never before them, so the echo still opens with what the sender wrote and
          // the block is recorded as the control plane's note. A steer gets it too — it is a message
          // like any other, only written into the turn already running — and a re-delivery does not:
          // its continuation is the platform's words, and the engine already read the block once.
          //
          // A message that asks for a reply says so in the same block (session-request.ts, contract
          // §3.3): which request it is, by when, and how to answer it.
          if (t.senderSessionId && sessionContext) {
            content = (await appendSessionMessageContext(
              tx,
              sessionContext.ownerId,
              t.senderSessionId,
              content,
              await readRequestForBlock(tx, sessionId, t.id),
              sessionId,
            )) ?? content;
          } else if (sessionContext) {
            // A paused run's brief a narrower session pressed `task_start` for says so the same way (§2.2).
            const pressedBy = await readBriefSender(tx, sessionContext.ownerId, t.clientTurnId, sessionId);
            if (pressedBy) {
              content = (await appendSessionMessageContext(tx, sessionContext.ownerId, pressedBy, content, null, sessionId)) ?? content;
            }
          }
          // A list's console also carries back what the control plane noticed while nobody was
          // talking to it. Piggybacked here rather than pushed as its own turn — see
          // ListEventsService for why a second waking path is the thing being avoided.
          //
          // Not on a steer: this consumes a delivered-stamp and reads as the opening context of
          // a turn, and a steer joins a turn that is already under way.
          if (t.kind !== 'steer') {
            content = (await this.listEvents?.appendFor(tx, sessionId, content)) ?? content;
          }
        }
        // A turn filed to wake the session for its background jobs, or for a wakeup it scheduled,
        // carries nobody's words: what it says is those wakes, written in here at delivery so that all
        // of it is recorded as the control plane's note (control-plane-note.ts). Outside the branch
        // above for the reason the block below gives — a wake handed out again after its runner died
        // still has to say why. Not best-effort: this block is the turn, and one delivered without it
        // wakes the agent for nothing, so a failure rolls the claim back and leaves the turn queued.
        // A job's exit written into the running turn is a steer, and carries its block the same way.
        if ((t.kind === 'message' || t.kind === 'steer') && isBackgroundWakeTurn(t.clientTurnId)) {
          content = (await appendBackgroundWakeContext(tx, sessionId, t.clientTurnId, content, t.kind)) ?? content;
          content = (await appendScheduledWakeupContext(tx, sessionId, t.clientTurnId, content)) ?? content;
        }
        // The outcomes of this session's own requests, handed back to it (session-request.ts, contract
        // §4.2): a `session-reply:` turn carries nothing else, and any message turn also carries the
        // outcomes held for this session's next turn — the ones whose reply turn an interrupt dropped,
        // or that came back while it had ended. Outside the first-delivery branch for the reason the
        // wake is: a reply turn handed out again after its runner died still has to say what it is
        // for. Not best-effort: for a reply turn this block IS the turn. An outcome written into the
        // running turn is a reply steer, and carries its blocks the same way, saying which turn they join.
        if (t.kind === 'message' || (t.kind === 'steer' && isSessionReplyTurn(t.clientTurnId))) {
          content = (await appendSessionRepliesContext(tx, sessionId, t.clientTurnId, content, t.kind)) ?? content;
        }
        // A confirmation request handed to this session for review, and a reviewer's return handed to
        // a run (docs/owner-confirmation-review-contract.md §2 D6, §8 B3): turns with nobody's words,
        // whose block is rendered from the rows now and recorded as the control plane's note. Not
        // best-effort, for the reason the replies are not: the block IS the turn. The same for an
        // evidence revision handed to the session that dispatched its task (tasks/evidence-review.ts).
        if (t.kind === 'message') {
          content = (await appendRunQuestionContext(tx, t.clientTurnId, content)) ?? content;
          content = (await runNotifyContent(tx, sessionId, t.clientTurnId)) ?? content;
          content = (await appendOwnerConfirmationReviewContext(tx, t.clientTurnId, content)) ?? content;
          content = (await appendConfirmationReturnContext(tx, t.clientTurnId, content)) ?? content;
        }
        // An evidence revision is also written into the running turn (evidence-review.service.ts),
        // so a steer carries its block the way a job's exit does.
        if (t.kind === 'message' || t.kind === 'steer') {
          content = (await appendEvidenceReviewContext(tx, t.clientTurnId, content)) ?? content;
        }
        // The background work this session left running, said to the engine that comes back to it.
        // Outside the branch above on purpose: a re-delivery replaced the person's text with a
        // continuation nudge, and an engine that had to be restarted is the most literal case of
        // one that never saw its job finish.
        //
        // Best-effort, exactly like the list conditions: a note about a build must never be the
        // reason the turn carrying it fails to be delivered.
        if (t.kind !== 'steer') {
          try {
            content = (await appendBackgroundJobsContext(
              tx,
              sessionId,
              t.id,
              leaseGeneration,
              content,
              owned[0].inboxLeaseOwner,
            )) ?? content;
          } catch (e) {
            this.logger.warn(
              `could not attach background jobs to session ${sessionId}: `
              + `${e instanceof Error ? e.message : e}`,
            );
          }
        }
        if (sessionContext) {
          if (!sparseCoordinatorContext) {
            // Rolling-upgrade and runtimes without a reliable compaction signal retain the old
            // behaviour. Repetition is expensive, but losing a coordinator's boundary is worse.
            const policySealed = sessionContext.coordinatorForProject
              ? (await tx.projectLandingPolicy?.findUnique({
                  where: { projectId: sessionContext.coordinatorForProject.id },
                  select: { confirmedAt: true },
                }))?.confirmedAt != null
              : false;
            content = appendCoordinatorDeliveryContext(
              content,
              sessionContext.prompt,
              sessionContext.titleBeforeProjectManagement,
              sessionContext.coordinatorForProject,
              modelRoutingEnabled(
                sessionContext.coordinatorForProject && preferencesHolderOf(sessionContext.coordinatorForProject),
              ),
              policySealed,
              projectFolderNotGit(sessionContext.coordinatorForProject),
            );
          } else if (t.kind !== 'steer' && sessionContext.coordinatorForProject) {
            const { id: projectId } = sessionContext.coordinatorForProject;
            const modelRouting = modelRoutingEnabled(preferencesHolderOf(sessionContext.coordinatorForProject));
            const policySealed = (await tx.projectLandingPolicy?.findUnique({
              where: { projectId },
              select: { confirmedAt: true },
            }))?.confirmedAt != null;
            const folderNotGit = projectFolderNotGit(sessionContext.coordinatorForProject);
            const contextKey = buildCoordinatorDeliveryContextKey(
              projectId,
              leaseGeneration,
              sessionContext.coordinatorContextEpoch,
              modelRouting,
              policySealed,
              folderNotGit,
            );
            if (sessionContext.coordinatorContextAckKey !== contextKey) {
              // A dedicated project-page coordinator's initial turn already IS the canonical
              // opening. Stamp it for acknowledgement without appending a second copy. A resumed
              // delivery is not treated as that opening: its content is a continuation nudge and
              // the replacement engine must receive the standing context again. Nor is an opening
              // rendered with other instructions: it is not the text this key names.
              const openingAlreadyPresent =
                !runtimeStarted
                && t.clientTurnId === `initial-${sessionId}`
                && sessionContext.titleBeforeProjectManagement == null
                && coordinatorOpeningIsCurrent(
                  sessionContext.prompt, projectId, modelRouting, policySealed, folderNotGit,
                );
              if (!openingAlreadyPresent) {
                content = wrapCoordinatorDeliveryContext(
                  content, projectId, modelRouting, policySealed, folderNotGit,
                );
              }
              if (t.coordinatorContextKey !== contextKey) {
                await tx.conversationTurn.updateMany({
                  where: { id: t.id, sessionId, status: 'IN_FLIGHT' },
                  data: { coordinatorContextKey: contextKey },
                });
              }
            }
          }
        }
      } else if (t.kind !== 'shell') {
        // Control turns are fire-and-forget: ack on delivery so a stale one cannot
        // repeatedly jump ahead of real messages after each lease window.
        await tx.conversationTurn.updateMany({
          where: { id: t.id, status: { not: 'ANSWERED' } },
          data: { status: 'ANSWERED', answeredAt: new Date() },
        });
      }
      const reload = t.kind === 'reload' ? await this.reloadProviderEnv(tx, sessionId, t.content) : undefined;
      if (reload?.refusal) {
        // The provider this reload re-spawns the engine on is one nothing can run any more — a pool
        // deleted, a key disabled or gone between the switch and this poll. Refused here, it would take
        // the ack above down with the rest of the transaction, and the reload would be first in line
        // again at every poll after: a 400 each time, and nothing queued behind it ever handed out.
        // So it is answered and handed to nobody, as the reclaim leaves out what it cannot rebuild,
        // and the session says why in the words the claim holds it with (reloadProviderEnv) — the next
        // claim that finds the provider running again clears them. The engine keeps the process it has.
        await tx.conversationTurn.updateMany({
          where: { id: t.id },
          data: { deliveredAt: null, leaseDeadlineAt: null, leaseGeneration: null },
        });
        await tx.session.update({ where: { id: sessionId }, data: { error: reload.refusal } });
        reloadRefused = true;
        return null;
      }
      if (t.kind === 'reload') {
        // A reload re-spawns the engine in the mode it carries: the actual mode from here, for an engine that
        // reports none, and until Claude Code's next init frame says otherwise (actual-permission-mode.ts). A reload
        // that names no mode (an account move) leaves the engine in the one it had.
        const payload = configTurnPayload(t.content);
        if (payload.permissionMode !== undefined) {
          reloadModeRecorded = await recordActualPermissionMode(
            tx, sessionId, payload.permissionMode, causeOfConfigTurn(t.clientTurnId), t.senderClient,
            configTurnSubstitution(payload.permissionModeSubstitution),
          );
        }
      }
      // What a resend of this fetch is answered with (above), on the row this transaction holds: a
      // write of two columns no session trigger names.
      if (ownFetch && resent.length === 0) {
        await tx.$executeRaw`
          UPDATE "session"
          SET "inbox_request_id" = ${ownFetch.requestId}, "inbox_request_turn_id" = ${t.id}::uuid
          WHERE id = ${sessionId}::uuid
        `;
      }
      return {
        turnId: t.id,
        targetTurnId: t.targetTurnId ?? undefined,
        seq: t.seq,
        kind: t.kind as ConversationTurnKind,
        content,
        attachments,
        ...(externalSender ? { externalSender } : {}),
        ...(resumesStartedTurn ? { runtimeStarted: true as const } : {}),
        env: reload?.env,
        // Said on the delivery itself, because it is only ever true of THIS control plane and
        // is only needed while this one message is being answered for: a steer that provably
        // never reached the engine can come back here as an ordinary message (see turnComplete)
        // instead of being reported as a failure the person has to re-send by hand.
        // Explicit CURRENT_WORK gets the same answer. It was an at-most-this-turn instruction only
        // in the sense that steering was the route it asked for; a message the engine PROVABLY
        // never read has not been steered anywhere, and reporting that as a refusal leaves the
        // sender re-typing what they already sent. Same rule as the target-completion boundary,
        // reached from the other direction — see requeueUnreadCurrentWorkSteers.
        steerRequeue: t.kind === 'steer' ? true : undefined,
        taskAcceptance:
          t.kind === 'shell' && isTaskAcceptanceClientTurnId(t.clientTurnId)
            ? true
            : undefined,
        // Read here rather than frozen into the clientTurnId beside the expectation, because the
        // two answer different questions. The expectation is what the result will be JUDGED
        // against, so it is pinned at enqueue and an edit mid-run must not reach it. The budget is
        // only how long this process may run: the latest declaration is the right one, and there
        // is nothing later that compares against it.
        acceptanceTimeoutSeconds:
          t.kind === 'shell' && isTaskAcceptanceClientTurnId(t.clientTurnId)
            ? (await acceptanceBudgetSeconds(tx, owned[0].taskId)) ?? undefined
            : undefined,
      };
    }, loggedRetry(this.logger, 'runnerApi.dequeueTurn', {
      transaction: { maxWait: RUNNER_POLL_TRANSACTION_MAX_WAIT_MS },
    }));
    if (pauseRequeued) {
      this.realtime.publishSessionUpdated(sessionId);
      this.queue.notifySessionQueued(runnerId);
      // Outside the transaction: throwing before commit would roll back the pause and its fence.
      throw new ConflictException(notTaken
        ? 'this runner does not take the next turn; inbox lease ownership was released'
        : dispatchRequeued
          ? 'runner dispatch is paused; inbox lease ownership was released'
          : defaultRequeued
            ? 'the account this engine runs on is no longer used by Orbit; inbox lease ownership was released'
            : 'account is paused; inbox lease ownership was released');
    }
    if (reloadRefused) {
      this.realtime.publishSessionUpdated(sessionId);
      // What was queued behind it is this poll's to hand out. Refused, the reload is no longer leased
      // to this generation, so the poll is not answered with it again as a resend.
      return this.dequeueTurn(sessionId, runnerId, leaseGeneration, acceptsSteer, declaredCapabilities, redelivery, resend, draining);
    }
    // The run's wait moved (restartRedelivered), or the mode it runs in (reloadModeRecorded): the clients read it off
    // the session.
    if (restartRedelivered || reloadModeRecorded) this.realtime.publishSessionUpdated(sessionId);
    // The queue changed under the readers (its messages are steers now), and the steers wait to be handed over.
    if (joinedStartingTurn) {
      this.realtime.publishQueuedTurnsChanged(sessionId);
      this.realtime.notifyInbox(sessionId);
    }
    return outcome ?? null;
  }

  /**
   * The environment a `reload` re-spawns with, for the reloads that need it (reloadCarriesEnv): a
   * provider switch (see SessionsService.updateConfig), and a Settings restart, which re-spawns on the
   * same provider with the session's env as it stands (SessionsService.restart). Every other reload — model, permission mode, effort — runs
   * on the environment the engine already has, and returns undefined so the runner leaves its
   * process alone beyond the flags.
   *
   * Resolved here rather than stored on the turn: the injected environment carries the provider's
   * decrypted key, and `conversation_turn.content` is neither encrypted nor short-lived. The queued
   * turn names the provider; this reads the session as it stands now and builds the rest.
   *
   * A switch onto one of the owner's account pools re-spawns on the member the claim would choose,
   * recorded as the claim records it (QueueService.resolvePoolMember) — through `tx`, which holds this
   * session's row. Resolved as a plain slug, it would come up on the runner's own login. A switch onto a
   * shared pool re-spawns on its gateway with a token minted for the new process
   * (QueueService.resolveSharedPool), and one onto a Codex pool of the owner's own login the same way, on
   * its account (QueueService.resolveLoginPool).
   *
   * A switch onto a provider nothing can run by the time the reload is handed out — the pool deleted, the
   * key disabled or gone, a credential the session's engine cannot run — builds no environment. `refusal`
   * is then the sentence the claim holds a session on it with (QueueService.pausedPendingSessions), chosen
   * as the reclaim chooses it, and the inbox answers the reload without handing it out (dequeueTurn).
   */
  private async reloadProviderEnv(
    tx: Prisma.TransactionClient,
    sessionId: string,
    content: string | null,
  ): Promise<{ env?: Record<string, string>; refusal?: string }> {
    if (!reloadCarriesEnv(content)) return {};
    const resolved = await sessionProviderExec(tx, this.queue, sessionId);
    if (!resolved.exec) return resolved.refusal ? { refusal: resolved.refusal } : {};
    // The engine this reload re-spawns runs on the session's env as read here, so the Settings panel
    // owes no restart for it (sessionSettingsOf) — only while the env is still the one read, as on the
    // claim (QueueService): a PATCH since then is not in this engine, and stays owed. Stamped as the
    // reload is handed out, which is the runner's acknowledgement of a control turn (dequeueTurn).
    await tx.session.updateMany({
      where: { id: sessionId, envChangedAt: resolved.envChangedAt ?? null },
      data: { envAppliedAt: new Date() },
    });
    // A built-in engine authenticates itself, so moving onto one injects nothing — but the
    // previous provider's variables must still go, which an empty map is how the runner is told.
    return { env: resolved.exec.env ?? {} };
  }

  /** The SubAgent run a card names, when it is one of this session's; 404 for any other id. */
  private async subagentRunOfSession(sessionId: string, raw: string | undefined): Promise<{ id: string; toolUseId: string } | null> {
    const given = stripNul(raw ?? '').trim();
    if (given === '') return null;
    // The route's pipe has decoded a base62 id already; a caller that skips it (a spec) may hand either spelling.
    let runId: string | null = null;
    try {
      runId = toUuid(given);
    } catch {
      runId = null;
    }
    const run = runId
      ? await this.prisma.subagentRun.findFirst({ where: { id: runId, sessionId }, select: { id: true, toolUseId: true } })
      : null;
    if (!run) throw new NotFoundException('SubAgent run not found');
    return run;
  }

  /**
   * Register a tool-permission request from claude's --permission-prompt-tool (served
   * by the orbit MCP server) and surface it to the UI. Idempotent on toolUseId so a
   * retried call returns the same approval. The MCP tool then polls /approvals/:id.
   */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/approvals')
  async createApproval(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body(PublicIdPipe.forFields('subagentRunId')) dto: ApprovalCreateRequest,
  ): Promise<{ id: string; status: ApprovalStatus; supportsNewCoordinator: true }> {
    const session = await this.assertSessionOrSubagentTarget(sessionId, runner, dto.subagentRunId);
    // Stripped before the lookup, not only before the write, so a retry finds the row the first
    // call created: the idempotency key and the column it was stored in have to agree.
    const toolUseId = stripNul(dto.toolUseId);
    const existing = toolUseId
      ? await this.prisma.approval.findUnique({
          where: {
            sessionId_toolUseId: { sessionId, toolUseId },
          },
        })
      : null;
    if (existing) return { id: existing.id, status: existing.status as ApprovalStatus, supportsNewCoordinator: true };
    // A scheduled CHECK_ONLY run on Claude Code may ask only about a shell command (schedule-access.ts): anything
    // else it asks about is answered DENY here and never becomes a card, a Waiting on you item or a push.
    const { accessLevel, conditionRun } = await this.scheduledRunFacts(session);
    const checkOnly = accessLevel === 'CHECK_ONLY';
    const deniedByLevel = !!accessLevel && scheduleRunDeniesApproval(
      accessLevel, await sessionEngine(this.prisma, session), stripNul(dto.toolName), dto.input,
    );
    const levelRefused = deniedByLevel || checkOnly && checkOnlyRefusesApproval('CHECK_ONLY', await sessionEngine(this.prisma, session), stripNul(dto.toolName), stripNul(dto.backgroundJobId ?? ''));
    // A run its schedule's condition started raises no card at all (docs/condition-triggers-design.md §7): after the
    // level's denials, which no list names back in, one of the owner's diagnostic commands is allowed and anything
    // else refused at once. The workspace's Always-allow rules are not read for it, so they never widen such a run.
    const conditionAnswer = conditionRun && !levelRefused
      ? conditionRunApproval(conditionRun.commands, stripNul(dto.toolName), dto.input, stripNul(dto.backgroundJobId ?? ''))
      : null;
    const refused = levelRefused || conditionAnswer?.status === 'DENIED';
    // A hooks trust card (sessions/agy-hook-trust.ts) says what this server read out of the file the runner sent, and
    // is not a question at all when the owner has already approved exactly that file and its programs on this runner:
    // a session claimed before they did, or reclaimed since, asks and is answered from the table. A SubAgent's agy
    // keeps refusing hooks, so its run cannot file one.
    if (stripNul(dto.toolName) === AGY_HOOKS_TRUST_TOOL_NAME && stripNul(dto.subagentRunId ?? '').trim() !== '') {
      throw new BadRequestException('a SubAgent cannot ask to trust a hooks.json: its agy refuses checkout hooks');
    }
    const trustCard = existing ? null
      : await agyHooksTrustCardInput(this.prisma, { ownerId: session.ownerId, runnerId: runner.id }, stripNul(dto.toolName), stripNul(dto.input));
    const alreadyTrusted = trustCard !== null && !refused && !conditionRun
      && await agyHooksAlreadyTrusted(this.prisma, session.ownerId, trustCard);
    // In a team one member answers a card, so one that would need several is not filed (card-deciders.ts).
    const inTeam = !!session.requestedById && session.requestedById !== session.ownerId;
    const asked = { sessionId, toolName: stripNul(dto.toolName), input: dto.input };
    if (inTeam && !refused) await assertOneDecider(this.prisma, session.ownerId, asked);
    const projectCard = stripNul(dto.toolName) === PROJECT_CREATE_APPROVAL_TOOL_NAME;
    const projectInput = projectCard ? stripNul(dto.input) as Record<string, unknown> | null : null;
    const context = projectCard
      ? await this.prisma.session.findUniqueOrThrow({
          where: { id: sessionId },
          select: { workspace: { select: { id: true, name: true } },
            coordinatorForProject: { select: { id: true, title: true, status: true } } },
        })
      : null;
    let replayMessage: string | null = null;
    if (context && !refused && !conditionRun) {
      const current = context.coordinatorForProject;
      if (dto.acceptsNewCoordinator === true && current?.id && !projectInput?.workspaceId && projectInput?.newCoordinator !== true) {
        const replay = await this.createReceipts?.completedAnswerFor(session.ownerId, 'PROJECT_CREATE',
          { sessionId, dto: projectCreatePayload(projectInput) }, uuidToBase62(current.id));
        if (!replay) throw new ConflictException({
          code: 'ALREADY_COORDINATING', coordinatingProject: { ...current, id: uuidToBase62(current.id) },
          message: 'This session already coordinates a project. Retry with newCoordinator: true to open a separate coordinator.',
          recovery: { effect: 'NONE', retryPolicy: 'NEVER', actionCode: 'RETRY_WITH_NEW_COORDINATOR',
            actor: 'CALLER', userConfirmation: 'REQUIRED', resources: [{ type: 'PROJECT', id: uuidToBase62(current.id) }] },
        });
        replayMessage = 'A matching request already created this project.';
      }
      const allowed = await this.prisma.approval.findMany({
        where: { sessionId, toolName: PROJECT_CREATE_APPROVAL_TOOL_NAME, status: 'ALLOWED', decidedById: { not: null } },
        select: { id: true, input: true },
        orderBy: { createdAt: 'desc' },
      });
      const match = allowed.find(card => cardCoversProjectCreate(card.input, projectInput));
      if (match) return { id: match.id, status: 'ALLOWED', supportsNewCoordinator: true };
    }
    // A call this workspace has permanently allowed is answered here instead of waking a human
    // to re-answer a settled question. Recorded as a decided approval with no decider, which is
    // what makes an automatic allow tellable from a human one afterwards.
    const autoAllowed = existing || refused || conditionRun ? false : await this.standingGrantCovers(session, dto, checkOnly);
    // The same shape for a coordinator's task creates in its own project when nobody has started it
    // (the start card reviews them) or once it has started (the coordinator decides them): none of
    // them is a question on its own (`unstarted-project-create.ts`).
    const allowedMessage = replayMessage ?? (alreadyTrusted
      ? AGY_HOOKS_ALREADY_TRUSTED_MESSAGE
      : conditionAnswer?.status === 'ALLOWED'
      ? conditionAnswer.message
      : autoAllowed
      ? AUTO_ALLOWED_MESSAGE
      : existing || refused || conditionRun
        ? null
        : (await coordinatorCreateAllowedBy(this.prisma, session, dto.toolName, dto.input)) ??
          // And any session's first few creates (`session-create-allowance.ts`), in a team only those that answer to
          // the session's own person: how many go without a card is that person's choice, about their own work.
          (inTeam && !(await answersToAsker(this.prisma, session.ownerId, asked))
            ? null
            : await sessionCreateAllowedBy(this.prisma, session, dto.toolName, dto.input)));
    // Which turn is asking. Derived here rather than sent by the runner: the MCP server knows only
    // its session, and the server already knows which turn it leased to that session — the runner
    // has been polling inside it since the dequeue. It is what makes an abandoned call provable
    // later (`sessions/abandoned-approvals.ts`), and null when there is no turn to name, which the
    // reaper reads as "unknown" and leaves alone.
    const openingTurn = existing
      ? null
      : await this.prisma.conversationTurn.findFirst({
          where: { sessionId, status: 'IN_FLIGHT' },
          orderBy: { seq: 'desc' },
          select: { id: true },
        });
    // The other reader a card can have, and the one the turn is NOT a proxy for: an ask made from a
    // runner-hosted job is consumed by that process, which outlives the turn — so the turn above is
    // recorded beside it and not instead of it. Sent by the asker because only the asker knows what
    // it is: the runner exports the job id to the job's own environment and the CLI hands it back,
    // and an in-turn MCP call has none (`sessions/abandoned-approvals.ts` reads it back against the
    // jobs the runner says are still up).
    const backgroundJobId = stripNul(dto.backgroundJobId ?? '').trim();
    // The third reader: a SubAgent's child engine, asking under its parent's session (docs/subagent-design.md
    // §5.3). It outlives the parent's turn and calls, so the card names its run, which has to be one of this
    // session's: anything else names nothing here.
    const subagentRun = await this.subagentRunOfSession(sessionId, dto.subagentRunId);
    // Either may ask long after the turn that started it, in a team while another member's runs, and it is on the
    // starting turn that a permission prompt is answered (docs/team-design.md §5.1). That turn is on the call's event.
    const startedBy = subagentRun?.toolUseId ?? backgroundJobId;
    const started = !inTeam || !startedBy ? null : await toolCallInSession(this.prisma, sessionId, startedBy);
    const approvalData = {
      sessionId,
      // Stripped for the same reason the event batch is (see strip-nul): a tool argument is
      // whatever the workspace typed into it, Postgres refuses U+0000 in text and jsonb with
      // 22P05, and the runner retries a 5xx forever. An approval that cannot be written is an
      // agent that waits for a card nobody can ever be shown.
      toolName: stripNul(dto.toolName),
      input: trustCard ? trustCard as unknown as Prisma.InputJsonValue : await this.cardInput(session.ownerId, stripNul(dto.toolName),
        checkOnly ? { ...(dto.input as object), orbitScheduleCheckOnly: true } : dto.input, { runnerId: runner.id, sessionId },
        dto.acceptsStartAfterCreate === true, context && {
          mode: projectInput?.newCoordinator === true ? 'new' : 'bind',
          currentProject: context.coordinatorForProject?.id
            ? { ...context.coordinatorForProject, id: uuidToBase62(context.coordinatorForProject.id) } : null,
          workspace: context.workspace?.id ? { ...context.workspace, id: uuidToBase62(context.workspace.id) } : null,
          engine: await sessionEngine(this.prisma, session),
        }),
      // Empty is no id at all, as the lookup above reads it. Stored as '', the session's second such
      // card would fail on approval_session_id_tool_use_id_key, and the runner answers a card it
      // could not file with a refusal nobody gave.
      toolUseId: toolUseId || null,
      turnId: started ? started.turnId : openingTurn?.id ?? null,
      backgroundJobId: backgroundJobId === '' ? null : backgroundJobId,
      subagentRunId: subagentRun?.id ?? null,
      ...(allowedMessage
        ? { status: 'ALLOWED', decidedAt: new Date(), message: allowedMessage }
        : {}),
      ...(refused ? { status: 'DENIED', decidedAt: new Date(), message: conditionAnswer?.status === 'DENIED'
        ? conditionAnswer.message
        : deniedByLevel && !checkOnly
        ? 'Not run: this tool or command is denied by the scheduled run’s access level.'
        : CHECK_ONLY_REFUSED_MESSAGE } : {}),
    };
    let held = false;
    let fallback: string | null = null;
    let routed: Approval | null = null;
    if (!existing && !allowedMessage && !refused && dto.toolName === 'AskUserQuestion') {
      const recipient = await questionRecipient(this.prisma, sessionId);
      if (recipient) {
        fallback = recipient.reason;
        if (!fallback && this.sessions) {
          const approvalId = randomUUID();
          const createdAt = new Date();
          const clientTurnId = `${RUN_QUESTION_PREFIX}${approvalId}`;
          try {
            await this.sessions.createTurn(session.ownerId, recipient.project.coordinatorSessionId!,
              { clientTurnId, content: '', intent: 'NEXT_TURN' }, {
                participateSendTransaction: async (tx) => {
                  const fresh = await questionRecipient(tx, sessionId);
                  if (!fresh || fresh.reason || fresh.project.coordinatorSessionId !== recipient.project.coordinatorSessionId) {
                    throw new Error('question coordinator became unavailable');
                  }
                  routed = await tx.approval.create({ data: { ...approvalData, id: approvalId, createdAt } });
                },
                onTurnWritten: async (tx, turn) => {
                  await tx.sessionRequest.create({ data: {
                    ownerId: session.ownerId, fromSessionId: sessionId,
                    toSessionId: recipient.project.coordinatorSessionId!, turnId: turn.id, clientTurnId,
                    kind: 'RUN_QUESTION', approvalId, createdAt,
                    requestPreview: String((approvalData.input as { questions?: Array<{ question?: string }> }).questions?.[0]?.question ?? '').slice(0, 200),
                    replyBy: new Date(createdAt.getTime() + recipient.project.exceptionEscalationSeconds * 1000),
                  } });
                },
              });
            held = true;
          } catch {
            routed = null;
            fallback = (await questionRecipient(this.prisma, sessionId))?.reason ?? 'UNREACHABLE';
          }
        }
      }
    }
    const approval = existing ?? routed ?? await this.prisma.approval.create({
      data: { ...approvalData, coordinatorFallback: fallback },
    });
    // The run record says what a condition run was refused (§7): the command, or the tool's name. Once per approval,
    // since a retry of the same toolUseId returned above with the row this call created.
    if (!existing && refused && conditionRun) {
      // The command as the door read it (conditionRunShellCommand), or the tool's name.
      const what = stripNul(conditionRunShellCommand(stripNul(dto.toolName), dto.input) ?? stripNul(dto.toolName));
      await this.prisma.scheduleRun.updateMany({
        where: { id: conditionRun.runId },
        data: { refusedCommands: { push: what.slice(0, 2000) } },
      });
    }

    if (held) this.realtime.publishSessionUpdated(sessionId);
    // An already-answered approval raises no card and buzzes no phone: not interrupting is the
    // entire point of having granted it.
    if (!existing && !allowedMessage && !refused && !held) {
      // A card in front of the owner is the turn waiting on them: the row moves to the top of their list
      // (session.listed_at, sessions/session-listed-at.ts). A card a coordinator holds, or one already decided, does not.
      await this.prisma.session.updateMany({ where: { id: sessionId }, data: { listedAt: new Date() } });
      this.realtime.publish(sessionId, approvalRequestEvent(approval, new Date().toISOString()));
      // Fire-and-forget: nudge the owner's iOS devices that a reply is needed. Not awaited so a
      // slow APNs round-trip can't delay the runner's approval-create response.
      if (fallback) void this.push.notifyApprovalRequest(sessionId, approval.id, approval.toolName, true);
      else void this.push.notifyApprovalRequest(sessionId, approval.id, approval.toolName);
      // The session that created this one shows the card too, under a line that names this session.
      if (trustCard) await tellParentOfAgyTrustCard(this.prisma, this.realtime, sessionId, approval.id, trustCard.path);
      // Settings › Translation (3A, reply-translation.ts): the card goes out in the agent's words at once, and again in
      // the owner's language once it is translated.
      if (cardHasText(approval.input, approval.toolName)) {
        const target = await (inTeam
          ? cardDeciders(this.prisma, session.ownerId, [approval]).then((deciders) => {
            const by = deciders.get(approval.id);
            return workTranslation(this.prisma, session.ownerId, { sessionId }, by === 'ADMINS' ? undefined : by?.personId ?? undefined);
          })
          : replyLanguages(this.prisma, session, sessionId, approval.turnId)).catch(() => null);
        translateApprovalCard(this.translationDeps(), sessionId, approval.id, approval.input, target?.langs ?? null, approval.toolName, target?.inTeam);
      }
    }
    return { id: approval.id, status: approval.status as ApprovalStatus, supportsNewCoordinator: true };
  }

  /**
   * The input a card is stored with: the asker's own, and — on a single task create — the server's
   * preview of what that write would do.
   *
   * The batch card has led with those counts since it was written, because fifty titles say nothing
   * about how many runs start within the minute. A single create says very little either, and it is
   * a batch of one: the same read answers it (`{"tasks":[input]}` is a batch of one on the same
   * function the batch card's preview comes from), so the two cards lead with the same line.
   *
   * Computed HERE rather than in the runner, where the batch's is computed, for one reason: a card
   * is a question a person is looking at, and an enrichment that waits on a workspace binary that
   * updates on its own release would leave every already-installed runner asking the old question.
   * The runner's input is the whole of what the write will send, so nothing is lost by doing it on
   * this side of the wire.
   *
   * Best-effort, deliberately. `previewCreateMany` is a read that also re-checks the write's own
   * preconditions, and a body it refuses is a body the write would refuse too — but a failure here
   * must cost the card its consequence line and never the question itself, because an agent waiting
   * on a card nobody was shown is the failure this whole path exists to prevent.
   *
   * The one exception is a refusal the answer to which is a CALLER's, and it is rethrown rather
   * than swallowed (`isTaskCriterionShapeAdvice`): that one would be asked of a person who cannot
   * answer it, and refused again the moment they did.
   *
   * A single create also records whether its asker acts on the owner's "Create and start"
   * (`acceptsStartAfterCreate`, which the runner declares beside the input). Clients offer the button,
   * and `SessionsService.decideApproval` accepts the choice, only on a card that says so: a runner that
   * predates it would read the yes and only create the task, and the owner would be left believing it
   * had started. It is this server's statement, so the asker's input never gets to make it.
   */
  private async cardInput(
    ownerId: string,
    toolName: string,
    raw: unknown,
    asker: { runnerId: string; sessionId: string },
    acceptsStartAfterCreate = false,
    coordinator?: Prisma.InputJsonObject | null,
  ): Promise<Prisma.InputJsonValue> {
    const input = stripNul(raw ?? {}) as Record<string, unknown>;
    if (coordinator) return { ...input, coordinator } as Prisma.InputJsonObject;
    // A delete card says what the server reads, not what the asker sent: the runner or workspace its
    // id names, under this session's owner (runner-delete-approval.ts). Not best-effort, unlike the
    // preview below: a card about something that is not the account's, or that is the asking
    // session's own, is refused before it is filed, since no answer to it could be acted on.
    const deleting = await deleteCardInput(this.prisma, { ownerId, ...asker }, toolName, input);
    if (deleting) return deleting as unknown as Prisma.InputJsonValue;
    // So does browser_clear_logins' card, and the clear goes through only against it (runner-browser-clear-approval.ts).
    const clearing = await browserClearCardInput(this.prisma, this.browserGate, { ownerId, ...asker }, toolName);
    if (clearing) return clearing as unknown as Prisma.InputJsonValue;
    // Hosted service confirmation cards: server-verified facts and salted write digest (service-approval.ts).
    const serviceCard = await serviceCardInput(this.prisma, this.serviceLifecycle, { ownerId, ...asker }, toolName, input);
    if (serviceCard) return serviceCard as unknown as Prisma.InputJsonValue;
    // So does a workspace write's, and the write goes through only against it (runner-workspace-approval.ts).
    if (WORKSPACE_WRITE_APPROVAL_TOOL_NAMES.has(toolName)) {
      const write = toolName === WORKSPACE_UPDATE_APPROVAL_TOOL_NAME && input.machineAction !== undefined
        ? sanitizeMachineWrite(input.machineAction, input, input.machineId)
        : sanitizeWorkspaceWrite(PublicIdPipe.forFields('runnerId').transform(input, { type: 'body' }));
      const writing = await workspaceWriteCardInput(this.prisma, { ownerId, ...asker }, toolName, input.agentId, write);
      return writing as unknown as Prisma.InputJsonValue;
    }
    if (toolName !== RunnerApiController.taskCreateApprovalToolName) return input as Prisma.InputJsonValue;
    const { acceptsStartAfterCreate: _assertedByTheAsker, ...body } = input;
    const card = acceptsStartAfterCreate ? { ...body, acceptsStartAfterCreate: true } : body;
    if (card.preview || !this.tasks) return card as Prisma.InputJsonValue;
    try {
      // Every id the runner sends is a public id — the base62 spelling the MCP tools and the
      // clients use — and the HTTP door is what normally decodes one, on the way in through its
      // DTO. This call does not pass through that door, so the DTO is applied here instead: ONE
      // `@IsPublicId` normalization over the whole item, rather than a hand-copied list of the
      // eight fields that carry one. Without it an id reaches Prisma as base62 and the preview
      // dies on its first query with `invalid input syntax for type uuid` — which is how every
      // single-create card has been filed since this preview shipped: whole, and without its pill.
      const preview = await this.tasks.previewCreateMany(ownerId, {
        tasks: [plainToInstance(CreateTaskBatchItemDto, body)],
      });
      return { ...card, preview } as Prisma.InputJsonValue;
    } catch (error) {
      if (isTaskCriterionShapeAdvice(error)) throw error;
      // The card is drawn without its pill; the question stands.
      return card as Prisma.InputJsonValue;
    }
  }

  /**
   * The level this session's scheduled run started with, even if its schedule has since changed; and, for a run its
   * schedule's condition started, the diagnostic commands it may run with no card (conditionRunDiagnosticCommands).
   */
  private async scheduledRunFacts(
    session: SessionEngineFacts & { scheduleRunId: string | null },
  ): Promise<{ accessLevel: ReturnType<typeof runAccessLevel>; conditionRun: { runId: string; commands: string[] } | null }> {
    if (!session.scheduleRunId) return { accessLevel: null, conditionRun: null };
    // The level the run started with, not the schedule's now: moving the schedule to OPEN_PR, or deleting it, mid-run
    // does not open this check to cards for other tools (runAccessLevel).
    const run = await this.prisma.scheduleRun.findUnique({
      where: { id: session.scheduleRunId },
      select: {
        id: true,
        trigger: true,
        accessLevel: true,
        schedule: { select: { accessLevel: true, rule: true, envelopeDiagnosticCommands: true } },
      },
    });
    return {
      accessLevel: runAccessLevel(run),
      conditionRun: run?.trigger === 'CONDITION'
        ? { runId: run.id, commands: conditionRunDiagnosticCommands(run.schedule) }
        : null,
    };
  }

  /** The MCP tool name a single create asks under — the card this controller enriches with a preview. */
  private static readonly taskCreateApprovalToolName = 'orbit_task_create';

  /**
   * Whether this session's workspace already permanently allows the call being asked about.
   *
   * The rules are the same rows claude receives as `--allowedTools`; this is how the runtimes
   * that take no allowlist get the same standing grants. Every uncertain case answers false and
   * the human is asked, exactly as before.
   */
  private async standingGrantCovers(
    session: SessionEngineFacts & { workspaceId: string | null },
    dto: ApprovalCreateRequest,
    checkOnly = false,
  ): Promise<boolean> {
    if (!session.workspaceId) return false;
    // Deleting a runner or a workspace is asked every time; the delete routes refuse a card no person
    // answered, so a rule that answered it would only turn the owner's "always" into a refusal.
    if (DELETE_APPROVAL_TOOL_NAMES.has(dto.toolName)) return false;
    // And clearing the browser's saved logins: the clear route refuses a card no person answered.
    if (dto.toolName === BROWSER_CLEAR_APPROVAL_TOOL_NAME) return false;
    // Hosted service mutations (create, delete, and mode-gated deploy/restart/stop/start) always need a person's yes.
    if (SERVICE_APPROVAL_TOOL_NAMES.has(dto.toolName)) return false;
    // The same for a workspace write: each one is its own question, about values no rule has read.
    if (WORKSPACE_WRITE_APPROVAL_TOOL_NAMES.has(dto.toolName)) return false;
    // And trusting a hooks.json: only the owner's own press on that card writes the approval (agy-hook-trust.ts).
    if (dto.toolName === AGY_HOOKS_TRUST_TOOL_NAME) return false;
    // A card that names only a server may be about any of its tools, and a rule cannot have been
    // given for a tool nobody named.
    if (reachesPastOneMcpTool(dto.toolName)) return false;
    // A shell command asked about from a runner-hosted job is the runner's gate asking on the job's
    // behalf (runner-go background_gate.go), whichever engine the session runs on. No engine has been
    // through it, so no engine's rule has been applied to it, and a person's "always allow" on such a
    // card reaches the next one only through here.
    const backgroundJob = dto.toolName === 'Bash' && !!stripNul(dto.backgroundJobId ?? '').trim();
    // It is the engine that will run the command, so the grant is judged by the session's own —
    // not by the label its credential was given. One nobody can place is asked about.
    const runtime = backgroundJob ? null : await sessionEngine(this.prisma, session);
    if (!checkOnly && !backgroundJob && (!runtime || !serverMatchedRuntime(runtime))) return false;
    const rules = await this.prisma.workspacePermissionRule.findMany({
      where: { workspaceId: session.workspaceId },
      select: { toolName: true, ruleContent: true, fromScheduleRun: true },
    });
    if (checkOnly) return checkOnlyRuleCoversApproval(dto, rules);
    return runtime
      ? ruleCoversApproval(runtime, dto.toolName, dto.input, rules)
      : ruleCoversBackgroundJobCard(dto.input, rules);
  }

  /** Long-poll one approval until a human decides (window elapsed undecided → PENDING). */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Get('sessions/:id/approvals/:approvalId')
  async pollApproval(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Param('approvalId', PublicIdPipe) approvalId: string,
    /** A link call reads the decision once and answers (wait=0): a hint says when there is one. */
    @CurrentRunnerLink() link?: RunnerLinkContext,
  ): Promise<ApprovalDecisionResponse> {
    const card = await this.prisma.approval.findFirst({ where: { id: approvalId, sessionId }, select: { subagentRunId: true } });
    const session = await this.assertSessionOrSubagentTarget(sessionId, runner, card?.subagentRunId ?? undefined);
    const deadline = Date.now() + (link ? 0 : APPROVAL_LONG_POLL_MS);
    for (;;) {
      const a = await this.prisma.approval.findFirst({
        where: { id: approvalId, sessionId },
      });
      if (!a)
        return {
          id: approvalId,
          status: 'DENIED',
          behavior: 'deny',
          message: 'approval not found',
        };
      if (a.status !== 'PENDING') {
        return {
          id: a.id,
          status: a.status as ApprovalStatus,
          behavior: a.status === 'ALLOWED' ? 'allow' : 'deny',
          message: a.message ?? undefined,
          answers: (a.answers as QuestionAnswers | null) ?? undefined,
          ...normalizeStoredRememberRules(a.rememberRule),
          ...(a.decidedById ? { decidedById: a.decidedById } : {}),
          // This exact stored message identifies workspace rules, unlike coordinator create allows.
          ...(a.status === 'ALLOWED' && !a.decidedById && a.message === AUTO_ALLOWED_MESSAGE
            ? { standingGrant: true }
            : {}),
          // Only when the owner chose it, so every other answer reads exactly as it did before.
          ...(a.startAfterCreate ? { startAfterCreate: true } : {}),
          // A hooks trust card (agy-hook-trust.ts): the yes carries the row that covers it, read from the table, and
          // the no says when it was "Use Bypass for this session".
          ...(a.toolName === AGY_HOOKS_TRUST_TOOL_NAME
            ? a.status === 'ALLOWED'
              ? await agyHookTrustAnswer(this.prisma, session.ownerId, a.input as unknown as AgyHooksTrustCardInput)
              : (a.input as { useBypass?: unknown } | null)?.useBypass === true ? { useBypass: true } : {}
            : {}),
        };
      }
      // A stopping apiserver answers at once, as when the window elapses: the reader asks again, of another apiserver.
      if (Date.now() >= deadline || isStopping()) return { id: a.id, status: 'PENDING' };
      await pauseUnlessStopping(APPROVAL_POLL_INTERVAL_MS);
    }
  }

  /**
   * A runner-hosted background job asks to wake its session: it exited, it wrote something new, or it
   * is still running and has written nothing for as long as it asked, and it was started with bg_run's
   * wakeOnExit / wakeOnOutput / wakeOnStall (runner-go background_job.go).
   *
   * The wake becomes a turn of the session through createTurn, so it is queued, claimed and delivered
   * the way any turn is — into the engine that is resident, or into one resumed for it, which is the
   * point: the engine that started the wait may have been recycled long before the wait ended. The
   * turn's content stays empty and the wake is kept beside it, written into what the runner is handed
   * at delivery (background-job-wake.ts), so none of it is recorded as the person's words.
   *
   * Wakes nobody has been handed yet are one turn: a wake arriving while one is queued files itself
   * onto it (MERGED). A session that has ended is neither woken nor revived (DROPPED), answered with a
   * 200 because there is nothing for the runner to try again — unless it ended by a COMPLETED coordinator
   * handoff: then the wake is filed onto the last successor of the handoff chain, its description saying the
   * previous coordinator started the job (handoff-wake-forward.ts).
   *
   * A job's exit is written into the turn the session is running, when it is running one this runtime
   * and runner can steer (`steerIfLive`): the agent reads it at its next tool call instead of after
   * the turn, and no turn is opened for it. It then joins only a steer still waiting for that same
   * turn. A job's new output always waits for the next turn, joining the wake queued there — written
   * into the running turn, a job that prints every minute would interrupt it every minute. So does a
   * stall: a job gone quiet is news for the agent's next decision, not an interruption of this one.
   *
   * Except that a job's exit is the last thing it says: steered, it takes that job's own output or
   * stall wake off the next-turn queue with it (`takeJobOffNextTurnQueue`), and an output or stall wake
   * arriving once the exit is on file is DROPPED (`StaleBackgroundWake`) — otherwise each would open a
   * turn after the exit was read, to report output the exit already reported, or a job that has ended
   * as still running.
   */
  /**
   * The programs a task run's acceptance command calls that its runner's login shell cannot find, looked up before
   * the run's first turn (runner-go/acceptance_preflight.go). A warning to the task's owner and coordinator, and to
   * the run with its opening message; nothing about the task or the session changes (tasks/acceptance-preflight.ts).
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/acceptance-preflight')
  @HttpCode(200)
  async acceptancePreflight(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: AcceptancePreflightDto,
  ): Promise<{ outcome: AcceptancePreflightOutcome }> {
    await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    return recordAcceptancePreflight(this.prisma, this.sessions, sessionId, dto.missing);
  }

  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/background-wake')
  @HttpCode(200)
  async backgroundWake(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: BackgroundWakeDto,
  ): Promise<BackgroundWakeReceipt> {
    // A stall wake's last output is this instant less the silence the runner reports (fileBackgroundJobWake).
    const receivedAt = new Date();
    const { ownerId } = await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    if (!this.sessions) throw new Error('background wakes are filed through SessionsService, which this controller was built without');
    try {
      return await this.fileBackgroundWakeOn(ownerId, sessionId, dto, receivedAt);
    } catch (e) {
      // Ended (SessionNotSendable), no longer there to wake (NotFoundException), or output or a stall
      // its job's exit already reported (StaleBackgroundWake).
      if (e instanceof StaleBackgroundWake) return { outcome: 'DROPPED' };
      if (!(e instanceof SessionNotSendable || e instanceof NotFoundException)) throw e;
    }
    // The session has ended. One that ended by a COMPLETED coordinator handoff forwards the wake to its last
    // successor, naming that the previous coordinator started the job (docs/coordinator-handoff-v2-design.md
    // §1); a handoff still HANDING_OVER answers 503 (HandoffInFlight), which the runner asks again for. A
    // session that ended any other way drops it.
    const successor = await handoffSuccessorOf(this.prisma, sessionId);
    if (!successor) return { outcome: 'DROPPED' };
    try {
      return await this.fileBackgroundWakeOn(ownerId, successor, {
        ...dto,
        description: forwardedDescription(dto.description, dto.command),
      }, receivedAt);
    } catch (e) {
      if (e instanceof SessionNotSendable || e instanceof NotFoundException || e instanceof StaleBackgroundWake) {
        return { outcome: 'DROPPED' };
      }
      throw e;
    }
  }

  /** File one background job's wake as a turn of `sessionId`: its own session, or the successor a handoff forwards it to. */
  private async fileBackgroundWakeOn(
    ownerId: string,
    sessionId: string,
    dto: BackgroundWakeDto,
    receivedAt: Date,
  ): Promise<BackgroundWakeReceipt> {
    const clientTurnId = `${BACKGROUND_WAKE_TURN_PREFIX}${dto.wakeId}`;
    let merged = false;
    const turn = await this.sessions!.createTurn(
      ownerId,
      sessionId,
      { clientTurnId, content: '', intent: 'NEXT_TURN' },
      {
        steerIfLive: dto.trigger === 'exit',
        coalesce: async (tx, session, route) => {
          if (sessionHasEnded(session)) throw new SessionNotSendable('the session has ended');
          if (dto.trigger !== 'exit' && (await jobExitFiled(tx, sessionId, dto.jobId))) {
            throw new StaleBackgroundWake(dto.jobId, dto.trigger);
          }
          const queued = await undeliveredWakeTurn(tx, sessionId, route);
          merged = queued !== null;
          const filedOn = queued?.clientTurnId ?? clientTurnId;
          await fileBackgroundJobWake(tx, sessionId, filedOn, dto, receivedAt);
          if (route.kind === 'steer') await takeJobOffNextTurnQueue(tx, sessionId, filedOn, dto.jobId);
          return queued;
        },
      },
    );
    return { outcome: merged ? 'MERGED' : 'ENQUEUED', turnId: turn.turnId };
  }

  /**
   * A reply linked files the runner could not attach, and the runner asks for the turn that has the agent put them
   * where a reply can carry them (reply-file-wake.ts), before it reports the reply's turn complete: that completion
   * finds the turn queued, so the session stays RUNNING and the person sees the files without sending anything.
   *
   * One correction per reply, by the key, and none for a reply that was itself a correction. DROPPED also for a turn
   * that is not this session's and for a session that has ended; the runner then keeps what it would have said for
   * the agent's next turn.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/reply-file-wake')
  @HttpCode(200)
  async replyFileWake(
    @CurrentRunner() runner: { id: string; ownerId: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body(PublicIdPipe.forFields('turnId')) dto: ReplyFileWakeDto,
  ): Promise<ReplyFileWakeReceipt> {
    const { ownerId } = await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    if (!this.sessions) throw new Error('reply-file wakes are filed through SessionsService, which this controller was built without');
    const replied = await this.prisma.conversationTurn.findFirst({
      where: { id: dto.turnId, sessionId },
      select: { clientTurnId: true },
    });
    if (!replied || isReplyFileWakeTurn(replied.clientTurnId)) return { outcome: 'DROPPED' };
    try {
      const turn = await this.sessions.createTurn(
        ownerId,
        sessionId,
        { clientTurnId: replyFileWakeTurnId(dto.turnId), content: dto.message, intent: 'NEXT_TURN' },
        {
          coalesce: async (_tx, session) => {
            if (sessionHasEnded(session)) throw new SessionNotSendable('the session has ended');
            return null;
          },
        },
      );
      return { outcome: 'ENQUEUED', turnId: turn.turnId };
    } catch (e) {
      if (e instanceof SessionNotSendable || e instanceof NotFoundException) return { outcome: 'DROPPED' };
      throw e;
    }
  }

  /**
   * The runner's push to the person a session works for, when one of the session's background jobs ended while no
   * engine was there to read it (src/runner-go/background_job.go, alertIfNobodyIsWatching): the alert `orbit notify` and
   * the `notify` MCP tool send through POST /runner/notify (PushService.notifyAgentMessage), rate limit and all, titled
   * with this session. The daemon's own door, with the session in its path rather than in the X-Orbit-Session-Id header
   * the agents' door reads, which a link call does not carry. Only for a session of this runner's.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/notify')
  @HttpCode(200)
  async sessionNotify(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: NotifyDto,
  ) {
    const { ownerId } = await this.assertSessionOwnership(sessionId, runner.id, runner.ownerId);
    return this.push.notifyAgentMessage({
      ownerId,
      sessionId,
      fallbackTitle: runner.displayName || runner.name || 'Orbit',
      message: dto.message,
    });
  }

  /**
   * The agent in this session asks to be woken later — once, or on a loop with `recurring` — or, with
   * `stop`, no longer (runner-go `schedule_wakeup`, docs/long-running-loop-contract.md §1). Claude Code's
   * own ScheduleWakeup keeps that timer inside the engine process, which Orbit recycles and a runner
   * restart kills; held here instead, the wakeup outlives both. When it is due, the scheduled-wakeup
   * worker files it onto the session's wake turn (scheduled-wakeup.worker.ts), and no runner is involved
   * until one claims that turn. A stop cancels the waiting wakeup and ends the loop in one transaction.
   */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/scheduled-wakeup')
  @HttpCode(200)
  async scheduledWakeup(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: ScheduledWakeupDto,
  ): Promise<ScheduledWakeupReceipt> {
    await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    return withTransactionRetry(
      this.prisma,
      (tx) => (dto.stop === true ? stopScheduledWakeups(tx, sessionId) : scheduleWakeup(tx, sessionId, dto)),
      loggedRetry(this.logger, 'runnerApi.scheduledWakeup'),
    );
  }

  /**
   * The title the engine running a session gave it, when its claim asked for one
   * (ClaimedSession.naming). The server no longer asks: a session is titled only on its DeepSeek key.
   * It lands only while the session still carries the title
   * that claim did, so a rename made in the meantime stands; a miss is not an error.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/naming')
  @HttpCode(200)
  async sessionNaming(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: SessionNamingDto,
  ): Promise<{ applied: boolean }> {
    await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    if (!this.sessions) throw new Error('SessionsService is unavailable');
    return { applied: await this.sessions.applyEngineTitle(sessionId, stripNul(dto.replaces), stripNul(dto.title)) };
  }

  /**
   * What Cursor CLI on this runner answered `agent models` with, asked with the Cursor API key the
   * session was dispatched on (docs/cursor-runtime-contract.md §9): the key's last check, which a
   * person sees on the key (ProvidersService.recordCursorKeyCheck). Only for a session of this runner's.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/cursor-key-check')
  @HttpCode(200)
  cursorKeyCheck(
    @CurrentRunner() runner: Runner,
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: CursorKeyCheckDto,
  ) {
    if (!this.providers) throw new Error('Cursor key checks are kept by ProvidersService, which this controller was built without');
    return this.providers.recordCursorKeyCheck(runner.id, sessionId, dto, runner.ownerId);
  }

  /**
   * The server's guess at the person's next message after a turn ended, for an engine without one
   * of its own (docs/prompt-suggestions-design.md §8 P2): the runner asks here once per finished
   * turn, on the turn's own text and the last thing the agent said, and files what comes back as
   * the turn's prompt_suggestion. A miss is `{}`, never an error — the guess is cosmetic, and the
   * runner asks again after the next turn.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/turns/:turnId/suggestion')
  @HttpCode(200)
  async turnSuggestion(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Param('turnId', PublicIdPipe) turnId: string,
  ): Promise<{ suggestion?: string }> {
    await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    const turn = await this.prisma.conversationTurn.findUnique({ where: { id: turnId } });
    // The turn is the source of truth for the person's text (the runner's `user` echo carries
    // generated context beside it). No turn of this session, or one opened with attachments and
    // no words, has nothing to predict from.
    const userText = turn?.sessionId === sessionId ? turn.content?.trim() : undefined;
    if (!userText) return {};
    // The last thing the agent said in this turn: the highest-seq assistant event with text, the
    // workspace's own — a sub-agent's (parentToolUseId) is the report it hands its caller. The
    // runner asks before /turn-complete lands, so the turn may still read IN_FLIGHT; the events
    // of the finished reply are what is read, and no status is filtered on.
    const assistantEvents = await this.prisma.runEvent.findMany({
      where: { sessionId, turnId, type: RunEventType.ASSISTANT },
      orderBy: { seq: 'desc' },
      take: 5,
      select: { payload: true },
    });
    const assistantText = assistantEvents
      .filter((e) => !(e.payload as { parentToolUseId?: string } | null)?.parentToolUseId)
      .map((e) => (e.payload as { text?: string } | null)?.text?.trim() ?? '')
      .find((text) => text);
    const suggestion = await enqueueTurnSuggestion({ userText, assistantText });
    return suggestion ? { suggestion } : {};
  }

  /**
   * Record the mode a `setconfig` turn carried as the session's actual mode, now that the runner says the engine took
   * it (runner-go claude_setconfig.go): applied in place, or by the re-spawn it fell back to. Not when the runner
   * could not read the payload, which applied nothing, and not for an acknowledgement older than a config turn
   * handed out after it, whose mode is no longer the one running. When Claude's status frame confirming the mode was
   * recorded first, as the engine's report, the acknowledgement makes that row the turn's change instead
   * (attributeEngineConfirmation): one change, put down to whoever asked for it.
   *
   * Nor when the runner sent the engine no mode: "nothing to change", or a model or effort alone. Its config already
   * held the mode, which no longer says the engine runs in it — a config change hands Auto as asked
   * (claimPermissionMode), and an engine spawned in Auto may have settled lower — so the mode the engine last
   * reported stands. setConfigApplied names a mode it sent as `permission mode "<mode>"`.
   *
   * Returns whether a change was recorded or put down to the turn. The turn was answered on delivery, so its
   * completion settles nothing else and announces nothing: turnComplete announces the session for this alone.
   */
  private async recordSetConfigAck(
    tx: Prisma.TransactionClient,
    sessionId: string,
    turnId: string,
    result: string | undefined,
  ): Promise<boolean> {
    if (typeof result === 'string' && result.startsWith('unreadable payload')) return false;
    if (typeof result === 'string' && !result.startsWith('fell back to a re-spawn') && !result.includes('permission mode "')) {
      return false;
    }
    const turn = await tx.conversationTurn.findFirst({
      where: { id: turnId, sessionId, kind: 'setconfig' },
      select: { seq: true, content: true, senderClient: true, clientTurnId: true },
    });
    if (!turn) return false;
    const payload = configTurnPayload(turn.content);
    const cause = causeOfConfigTurn(turn.clientTurnId);
    const substitution = configTurnSubstitution(payload.permissionModeSubstitution);
    // Claude's status frame naming the mode it took usually reaches the server first, as an ENGINE_REPORT: that row is
    // this pick's, and becomes it, even behind a later config turn, since it moves no mode.
    if (await attributeEngineConfirmation(
      tx, sessionId, turnId, payload.permissionMode, cause, turn.senderClient, substitution,
    )) {
      return true;
    }
    const later = await tx.conversationTurn.count({
      where: { sessionId, kind: { in: ['setconfig', 'reload'] }, seq: { gt: turn.seq }, status: 'ANSWERED' },
    });
    if (later > 0) return false;
    return recordActualPermissionMode(tx, sessionId, payload.permissionMode, cause, turn.senderClient, substitution);
  }

  /** A single interactive turn finished; retain or release its active-turn slot. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/turn-complete')
  @HttpCode(200)
  async turnComplete(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    // `turnId` is normalized but `leaseOwner` deliberately is not: the runner echoes back a
    // conversation-turn id the server handed it (a public id, and the only body field here that
    // addresses a row) alongside a lease token that is compared byte-for-byte and cast `::uuid`
    // in raw SQL. TurnCompleteRequest is an interface, so the global ValidationPipe never sees
    // this body — without the pipe the id reaches `where: { id: dto.turnId }` exactly as sent.
    @Body(PublicIdPipe.forFields('turnId')) body: TurnCompleteRequest,
    @Headers(RUNNER_CAPABILITIES_HEADER) capabilities?: string | string[],
  ) {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    // Which protocol this report speaks, by what the runner declares on it (SESSION_RELEASE_V1, plan step 6.1): under
    // the new one a failed turn is the turn's outcome and the release is a report of its own (`release` below).
    const releasesSeparately = declaresSessionRelease(
      runnerSupportsCapability(capabilities, SESSION_RELEASE_V1), body, SESSION_RELEASE_V1);
    // Stripped once, at the edge, rather than at each write: `result` alone reaches the session's
    // `error`, a turn's `deliveryFailureReason` and two different task comments below, and the
    // worktree snapshot reaches two rows more — a per-write strip is a list to keep in sync, which
    // is how the approval path came to be missed. Postgres stores no U+0000 and the runner retries
    // a 5xx without a ceiling; see strip-nul.
    const dto = stripNul(body);
    // The pipe decodes a turnId that is there and passes an absent one through. To Prisma
    // `where: { id: undefined }` is no condition at all, so the ACK below would answer every
    // unanswered turn of the session — queued messages and Watch wakes, none of them run. Refused
    // before the lock, so a completion that names no turn changes nothing.
    if (typeof dto?.turnId !== 'string' || dto.turnId.trim() === '') {
      throw new BadRequestException(
        'turnId is required: a turn completion must name the turn it completes',
      );
    }
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    // Retried whole. Every decision — the duplicate-ack check, the park, the merge-state clear, the
    // billing accrual — is taken from the Session row read under its own lock inside the closure,
    // so a re-run cannot accrue against a turn the winner already closed. `dto` is outside, so a
    // retry books the same numbers and not a second set.
    // Whether the committed attempt recorded a setconfig's mode (recordSetConfigAck), announced below.
    let setConfigModeRecorded = false;
    const settle = (dto: TurnCompleteRequest) => withTransactionRetry(this.prisma, async (tx) => {
      // Go's legacy `omitempty` encoding can omit an empty changedFiles slice. A new runner's
      // baseSha still proves that it computed a worktree snapshot, so normalize that shape to the
      // empty snapshot instead of advancing the base while retaining the previous file list.
      const changedFilesSnapshot =
        dto.changedFiles ?? (dto.baseSha !== undefined ? [] : undefined);
      // Serialize completion with createTurn's enqueue transition. Whichever locks the
      // Session first determines whether a follow-up is already queued; this prevents the
      // lost-wakeup state AWAITING_INPUT + PENDING conversation turn. The same lock also
      // fences every write below to the runner process that currently owns the Session.
      await this.lockSessionLeaseOwner(tx, sessionId, runner.id, leaseOwner);
      // A setconfig's acknowledgement: the engine took the mode it carried (actual-permission-mode.ts). Before the
      // ack below, which a control turn answered on delivery never reaches. The runner settles every setconfig turn
      // as succeeded (runner-go settleSetConfigTurn), so its result, read in recordSetConfigAck, is what says whether
      // anything was applied.
      setConfigModeRecorded = false;
      if (dto.subtype === TURN_COMPLETE_SETCONFIG) {
        setConfigModeRecorded = await this.recordSetConfigAck(tx, sessionId, dto.turnId, dto.result);
      }
      const current = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
        select: {
          // The facts the word answered to the runner is projected from (sessions/session-legacy-words.ts).
          ...LEGACY_STATUS_SELECT,
          taskId: true,
          startsTaskWork: true,
          ownerId: true,
          creatorId: true,
          workspaceId: true,
          assignedRunnerId: true,
          inboxLeaseGeneration: true,
          coordinatorContextEpoch: true,
          coordinatorForProject: {
            select: { id: true, ...WORK_PREFERENCES, ...PROJECT_FOLDER_SELECT },
          },
          mergeStatus: true,
          mergedSourceSha: true,
          // The engine's running totals as last booked, which a Claude turn's own share is measured
          // from (running-totals.ts). Read under the lock with everything else the booking decides.
          engineUsageTotals: true,
          // Armed by the event batch that carried this turn's error (the runner flushes events
          // before it reports the turn), so by now it answers "is this failure one the server
          // intends to undo by itself" — which is what keeps the STATUS published below from
          // announcing a settlement that hasn't happened.
          retryAt: true,
          // A session completed or trashed since the turn began is out of the auto-retry sweep: no arm below.
          completedAt: true,
          archivedAt: true,
          deletedAt: true,
          // How much of that budget is spent, for the one failure class whose wait is decided
          // here rather than by a reply's text — see `retryArmAt` below.
          retryAttempts: true,
          // Which shared pool's key, or login pool's account, a failed turn may have ended on — see
          // `keyRetryAt` below.
          provider: true,
          ...WORK_PEOPLE,
          providerBuiltin: true,
          engine: true,
          poolKeyId: true,
          poolCodexAccountId: true,
          model: true,
          // Which of the runner's Codex, Antigravity, Kimi or Cursor CLI accounts a turn its usage limit ended ran on,
          // and whether it was picked by hand — see `usageLimit` below.
          codexAccount: true,
          codexAccountPinned: true,
          antigravityAccount: true,
          antigravityAccountPinned: true,
          kimiAccount: true,
          kimiAccountPinned: true,
          cursorAccount: true,
          cursorAccountPinned: true,
          // What the run still has of its own in flight, for the OWNER_CONFIRMED question below:
          // work that will report back and wake this session again, which is what makes a turn the
          // run ends not the end of the run (`runStoppedWorking`). Read with the row.
          runningBgJobs: true,
          runningSubagents: true,
          // What a request this turn leaves unanswered is closed with (NO_REPLY, below): the last
          // thing the session said, which the events flushed before this completion have written.
          lastAssistantText: true,
          // Whose merge recovery is checked again once this turn has settled: the parent's, when this
          // is a repair session, and this session's own when a repair turn's check waits for this turn.
          source: true,
          parentSessionId: true,
          mergeRepairTurnEndedAt: true,
          // And whether this session asked to merge itself during the turn that just ended.
          mergeAfterTurnAt: true,
          // The turn Run now started over the runner's limit, if this session runs one (sessions/run-now.ts).
          overCapacityTurnId: true,
          runtimeSessionId: true,
        },
      });
      // The word a reply that changes nothing answers, as read here under the lock: a steer's reply reads it from
      // before the steer's own move to PENDING (plan §3.2).
      const currentWord = legacySessionStatus(current);
      // Read the row being completed before changing it. A reserved shell turn is the one path
      // below that may write its Task, so it pre-locks project → task now — before the
      // conversation-turn ACK — and later applies the derived outcome only if that ACK wins.
      const completedTurn = await tx.conversationTurn.findFirst({
        where: { id: dto.turnId, sessionId },
        select: {
          id: true,
          seq: true,
          kind: true,
          clientTurnId: true,
          content: true,
          quotedMessage: true,
          externalSenderSource: true,
          externalSenderId: true,
          externalSenderName: true,
          sendIntent: true,
          targetTurnId: true,
          leaseGeneration: true,
          coordinatorContextKey: true,
          senderSessionId: true,
          sentById: true,
        },
      });
      // A dequeue only proposes that context was delivered. The successful top-level turn is its
      // acknowledgement. Recompute from current state under the Session lock: a late completion
      // from an old process, a pre-compaction turn, a re-bound project or an older instruction
      // body cannot acknowledge the context needed now.
      const policySealed =
        current.coordinatorForProject && current.inboxLeaseGeneration
          ? (await tx.projectLandingPolicy?.findUnique({
              where: { projectId: current.coordinatorForProject.id },
              select: { confirmedAt: true },
            }))?.confirmedAt != null
          : false;
      const expectedCoordinatorContextKey =
        current.coordinatorForProject && current.inboxLeaseGeneration
          ? buildCoordinatorDeliveryContextKey(
              current.coordinatorForProject.id,
              current.inboxLeaseGeneration,
              current.coordinatorContextEpoch,
              modelRoutingEnabled(preferencesHolderOf(current.coordinatorForProject)),
              policySealed,
              projectFolderNotGit(current.coordinatorForProject),
            )
          : null;
      const acknowledgedCoordinatorContextKey =
        dto.status === RunStatus.SUCCEEDED
        && completedTurn?.kind === 'message'
        && completedTurn.leaseGeneration === current.inboxLeaseGeneration
        && completedTurn.coordinatorContextKey != null
        && completedTurn.coordinatorContextKey === expectedCoordinatorContextKey
          ? completedTurn.coordinatorContextKey
          : null;
      const queuedAcceptanceExpectedExitCode =
        taskAcceptanceExpectedExitCode(completedTurn?.clientTurnId);
      const taskAcceptanceTurn =
        completedTurn?.kind === 'shell'
        && queuedAcceptanceExpectedExitCode != null;
      // A reason this server does not know is no reason: the round is compared as an older runner's is. Refusing the
      // completion would only have it re-posted, and the check run again each time its lease ran out.
      const reportedEndReason = taskAcceptanceTurn ? dto.acceptanceEndReason : undefined;
      const endReason: AcceptanceEndReason | null = reportedEndReason != null
        && (ACCEPTANCE_END_REASONS as readonly string[]).includes(reportedEndReason) ? reportedEndReason : null;
      // The runner normally withholds this completion. Leave the lease for handback even on replay.
      if (endReason === 'runner_stopped') {
        return { applied: false, steer: false, requeued: false, status: currentWord, failSession: false, retryAt: current.retryAt };
      }
      const environmentEnd = endReason != null && endReason !== 'exited';
      let lockedAcceptanceTask: {
        id: string;
        ownerId: string;
        title: string;
        status: TaskStatus;
        projectId: string | null;
        acceptanceCriteria: string | null;
        acceptanceCommand: string | null;
        acceptanceExpectedExitCode: number | null;
        completionCriterion: TaskCompletionCriterionValue;
        completionPolicy: string;
        verifiesTaskId: string | null;
      } | null = null;
      if (taskAcceptanceTurn && current.taskId) {
        // The first read only tells us which rank-40 project row to take. If the task moves while
        // we wait, the locked re-read below disagrees and this attempt is refused whole: the runner
        // posts the completion again, and that attempt reads the new project first. Taking the new
        // project after the task would invert the canonical order.
        const taskProject = await tx.task.findUnique({
          where: { id: current.taskId },
          select: { projectId: true },
        });
        if (taskProject?.projectId) {
          await tx.$queryRaw`
            SELECT "id" FROM "project"
            WHERE "id" = ${taskProject.projectId}::uuid
            FOR NO KEY UPDATE`;
        }
        const rows = await tx.$queryRaw<Array<{
          id: string;
          ownerId: string;
          title: string;
          status: TaskStatus;
          projectId: string | null;
          acceptanceCriteria: string | null;
          acceptanceCommand: string | null;
          acceptanceExpectedExitCode: number | null;
          completionCriterion: TaskCompletionCriterionValue;
          completionPolicy: string;
          verifiesTaskId: string | null;
        }>>`
          SELECT "id", "owner_id" AS "ownerId", "title", "status",
                 "project_id" AS "projectId",
                 "acceptance_criteria" AS "acceptanceCriteria",
                 "acceptance_command" AS "acceptanceCommand",
                 "acceptance_expected_exit_code" AS "acceptanceExpectedExitCode",
                 "completion_criterion"::text AS "completionCriterion",
                 "completion_policy"::text AS "completionPolicy",
                 "verifies_task_id" AS "verifiesTaskId"
          FROM "task"
          WHERE "id" = ${current.taskId}::uuid
          FOR UPDATE`;
        if (rows[0] && rows[0].ownerId !== current.ownerId) {
          throw new ConflictException('acceptance task and session belong to different tenants');
        }
        if (rows[0]?.projectId === (taskProject?.projectId ?? null)) {
          lockedAcceptanceTask = rows[0] ?? null;
        } else if (rows[0] && awaitsExecutableAcceptance(rows[0].status)) {
          throw new ServiceUnavailableException('The task moved to another project while its check was being recorded. Send the result again.');
        }
      }
      // Both verdicts and retries belong only to the locked declaration that queued this shell.
      const currentCheck =
        taskAcceptanceTurn
        && lockedAcceptanceTask != null
        && awaitsExecutableAcceptance(lockedAcceptanceTask.status)
        && lockedAcceptanceTask.completionCriterion === 'EXECUTABLE'
        && lockedAcceptanceTask.acceptanceCommand != null
        && lockedAcceptanceTask.acceptanceExpectedExitCode != null
        && lockedAcceptanceTask.acceptanceExpectedExitCode === queuedAcceptanceExpectedExitCode
        && completedTurn?.content === lockedAcceptanceTask.acceptanceCommand
          ? { ...lockedAcceptanceTask, acceptanceCommand: lockedAcceptanceTask.acceptanceCommand,
              acceptanceExpectedExitCode: lockedAcceptanceTask.acceptanceExpectedExitCode }
          : null;
      // The declaration was edited while its check ran, so the result, however the check ended, answers a question the
      // task no longer asks: it is discarded, decides nothing and fails nobody. Its round is still recorded.
      const checkDiscarded = lockedAcceptanceTask != null
        && awaitsExecutableAcceptance(lockedAcceptanceTask.status)
        && !currentCheck;
      // The check that is owed instead: the declaration as it is now, queued below as an answered message's is. None
      // when the edit left no command to run (the command removed, another criterion): the session rests, and the task
      // is settled by the criterion it has now.
      const rerunCheck = checkDiscarded
        && lockedAcceptanceTask?.completionCriterion === 'EXECUTABLE'
        && lockedAcceptanceTask.acceptanceCommand != null
        && lockedAcceptanceTask.acceptanceExpectedExitCode != null
          ? { taskId: lockedAcceptanceTask.id, command: lockedAcceptanceTask.acceptanceCommand,
              expectedExitCode: lockedAcceptanceTask.acceptanceExpectedExitCode }
          : null;
      // A `withdraw` turn's completion answers a person waiting on DELETE /sessions/:id/turns/:turnId
      // (TURN_COMPLETE_STEER_WITHDRAW). Like a steer's, it changes nothing about the session: the
      // steer it names goes only if the engine dropped it, and the outcome is written back onto the
      // withdraw turn for that request to read (sessions/steer-withdraw.ts).
      if (completedTurn?.kind === 'withdraw') {
        const applied = await settleSteerWithdrawal(tx, sessionId, completedTurn, dto);
        return {
          applied,
          steer: true,
          requeued: false,
          status: currentWord,
          failSession: false,
          retryAt: current.retryAt,
        };
      }
      // A steer settles only itself. It joined a turn that is still running — the `result`
      // that ends that turn belongs to the message it was folded into, and the slot, the
      // billing and the session's status all belong there too. So this acks the steer's own
      // row and stops: no numTurns, no parking, no terminal transition, and in particular no
      // FAILED session when a steer merely failed to reach the engine (the runner reports
      // that as a user_delivery event, which is where a person can act on it).
      // Keep the explicit kind-qualified read: besides making the steer boundary self-contained,
      // it preserves the narrow query shape every caller and regression fixture has always relied
      // on. The completed-turn read above serves the L0 shell path; neither query mutates the row.
      const steering = await tx.conversationTurn.findFirst({
        where: { id: dto.turnId, sessionId, kind: 'steer' },
        select: {
          id: true,
          sendIntent: true,
          targetTurnId: true,
          deliveryStatus: true,
          clientTurnId: true,
          // Where the turn it was aimed at stands in the session, to ask whether a Stop came after it.
          targetTurn: { select: { seq: true } },
        },
      });
      // A CURRENT_WORK steer whose target somebody stopped is written off by whichever report reaches
      // here first, and never put back in the queue (`stopOvertookTarget`). Asked of the steer the
      // runner reports, so a runner older than this rule, which hands every unread steer back, ends
      // the same way a current one does.
      const stopped = steering?.sendIntent === 'CURRENT_WORK'
        && steering.deliveryStatus == null
        && steering.targetTurn != null
        && (dto.subtype === TURN_COMPLETE_STEER_REQUEUE || dto.status === RunStatus.FAILED)
        && await stopOvertookTarget(tx, sessionId, steering.targetTurn.seq);
      if (stopped) {
        const settled = await settleStoppedCurrentWorkSteers(
          tx,
          sessionId,
          { turnIds: [dto.turnId] },
          dto.result || CURRENT_WORK_INTERRUPTED_REASON,
        );
        return {
          applied: settled.terminalizedTurnIds.length > 0,
          steer: true,
          requeued: false,
          status: currentWord,
          failSession: false,
          retryAt: current.retryAt,
          requestsClosed: settled.requestsClosed,
        };
      }
      // `turnComplete` is retried when the response is lost. After the first successful
      // steer_requeue the SAME row is already a `message` (and may even have been leased for its
      // real execution) by the time that retry arrives, so looking only at its current kind and
      // falling through to the ordinary-turn path would ACK the requeued message without running
      // it. The subtype is a completion *operation*, not a claim that a non-steer row completed:
      // once there is no steer left to requeue, the only idempotent answer is a no-op.
      if (!steering && dto.subtype === TURN_COMPLETE_STEER_REQUEUE) {
        return {
          applied: false,
          steer: true,
          requeued: false,
          status: currentWord,
          failSession: false,
          retryAt: current.retryAt,
        };
      }
      // A steer the engine PROVABLY never read is un-filed rather than acked: it becomes the
      // ordinary message it would have been had it arrived a moment later, on the same row,
      // with the same seq and the same clientTurnId — the kind was the only thing about it that
      // was ever a matter of timing. This is the same transition turn-complete already applies
      // to a steer still PENDING when its turn ends, reached from the other direction: there,
      // because there is no longer a turn to join; here, because the runner came back and said
      // it could not join the one there was.
      //
      // Only for provable non-delivery, which is the runner's judgement to make (see
      // TURN_COMPLETE_STEER_REQUEUE): re-filing a message Codex may already have taken is how
      // one prompt gets run twice, and Codex does not de-duplicate. The runner withholds the
      // subtype for anything less certain — an abandoned lease is reported undelivered, never
      // re-filed — which is what makes this safe for an explicit CURRENT_WORK row too.
      if (steering && dto.subtype === TURN_COMPLETE_STEER_REQUEUE) {
        // Idempotent by the kind itself: the update changes one leased steer at most once. The
        // guard above is the other half of that invariant — a retry which now observes the row as
        // a message must stop here rather than settling that message as an ordinary completed turn.
        // This is also safe against the turn ending underneath it: that path only touches steers
        // that are still PENDING, and this one only a leased one.
        const requeued = await tx.conversationTurn.updateMany({
          where: { id: dto.turnId, sessionId, kind: 'steer', status: 'IN_FLIGHT' },
          data: {
            kind: 'message',
            status: 'PENDING',
            deliveredAt: null,
            leaseDeadlineAt: null,
            leaseGeneration: null,
            // The two columns only a steer may carry. A legacy row has neither and is left
            // exactly as it always was; an explicit one has to shed both, or the row shape
            // constraints reject the message it is becoming.
            ...(steering.sendIntent === 'CURRENT_WORK'
              ? { sendIntent: 'NEXT_TURN', targetTurnId: null }
              : {}),
          },
        });
        if (requeued.count > 0) {
          // The turn this message was aimed at may already have completed — the two race by
          // construction, since "there was no turn to steer" is the commonest reason to get
          // here. That completion counted the executable turns before this row became one, so
          // it may have parked the session with a message now queued behind nothing. Waking it
          // is the same transition an ordinary send makes.
          await tx.session.updateMany({
            where: { id: sessionId, ...turnStateFilter([null]), cancelRequestedAt: null },
            data: { turnState: 'QUEUED', lastTurnAt: new Date() },
          });
          // A background job's exit the engine never read is a wake turn of its own again, and a
          // wake already queued for the next turn joins it rather than opening a second one.
          await foldQueuedWakeTurnsInto(tx, sessionId, steering);
          // So is an outcome handed back to this session: the reply steer is its next-turn reply turn
          // now, still carrying it, and a reply turn already queued joins it (session-request.ts).
          await foldQueuedReplyTurnsInto(tx, sessionId, steering);
        }
        return {
          applied: requeued.count > 0,
          steer: true,
          requeued: requeued.count > 0,
          status: currentWord,
          failSession: false,
          retryAt: current.retryAt,
        };
      }
      if (steering) {
        const failedCurrentWork =
          steering.sendIntent === 'CURRENT_WORK'
          && steering.deliveryStatus !== 'ACKNOWLEDGED'
          && dto.status === RunStatus.FAILED;
        const now = new Date();
        const acked = await tx.conversationTurn.updateMany({
          where: { id: dto.turnId, sessionId, status: { not: 'ANSWERED' } },
          data: {
            status: 'ANSWERED',
            answeredAt: now,
            ...(failedCurrentWork
              ? {
                  deliveryStatus: 'FAILED',
                  deliveryFailureCode: CURRENT_WORK_RUNTIME_REJECTED,
                  deliveryFailureReason:
                    dto.result || 'The runtime rejected CURRENT_WORK before acknowledging it.',
                  deliveryTerminalAt: now,
                }
              : {}),
          },
        });
        // A steer the engine never took takes the request it carried with it (session-request.ts):
        // no engine read it, so it is UNDELIVERED — not left OPEN for the next settle to read as
        // received. A CURRENT_WORK one the engine acknowledged before whatever failed was read.
        const requestsClosed = acked.count > 0
          && dto.status === RunStatus.FAILED
          && steering.deliveryStatus !== 'ACKNOWLEDGED'
          ? await closeUnreadSteerRequests(tx, sessionId, [dto.turnId])
          : [];
        // And a reply steer the engine never took said nothing of the outcomes it carries back to this
        // session as an asker: they are let go, for the request worker to hand back again.
        if (acked.count > 0 && failedCurrentWork) {
          await releaseUnreadSteerReplies(tx, sessionId, steering.clientTurnId);
        }
        return {
          applied: acked.count > 0,
          steer: true,
          requeued: false,
          status: currentWord,
          failSession: false,
          retryAt: current.retryAt,
          requestsClosed,
        };
      }
      // A message the runner did not deliver because its Claude connection to Anthropic is in a region Anthropic does
      // not offer Claude in (docs/claude-region-check-contract.md §10). Not a failure: the run goes back in the queue
      // as a hold, QUEUED with the sentence, and the message stays queued — the same row, put back undelivered, for the
      // claim that follows the hold's release (§11) to deliver. The runner stops its engine after this report and
      // releases the run's inbox generation on the waiting status this answers, so nothing here retires it, fails a
      // task, drains a queue or bills a turn: no turn ran.
      if (dto.subtype === CLAUDE_REGION_REFUSED_SUBTYPE && completedTurn) {
        // The completion's own compare-and-set (the ACK below), so a retried report matches nothing.
        const requeued = await tx.conversationTurn.updateMany({
          where: { id: dto.turnId, sessionId, status: { not: 'ANSWERED' }, deliveredAt: { not: null } },
          data: { status: 'PENDING', deliveredAt: null, leaseDeadlineAt: null, leaseGeneration: null },
        });
        const held = requeued.count > 0
          ? await tx.session.updateMany({
              where: { id: sessionId, cancelRequestedAt: null, ...turnStateFilter(['IN_FLIGHT']) },
              data: {
                turnState: 'QUEUED',
                engineTurnActive: false,
                error: dto.error || dto.result || null,
                ...(dto.runtimeSessionId ? { runtimeSessionId: dto.runtimeSessionId } : {}),
                ...(storableBranchSha(dto.branchSha) ? { branchSha: dto.branchSha } : {}),
              },
            })
          : { count: 0 };
        const status = held.count > 0
          ? RunStatus.PENDING
          : await projectedWordOf(tx, sessionId) ?? currentWord;
        return {
          applied: requeued.count > 0,
          steer: false,
          requeued: false,
          regionHeld: held.count > 0,
          status,
          failSession: false,
          retryAt: current.retryAt,
        };
      }
      // A turn the runner stopped because a confirmed flip put its connection to Anthropic in such a region (owner
      // decision ④, §10). It ran, so it is answered and billed like any turn, and it is not replayed; but the session
      // does not fail: it rests resumable with the stopped sentence, or waits under the hold when messages are queued.
      const regionStopped = dto.subtype === CLAUDE_REGION_STOPPED_SUBTYPE;
      // An unconfirmed delivery means the runner cannot prove whether the engine received the
      // message, so auto-retrying or requeuing to PENDING could duplicate side effects. Settle
      // the turn ANSWERED and leave retrying to the user's explicit manual action.
      const deliveryUnconfirmed =
        dto.subtype === TURN_COMPLETE_DELIVERY_UNCONFIRMED
        || (dto.subtype === TURN_COMPLETE_DELIVERY_FAILED
          && Boolean(dto.result?.includes('delivery unconfirmed:') || dto.error?.includes('delivery unconfirmed:')));
      // A turn that failed mid-run (e.g. an API/content-filter error the workspace couldn't
      // recover from — the runner reports such turns as FAILED) would otherwise park at
      // AWAITING_INPUT, which is indistinguishable from an ordinary idle session: the list
      // says "Waiting for your reply" and the failure is invisible until you open the
      // session. So the run outcome settles FAILED — that IS what happened to the run, and
      // it's what the list must show. The session stays resumable, so retrying is still one
      // message away. A task-bound session additionally reclaims its task as FAILED (it
      // would otherwise sit IN_PROGRESS with nothing watching).
      let failSession = dto.status === RunStatus.FAILED && !regionStopped && !environmentEnd && !checkDiscarded;
      let settledWork = false;
      // A reserved L0 turn that cannot produce a comparison is unsettled, not a guessed task
      // failure. An ordinary failed model/shell turn retains the existing FAILED behaviour.
      const failTask = failSession && !!current.taskId && !taskAcceptanceTurn;
      // What the turn failed with. A runtime that reports its failure as the turn's error rather
      // than as a reply (Codex) has it sent on its own; an older runner puts the reply in its place,
      // which for a turn that said anything before it died is the agent's last sentence — recorded
      // as the "reason" on the session and on its task, it named something that was not a failure.
      // A failed turn sent without one is read from the turn's own events instead (failedTurnReason).
      const failureText = failSession && !dto.error
        ? await failedTurnReason(tx, sessionId, dto.turnId, dto.result)
        : dto.error || dto.result;
      // Orbit's own models stopped the turn (orbit-models-stop.ts): nothing re-sends it, and its task waits, not failed.
      const orbitStop = failSession && completedTurn?.kind === 'message' ? orbitModelsStopOf(current, failureText) : null;
      // Keep this formerly post-transaction cleanup behind the same process fence. It is
      // valid for duplicate completions too, so apply it before the idempotent ack check.
      let branchMerged = dto.branchMerged;
      let clearsMergedState = false;
      if (dto.branchMerged === false && current.mergeStatus === 'merged') {
        if (current.mergedSourceSha && (!dto.branchSha || current.mergedSourceSha === dto.branchSha)) {
          // A rebase merge can produce a different patch-id from its source commit when it
          // adapts overlapping target changes. The exact source tip proves this is still the
          // branch snapshot that was merged, so keep the successful state authoritative. A
          // missing report SHA is inconclusive (legacy runner or transient ref lookup failure),
          // so it must not erase an exact marker captured by the successful merge.
          branchMerged = true;
        } else {
          // Recorded, not written yet. This transaction gets one write of the Session row
          // (common/lock-order.ts, I3): a second one re-runs every Session foreign key and takes
          // FOR KEY SHARE on `user`, `account`, `workspace`, `runner` and `task` while holding the Session
          // FOR UPDATE — the reverse of the order a Task write takes them in. The CAS this used
          // to carry (`mergeStatus = 'merged'` at this exact `mergedSourceSha`, for this runner)
          // is the state just read under that lock and cannot move underneath it, so evaluating
          // it here is the same test.
          clearsMergedState = true;
        }
      }
      const CLEARED_MERGE_STATE = {
        mergeStatus: null,
        mergeOperationId: null,
        mergeOperationOwner: null,
        mergeError: null,
        mergedSourceSha: null,
      } as const;
      // A turn is ANSWERED because something answered it — not because the engine stopped. The
      // workspace's own reply is the only thing that can (ANSWERS_USER_TURN, the same set the
      // preview line reads), so a message turn with none of those events under it produced no
      // answer at all, whatever ended it: an engine that never came up, a `--resume` on a
      // conversation that was never opened, or the next failure nobody has enumerated yet.
      // ANSWERED consumes the person's message for good — with the attachments hanging off the
      // row — so an unanswered one goes back to PENDING and is delivered again instead.
      //
      // An interrupt is the other way a question stops being owed: somebody asked this turn to
      // stop, and re-running what they stopped is the one thing a requeue must never do. It ends
      // a turn WITHOUT answering it (which is why it is not in the set above), so it is named
      // here rather than added there. Only `message` turns are asked for a reply at all: a shell
      // turn is answered by its exit code, and a control turn is acked on delivery.
      //
      // A turn the region check stopped is answered by the stop, as an interrupted one is: never requeued (§10).
      //
      // A message from another session owes nobody words (docs/session-request-reply-contract.md): a plain
      // one asks for no reply — "no reply needed" is a common way to end one — and a request is answered
      // through session_reply, or closed NO_REPLY below once its turn settles without one (§4.1). So its
      // turn running to a normal end settles it, said or silent. Put back, it is the same words read again
      // (2026-11-01: a Codex session told "no reply needed" was handed one note three times, and its run
      // was then failed as swallowing it). One no engine turn ran (`noEngineTurnRan`, the retry below) is
      // still owed its delivery, as anyone's is.
      //
      // "Nothing billed" is the turn's own cost. A Claude completion reports the running total of its
      // process, which a resumed process starts with what it restored, so the turn's share is the
      // difference (running-totals.ts); every other engine reports its turn's own.
      const totalsBase = reportsRunningTotals(dto)
        ? await runningTotalsBase(tx, sessionId, dto, current.engineUsageTotals)
        : null;
      const turnCostUsd = totalsBase ? ownCost(dto.costUsd, totalsBase) : (dto.costUsd ?? 0);
      const noEngineTurnRan = dto.numTurns === 0 && turnCostUsd === 0;
      // Claude Code on an OpenAI key (design §5.5, D8): the gateway booked each answer's priced usage as it
      // passed, so the CLI's own figure — its guess from Anthropic's prices — is not booked again. Its totals
      // are still kept below, for the next completion to be measured from.
      const gatewayBooked = (totalsBase !== null || current.provider === ORBIT_MODELS_PROVIDER_SLUG)
        && (await gatewayBooksSpend(tx, { id: sessionId, provider: current.provider, engine: current.engine }));
      const settledByItsRun =
        completedTurn?.senderSessionId != null && dto.status === RunStatus.SUCCEEDED && !noEngineTurnRan;
      // A message a Stop overtook and the runner reports INTERRUPTED is not owed another delivery either: the Stop took
      // it down with every other message still waiting, though no engine said anything for it — the runner hands back
      // a follow-up it held for an update unrun that way (inboxPoller.handBackHeld, runner-update-drain-design.md §7.4).
      const reportedInterrupted = dto.status === RunStatus.INTERRUPTED;
      const stoppedUnrun = reportedInterrupted && completedTurn != null
        && await stopOvertookTarget(tx, sessionId, completedTurn.seq);
      const unanswered =
        !regionStopped
        && !deliveryUnconfirmed
        && !settledByItsRun
        && !orbitStop
        && !stoppedUnrun
        && completedTurn?.kind === 'message'
        && (await tx.runEvent.findFirst({
          where: {
            sessionId,
            turnId: dto.turnId,
            type: { in: [...ANSWERS_USER_TURN, RunEventType.INTERRUPT] },
          },
          select: { id: true },
        })) == null;
      // A failed, unanswered turn that never opened a runtime conversation (no runtimeSessionId
      // anywhere, nothing billed, and not explicitly marked as a non-admission failure) must not
      // advance numTurns: older runners or drivers reporting numTurns: 1 on pre-init startup
      // failure would otherwise leave (numTurns > 0, runtimeSessionId = null), which poisons the
      // session into MISSING_CONTEXT and blocks every later retry.
      const neverEstablishedRuntime =
        failSession
        && unanswered
        && !current.runtimeSessionId
        && !dto.runtimeSessionId
        && dto.admission !== false
        && turnCostUsd === 0;
      // ...and a message that is STILL unanswered after that many hand-overs is not owed another:
      // the engine is swallowing it, and putting it back on the queue is the loop this bounds
      // (2026-10-10: one dead turn redelivered 67 times in three minutes, each round starting an
      // engine turn that ended having said nothing). The count is of the deliveries themselves — the
      // `user` events the runner writes as it feeds the engine, one per hand-over, none ever removed
      // — because it is the only trace that survives a requeue: every claim overwrites `delivered_at`
      // and every put-back clears it with the lease.
      //
      // This is a net for that class, not a rule about engines: a runtime that cannot answer a
      // message must say so (its own failure, or a turn that produced nothing — the runner reports
      // both), and what reaches here is what nothing named. The budget is spent as a FAILURE of the
      // attempt rather than another requeue, and the ladder below carries the message from there.
      const deliveries = unanswered
        ? await tx.runEvent.count({
            where: { sessionId, turnId: dto.turnId, type: RunEventType.USER },
          })
        : 0;
      const swallowed = deliveries >= UNANSWERED_DELIVERY_BUDGET;
      // Decided after `failTask` above, which stays as it was: a task's work is judged by what its
      // turns report, and a delivery nobody answered is not a report about the work.
      if (swallowed) failSession = true;
      // ...and of those, the one the server can undo BY ITSELF is the turn that produced nothing
      // at all: no engine turn ran and nothing was billed for one, which is an engine that never
      // came up (`--resume` on a conversation that was never opened, a runtime refusing its own
      // flags). The person neither got an answer nor paid for one, so this is not an error to act
      // on but a pause: the same message succeeds as soon as a runtime starts, and the wait is
      // armed on the sweeper's own ladder (auto-retry.service), which is what turns it into a
      // countdown rather than a hot loop of re-spawns.
      //
      // Said as the two counters the report carries, and not as a failure subtype: a user
      // interrupt is the other way a turn ends with nothing said, and it is excluded above where
      // the requeue decision is. `numTurns` is compared against 0 exactly and never `?? 0` — a
      // runner too old to report it omits the field, and reading that omission as "produced
      // nothing" would arm a retry on every failure of every older runner.
      //
      // Never over an arm already standing: one is set by the failure this turn is repeating, it
      // is closer to firing than anything computed now, and re-deciding it here would restart the
      // countdown on every attempt — the one shape that makes a bounded ladder unbounded.
      //
      // A model turn a pool's credential ended is armed ahead of that ladder: the gateway refused the key,
      // or OpenAI said it is out of budget or refused it, or the ChatGPT account the session ran on was
      // spent or signed out, and the next claim moves the session to whatever else can run. That is
      // re-sent the moment another credential can take it, or at the first reset when none can
      // (QueueService.sharedPoolRetryAt, for a session on somebody else's pool — its keys and, for a pool
      // of somebody's own, the accounts they run too) — the account pool's "room on another member
      // re-sends now", for a pool. Decided from the credentials, not from the engine's words, and never
      // for a turn whose own credential can still run: that failure was not its. A session of the pool's
      // own owner is armed the same way, from its accounts (QueueService.loginPoolRetryAt): at once when
      // another can take it, which the next claim moves the session to, else at the first account's reset.
      const keyRetryAt =
        dto.status === RunStatus.FAILED
        // A region stop is no credential's failure: the session waits under the hold (§10, §11).
        && !regionStopped
        && !deliveryUnconfirmed
        && completedTurn?.kind === 'message'
        && current.retryAt == null
        // Only a configured provider's slug can name a pool, as in quotaRetryAt.
        && !isBuiltinProvider(current.provider, current.providerBuiltin)
          ? ((await this.queue.sharedPoolRetryAt(tx, current, new Date()))
            ?? (await this.queue.loginPoolRetryAt(tx, current, new Date())))
          : null;
      // A built-in Codex session whose account's usage limit ended the turn. Codex says so as the
      // turn's error, never as a reply, so the events path — which reads replies (`retryPlanFor`) —
      // never armed it, and the session sat FAILED for good. On Automatic — nobody picked its account
      // by hand, and its workspace leaves the account to Orbit — it moves to another of the runner's
      // accounts with room and is re-sent there at once (its thread moves with it: runner
      // codex_account_move.go); else it waits for this account's reset. A task's run too, as a Claude
      // one does (retryPlanFor): the retry this arms holds its task's failure back (retryPending
      // below), and the run goes on in its own checkout and thread rather than ending the attempt.
      //
      // A built-in Kimi session the same way, on a runner that carries its conversation to another
      // account (KIMI_ACCOUNT_MOVE_V1, runner kimi_account_move.go). Kimi's ACP answers a turn its
      // usage limit ended as an ordinary end and says nothing of why; the runner reads the limit from
      // the turn's own record and reports it as the turn's error, in the words this reads
      // (kimi_acp.go kimiFailureSentence).
      //
      // A built-in Cursor CLI session too. Cursor answers its usage limit with a sentence and an ordinary
      // end; the runner reports it as the turn's error (cursor_events.go cursorTurnFailure). No runner
      // carries a Cursor CLI conversation to another account yet (CURSOR_ACCOUNT_MOVE_V1), so it waits for
      // its account's included usage to reset (quotaRetryAt).
      //
      // Asked of the session's engine, on the runner's own sign-in for it only: a Codex, Kimi or Cursor
      // CLI session on a key or a pool spends no account of the runner's, and has none to be moved off.
      const runsOnLogin = isBuiltinProvider(current.provider, current.providerBuiltin)
        && (recordedEngine(current.engine) ?? current.provider) === current.provider;
      const usageLimitEngine = runsOnLogin && current.provider === AgentProvider.CODEX
        ? 'codex' as const
        : runsOnLogin && current.provider === AgentProvider.ANTIGRAVITY
          ? 'antigravity' as const
          : runsOnLogin && current.provider === AgentProvider.KIMI
            ? 'kimi' as const
            : runsOnLogin && current.provider === AgentProvider.CURSOR ? 'cursor' as const : null;
      const isUsageLimitFailure =
        failSession
        && !orbitStop
        && completedTurn?.kind === 'message'
        && current.retryAt == null
        && runFailureIs({ failureKind: dto.failure?.kind, error: failureText }, [RunFailureKind.USAGE_LIMIT]);
      const usageLimit: { retryAt: Date; move?: { to: string; notice: string; unpin?: boolean } } | null = isUsageLimitFailure
        ? usageLimitEngine
          ? await this.usageLimitRetry(tx, runner.id, usageLimitEngine, current, failureText!, dto.failure?.until)
          : !keyRetryAt
            ? await (async () => {
                const retryAt = await this.quotaRetryAt(tx, runner.id, current, failureText!, null, null, dto.failure?.until);
                return retryAt ? { retryAt } : null;
              })()
            : null
        : null;
      const filed = current.completedAt != null || current.archivedAt != null || current.deletedAt != null;
      // A failure of Orbit's own (a HARNESS code: the engine did not start, exited or broke its protocol, or gave no
      // reason) is re-sent once, 30 seconds later, and only when the runner measured that nothing had run in the turn
      // (`nothingRan`, else `admission`; absent, nothing is armed): sessions/harness-retry.ts. The code is the one this
      // completion records below (failureDecision) for a message turn; a check's verdict is a shell turn's and is never
      // re-sent. Where this rule decides, the ladder below does not: one retry, not five. Never an unconfirmed
      // delivery, whatever was measured: its code says the engine exited, and the message may already have been acted on.
      const harnessCode = failSession && completedTurn?.kind === 'message' && !swallowed && !orbitStop && !deliveryUnconfirmed
        ? failureCodeOf(dto, { otherwise: failureText === NO_FAILURE_REASON ? 'REASON_MISSING' : null })
        : null;
      const harnessDecides = harnessRetryDecides(harnessCode);
      const harnessArmAt = harnessDecides && current.retryAt == null
        ? harnessRetryAt({ code: harnessCode, nothingRan: dto.nothingRan ?? dto.admission, attempts: current.retryAttempts }, new Date())
        : null;
      const retryArmAt = filed ? null : keyRetryAt
        ? new Date(keyRetryAt.getTime() + Math.floor(Math.random() * QUOTA_RETRY_JITTER_MS))
        : usageLimit
          ? usageLimit.retryAt
          // The swallowed message rejoins on the ladder the requeue case below already uses — a
          // countdown instead of a hot loop — which is what makes the budget a delay rather than a
          // drop. Never over an arm already standing, for the reason that case gives.
          : swallowed && current.retryAt == null
            ? nextAutoRetryAt(current.retryAttempts, new Date())
            : harnessDecides
              ? harnessArmAt
              : unanswered && noEngineTurnRan && current.retryAt == null
                ? nextAutoRetryAt(current.retryAttempts, new Date())
                : null;
      // Idempotent ack: only the first turn-complete for this turn applies. `deliveredAt` is the
      // other half of that compare-and-set now that a completion can leave the row un-ANSWERED: a
      // turn put back in the queue is no longer out on a delivery, so a retried completion for it
      // matches nothing and cannot book a second set of numbers. A duplicate completion still
      // clears the stale merge state — that was true before this was folded into one write, and
      // it is the reason the clear cannot simply ride along with the park below. Nothing has
      // written the Session row on this path, so this IS the one write.
      //
      // A swallowed delivery is consumed rather than requeued: the engine was handed this message
      // its budget and nothing answered under any of them, so a fifth hand-over is the loop — while
      // leaving the row out on delivery would leave it nothing to claim. ANSWERED is what takes it
      // out of every queue; the transcript keeps showing the person's message unanswered, because no
      // event ever answered it, and the retry the ladder arms re-sends the words as a turn of its own.
      const ack = await tx.conversationTurn.updateMany({
        where: {
          id: dto.turnId,
          sessionId,
          status: { not: 'ANSWERED' },
          deliveredAt: { not: null },
        },
        data: unanswered && !swallowed
          ? { status: 'PENDING', deliveredAt: null, leaseDeadlineAt: null, leaseGeneration: null }
          : { status: 'ANSWERED', answeredAt: new Date() },
      });
      if (ack.count === 0) {
        if (clearsMergedState) {
          await tx.session.update({ where: { id: sessionId }, data: { ...CLEARED_MERGE_STATE } });
        }
        return { applied: false, steer: false, requeued: false, status: currentWord, failSession, retryAt: current.retryAt };
      }
      let acceptanceTaskChanged = false;
      let acceptanceTaskCompleted = false;
      let acceptanceFailed = false;
      let acceptanceUnavailable: {
        turnId: string;
        runSessionId: string;
        command: string;
        expectedExitCode: number;
        reason: string;
      } | null = null;
      let acceptanceFailureReason: string | null = null;
      let acceptanceFailure: TaskFailure | null = null;
      const finishedAt = new Date();
      let checkRetryAt: Date | null = null;
      let checkNeedsAction = false;
      const checkTaskId = currentCheck?.id ?? rerunCheck?.taskId;
      if (checkTaskId) await clearUnavailableCheck(tx, checkTaskId);
      if (currentCheck && environmentEnd) {
        checkRetryAt = acceptanceRetryAt(endReason, completedTurn!.clientTurnId, finishedAt);
        if (!checkRetryAt) {
          checkNeedsAction = true;
          const why = await openUnavailableCheck(tx, currentCheck, sessionId, dto.turnId, endReason);
          await postExecutableAcceptanceUnavailableComment(
            tx, currentCheck.id, currentCheck.acceptanceCommand, currentCheck.acceptanceExpectedExitCode, why, true,
          );
        }
      }
      // A legacy runner supplies only a code. Never infer a reason from its numeric value.
      if (currentCheck && !environmentEnd && dto.status === RunStatus.SUCCEEDED && Number.isInteger(dto.shellExitCode)) {
        const actualExitCode = dto.shellExitCode!;
        const expectedExitCode = currentCheck.acceptanceExpectedExitCode;
        const completed = deriveTaskCompletionStatus({
          completionCriterion: 'EXECUTABLE',
          acceptanceExpectedExitCode: expectedExitCode,
          executableExitCode: actualExitCode,
        });
        // FAILED remains the conservative L0 outcome when the declared command returns a
        // comparable non-matching exit code. Only the optimistic branch is criterion-derived.
        const derivedStatus = completed ?? TaskStatus.FAILED;
        // The command, expectation and pending state are repeated in the write even though their
        // row is locked: they make the compare-and-set visible in SQL and fail closed if this code
        // is ever moved away from the lock without its guard.
        const changed = await tx.task.updateMany({
          where: {
            id: currentCheck.id,
            status: { in: [...EXECUTABLE_ACCEPTANCE_PENDING_STATUSES] },
            acceptanceCommand: currentCheck.acceptanceCommand,
            acceptanceExpectedExitCode: expectedExitCode,
            completionCriterion: 'EXECUTABLE',
          },
          data: { status: derivedStatus },
        });
        if (changed.count > 0) {
          acceptanceTaskChanged = true;
          acceptanceTaskCompleted = derivedStatus === TaskStatus.DONE;
          if (derivedStatus === TaskStatus.FAILED) {
            failSession = true;
            acceptanceFailed = true;
            // The one place the two numbers are written down, and it is the session's own run
            // outcome rather than a record about the task. Diagnosis is reading the session.
            acceptanceFailureReason =
              executableAcceptanceFailureReason(actualExitCode, expectedExitCode);
            // And the project's own record of it: an exception with an assignee. Captured here but
            // opened below, past the end of this block: the comparison stays one status write and
            // no other database touch (executable-exit-code-judgment.spec.ts holds it to that, at
            // the account owner's direction), while the item is still opened in the transaction
            // that wrote the FAILED (contract §4.3 A).
            acceptanceFailure = {
              taskId: currentCheck.id,
              sessionId,
              how: 'ACCEPTANCE_EXIT_MISMATCH',
              exitCode: actualExitCode,
              expectedExitCode,
            };
          }
        }
      }
      // A result of the current declaration that cannot be compared is a transport failure, not a criterion
      // input. End the Session, but leave the Task in its existing pending state: nothing was
      // compared, so nothing may be concluded. This is an older runner omitting the exit code, or a
      // turn that never produced one.
      // Persist the human-facing signal in this same first-ACK transaction so the failure can
      // never become a silent OPEN task.
      if (currentCheck && !acceptanceTaskChanged && !environmentEnd) {
        failSession = true;
        acceptanceFailureReason = dto.status === RunStatus.SUCCEEDED
          ? ACCEPTANCE_EXIT_CODE_MISSING
          : (dto.result || 'acceptance command did not return a comparable result');
        acceptanceUnavailable = {
          turnId: dto.turnId,
          runSessionId: sessionId,
          command: currentCheck.acceptanceCommand,
          expectedExitCode: currentCheck.acceptanceExpectedExitCode,
          reason: acceptanceFailureReason,
        };
        await postExecutableAcceptanceUnavailableComment(
          tx,
          currentCheck.id,
          currentCheck.acceptanceCommand,
          currentCheck.acceptanceExpectedExitCode,
          acceptanceFailureReason,
        );
      }
      // The exception the comparison above decided on, opened here so that block reaches the
      // database exactly once. Still this transaction, so the FAILED and the project's record of
      // it commit together or not at all (contract §4.3 A).
      if (acceptanceFailure) await recordTaskFailure(tx, acceptanceFailure);
      // The round's own record (migration 1672): the code it exited with or none, the code it was queued to expect,
      // the branch SHA this completion reports, and the clipped, redacted tail of what it printed. Every reserved
      // shell turn this ACK settles gets one, compared or not. Written here, past the end of the comparison, for the
      // reason `recordTaskFailure` is: that block stays one status write and no other database touch. The task row
      // is the one locked above, so the record cannot name a task that is gone.
      if (taskAcceptanceTurn && lockedAcceptanceTask != null) {
        await recordTaskAcceptanceRound(tx, {
          ownerId: current.ownerId,
          taskId: lockedAcceptanceTask.id,
          sessionId,
          turnId: dto.turnId,
          expectedExitCode: queuedAcceptanceExpectedExitCode!,
          endReason,
          durationMs: dto.acceptanceDurationMs,
          runnerId: runner.id,
          finishedAt,
          retryAt: checkRetryAt,
          needsAction: checkNeedsAction,
          shellExitCode: dto.shellExitCode,
          shellOutput: dto.shellOutput,
          branchSha: dto.branchSha,
        });
      }
      // How the turn ended, for the turn row and the session's copy of it (docs/session-three-state-design.md
      // §4.2), and the words it ended with: see turn-outcome.ts. A steer and a withdraw settled above. Decided
      // after the acceptance comparison, whose failure is this turn's (design §12.1 W1a, W1b).
      const turnEnd = turnOutcomeOf({
        kind: completedTurn?.kind,
        status: dto.status,
        environmentEnd,
        checkDiscarded,
        regionStopped,
        swallowed,
        unanswered,
        failureError: (swallowed ? swallowedMessageError(failureText) : failureText) || 'run failed',
        acceptanceFailure: acceptanceFailureReason,
        error: dto.error,
        result: dto.result,
      });
      const turnOutcome = turnEnd?.outcome ?? null;
      // The code the failure is recorded with (the session failure reasons plan, T4, migration 2324), decided here
      // for the turn and for the session's copy alike: the server's own verdict where it made one (the check that
      // disagreed or could not be compared, the message nobody answered), else the runner's code, else REASON_MISSING
      // when nothing the runner sent or emitted said why, else UNCLASSIFIED (failureCodeOf). An acceptance verdict is
      // the server's own, so nothing the runner classified rides with it.
      const failureBody = acceptanceFailureReason ? {} : orbitStop ? { ...dto, ...orbitModelsStopFailure(orbitStop) } : dto;
      const failureDecision: FailureCodeDecision = {
        decided: orbitStop ? orbitStop : acceptanceFailed
          ? 'CHECK_MISMATCH'
          : acceptanceUnavailable
            ? (dto.status === RunStatus.SUCCEEDED ? 'RUNNER_TOO_OLD' : 'CHECK_INTERRUPTED')
            : swallowed ? 'NO_ANSWER' : null,
        // A message the engine never took off its input, which the runner names by its subtype alone: the engine's side
        // of the protocol broke. Decided here and not in `harnessCode`, so its re-send stays on the ladder.
        otherwise: dto.subtype === TURN_COMPLETE_DELIVERY_FAILED && !deliveryUnconfirmed
          ? 'ENGINE_PROTOCOL'
          : failureText === NO_FAILURE_REASON ? 'REASON_MISSING' : null,
      };
      // Beside the status the ack wrote, in its transaction and only when it won, so a retried completion
      // records nothing twice. The session's copy rides on the park below, the one Session write (I3).
      if (turnEnd) {
        await tx.conversationTurn.updateMany({
          where: { id: dto.turnId, sessionId },
          data: {
            outcome: turnEnd.outcome,
            error: turnEnd.error,
            failureCode: turnEnd.outcome === 'FAILED' ? failureCodeOf(failureBody, failureDecision) : null,
          },
        });
      }
      // And the mirror of it, for the comparison that PASSED: a code task whose acceptance held on
      // the merged tree is what the platform integrates, and the queueing happens in the same
      // transaction as the DONE so the two commit together (contract §2.3 J-T1a). Outside the
      // comparison block for the same reason `recordTaskFailure` is.
      if (acceptanceTaskCompleted && current.taskId) {
        await enqueueForDoneTask(tx, current.ownerId, current.taskId, { sessionId });
      }
      // The task a successful message turn is about, read once for the two questions the completion
      // asks of it: whether an EXECUTABLE acceptance shell turn is owed now, and whether a run of an
      // OWNER_CONFIRMED task declared its work finished and has now stopped. The second is decided
      // below `pendingExecutable` — a follow-up queued while this turn ran counts only once the
      // requeues above have run — which is why the read is hoisted out of the block that uses it
      // first.
      //
      // Only a turn the ACK above ANSWERED asks either. One it put back in the queue (`unanswered`)
      // has not finished the work it asked for: it is delivered again, and the completion that
      // answers it is the one that asks.
      const completedMessageTurn =
        completedTurn?.kind === 'message' && dto.status === RunStatus.SUCCEEDED && !unanswered
          ? completedTurn
          : null;
      const completedTask =
        completedMessageTurn && current.taskId
          ? await tx.task.findUnique({
              where: { id: current.taskId },
              select: {
                status: true,
                acceptanceCommand: true,
                acceptanceExpectedExitCode: true,
                completionCriterion: true,
              },
            })
          : null;
      // A successful model turn on a task with L0 acceptance queues exactly one existing shell
      // turn in this same transaction. The message ACK and unique clientTurnId are the idempotency
      // boundary: either both commit or neither does, so retrying /turn-complete cannot run the
      // command twice. Tasks without the pair do not enter this branch.
      //
      // The key is still looked up before it is inserted: a build that queued the round on the
      // completion that put its turn back in the queue left rounds standing for turns that were
      // not answered yet, and the answering completion met each as a unique violation that rolled
      // the whole ACK back — a 500 the runner re-posted every two seconds over a turn left
      // IN_FLIGHT (2026-09-29). Found, it is this turn's round. Not `skipDuplicates`: ON CONFLICT
      // DO NOTHING would swallow a `(session_id, seq)` conflict too, and lose the round in silence.
      // Every writer of this key holds the Session lock taken above, so nothing races the lookup.
      //
      // Not while the run is still waiting on something that will wake it (`hasPendingWakeSource`:
      // a background job, a watch, a scheduled wake-up, an armed retry, a sandbox on its way, a
      // request of its own). A run that answered "waiting for the install" is not done, and a check
      // run then judges work that has not finished (2026-12-17: exit 127, `go` not installed yet).
      // The round is queued when that wait ends instead: by the completion of the turn the wait
      // wakes, or, for a job that ends without waking anyone, by the ingest that saw it end
      // (`queueAcceptanceAfterLastWait`). Read last, so a completion of any other task pays nothing.
      const messageCheck =
        completedMessageTurn != null
        && completedTask != null
        && awaitsExecutableAcceptance(completedTask.status)
        && completedTask.completionCriterion === 'EXECUTABLE'
        && completedTask.acceptanceCommand != null
        && completedTask.acceptanceExpectedExitCode != null
        && !(await hasPendingWakeSource(tx, {
          id: sessionId,
          runningBgJobs: current.runningBgJobs,
          retryAt: retryArmAt ?? current.retryAt,
        }))
          ? { command: completedTask.acceptanceCommand, expectedExitCode: completedTask.acceptanceExpectedExitCode }
          : null;
      // And the check a discarded one owes (`rerunCheck`), keyed by the turn it replaces: one check for each result
      // discarded, so only another edit can queue another. Not when a message or another check already waits behind it:
      // the message's own completion queues the current check, and the other check is compared, or discarded, itself.
      const owedCheck = messageCheck ?? (
        rerunCheck && completedTurn && (await tx.conversationTurn.findFirst({
          where: {
            sessionId,
            seq: { gt: completedTurn.seq },
            OR: [{ kind: 'message' }, { clientTurnId: { startsWith: TASK_ACCEPTANCE_CLIENT_TURN_PREFIX } }],
          },
          select: { id: true },
        })) == null
          ? rerunCheck
          : null);
      if (owedCheck) {
        const clientTurnId = taskAcceptanceClientTurnId(completedTurn!.id, owedCheck.expectedExitCode);
        const queued = await tx.conversationTurn.findUnique({
          where: { sessionId_clientTurnId: { sessionId, clientTurnId } },
          select: { id: true },
        });
        if (queued == null) {
          // Raw SQL, never `conversationTurn.aggregate`: Prisma compiles an aggregate to a MAX
          // over an OFFSET subquery the planner cannot flatten, so it visits every turn the
          // session has (measured on a 1500-turn session: 1260 heap blocks, 1263 buffers, 1.2 s
          // cold) where `max("seq")` reads one index tuple of conversation_turn_session_id_seq_key.
          // This runs inside the transaction that queues the shell turn, so the scan is held under
          // the session's own lock — cf. QueueService.buildSession, where the same read was moved
          // for the same reason.
          const [last] = await tx.$queryRaw<Array<{ seq: number }>>`
            SELECT max("seq") AS "seq" FROM "conversation_turn" WHERE "session_id" = ${sessionId}::uuid
          `;
          await tx.conversationTurn.create({
            data: {
              sessionId,
              seq: Number(last?.seq ?? 0) + 1,
              clientTurnId,
              kind: 'shell',
              content: owedCheck.command,
              status: 'PENDING',
            },
          });
        }
      }
      // A `!`-shell turn runs on the runner, not in claude, so it must NOT advance numTurns:
      // that counter gates --resume on respawn (queue.buildSession). Counting a shell turn
      // would make a shell-first session (claude never received a message) try to --resume a
      // conversation that was never established, failing with "No conversation found".
      const turnInc =
        completedTurn?.kind === 'shell' || neverEstablishedRuntime ? 0 : (dto.numTurns ?? 1);
      // Explicit CURRENT_WORK whose exact target won the completion boundary before the engine
      // read it goes back in the queue as an ordinary next turn, exactly like the legacy sweep
      // below does for the no-intent rows it replaced. Nothing read the message, so nothing about
      // it needs preserving — and the alternative, a durable "not delivered" the sender can only
      // answer by retyping, is a worse account of what happened than simply saying it late.
      //
      // Dequeue commit is not a runtime ACK either: if its HTTP response was lost, the row is
      // IN_FLIGHT and would stay that way forever, so this boundary settles those too.
      //
      // Except after a Stop. A turn somebody stopped takes every message still waiting to be read in it
      // down with it, written off as not delivered: requeued, each would run as a turn of its own
      // straight after the Stop (owner, 2026-10-16). So does a turn that ended on its own while the
      // Stop was on its way — the message was still waiting when the person pressed it.
      let currentWorkTerminalized = 0;
      let currentWorkRequeued = 0;
      let stoppedRequestsClosed: string[] = [];
      if (
        completedTurn
        && !failSession
        && (reportedInterrupted || await stopOvertookTarget(tx, sessionId, completedTurn.seq))
      ) {
        const settled = await settleStoppedCurrentWorkSteers(
          tx,
          sessionId,
          { targetTurnIds: [completedTurn.id] },
          CURRENT_WORK_INTERRUPTED_REASON,
        );
        currentWorkTerminalized = settled.terminalizedTurnIds.length;
        stoppedRequestsClosed = settled.requestsClosed;
      } else if (completedTurn && !failSession) {
        const requeuedSteers = await requeueUnreadCurrentWorkSteers(tx, sessionId, [completedTurn.id]);
        currentWorkRequeued = requeuedSteers.length;
        // A background job's exit that missed this turn is a wake turn of its own again; a wake
        // already queued for the next turn joins it rather than opening a second one behind it. The
        // same for an outcome handed back to this session that missed it (session-request.ts).
        if (requeuedSteers.length > 0) {
          await foldRequeuedWakeTurns(tx, sessionId, requeuedSteers);
          await foldRequeuedReplyTurns(tx, sessionId, requeuedSteers);
        }
      } else if (completedTurn) {
        // A failing turn takes the session with it, and the drain below answers every queued row.
        // Requeueing into a queue about to be emptied would lose the message with nothing said;
        // the undelivered receipt is what survives that teardown.
        const terminalized = await terminalizePendingCurrentWorkSteers(tx, sessionId, {
          targetTurnIds: [completedTurn.id],
          includeInFlight: true,
          code: CURRENT_WORK_TARGET_COMPLETED,
          reason: 'The target turn completed before CURRENT_WORK could be delivered.',
        });
        currentWorkTerminalized = terminalized.terminalizedTurnIds.length;
      }
      // Rolling legacy steers keep their historical recovery: rows with no explicit intent become
      // an ordinary message. New clients never create this shape, and NEXT_TURN is born a message.
      await tx.conversationTurn.updateMany({
        where: { sessionId, kind: 'steer', status: 'PENDING', sendIntent: null },
        data: { kind: 'message' },
      });
      // A turn an older runner ended INTERRUPTED at the owner's Update Now's stop, rather than keeping it for the next
      // generation, is followed by the update's continuation (managed-runner-update-cut.ts), which the count below then
      // finds queued: the session stays RUNNING for the next generation to take it.
      if (completedTurn && !failSession && !unanswered) {
        await queueUpdateNowContinuation(tx, runner.id, sessionId, completedTurn, reportedInterrupted);
      }
      // If a follow-up arrived before this completion acquired the Session lock, the
      // current active slot passes directly to it and the inbox may deliver it next. With
      // no executable follow-up, release the slot while the runtime remains warm.
      const pendingExecutable = failSession
        ? 0
        : await tx.conversationTurn.count({
            where: {
              sessionId,
              kind: { in: ['message', 'shell'] },
              status: 'PENDING',
            },
          });
      // A failed turn under the new protocol (SESSION_RELEASE_V1) releases nothing: the session stays held, RUNNING on
      // the runner's slot while it tears its engine down, until its release report. Everything else the failure writes
      // below is written as for the old protocol; what only a release writes waits for that report.
      const releaseOwed = failSession && releasesSeparately;
      // Run now's pass covered this one turn (decision B): answered, it is spent and the slot over the limit is
      // returned. A turn put back in the queue has not been answered and keeps it.
      const overCapacityEnded = current.overCapacityTurnId != null
        && completedTurn?.id === current.overCapacityTurnId
        && !(unanswered && !swallowed);
      // A stopped engine passes no slot on: a message queued behind the stop waits for a claim, where the hold decides.
      // Nor does a turn that ran over the limit: its follow-up queues for a slot like any other message. Nor a turn that
      // ended on a runner draining for an update (runner-update-drain-design.md §7.3): its follow-up waits behind the
      // update, PENDING, and the updated runner's ordinary claim takes it. A completion without the field keeps the slot.
      const nextStatus = failSession
        ? (releaseOwed ? RunStatus.RUNNING : RunStatus.FAILED)
        : regionStopped || overCapacityEnded || dto.draining === true
          ? (pendingExecutable > 0 ? RunStatus.PENDING : RunStatus.AWAITING_INPUT)
          : statusAfterTurnCompleted(pendingExecutable > 0);
      // OWNER_CONFIRMED: a run that declared its work finished and has stopped working asks its
      // owner. This is the only place that knows the turn succeeded — the runner's turn_end event
      // carries no outcome — so the question is recorded here, in the same transaction as the
      // acknowledgement that makes it happen once. Nothing is concluded: the owner's own decision
      // is.
      //
      // Two facts decide it, and both are required. The DECLARATION (`task_request_confirmation`,
      // read here as an unspent claim) is what makes the question the run's own statement; a run
      // that never declared asks nothing, and is confirmed from the task's detail panel instead.
      // `runStoppedWorking` says the turn that just ended is the place to put it: a turn that leaves
      // a follow-up queued, a job the run started still in flight, or a wake-up it has already asked
      // for is a run that goes on by itself, and the owner would be reading a report the run went on
      // past. Asking on every successful turn instead — which is what this did before — drew cards
      // over runs that were still working, seconds apart, and over turns whose last message was a
      // question to the owner rather than a claim of completion.
      //
      // `pendingExecutable` is the count the park below is decided by, taken after the requeues
      // above, so a follow-up that arrived while this turn ran counts here too. The wake-up's read
      // and the claim's are the last two, so an ordinary completion pays for neither.
      //
      // The request's review is written beside it (docs/owner-confirmation-review-contract.md §2 D1):
      // the same transaction, so the first read after this turn already says "under review" and the
      // owner's count never lights for a moment first. It is handed to its reviewer after the commit.
      let reviewToDeliver: string | null = null;
      if (
        completedMessageTurn != null
        && completedTask != null
        && completedTask.completionCriterion === 'OWNER_CONFIRMED'
        && (OWNER_CONFIRMATION_UNSETTLED_STATUSES as readonly string[]).includes(completedTask.status)
        && !failSession
        && current.taskId
        && runStoppedWorking(
          current,
          pendingExecutable,
          await waitingScheduledWakeup(tx, sessionId),
        )
      ) {
        const claim = await unspentOwnerConfirmationClaim(tx, sessionId);
        if (claim != null) {
          const request = await recordOwnerConfirmationRequest(tx, {
            taskId: current.taskId,
            ownerId: current.ownerId,
            sessionId,
            turnId: completedMessageTurn.id,
            claimId: claim.id,
            branchSha: storableBranchSha(dto.branchSha) ?? null,
          });
          const review = await recordOwnerConfirmationReview(tx, {
            id: request.id,
            taskId: current.taskId,
            ownerId: current.ownerId,
            requestedAt: request.requestedAt,
          });
          if (review?.delivery === 'PENDING') reviewToDeliver = review.reviewId;
        }
      }
      // Settle + bill only if this is still the active turn and is not being torn down,
      // so a late/retried completion cannot resurrect a finalized session or double-bill.
      const parked = await tx.session.updateMany({
        where: {
          id: sessionId,
          cancelRequestedAt: null,
          ...turnStateFilter(['IN_FLIGHT']),
        },
        data: {
          turnState: turnStateOfWord(nextStatus),
          engineTurnActive: false,
          // On a failed turn claude is still alive (the turn errored, the process didn't
          // exit), so finalizing FAILED here would leak its runner concurrency slot — the
          // process lingers, holding a slot, until the runner restarts. Set
          // cancelRequestedAt so the next heartbeat's cancel-drain tells the runner to
          // tear that process down and reclaim the slot (mirrors reaper forceFinalize).
          ...(failSession
            ? {
                // A swallowed delivery says what the control plane watched happen rather than
                // reporting the engine's words, which for this shape are nothing: the runtime
                // released the turn without a reply. Its own sentence follows when it gave one.
                error: (acceptanceFailureReason ?? (swallowed ? swallowedMessageError(failureText) : failureText)) || 'run failed',
                // What the engine adapter classified the failure as, beside the error it wrote (design §5.1), and the
                // code decided above. An acceptance failure is the server's own verdict on the work, not the engine's:
                // no kind.
                ...runFailureColumns(failureBody, true, failureDecision),
                cancelRequestedAt: new Date(),
                // Released for the turn that failed (design §4.2), in the statement that writes FAILED. FAILED is
                // where this session stops being live, so whatever it had running goes with it
                // (CLEARED_RUNNING_WORK). This write is the reason the runner cannot do it: the drain that kills
                // those jobs reports them seconds from now, and by then this status has closed event admission on
                // them. A release owed is the release report's to write (the session is still live until then, and
                // admits that drain's reports).
                ...(releaseOwed ? {} : { finishedAt: new Date(), ...CLEARED_RUNNING_WORK }),
              }
            : {}),
          // The stopped sentence a region stop ends the turn with (§10), which the claim clears once the hold releases.
          ...(regionStopped && !failSession ? { error: dto.error || dto.result || null } : {}),
          // The outcome just written on the turn, copied for list rows (design §4.2), with whether the turn was a check
          // that could not run. A turn with none leaves the last one that had one.
          ...(turnOutcome ? { checkUnavailable: environmentEnd && !checkDiscarded } : {}),
          ...(turnOutcome ? { lastTurnOutcome: turnOutcome } : {}),
          // Live worktree state for the composer's status bar, refreshed each turn (the
          // runner reports the worktree's uncommitted diff and the exact healed base used to
          // compute it on every turn-complete). Keep both in this one write so a rebase cannot
          // leave the stored file list and its merge anchor describing different snapshots.
          isolationStatus: dto.isolationStatus ?? undefined,
          ...(changedFilesSnapshot !== undefined
            ? {
                ...(dto.baseSha !== undefined ? { baseSha: dto.baseSha } : {}),
                changedFiles: changedFilesSnapshot as unknown as Prisma.InputJsonValue,
              }
            : {}),
          ...(dto.worktreeDirty !== undefined ? { worktreeDirty: dto.worktreeDirty } : {}),
          // Whether the branch already landed in main — the turn-end snapshot an idle session
          // shows, so the bar offers "✓ In main" not a redundant Merge (older runners omit it).
          ...(branchMerged !== undefined ? { branchMerged } : {}),
          ...(dto.defaultMergeTarget !== undefined ? { mergeDefaultTarget: dto.defaultMergeTarget } : {}),
          // The worktree's actual HEAD branch → flags divergence / offers Adopt (older runners omit).
          ...(dto.worktreeBranch !== undefined ? { worktreeBranch: dto.worktreeBranch } : {}),
          // The branch tip a confirmation review is held to (0370): written when reported.
          ...(storableBranchSha(dto.branchSha) ? { branchSha: dto.branchSha } : {}),
          // The branch's commits, for the status bar's commit list: written when reported, beside its tip.
          ...branchCommitsData(dto.branchCommits),
          runtimeSessionId: dto.runtimeSessionId ?? undefined,
          lastTurnAt: new Date(),
          // The turn ended on its owner with nothing queued behind it, so the row moves to the top of their list
          // (session.listed_at, migration 1490), whoever started the turn: a wake-up's or another session's reply is
          // news too (owner 2026-11-26). FAILED and every other end move it through the session_listed_at_settle trigger.
          ...(nextStatus === RunStatus.AWAITING_INPUT ? { listedAt: new Date() } : {}),
          numTurns: { increment: turnInc },
          costUsd: { increment: gatewayBooked ? 0 : turnCostUsd },
          // The totals this turn was measured to, for the next completion to be measured from.
          ...(totalsBase ? { engineUsageTotals: bookedAfter(dto) } : {}),
          // Folded into the park for the same reason the merge-state clear is: one write, and
          // conditional on the row still being the one this turn ran on. A turn put back in the
          // queue with no arm behind it is what the "engine never came up" case used to look
          // like — the message owed an answer, sitting where nothing would deliver it.
          ...(retryArmAt ? { retryAt: retryArmAt } : {}),
          // The account it moves to, and the line the next engine start carries into the transcript
          // (the events path attaches it, as it does a pool's).
          ...(usageLimit?.move
            ? {
                ...(usageLimitEngine ? { [ACCOUNT_CHOICE[usageLimitEngine]]: usageLimit.move.to } : {}),
                ...(usageLimitEngine && usageLimit.move.unpin ? { [ACCOUNT_PINNED[usageLimitEngine]]: false } : {}),
                poolSwitchNotice: usageLimit.move.notice ?? undefined,
              }
            : {}),
          ...(acknowledgedCoordinatorContextKey
            ? { coordinatorContextAckKey: acknowledgedCoordinatorContextKey }
            : {}),
          // Folded into the park so the row is written once (I3). The park is conditional, so
          // the branch below covers the case where it matched nothing.
          ...(clearsMergedState ? CLEARED_MERGE_STATE : {}),
          ...(overCapacityEnded ? { overCapacityTurnId: null } : {}),
        },
      });
      if (parked.count === 0) {
        // Nothing was written above — an UPDATE that matches no row leaves the tuple, and its
        // xmin, exactly as it was — so this is still this transaction's first Session write. A turn that
        // ended while its session was being ended still ended, so its outcome is the session's latest too.
        if (clearsMergedState || acknowledgedCoordinatorContextKey || turnOutcome) {
          await tx.session.update({
            where: { id: sessionId },
            data: {
              ...(clearsMergedState ? CLEARED_MERGE_STATE : {}),
              ...(acknowledgedCoordinatorContextKey
                ? { coordinatorContextAckKey: acknowledgedCoordinatorContextKey }
                : {}),
              ...(turnOutcome ? { checkUnavailable: environmentEnd && !checkDiscarded } : {}),
              ...(turnOutcome ? { lastTurnOutcome: turnOutcome } : {}),
              // A failure's code rides with its copy, as on the park (migration 2324).
              ...(turnOutcome === 'FAILED' ? { failureCode: failureCodeOf(failureBody, failureDecision) } : {}),
            },
          });
        }
        return {
          applied: false,
          steer: false,
          currentWorkTerminalized,
          currentWorkRequeued,
          status: await projectedWordOf(tx, sessionId) ?? currentWord,
          failSession,
          retryAt: current.retryAt,
          requestsClosed: stoppedRequestsClosed,
        };
      }
      if (failSession && !releaseOwed) {
        await retireSessionInboxGeneration(tx, sessionId);
        // The park above wrote this session's finish, which may be the one a DONE task's identity was
        // waiting for (§10.5 O-L4 3). An item it opens is delivered after the commit with this
        // turn's own exception items.
        const settled = await settleDeliveredIdentityAfterFinish(tx, { ...current, id: sessionId });
        settledWork = settled === 'FROZEN' || settled === 'IDENTITY_UNKNOWN';
      }
      // NO_REPLY (contract §4.1): the turn has settled, the session is idle and its run goes on. Each
      // request it has read and not answered is closed with its last words — unless something will
      // still wake it, in which case it may yet answer and the request waits (session-request.ts).
      // Judged here, under the lock and in the transaction that parked it, so an answer racing this
      // completion and this judgment meet on the request row and only one of them is the outcome.
      // A retry armed is one of the wake sources: a turn a quota killed parks here, idle, with the
      // re-send of its message already on its way.
      const requestsClosed = !failSession && nextStatus === RunStatus.AWAITING_INPUT
        ? await closeUnansweredRequests(tx, {
            id: sessionId,
            runningBgJobs: current.runningBgJobs,
            runningSubagents: current.runningSubagents,
            retryAt: retryArmAt ?? current.retryAt,
            lastAssistantText: current.lastAssistantText,
          })
        : [];
      // T5 (docs/owner-confirmation-review-contract.md §4): judged where NO_REPLY is and on the same
      // condition — a confirmation request this session was handed to review, read and neither
      // recorded nor returned, with nothing left to wake it, is not going to be reviewed.
      const reviewsAbandoned = !failSession && nextStatus === RunStatus.AWAITING_INPUT
        ? await abandonUnansweredReviews(tx, {
            id: sessionId,
            runningBgJobs: current.runningBgJobs,
            runningSubagents: current.runningSubagents,
            retryAt: retryArmAt ?? current.retryAt,
          })
        : [];
      // §8 criterion 17: a turn a transient failure killed without failing the run — a quota ran out
      // and the session parked with a retry armed — was not read through. What it handed back to this
      // session as an asker is held for the retry's turn, as a failed turn's is below. A turn put back
      // in the queue (`unanswered`) keeps what it carries: its next delivery says it again.
      if (
        !failSession
        && completedTurn?.kind === 'message'
        && !unanswered
        && (retryArmAt ?? current.retryAt) != null
      ) {
        await holdTurnRepliesForRetry(tx, sessionId, completedTurn.clientTurnId);
      }
      // Per-file unified diffs to the side table (never on the session row, so the detail/
      // list payload stays small) — fetched on demand when the user opens a file's diff.
      if (dto.changedDiff !== undefined) {
        await tx.sessionDiff.upsert({
          where: { sessionId },
          create: {
            sessionId,
            patches: dto.changedDiff as unknown as Prisma.InputJsonValue,
          },
          update: {
            patches: dto.changedDiff as unknown as Prisma.InputJsonValue,
          },
        });
      }
      const usageActorId = completedTurn?.sentById ?? personOf(current) ?? current.creatorId ?? null;
      if (totalsBase && !gatewayBooked) {
        // Each model's own share of this turn; a model the turn did not use writes no row.
        const rows = Object.entries(ownModelUsage(dto.modelUsage ?? {}, totalsBase)).map(([model, mu]) => ({
          sessionId,
          actorId: usageActorId,
          model,
          inputTokens: mu.inputTokens ?? 0,
          outputTokens: mu.outputTokens ?? 0,
          cacheCreationInputTokens: mu.cacheCreationInputTokens ?? 0,
          cacheReadInputTokens: mu.cacheReadInputTokens ?? 0,
          costUsd: mu.costUSD ?? 0,
        }));
        if (rows.length > 0) await tx.llmUsage.createMany({ data: rows });
      } else if (!totalsBase && !gatewayBooked && dto.usage && current.model) {
        // Codex reports tokenUsage.last, not the resumed thread's cumulative total.
        await tx.llmUsage.create({
          data: {
            sessionId,
            actorId: usageActorId,
            model: current.model,
            inputTokens: dto.usage.input_tokens ?? 0,
            outputTokens: dto.usage.output_tokens ?? 0,
            cacheCreationInputTokens: dto.usage.cache_creation_input_tokens ?? 0,
            cacheReadInputTokens: dto.usage.cache_read_input_tokens ?? 0,
            costUsd: 0,
          },
        });
      }
      let droppedWakeups: DrainedWakeupDrop[] = [];
      if (failSession) {
        const terminalized = await terminalizePendingCurrentWorkSteers(tx, sessionId, {
          includeInFlight: true,
          code: CURRENT_WORK_SESSION_FINALIZED,
          reason: 'CURRENT_WORK was not delivered before its session turn failed.',
        });
        currentWorkTerminalized += terminalized.terminalizedTurnIds.length;
        // A Watch wake queued behind the failed turn goes with the drain below, unrun: its delivery
        // stops reading DELIVERED first (watches/watch-wake-drain.ts).
        await deadLetterQueuedWatchWakes(tx, sessionId, {
          code: 'OBSERVER_SESSION_ENDED',
          ending: 'its running turn failed',
        });
        // An exception item queued for this conversation goes the same way: taken back unrun, and —
        // because this run is over — to the account owner (projects/project-open-item.ts).
        await returnQueuedTurns(tx, sessionId, { code: 'SESSION_ENDED', ending: true });
        // And what rides on session requests (session-request.ts): the park above has already let
        // migration 0350's trigger close what the run's end closes, so a request still OPEN in the
        // queue, or on a steer the engine never confirmed, belongs to a run with a retry armed, and
        // is UNDELIVERED. Outcomes handed back to this session as an asker that it did not read
        // through — on a turn still queued or in flight, or on the turn that just failed — are held
        // for the retry's re-send when one is armed, and let go to be held for it otherwise.
        await settleUnrunSessionRequests(tx, sessionId, {
          code: 'SESSION_ENDED',
          closesRequests: true,
          retryArmed: (retryArmAt ?? current.retryAt) != null,
          failedTurnKey: completedTurn?.clientTurnId,
        });
        // And a wakeup filed onto a `bg-wake:` turn queued behind the failed one, which the drain below
        // answers unrun: held for the retry armed above or dropped, and taken out of its loop's runs
        // (wake-turn-withdraw.ts).
        droppedWakeups = await settleUnrunWakeTurns(tx, sessionId, { drained: true });
        // Drain queued turns so nothing can be leased after the session ends. A turn HELD for its
        // translation is never leased and stays as it is (DRAIN_SKIPS_HELD).
        await tx.conversationTurn.updateMany({
          where: { sessionId, status: { notIn: DRAIN_SKIPS_HELD } },
          data: { status: 'ANSWERED', answeredAt: new Date() },
        });
      }
      let taskReclaimed = false;
      // A run with a retry armed has not ended — the same session goes on in seconds or at the
      // quota's reset — so the task is told nothing yet, as the coordinator is not
      // (attempt-ended-unsettled). A failure comment here read as "re-run this task" beside a run
      // already resuming. Once the retries are spent the failing turn comes back with none armed.
      const retryPending = (retryArmAt ?? current.retryAt) != null;
      // An Agent check whose run is over without its verdict (projects/criterion-check-ended.ts):
      // its turn failed with no retry armed, or it parked idle with nothing left to wake it.
      const checksSettled = failSession
        ? (retryPending ? [] : await settleChecksOfEndedRun(tx, { sessionId, taskId: current.taskId },
          `its run failed: ${failureText || 'run failed'}`))
        : nextStatus === RunStatus.AWAITING_INPUT
          ? await settleChecksOfEndedRun(tx, { sessionId, taskId: current.taskId },
            `its run stopped without calling ${CRITERION_CHECK_REPORT_TOOL}`,
            {
              runningBgJobs: current.runningBgJobs,
              runningSubagents: current.runningSubagents,
              retryAt: retryArmAt ?? current.retryAt,
            })
          : [];
      // A release owed tells the task at the release (releaseTaskAfterFailedTurn): a task with a session still held is
      // not reclaimed (reclaimStalledTask), and the hold is one.
      if (failTask && !retryPending && !releaseOwed && orbitStop) {
        taskReclaimed = await reclaimStalledTask(tx, current.taskId!);
      } else if (failTask && !retryPending && !releaseOwed) {
        // Surface the abandoned task for a human, and open its project's exception item in this same
        // transaction (contract §4.3 B).
        taskReclaimed = await reclaimStalledTask(tx, current.taskId!, TaskStatus.FAILED, {
          sessionId,
          how: 'RUN_FAILED',
          error: failureText || 'run failed',
        });
        await postRunFailureComment(tx, current.taskId!, sessionId, failureText || 'run failed');
      }
      taskReclaimed = taskReclaimed || acceptanceTaskChanged;
      // Last, because it reads which turns are still live and everything above is what settled
      // them. A tool call whose turn just ended can never be answered — the poll loop that would
      // have consumed the answer ran inside it — so the approval stops being a question here, on
      // that fact, rather than on how long it has been waiting.
      await reapApprovalsOfEndedTurns(tx, sessionId);
      return {
        applied: true,
        steer: false,
        requeued: false,
        currentWorkTerminalized,
        currentWorkRequeued,
        status: nextStatus,
        // A follow-up the overflow turn left queued waits for a claim: the runner is woken below.
        overCapacityRequeued: overCapacityEnded && nextStatus === RunStatus.PENDING,
        failSession,
        // What the STATUS below announces beside FAILED: a usage limit this turn armed is a retry
        // on its way, and the clients draw Retrying rather than Failed. The one retry of an Orbit fault too.
        retryAt: usageLimit?.retryAt ?? (retryArmAt === harnessArmAt ? harnessArmAt : null) ?? current.retryAt,
        taskReclaimed,
        taskId: current.taskId,
        taskOwnerId: current.ownerId,
        taskCompleted: acceptanceTaskCompleted,
        acceptanceFailed,
        acceptanceUnavailable,
        checkNeedsAction,
        requestsClosed: [...stoppedRequestsClosed, ...requestsClosed],
        reviewToDeliver,
        reviewsAbandoned,
        repairCheck: repairCheckAfter(current, true, dto.status === RunStatus.SUCCEEDED),
        droppedWakeups,
        checksSettled,
        settledWork,
        releaseOwed,
      };
    }, loggedRetry(this.logger, 'runnerApi.turnComplete', {
      transaction: {
        timeout: TURN_COMPLETE_TRANSACTION_TIMEOUT_MS,
        maxWait: TURN_COMPLETE_TRANSACTION_TIMEOUT_MS,
      },
    }));
    // What a turn reports must not hold the turn. The runner re-posts a 5xx with no ceiling and the
    // session takes nothing else until this answers, so a report the database refuses (a count past
    // its column, twice now: 0347, 0473) is a queue standing still behind a finished turn. A 4xx
    // would not end that: the runner would drop the completion and, when the turn's lease ran out, be
    // handed the turn and run it again, at the model's cost, every time. So it settles once more on
    // what decides the turn alone. A fault that says nothing about the request (a conflict its
    // retries did not absorb, the database failing, an answer some layer already gave) goes on as it
    // always did: the re-post carries the whole report.
    const finalized = await settle(dto).catch((error: unknown) => {
      const { family } = classifyTransactionFault(error);
      if (family === 'TRANSIENT' || family === 'RESOURCE' || family === 'ANSWERED') throw error;
      this.logger.warn(`turn ${dto.turnId} of session ${sessionId} settles without its reports: ${faultLine(error)}`);
      return settle(settlingFields(dto));
    });
    // The completion says its runner drains for an update (runner-update-drain-design.md §7.3): recorded where the
    // heartbeat records it, so a session this put back in the queue reads runner_updating before the runner is answered,
    // not after its next heartbeat.
    if (dto.draining === true) await this.recordRunnerDraining(runner.id);
    // A setconfig's mode, recorded or put down to whoever picked it: the clients read the mode and its changes off
    // the session, and nothing else announces it — the turn was answered on delivery, so its completion is not applied.
    if (setConfigModeRecorded) this.realtime.publishSessionUpdated(sessionId);
    // A message refused for the region went back in the queue with its session (§10): no turn ended, so nothing a
    // turn's end hands over is owed. The row and its queue changed, and the runner's slot is free for another session.
    if ('regionHeld' in finalized) {
      if (finalized.applied) {
        this.realtime.publishSessionUpdated(sessionId);
        this.realtime.publishQueuedTurnsChanged(sessionId);
      }
      if (finalized.regionHeld) this.queue.notifySessionQueued(runner.id);
      return { ok: true, status: finalized.status };
    }
    // A coordinator's handoff note turn that ended (projects/coordinator-handoff.service.ts): a success
    // runs the coordinator replacement, which the runner — blocked on this reply — must not wait for,
    // so it is settled off the response path. Any other turn of the session is a read that finds
    // no WRITING handoff and stops.
    // What the turn's end says of the account it spent (§6.3): a failure to the rules, a completed turn as the account
    // working. After the commit, awaited so the next dispatch reads it; it logs its own failure.
    if (finalized.applied && !finalized.steer && 'failSession' in finalized) {
      await this.accountHealth?.afterRunEnd(sessionId, {
        failed: finalized.failSession === true,
        turnCompleted: !finalized.failSession,
        until: dto.failure?.until ?? null,
      });
    }
    if (finalized.applied && !finalized.steer && this.coordinatorHandoffs) {
      void this.coordinatorHandoffs.afterTurn(sessionId, dto.turnId, dto.status).catch((error) => this.logger.warn(
        `coordinator handoff after turn ${dto.turnId} of ${sessionId} failed: `
        + `${error instanceof Error ? error.message : error}`,
      ));
    }
    if (finalized.applied && !finalized.steer && this.landingCandidates) {
      const reason = 'failSession' in finalized && finalized.failSession ? 'CRASH' : 'NO_TOOL_CALL';
      void this.landingCandidates.handleSessionEnded(sessionId, reason).catch((error) => this.logger.warn(
        `landing candidate afterTurn for ${sessionId} failed: `
        + `${error instanceof Error ? error.message : error}`,
      ));
    }
    // The review this completion recorded, handed to its reviewer after the commit (§2 D2); and the
    // ones this completion found it had been handed and dropped, whose cards are the owner's now (T5).
    if ('reviewToDeliver' in finalized && finalized.reviewToDeliver) {
      await this.confirmationReviews?.deliver(finalized.reviewToDeliver).catch((error) => this.logger.warn(
        `confirmation review ${finalized.reviewToDeliver} was not delivered: `
        + `${error instanceof Error ? error.message : error}`,
      ));
    }
    if ('checksSettled' in finalized) {
      await reprojectAfterSettledChecks(this.prisma, finalized.checksSettled, this.logger);
    }
    if ('reviewsAbandoned' in finalized && finalized.reviewsAbandoned?.length) {
      const ownerId = finalized.taskOwnerId;
      this.confirmationReviews?.publishMoved(
        finalized.reviewsAbandoned.map((moved) => ({ ...moved, ownerId })),
      );
    }
    // The outcomes this completion wrote — NO_REPLY as a turn settled, UNDELIVERED as a steer failed —
    // handed back to the sessions that asked. After the commit and outside it: a hand-off writes the
    // ASKER's conversation, under the asker's lock, and holding this session's lock while waiting for
    // that one is how two sessions asking each other would deadlock. One lost here — a crash between
    // the two — is handed off by the worker's next pass, which looks for exactly that
    // (session-request.worker.ts).
    if ('requestsClosed' in finalized && finalized.requestsClosed && finalized.requestsClosed.length > 0) {
      await this.sessionRequests?.handOffQuietly(finalized.requestsClosed);
    }
    // The immediate completion edge for a task the comparison above just settled DONE. The ACK
    // transaction is authoritative and idempotent: only its first compare-and-set reports
    // taskCompleted. A process crash here loses latency, not work, because the periodic READY
    // sweep observes the same dependency watermark.
    if (
      'taskCompleted' in finalized
      && finalized.taskCompleted
      && finalized.taskOwnerId
      && finalized.taskId
    ) {
      await this.tasks?.dispatchDependentsAfterCompletion(
        finalized.taskOwnerId,
        finalized.taskId,
      ).catch((error) => this.logger.warn(
        `successor dispatch after executable completion ${finalized.taskId} failed: `
        + `${error instanceof Error ? error.message : error}`,
      ));
      // A task that is done answers whatever exception was open about it (contract §4.2).
      await this.openItems?.resolveByFact([finalized.taskId]);
    } else if (
      'taskCompleted' in finalized
      && finalized.applied
      && finalized.status === RunStatus.AWAITING_INPUT
      && finalized.taskOwnerId
      && finalized.taskId
    ) {
      // §12.15 P-M1: a DONE written by another door while this work session was still in its turn
      // (an evidence CONFIRM, the owner's Confirm done) could not end it then; its park asks now.
      // Nothing for a task that is not DONE or a session with more to do (`endIdleWorkOfDoneTask`).
      await this.tasks?.requestEndOfIdleWork(finalized.taskOwnerId, finalized.taskId);
    }
    // The exception half of that same edge. `taskCompleted` is true only for a DERIVED DONE, so
    // three real endings reach nothing above: an acceptance code that disagreed and derived FAILED,
    // a reserved acceptance turn whose result could not be compared at all (the task stays open and
    // the session does not), and an ordinary task turn that failed and reclaimed its task. All
    // three are this transaction ENDING the session, which is exactly what `failSession` says, and
    // what an attempt ending with its task unsettled means. Nothing is decided here: the producer
    // behind this door re-reads what committed and owes the coordinator nothing for a task that
    // settled after all.
    // §12.15 P-M1: the failed turn ended the last work session of a DONE task whose route was left to
    // this finish; the DONE edge runs again on what is now decided (the 60 s sweep asks the same).
    if ('settledWork' in finalized && finalized.settledWork && finalized.taskId && finalized.taskOwnerId) {
      await this.tasks?.dispatchDependentsOfSettledWork(finalized.taskOwnerId, finalized.taskId).catch((error) =>
        this.logger.warn(`dependents of task ${finalized.taskId} not dispatched after its work settled: ${
          error instanceof Error ? error.message : error}`));
    }
    if ('checkNeedsAction' in finalized && finalized.checkNeedsAction && finalized.taskId) {
      await this.openItems?.deliverForTasks([finalized.taskId]);
      this.realtime.publishTaskChanged(sessionId, finalized.taskId);
    }
    let deferredToReplacement = false;
    if (
      finalized.applied
      && !finalized.steer
      && finalized.failSession
      && 'taskId' in finalized
      && finalized.taskId
    ) {
      await this.tasks?.deliverTaskExceptionsAfterCommit(finalized.taskId)
        .catch((error) => this.logger.warn(
          `task exception delivery after turn completion ${finalized.taskId} failed: `
          + `${error instanceof Error ? error.message : error}`,
        ));
      // The exception item that same transaction opened, handed to whoever is responsible for it
      // (contract §4.4 X-D4 1).
      await this.openItems?.deliverForTasks([finalized.taskId]);
      // Outside a project there is no coordinator item: hand the failure to the session that created the task.
      if (this.sessions) {
        if ('acceptanceFailed' in finalized && finalized.acceptanceFailed) {
          await deliverAcceptanceFailureToCreator(this.prisma, this.sessions, finalized.taskId)
            .catch((error) => this.logger.warn(
              `acceptance failure of task ${finalized.taskId} not handed to its creating session: `
              + `${error instanceof Error ? error.message : error}`,
            ));
        } else if ('acceptanceUnavailable' in finalized && finalized.acceptanceUnavailable) {
          await deliverAcceptanceFailureToCreator(this.prisma, this.sessions, finalized.taskId, {
            unavailable: finalized.acceptanceUnavailable,
          }).catch((error) => this.logger.warn(
            `unavailable acceptance of task ${finalized.taskId} not handed to its creating session: `
            + `${error instanceof Error ? error.message : error}`,
          ));
        } else if (!finalized.retryAt && !('releaseOwed' in finalized && finalized.releaseOwed)) {
          const delivered = await deliverRunFailureToCreator(
            this.prisma, this.sessions, finalized.taskId, sessionId, { deferToReplacement: Boolean(this.tasks) },
          ).catch((error) => {
            this.logger.warn(
              `task failure of ${finalized.taskId} not handed to its creating session: `
              + `${error instanceof Error ? error.message : error}`,
            );
            return 'SKIPPED' as const;
          });
          deferredToReplacement = delivered === 'DEFERRED';
        }
      }
      // §12.5 W7: a failed landing this session held, handed back by the finish its failed turn wrote (TURN_FAILED);
      // a MAIN line's item names no task, so the task's delivery above does not find it.
      await this.openItems?.offerLandingFixesTo(sessionId);
    }
    // A task run its account refused at admission is replaced at once (§7.3), off the response path: the runner is
    // blocked on this reply, and the replacement is a whole dispatch. When creator delivery was deferred for a
    // replacement candidate, notify the creator only if the replacement did not start.
    if (finalized.applied && !finalized.steer && 'failSession' in finalized && finalized.failSession === true) {
      this.replaceRefusedRun(
        sessionId,
        deferredToReplacement && 'taskId' in finalized ? finalized.taskId : null,
      );
    }
    // TURN_END events are flushed before /turn-complete, so their control summary can still see
    // RUNNING. Publish the committed row for every applied non-steer completion; task-bound
    // summaries carry taskId and clear the running overlay without waiting for reconciliation.
    if (finalized.applied && !finalized.steer) {
      if ('overCapacityRequeued' in finalized && finalized.overCapacityRequeued) this.queue.notifySessionQueued(runner.id);
      // The turn's reply, registered to go back to the session's Feishu chain (docs/feishu-bot-design.md §7.5): after
      // the commit, one statement of its own, a failure only logged — the turn never waits on Feishu nor fails for it
      // (§1.3 item 6). A worker on any replica sends it (feishu/feishu-outbox.ts).
      if ('taskOwnerId' in finalized && finalized.taskOwnerId) {
        await registerFeishuReply(this.prisma, this.logger, { sessionId, ownerId: finalized.taskOwnerId, turnId: dto.turnId });
        // The same for a session of a DingTalk chat (docs/design/dingtalk-bot.md §6; dingtalk/dingtalk-outbox.ts sends it).
        await registerDingTalkReply(this.prisma, this.logger, { sessionId, ownerId: finalized.taskOwnerId, turnId: dto.turnId });
      }
      // A turn of this conversation has ended, which is where anything a project still owes it is
      // handed over — including what was recorded while it was busy, and what the door that recorded
      // it never got to deliver (contract §4.4 X-D4 3).
      await this.openItems?.deliverOwedTo(sessionId);
      // O-T2 (§10.6): a work session of a project's task finished a turn — its agent may just have
      // pushed — so the project's tasks waiting to be seen on the line are looked at again. After
      // this commit, in a transaction of its own; it never raises.
      if ('taskId' in finalized && finalized.taskId) await this.observeAfterWorkTurn(sessionId, finalized.taskId);
      // And the evidence revisions that waited for it while it was paused: a coordinator whose turn
      // ended is back, and a paused one is left alone (projects/coordinator-evidence-queue.service.ts).
      await this.tasks?.deliverLooksFinishedOwedTo?.(sessionId);
      await this.coordinatorFacts?.deliverOwedTo(sessionId);
      await this.evidenceQueue?.deliverOwedTo(sessionId);
      await this.evidenceReviews?.deliverOwedTo(sessionId);
      await this.evidenceReviews?.deliverSendBacksOwedTo(sessionId);
      await this.confirmationReviews?.deliverOwedTo(sessionId);
      // And the confirmation reviews it was to be handed whose delivery a crash cut off between their
      // commit and the hand-off (docs/owner-confirmation-review-contract.md §2 D5).
      await this.confirmationReviews?.deliverPendingFor(sessionId).catch((error) => this.logger.warn(
        `pending confirmation reviews of ${sessionId} were not delivered: `
        + `${error instanceof Error ? error.message : error}`,
      ));
      // And a task's run that this turn left with nothing to do and its task still owed something:
      // nothing else tells its coordinator so (projects/task-run-stopped.producer.ts).
      if (
        !finalized.failSession
        && finalized.status === RunStatus.AWAITING_INPUT
        && 'taskId' in finalized
        && finalized.taskId
        && dto.turnId
      ) {
        await this.tasks?.deliverRunStoppedAfterCommit(sessionId, { turnId: dto.turnId });
      }
      this.realtime.publishSessionUpdated(sessionId);
      // T5: this turn's numbers, events and tool calls are committed now, so its spend is a fact.
      // A steer settles only its own row and books no turn, cost or tool call.
      await this.attemptBudgets?.meterQuietly(sessionId, new Date());
      // And the rolling recap (sessions/recap.ts) may fold the turn that just committed into the
      // session's one-line summary. Off the response path in both halves — the due check is two
      // reads and the pass may wait on a model — because a list line is cosmetic and the runner
      // is blocked on this reply. A settle inside the two-minute window asks again when it closes;
      // a session's LAST settle does not come through here at all (RealtimeService.publish), and a
      // turn the engine started itself ends in the event ingest instead (`events`).
      void this.recapAfterTurn(sessionId);
      // And a merge recovery may be owed a check now that this turn has ended — off the response
      // path as well, for the same reason (SessionsService.checkAfterRepairTurn).
      if ('repairCheck' in finalized && finalized.repairCheck) {
        void this.checkRecoveryAfterTurn(sessionId, finalized.repairCheck, new Date());
      }
    }
    if (
      'taskReclaimed' in finalized
      && finalized.taskReclaimed
      && finalized.taskId
    ) {
      this.realtime.publishTaskChanged(sessionId, finalized.taskId);
    }
    // Either way the queued tail changed: a message left it as an undelivered receipt, or
    // re-entered it as the next turn. The waking is already unconditional at the end of a
    // completion, so a requeued row needs nothing beyond being seen.
    if (
      ('currentWorkTerminalized' in finalized && (finalized.currentWorkTerminalized ?? 0) > 0)
      || ('currentWorkRequeued' in finalized && (finalized.currentWorkRequeued ?? 0) > 0)
    ) {
      this.realtime.publishQueuedTurnsChanged(sessionId);
    }
    if (finalized.steer) {
      // Nothing about the session changed, so nothing about it is announced. The queue view
      // did change — a steer left it — and the clients read that from the durable list.
      if (finalized.applied) this.realtime.publishQueuedTurnsChanged(sessionId);
      // A requeued steer is an executable turn again, and nothing else is going to come
      // looking for it: the completion that would normally wake the inbox has either already
      // happened or is about to find this row on its own.
      if (finalized.requeued) this.realtime.notifyInbox(sessionId);
      return { ok: true, status: finalized.status };
    }
    if (finalized.failSession) {
      // The one-shot wakeups the failure dropped with its session, no retry armed: their owner is told,
      // once, now that the drop has committed (contract §4).
      signalDrainedWakeups(this.push, this.logger, finalized.droppedWakeups ?? []);
      // Only announce the terminal status if this call actually finalized the session
      // (a late/duplicate turn-complete for an already-ended session is a no-op). A release owed announces it at the
      // release report: the session is still held, and its turn's end was announced as any turn's is.
      if (finalized.applied) {
        // The failure also asked the runner to tear the process down (cancelRequestedAt), which its heartbeat
        // hands over: over the runner link, the next one is told so.
        this.realtime.markRunnerChanged(runner.id);
      }
      if (finalized.applied && !('releaseOwed' in finalized && finalized.releaseOwed)) {
        this.realtime.publish(sessionId, {
          seq: Number.MAX_SAFE_INTEGER,
          type: RunEventType.STATUS,
          ts: new Date().toISOString(),
          // `final` still fires with a retry armed: it means "this turn is over" — the clients
          // tear down the in-flight turn on it, and a half-streamed bubble left mid-air is
          // wrong whether or not the run resumes in 30 seconds. `retryAt` is what says the
          // FAILED beside it is not yet the outcome: publish() reads it to hold the settlement
          // announcement, and the clients read the same field off the row to draw Retrying.
          // Null once the retries are spent, and AutoRetryService.disarm publishes the real one.
          payload: {
            status: RunStatus.FAILED,
            final: true,
            ...(finalized.retryAt ? { retryAt: finalized.retryAt.toISOString() } : {}),
          },
        });
      }
      return { ok: true, status: finalized.status };
    }
    // RUNNING means the already-held slot passes to a queued follow-up. AWAITING_INPUT
    // still wakes control turns (reload/diff/end), while executable messages remain gated
    // until a future claim changes the Session back to RUNNING.
    this.realtime.notifyInbox(sessionId);
    // PENDING here is a turn the region check stopped with a message queued behind it (§10): its slot is free too.
    if (finalized.applied && (finalized.status === RunStatus.AWAITING_INPUT || finalized.status === RunStatus.PENDING)) {
      // A runner slot just became available; hint this runner to claim at once instead of
      // leaving unrelated PENDING sessions to its next heartbeat. Only this runner is hinted:
      // a session elsewhere in a batch or tree this slot also counted against learns of it at
      // its own runner's next heartbeat.
      this.queue.notifySessionQueued(runner.id);
    }
    return { ok: true, status: finalized.status };
  }

  /**
   * O-T2 (§10.6): queue an observation of the project whose task this work session's turn belongs to,
   * when that project has tasks waiting to be observed. Read after the turn committed; logged and
   * never raised, because the turn is answered either way and the next trigger asks again.
   */
  private async observeAfterWorkTurn(sessionId: string, taskId: string): Promise<void> {
    try {
      const session = await this.prisma.session.findUnique({
        where: { id: sessionId },
        select: { startsTaskWork: true, task: { select: { id: true, projectId: true } } },
      });
      if (!session?.startsTaskWork || session.task?.id !== taskId || !session.task.projectId) return;
      await queueLandingObservationAfterCommit(this.prisma, { projectId: session.task.projectId, trigger: 'TURN_COMPLETE' });
    } catch (error) {
      this.logger.warn(`observation after a turn of ${sessionId} not queued: ${(error as Error)?.message ?? error}`);
    }
  }

  /**
   * Ask for a rolling recap after a completed turn, without waiting for one: a pass now when one is
   * due, one when the two-minute window closes when that is all that stands in the way (recap.ts,
   * recapAfterSettle). A throttled settle never takes a queue slot, and the pass re-reads both the
   * window and the cursor on its own — a race costs one skipped run, never a wrong recap. NEVER
   * rejects and is never awaited: a recap is cosmetic, and the settle that asked for it has already
   * answered the runner by the time this runs.
   */
  /** What reply-translation.ts writes with and publishes on. */
  private translationDeps(): TranslationDeps {
    return {
      db: this.prisma as unknown as TranslationDeps['db'],
      publish: (sessionId, event) => this.realtime.publish(sessionId, event),
      approvalEvent: (approval) => approvalRequestEvent(approval, new Date().toISOString()),
    };
  }

  private async recapAfterTurn(sessionId: string): Promise<void> {
    await recapAfterSettle({
      db: this.prisma,
      sessionId,
      // A pass writes after this settle has already published, so it publishes its own summary.
      onWritten: () => this.realtime.publishSessionUpdated(sessionId),
    });
  }

  /**
   * After a settled turn (or a finalize that ended one): a repair session's turn ended, so its
   * parent's merge recovery is checked again; and this session's own turn ended, so a check a repair
   * turn left waiting for it is taken up. `endedAt` is when the turn ended. NEVER rejects and is never
   * awaited, like recapAfterTurn: the runner has already been answered, and a check that could not be
   * queued is logged — the owner's Check again is still there.
   */
  private async checkRecoveryAfterTurn(sessionId: string, check: RepairCheckAfter, endedAt: Date): Promise<void> {
    // First the merge this session asked for of itself during the turn: it is what the session wanted
    // done, and a recovery check queued ahead of it would leave it nothing to queue.
    if (check.merge) {
      try {
        await this.sessions?.mergeAfterOwnTurn(sessionId, check.merge === 'QUEUE');
      } catch (error) {
        this.logger.warn(`the merge ${sessionId} asked for during its turn was not queued: `
          + `${error instanceof Error ? error.message : error}`);
      }
    }
    const checks: Array<[string, Date | null]> = [];
    if (check.parentSessionId) checks.push([check.parentSessionId, endedAt]);
    if (check.owesCheck) checks.push([sessionId, null]);
    for (const [id, turnEndedAt] of checks) {
      try {
        await this.sessions?.checkAfterRepairTurn(id, turnEndedAt);
      } catch (error) {
        this.logger.warn(`merge recovery check of ${id} after a turn of ${sessionId} was not queued: `
          + `${error instanceof Error ? error.message : error}`);
      }
    }
    await settleQueuedCommit(this.prisma, sessionId).catch((error) => this.logger.warn(
      `the commit of ${sessionId}'s queued merge was not settled: ${error instanceof Error ? error.message : error}`));
  }

  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/events')
  @HttpCode(202)
  async events(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() batch: RunEventBatch,
    @CurrentRunnerLink() link?: RunnerLinkContext,
    @Headers(RUNNER_CAPABILITIES_HEADER) capabilities?: string | string[],
  ) {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    if (link) return this.linkEvents(runner, sessionId, batch, link, parseRunnerCapabilities(capabilities) ?? []);
    const leaseOwner = parseLeaseGeneration(batch?.leaseOwner);
    // Sanitized here, at the edge, so nothing downstream can carry a byte Postgres refuses:
    // every write below — run_event.payload, the denormalized preview columns — is
    // derived from this array, and one NUL in one tool_result used to fail the batch and wedge
    // the session's stream behind it for good. See strip-nul.ts.
    // tool_output is normalized after sanitization: besides bounding its transient payload, this
    // replaces the runner's top-level monotonic seq with the live-only seq 0 sentinel (retaining
    // it as payload.snapshotSeq for snapshot ordering). An older client that ignores the unknown
    // event therefore cannot advance its durable resume cursor past an event we never store.
    const events = stripNul(batch?.events ?? []).map(normalizeToolOutputEvent).map(withoutEnvValuesInToolUse);
    await this.ingestEvents(runner, sessionId, leaseOwner, events);
    return { ok: true };
  }

  /**
   * A batch of durable events over the runner link (docs/runner-link-design.md §5.8, §6.6; link-events.ts), stored by
   * the ingest HTTPS uses with two differences:
   *
   *   - an event the server will not store fails on its own. A tombstone holds its seq and the answer names it in
   *     `rejected`, while the events after it are stored as usual, so the session's events stay numbered without a
   *     hole and the answer's `durableSeq` covers the whole batch;
   *   - it is stored once per seq with everything derived from it, so a batch sent again, or two copies of it on two
   *     backends, write no row twice (ingestEvents). A batch found stored is answered as it was the first time: the
   *     same durableSeq, and the same `rejected`, read back from its tombstones.
   *
   * The answer is what the gateway's EventAck says. An event is refused for what readLinkEventBatch finds in it, or
   * because the database refuses one of its values (storeLinkEvents). Any other failure fails the batch as it does over
   * HTTPS: the session closed, the lease lost, the database unavailable, a fault in the ingest itself. Nothing is
   * tombstoned for such a failure, because it is not the event's own.
   *
   * A session closed with a retry armed, or revived and waiting for its runner's claim, is refused as one that will be
   * open again (SESSION_CLOSED_REVIVABLE, link-events.ts) to a runner that declares it reads that refusal
   * (LINK_EVENTS_REVIVABLE_CAPABILITY): it keeps the session's events in its spool, and the revived session's
   * supervisor sends them first. Any other runner is refused as before, and drops them.
   */
  private async linkEvents(
    runner: { id: string },
    sessionId: string,
    batch: unknown,
    link: RunnerLinkContext,
    capabilities: readonly string[] = [],
  ): Promise<LinkEventsAnswer> {
    // The process the link token was minted for: the connection is its, whatever the body says.
    const leaseOwner = parseLeaseGeneration(link.leaseOwner, 'leaseOwner');
    const { events, tombstones, firstSeq, lastSeq } = readLinkEventBatch(batch);
    let stored: { unstorable: LinkTombstone[]; alreadyStored: number };
    try {
      stored = await this.storeLinkEvents(runner, sessionId, leaseOwner, events, tombstones);
    } catch (error) {
      if (error instanceof ConflictException && capabilities.includes(LINK_EVENTS_REVIVABLE_CAPABILITY)
        && await sessionRevivable(this.prisma, sessionId)) {
        throw new ConflictException({ code: SESSION_CLOSED_REVIVABLE, message: error.message, retryable: false });
      }
      throw error;
    }
    const { unstorable, alreadyStored } = stored;
    if (alreadyStored === 0 && tombstones.length + unstorable.length === 0) return { ok: true, durableSeq: lastSeq, rejected: [] };
    // What the session's tombstones say of the batch's seqs, whichever delivery wrote them.
    const rejected = (await this.prisma.runEvent.findMany({
      where: { sessionId, seq: { gte: firstSeq, lte: lastSeq }, type: TOMBSTONE_EVENT_TYPE },
      orderBy: { seq: 'asc' },
      select: { seq: true, payload: true },
    })).map(rejectionOf);
    if (alreadyStored === 0) {
      this.logger.warn(`session ${sessionId}: ${rejected.length} event(s) refused over the runner link and held by tombstones: `
        + rejected.slice(0, 10).map((r) => `seq ${r.seq} ${r.code}`).join(', ')
        + (rejected.length > 10 ? ', …' : ''));
    }
    return { ok: true, durableSeq: lastSeq, rejected };
  }

  /**
   * Stores link events with the tombstones of those already refused. When the database refuses a value of one of them,
   * the events are stored in halves, and those halves in halves, until the one it refuses is found and tombstoned
   * (EVENT_UNSTORABLE). Storing a batch in parts is what a runner does anyway when it flushes a batch in pieces, and
   * every part is the same ingest, stored once per seq. Returns the events tombstoned that way, and how many of the
   * batch's seqs were found already stored.
   */
  private async storeLinkEvents(
    runner: { id: string },
    sessionId: string,
    leaseOwner: string | null,
    events: NormalizedRunEvent[],
    tombstones: LinkTombstone[],
  ): Promise<{ unstorable: LinkTombstone[]; alreadyStored: number }> {
    try {
      const { alreadyStored } = await this.ingestEvents(runner, sessionId, leaseOwner, events, { tombstones });
      return { unstorable: [], alreadyStored };
    } catch (error) {
      const sqlState = events.length > 0 ? refusedValueState(error) : null;
      if (sqlState === null) throw error;
      if (events.length === 1) {
        const refused = unstorableTombstone(events[0], sqlState);
        const { alreadyStored } = await this.ingestEvents(runner, sessionId, leaseOwner, [], { tombstones: [...tombstones, refused] });
        return { unstorable: [refused], alreadyStored };
      }
    }
    const half = Math.ceil(events.length / 2);
    const first = await this.storeLinkEvents(runner, sessionId, leaseOwner, events.slice(0, half), tombstones);
    const rest = await this.storeLinkEvents(runner, sessionId, leaseOwner, events.slice(half), []);
    return { unstorable: [...first.unstorable, ...rest.unstorable], alreadyStored: first.alreadyStored + rest.alreadyStored };
  }

  /**
   * POST /runner/link/events (RunnerLinkEventsController): the link gateway's merged call, the event batches it
   * collected from any of its connections, stored in ONE transaction instead of one each (docs/runner-link-design.md
   * §6.6, §6.7; link-events.ts). Each batch is taken as `linkEvents` takes it alone, by the same ingest, and answered
   * alike. What the call shares is everything around that ingest:
   *
   *   - the runners: each connection admitted as RunnerAuthGuard admits a link call, every runner the call names read
   *     in one statement (admitLinkCallConnections);
   *   - the sessions: all of them locked in one statement, sorted by id, under lockSessionLeaseOwner's fence
   *     (lockLinkCallSessions), and their rows and stored seqs read in one statement each;
   *   - their writes: every batch's collected cards and launch rows read back, each in one statement
   *     (readBackCallToolCalls), every session's one write in one statement for each set of columns written
   *     (writeCallSessions), and their run_event rows in one statement once every batch has built them, before the
   *     tool-call read-back, which reads the calls from them. Alone a batch
   *     issues one or more of each, and in a merged call each one was a round trip the transaction waited on the
   *     apiserver's event loop for: task C2b measured 72% of a merged transaction's time spent so;
   *   - the other replicas' notice of each batch, every one of them in one statement of its own once the transaction
   *     has committed, and before the call is answered (§6.7). Sent by the transaction, a NOTIFY made its COMMIT take
   *     PostgreSQL's one notification-queue lock and hold it through its WAL flush, so every merged call committed one
   *     at a time, and one that queued past LINK_CALL_LOCK_TIMEOUT_MS rolled back at its COMMIT and sent every batch
   *     alone (task C2b). A process that dies between the commit and the notice never answers the call; the gateway
   *     then sends the call again, to another apiserver (it is idempotent), or fails each batch to its runner, which
   *     sends it again: either way an ingest finds the batch's seqs stored and announces them again (restated).
   *
   * A batch the call cannot take as the events route would is answered `sendAlone`, and so is one whose ingest fails:
   * the transaction is run again without it, at most LINK_CALL_RERUNS times, and past that every batch left is sent
   * alone. So is every batch of a call its transaction's own timeouts cut short. The gateway forwards such a batch to
   * the events route on its own, which refuses or stores it exactly as it always has, tombstones and EVENT_UNSTORABLE
   * included. Nothing of a batch answered `sendAlone` was written. When one of the statements written for every batch
   * fails, which cannot say whose rows it refused, the next run has each batch write its own, as alone, so that the
   * batch is found as above.
   */
  async ingestLinkEventCall(call: LinkEventCall, publicKey: KeyObject): Promise<LinkEventCallAnswer> {
    const results: LinkEventCallResult[] = call.batches.map(() => ({ sendAlone: true }));
    // Each batch as linkEvents reads it, before the database is asked anything. One that names no session, or is not a
    // batch of events, is sent alone, to be refused there; so is every batch of a session after its first, which the
    // gateway never sends while the first is out, and which must not be stored ahead of it.
    let candidates: LinkCallBatch[] = [];
    const named = new Set<string>();
    call.batches.forEach((batch, index) => {
      let sessionId: string;
      try {
        sessionId = toUuid(batch.sessionId);
      } catch {
        return;
      }
      if (named.has(sessionId)) return;
      named.add(sessionId);
      let read: LinkEventBatch;
      try {
        read = readLinkEventBatch(batch);
      } catch {
        return;
      }
      candidates.push({ index, connection: batch.connection, sessionId, read });
    });
    // Whether each batch writes its own rows, as alone, rather than the call every batch's at once: from the run after
    // one of the call's own statements failed, which cannot say whose rows it refused.
    let writeEach = false;
    // One run of the call's transaction: what of the call it took, and when it began to hold its sessions.
    const instance = this.realtime.instance;
    const ingestCall = async (tx: Prisma.TransactionClient) => {
      const ingested: Array<{ batch: LinkCallBatch; outcome: IngestOutcome; coordinator: boolean }> = [];
      const runEvents: Prisma.RunEventCreateManyInput[] | undefined = writeEach ? undefined : [];
      // It holds every session of the call, so what it would wait on, and any statement of it that runs long, is cut
      // short, and the call sends every batch alone instead.
      await tx.$queryRaw`
        SELECT set_config('lock_timeout', ${`${LINK_CALL_LOCK_TIMEOUT_MS}ms`}, true),
               set_config('statement_timeout', ${`${LINK_CALL_STATEMENT_TIMEOUT_MS}ms`}, true)
      `;
      // A connection RunnerAuthGuard would refuse sends its batches alone, where it refuses them.
      const connections = await admitLinkCallConnections(tx, publicKey, call.connections, new Date());
      const admitted = candidates.flatMap((batch) => {
        const connection = connections[batch.connection];
        if (!connection) return [];
        let leaseOwner: string | null;
        try {
          leaseOwner = parseLeaseGeneration(connection.leaseOwner, 'leaseOwner');
        } catch {
          return [];
        }
        return [{ batch, runnerId: connection.runnerId, leaseOwner }];
      });
      if (admitted.length === 0) return { ingested, lockedAt: null };
      const lockedAt = performance.now();
      const locked = await this.lockLinkCallSessions(tx, admitted.map(({ batch, runnerId, leaseOwner }) => ({
        sessionId: batch.sessionId,
        runnerId,
        leaseOwner,
      })));
      // Sent alone: a session another writer holds (it waits for it there), one that is not this runner's or that
      // another process leases, and a landing — each refused there as it always was.
      const fenced = admitted.filter(({ batch }) => {
        const lock = locked.get(batch.sessionId);
        return lock !== undefined && lock.leaseOwnerMatches && !lock.landing;
      });
      const rows = fenced.length === 0
        ? []
        : await tx.session.findMany({
            where: { id: { in: fenced.map(({ batch }) => batch.sessionId) } },
            select: { id: true, ...INGEST_SESSION_SELECT },
          });
      const sessions = new Map(rows.map(({ id, ...session }) => [id, session as IngestSessionRow]));
      // A session no longer open is refused there too, before anything is written.
      const open = fenced
        .filter(({ batch }) => isHeld(sessions.get(batch.sessionId)!))
        .sort((x, y) => (x.batch.sessionId < y.batch.sessionId ? -1 : x.batch.sessionId > y.batch.sessionId ? 1 : 0));
      const stored = await storedLinkCallSeqs(tx, open.map(({ batch }) => ({
        sessionId: batch.sessionId,
        firstSeq: batch.read.firstSeq,
        lastSeq: batch.read.lastSeq,
      })));
      // Each batch is ingested as linkEvents ingests it alone, every batch in step: each to its tool-call read-back, which
      // the call issues for all of them at once, then each to its Session write, the same, then each to its end. Writing
      // each its own, a batch goes to its end at once.
      const steps = open.map(({ batch, runnerId, leaseOwner }) => ({
        batch,
        steps: this.ingestSteps(
          tx,
          { id: runnerId },
          batch.sessionId,
          leaseOwner,
          batch.read.events,
          { tombstones: batch.read.tombstones },
          { tx, session: sessions.get(batch.sessionId)!, stored: stored.get(batch.sessionId)!, runEvents },
        ),
      }));
      // Anything but the call's own failure is the batch's, a value the database refuses among it: the call is run again
      // without it.
      const advance = async (batch: LinkCallBatch, ingest: IngestSteps, reads?: ToolCallReads) => {
        try {
          return await ingest.next(reads);
        } catch (error) {
          if (linkCallFault(error)) throw error;
          throw new LinkCallBatchFailed(batch, error);
        }
      };
      // A statement of the call's own names no batch: the call is run again with each batch writing its own.
      const callWrite = async (write: () => Promise<unknown>) => {
        try {
          await write();
        } catch (error) {
          if (linkCallFault(error)) throw error;
          throw new LinkCallBatchFailed(null, error);
        }
      };
      const outcomes = new Map<LinkCallBatch, IngestOutcome>();
      const atTools: Array<{ batch: LinkCallBatch; ingest: IngestSteps; lookups: ToolCallLookups }> = [];
      for (const { batch, steps: ingest } of steps) {
        const step = await advance(batch, ingest);
        if (step.done) outcomes.set(batch, step.value);
        else if (step.value.step === 'tools') atTools.push({ batch, ingest, lookups: step.value.lookups });
        else throw new Error(`session ${batch.sessionId}: its ingest handed over its Session write before its tool calls`);
      }
      // Every session's run_event rows in one statement, session by session as the ingests built them, before the
      // tool-call read-back, which reads the calls from run_event (readBackCallToolCalls), as a batch alone
      // has stored its events by then. Every ingest has built all of its rows by its tools step, and every session
      // they belong to is held (rank 60 after rank 30).
      if (runEvents) {
        await callWrite(() => chunkedCreateMany((data) => tx.runEvent.createMany({ data, skipDuplicates: true }), runEvents as never[]));
      }
      let reads: ToolCallReads[] = [];
      if (atTools.length > 0) await callWrite(async () => (reads = await readBackCallToolCalls(tx, atTools.map((at) => at.lookups))));
      const atSession: Array<{ batch: LinkCallBatch; ingest: IngestSteps; data: Prisma.SessionUpdateInput }> = [];
      for (const [i, { batch, ingest }] of atTools.entries()) {
        const step = await advance(batch, ingest, reads[i]);
        if (step.done) outcomes.set(batch, step.value);
        else if (step.value.step === 'session') atSession.push({ batch, ingest, data: step.value.data });
        else throw new Error(`session ${batch.sessionId}: its ingest handed over its tool calls twice`);
      }
      if (atSession.length > 0) {
        await callWrite(() => writeCallSessions(tx, atSession.map(({ batch, data }) => ({ sessionId: batch.sessionId, data }))));
      }
      for (const { batch, ingest } of atSession) {
        const step = await advance(batch, ingest);
        if (!step.done) throw new Error(`session ${batch.sessionId}: its ingest handed over a write after its Session write`);
        outcomes.set(batch, step.value);
      }
      for (const { batch } of steps) {
        ingested.push({ batch, outcome: outcomes.get(batch)!, coordinator: locked.get(batch.sessionId)!.coordinator });
      }
      return { ingested, lockedAt };
    };
    let heldMs = 0;
    for (let run = 0; candidates.length > 0 && run <= LINK_CALL_RERUNS; run += 1) {
      try {
        const committed = await withTransactionRetry(this.prisma, ingestCall, loggedRetry(this.logger, 'runnerApi.linkEvents', {
          transaction: { timeout: LINK_CALL_TRANSACTION_TIMEOUT_MS, maxWait: LINK_CALL_TRANSACTION_TIMEOUT_MS },
        }));
        heldMs = committed.lockedAt === null ? 0 : Math.round(performance.now() - committed.lockedAt);
        // The other replicas hear of each batch once it has committed, of what was stored while the session is open:
        // what publishBatch tells them after an ingest of its own, every batch's in one statement, before the call is
        // answered. One that fails fails the call, once the rest is announced: every batch is then forwarded alone,
        // finds its seqs stored, and is announced again (restated).
        const told = this.realtime.sendNotices(committed.ingested.flatMap(({ batch, outcome }) => (
          isHeld(outcome.session)
            ? this.realtime.batchNotices(batch.sessionId, outcome.events.filter((e) => !isNoiseSystemEvent(e)), outcome.sessionUpdated, outcome.restated)
            : []
        ))).then(() => null, (error: unknown) => error);
        for (const { batch, outcome, coordinator } of committed.ingested) {
          await this.announceIngest(batch.sessionId, outcome, { coordinator });
          results[batch.index] = await this.linkCallAnswer(batch, outcome);
        }
        const untold = await told;
        if (untold !== null) {
          this.logger.error(`a merged runner link call of ${committed.ingested.length} batches committed, and the other apiservers could not be `
            + `told of it (${(untold as Error)?.message ?? String(untold)}); failing the call, so that every batch is sent alone and announced again`);
          throw untold;
        }
        break;
      } catch (error) {
        if (error instanceof LinkCallBatchFailed) {
          const { evidence } = classifyTransactionFault(error.failure);
          if (error.batch === null) {
            this.logger.warn(`a statement of a merged runner link call of ${candidates.length} batches, written for all of them, `
              + `failed (${refusedValueState(error.failure) ?? evidence ?? 'no SQLSTATE'}); run again with each batch writing its own`);
            writeEach = true;
            continue;
          }
          this.logger.warn(`session ${error.batch.sessionId}: its batch failed inside a merged runner link call `
            + `(${refusedValueState(error.failure) ?? evidence ?? 'no SQLSTATE'}); sent alone, the other `
            + `${candidates.length - 1} run again without it`);
          candidates = candidates.filter((batch) => batch !== error.batch);
          continue;
        }
        if (!linkCallCutShort(error)) throw error;
        this.logger.warn(`a merged runner link call of ${candidates.length} batches was cut short by its own lock or `
          + 'statement timeout: every batch sent alone');
        break;
      }
    }
    return { results, heldMs };
  }

  /** What a batch a merged link call stored is answered with: what linkEvents answers it with alone. */
  private async linkCallAnswer(batch: LinkCallBatch, outcome: IngestOutcome): Promise<LinkEventsAnswer> {
    const { firstSeq, lastSeq, tombstones } = batch.read;
    if (outcome.alreadyStored === 0 && tombstones.length === 0) return { ok: true, durableSeq: lastSeq, rejected: [] };
    // What the session's tombstones say of the batch's seqs, whichever delivery wrote them.
    const rejected = (await this.prisma.runEvent.findMany({
      where: { sessionId: batch.sessionId, seq: { gte: firstSeq, lte: lastSeq }, type: TOMBSTONE_EVENT_TYPE },
      orderBy: { seq: 'asc' },
      select: { seq: true, payload: true },
    })).map(rejectionOf);
    if (outcome.alreadyStored === 0) {
      this.logger.warn(`session ${batch.sessionId}: ${rejected.length} event(s) refused over the runner link and held by tombstones: `
        + rejected.slice(0, 10).map((r) => `seq ${r.seq} ${r.code}`).join(', ')
        + (rejected.length > 10 ? ', …' : ''));
    }
    return { ok: true, durableSeq: lastSeq, rejected };
  }

  /**
   * Stores one batch of a session's events and derives the session's state from them: the one ingest of both doors,
   * HTTPS (`events`) and the runner link (`linkEvents`). A link batch also carries the tombstones of the events it
   * refused, and is stored once per seq with everything derived from it (`link`). Says how many of the batch's seqs
   * were already stored.
   */
  private async ingestEvents(
    runner: { id: string },
    sessionId: string,
    leaseOwner: string | null,
    batch: NormalizedRunEvent[],
    link?: { tombstones: readonly LinkTombstone[] },
  ): Promise<IngestOutcome> {
    // Retried whole. This is the durable event batch, and it is the clearest case for a retry there
    // is: every write in it is already idempotent (`run_event` by `(sessionId, seq)` with
    // skipDuplicates, the cards a returned call collects by tool_use id, the running sets by set semantics),
    // `durable` and `events` are derived from the request body on every attempt, and the ONE
    // Session write is accumulated from a row re-read under its lock on every attempt. The live
    // broadcast below is outside the loop, so a retried batch is published once, after the attempt
    // that committed.
    const ingest = (tx: Prisma.TransactionClient) => ingestAlone(this.ingestSteps(tx, runner, sessionId, leaseOwner, batch, link));
    const eventOutcome = await withTransactionRetry(this.prisma, ingest, loggedRetry(this.logger, 'runnerApi.events', { transaction: { timeout: EVENTS_INGEST_TRANSACTION_TIMEOUT_MS, maxWait: EVENTS_INGEST_TRANSACTION_TIMEOUT_MS } }));
    await this.announceIngest(sessionId, eventOutcome);
    return eventOutcome;
  }

  /**
   * One batch's ingest in `tx` (ingestEvents), as steps. On its own it issues every write itself and never yields.
   *
   * Inside a merged link call (`merged`, ingestLinkEventCall) it is the same ingest in the call's transaction: the call
   * has locked the session under the same fence and read its row and stored seqs, and it announces the batch once it
   * has committed. A call that collects its batches' writes (MergedIngest.runEvents) is handed this batch's tool-call
   * read-back, and answers with what is read back, and then its one Session write: it issues each for every batch
   * at once, and resumes each batch once they are written.
   */
  private ingestSteps(
    tx: Prisma.TransactionClient,
    runner: { id: string },
    sessionId: string,
    leaseOwner: string | null,
    batch: NormalizedRunEvent[],
    link?: { tombstones: readonly LinkTombstone[] },
    merged?: MergedIngest,
  ): IngestSteps {
    const ingest = async function* (this: RunnerApiController): IngestSteps {
      // Take the Session lock before any event-side write. Besides fencing stale runner
      // processes, a consistent lock order prevents event writes from racing a takeover
      // outside the transaction and later deadlocking when they touch Session. A merged call
      // took it, with every other session of the call, before any of them was written.
      if (!merged) await this.lockSessionLeaseOwner(tx, sessionId, runner.id, leaseOwner);
      // A link batch is stored once per seq, and so is everything derived from it: an event whose seq the session
      // already holds is left out before anything is written, tool calls and session state included. That covers a
      // batch sent again after its answer was lost, and a copy of it another backend took while this one waited for
      // the lock above. Read after the lock, so such a copy sees the rows the first committed. Over HTTPS a batch is
      // taken whole, as it always was.
      const stored = merged ? merged.stored : link ? await this.storedSeqs(tx, sessionId, batch, link.tombstones) : new Set<number>();
      const events = stored.size > 0 ? batch.filter((e) => !stored.has(e.seq)) : batch;
      // What of the batch an earlier delivery stored and the replicas read back: announced again, as its delivery may
      // not have lived to announce it (RestatedSeqs).
      const restatedSeqs = stored.size > 0
        ? batch.filter((e) => stored.has(e.seq) && !NON_REPLAYABLE_EVENT_TYPES.includes(e.type) && !isNoiseSystemEvent(e)).map((e) => e.seq)
        : [];
      const restated = restatedSeqs.length > 0
        ? { from: Math.min(...restatedSeqs), to: Math.max(...restatedSeqs) }
        : null;
      const tombstones = link ? link.tombstones.filter((t) => !stored.has(t.seq)) : [];
      // What was left out is the same event sent again, or another at its seq, which nothing will store: that one is
      // logged and counted once the batch commits (run-event-seq-conflicts.ts). Over HTTPS it is found by the insert.
      let seqConflicts = stored.size > 0
        ? await runEventSeqConflicts(tx, sessionId, batch.filter((e) => stored.has(e.seq)
          && !NON_REPLAYABLE_EVENT_TYPES.includes(e.type) && !isNoiseSystemEvent(e)))
        : [];
      // Persist idempotently — RunEvent has @@unique([sessionId, seq]) + skipDuplicates.
      // text_delta / thinking_delta are streaming-animation increments: broadcast them
      // live (below) but DON'T persist them — the full reply is durably saved as the
      // trailing `assistant` / `thinking` event, so replay/refresh still shows complete
      // text without piling up rows. background_output is the live tail of a background
      // shell's file, and tool_output is the current output snapshot of an in-flight foreground
      // shell — same deal (ephemeral animation; their durable records are background_task / the
      // final tool_result respectively). The shared deny-list also fences control-plane nudges such
      // as approvals/resync if a newer or misbehaving runner ever sends one through this generic
      // event ingress; the read paths use the same list for rolling-deployment history compatibility.
      const durable = events.filter((e) => !NON_REPLAYABLE_EVENT_TYPES.includes(e.type));
      const session = merged
        ? merged.session
        : await tx.session.findUniqueOrThrow({ where: { id: sessionId }, select: INGEST_SESSION_SELECT });
      // The owner fence alone is insufficient when the same runner process
      // survives a control-plane terminal transition. Reject before every event-
      // derived write, including empty and streaming-only batches. The runner drains
      // a task-failure tail through a bounded send barrier before terminalizing it.
      if (!isHeld(session)) {
        throw new ConflictException('session is no longer open');
      }
      // ONE write of this Session row, accumulated here and issued once at the end
      // (common/lock-order.ts, I3). It used to be up to eight — a telemetry write, a runtime-id
      // fill, the preview denormalisation and one per background/sub-agent id — and every write
      // after the first re-ran EVERY Session foreign key, because PostgreSQL only skips the
      // re-check when the row it is replacing was not written by the current transaction. Those
      // re-checks took FOR KEY SHARE on `user`, `workspace`, `runner` and `task` while this
      // transaction held the Session FOR UPDATE, which is the exact reverse of the order a Task
      // write takes them in, and it is the third edge of the 2026-08-21 05:47:43 cycle. Written
      // once, this transaction's lock set is the Session row and its own child rows, and nothing
      // else. `lock-order.pg.spec.ts` reads those locks, and `account`'s, out of pg_locks to keep it that way.
      const sessionData: Prisma.SessionUpdateInput = {};
      const coordinatorContextBoundarySeq = durable.reduce((latest, event) => {
        if (event.type !== RunEventType.SYSTEM) return latest;
        const payload = event.payload as {
          subtype?: unknown;
          compactMetadata?: unknown;
        } | null;
        const subtype = String(payload?.subtype ?? '');
        return (COORDINATOR_CONTEXT_BOUNDARY_SUBTYPES.has(subtype)
          || payload?.compactMetadata != null)
          ? Math.max(latest, event.seq)
          : latest;
      }, 0);
      if (coordinatorContextBoundarySeq > session.coordinatorContextEpoch) {
        // Event seq is monotonic and createMany is retry-idempotent. Taking max rather than
        // incrementing means replaying the same compaction batch cannot create a fresh epoch and
        // force another unnecessary coordinator injection.
        sessionData.coordinatorContextEpoch = coordinatorContextBoundarySeq;
        sessionData.coordinatorContextAckKey = null;
      }
      // What the person wrote, for each user turn in this batch. Read before the events are stored:
      // it is where their words end in the runner's echo, so whatever delivery appended is recorded
      // beside the echo as the control plane's own (control-plane-note.ts) — and the preview below
      // takes it over the echo for the same reason.
      const userTurnIds = [...new Set(durable.flatMap((event) =>
        event.type === RunEventType.USER && event.turnId ? [event.turnId] : [],
      ))];
      const userTurns = userTurnIds.length > 0
        ? await tx.conversationTurn.findMany({
            where: { sessionId, id: { in: userTurnIds } },
            select: {
              id: true, content: true, clientTurnId: true, senderSessionId: true,
              externalSenderSource: true, externalSenderName: true, quotedMessage: true,
              displayPrompt: true, translationState: true, translationLang: true,
              senderClient: true, senderClientDetail: true,
            },
          })
        : [];
      const authoredUserText = new Map(userTurns.map((turn) => [turn.id, turn.content]));
      // Settings › Translation: what the owner wrote, for a turn delivered in English. The echo is the
      // English (and `authoredUserText` stays it, since that is where the delivered words end); the row
      // previews the owner's own words.
      const ownerUserText = new Map(userTurns.map((turn) => [turn.id, turn.displayPrompt ?? turn.content]));
      const userTurnById = new Map(userTurns.map((turn) => [turn.id, turn]));
      // The cards those turns are drawn as rather than as the owner's own message — an exception
      // item's delivery, the owner's answer handed to the coordinator, a fact the coordinator is told
      // or the answer to a criteria proposal, a task run's brief, a project's start, a confirmation
      // review or its return, another session's message, the outcomes of this session's requests —
      // read by the function
      // the queue reads them with (sessions/turn-cards.ts), so a card a queued turn was drawn as is
      // the card its echo is stored with. A batch of ordinary messages costs one indexed read.
      const turnCards = await readTurnCards(
        tx,
        {
          id: sessionId,
          ownerId: session.ownerId,
          taskId: session.taskId,
          runSource: session.runSource,
          promptByOrbit: session.promptByOrbit,
        },
        userTurns,
      );
      for (const e of durable) {
        if (e.type !== RunEventType.USER) continue;
        e.payload = withControlPlaneNote(
          e.payload,
          e.turnId ? authoredUserText.get(e.turnId) : undefined,
        );
        const cards = e.turnId ? turnCards.get(e.turnId) : undefined;
        e.payload = withOpenItemDelivery(e.payload, cards?.openItemDelivery ?? null);
        e.payload = withOwnerAnswer(e.payload, cards?.ownerAnswer ?? null);
        e.payload = withCoordinatorDelivery(e.payload, cards?.coordinatorDelivery ?? null);
        e.payload = withTaskStart(e.payload, cards?.taskStart ?? null);
        e.payload = withProjectStarted(e.payload, cards?.projectStarted ?? null);
        delete e.payload.runQuestion;
        if (cards?.runQuestion) e.payload.runQuestion = cards.runQuestion;
        e.payload = withConfirmationReviewRequest(e.payload, cards?.confirmationReviewRequest ?? null);
        e.payload = withConfirmationReturn(e.payload, cards?.confirmationReturn ?? null);
        e.payload = withConfirmationAnswers(e.payload, cards?.confirmationAnswers ?? null);
        for (const field of ['runNotice', 'evidenceReview', 'evidenceSendBack', 'taskFailure', 'sessionOpening', 'scheduledRun', 'repliedTo'] as const) {
          e.payload = withTurnCard(e.payload, field, cards?.[field] ?? null);
        }
        e.payload = withSessionMessage(e.payload, cards?.sessionMessage ?? null);
        e.payload = withSessionReplies(e.payload, cards?.sessionReplies ?? null);
        e.payload = withExternalSender(e.payload, cards?.externalSender ?? null);
        // The owner's original beside the English the engine was given (@orbit/shared TurnTranslation).
        // Only the turn row says so: whatever a runner put under the key is dropped.
        delete e.payload.translation;
        const translation = e.turnId ? turnTranslationOf(userTurnById.get(e.turnId) ?? {}) : undefined;
        if (translation) e.payload.translation = translation;
        const sentTurn = e.turnId ? userTurnById.get(e.turnId) : undefined;
        e.payload = withSentFrom(
          e.payload,
          sentTurn ? sentFromOf(sentTurn, cards?.sessionMessage, cards?.externalSender) : null,
        );
        // That Orbit wrote the turn (orbit-message.ts `orbitMessageOf`), as the queue says it while the
        // turn waits (`authoredByOrbit`): a client draws it as Orbit's line rather than the reader's
        // bubble when no card or line of its own knows it. Only the turn's key says so: whatever a
        // runner put under the key is dropped.
        delete e.payload.authoredByOrbit;
        if (
          typeof e.payload.text === 'string'
          && sentTurn
          && orbitMessageOf(sentTurn, cards, { id: sessionId, promptByOrbit: session.promptByOrbit })
        ) {
          e.payload.authoredByOrbit = true;
        }
      }
      // The stored pixel size of each image a message or reply shows (2335), so a client reserves its space before the
      // bytes arrive (attachments/event-image-sizes.ts). One read, only for a batch naming an attachment.
      await addEventImageSizes(tx, session.ownerId, durable);
      // A free model's failure from a runner too old to say so (free-model-unavailable.ts).
      markFreeModelFailures(durable, session);
      // And a stop of Orbit's own models, with its code (orbit-models-stop.ts).
      markOrbitModelsStops(durable, session);
      // A move between account-pool members is said on the first engine start after it — the first
      // event from a process holding the new member's key. It rides on the runner's own event
      // because the runner numbers this session's events: a row written here would take the seq its
      // next event is about to use, and skipDuplicates would silently drop that event instead.
      if (session.poolSwitchNotice) {
        const start = durable.find((e) => e.type === RunEventType.SYSTEM
          && ['init', 'resumed'].includes(String(e.payload?.subtype)));
        if (start) {
          start.payload = { ...start.payload, notice: session.poolSwitchNotice, noticeKind: 'pool-member-switched' };
          sessionData.poolSwitchNotice = null;
        }
      }
      // A cut its runner's own stop marked (interrupt runner_restart) while the owner's Update Now of its Orbit Cloud
      // container was stopping it is the update's, and is stored as the update's (managed-runner-update-cut.ts): the
      // next generation is handed the turn back as the update's continuation. A plain read of the mapping, only for a
      // batch holding such a cut.
      await markUpdateNowCuts(tx, runner.id, durable, new Date());
      if (durable.length > 0) {
        // Where the runner's events become run_event rows, and the reason the per-token progress
        // pings stop costing 868 MB/day: `isNoiseSystemEvent` decides here whether a row is worth
        // storing. run_event holds durable events and a ping is not one (system-noise.ts); the
        // live broadcast and the read paths' notNoiseSql apply the same noise test.
        //
        // `max(seq)` stays safe. It is load-bearing — the queue and the reclaim path both rebuild
        // the runner's event counter from it (runner-go: `seq := job.MaxSeq + 1`) — and a drop
        // leaves it BELOW what the dead process had counted to. The slots it fell behind by were
        // never stored, so a runner resuming at max+1 re-uses empty ones and `skipDuplicates`
        // has nothing to swallow. A batch that is nothing but pings stores nothing at all
        // (chunkedCreateMany's loop does not run on an empty list). A merged link call inserts
        // the rows built here itself, every session's in one statement (MergedIngest.runEvents).
        const storable = durable.filter((e) => !isNoiseSystemEvent(e));
        const rows = storable.map((e) => ({
          sessionId,
          seq: e.seq,
          type: e.type,
          payload: e.payload as Prisma.InputJsonValue,
          turnId: e.turnId ?? null,
          createdAt: new Date(e.ts),
          ingestedByRunnerId: runner.id,
          ingestedUnderLeaseGeneration: leaseOwner,
        }));
        if (merged?.runEvents) merged.runEvents.push(...rows);
        else {
          const inserted = await chunkedCreateMany(
            (data) => tx.runEvent.createMany({ data, skipDuplicates: true }),
            rows as never[],
          );
          // Over HTTPS a batch is taken whole: a row skipped here is the same event sent again, or another at its seq.
          if (!link && inserted !== null && inserted < rows.length) {
            seqConflicts = await runEventSeqConflicts(tx, sessionId, storable);
          }
        }
        // Persisted conversation/background activity is liveness. Session-level system events
        // are different: every reclaimed idle session emits init/resumed when its runner restarts,
        // and counting that handshake would move every waiting session to "now" and scramble the
        // recency sort. OPEN deliberately includes PENDING because a buffered tail from the prior
        // turn may arrive after a concurrent send moved AWAITING_INPUT -> PENDING.
        // `status IN (OPEN)` was the other half of this write's old WHERE clause; it is the
        // condition already asserted above off the same locked read.
        if (hasSessionActivity(durable) && session.cancelRequestedAt == null) {
          sessionData.lastTurnAt = new Date();
        }
      }
      // The seqs of the events a link batch refused (linkEvents): a tombstone holds each one, written with the events
      // around it and as idempotently, so a batch sent again finds it there. It is never read back as an event
      // (NON_REPLAYABLE_EVENT_TYPES), and it keeps `max(seq)` past the refused event, so a resumed runner never
      // reuses that seq.
      if (tombstones.length > 0) {
        const rows = tombstones.map((tombstone) => tombstoneRow(tombstone, sessionId, runner.id, leaseOwner));
        if (merged?.runEvents) merged.runEvents.push(...rows);
        else await tx.runEvent.createMany({ data: rows, skipDuplicates: true });
      }

      // Dynamic runtimes report their session id in an init/resumed event; unlike Claude
      // (seeded at session creation) it's otherwise only persisted at /turn-complete.
      // Capture it as soon as it lands so the reaper's startup
      // watchdog (reaper.service.ts) can tell a live-but-slow first turn from a runtime
      // that never came up — without this a first turn longer than the startup grace is
      // force-failed as "<runtime> runtime not initialized". Fill only while unset (the id is
      // stable per session), so this is a one-shot, retry-idempotent write.
      if (!session.runtimeSessionId) {
        const runtimeId = runtimeInitSessionId(durable);
        if (runtimeId) sessionData.runtimeSessionId = runtimeId;
      }
      // The engine took the first prompt of the conversation a handoff move seeded (runner session_handoff.go): the flag
      // that had the claim seed it is spent, and that conversation is the one every later claim resumes — stored over
      // whatever an init filled in above or before, which may name a conversation the handoff never reached.
      if (session.seedFromRecord != null) {
        const seeded = sessionHandoffSeeded(durable);
        if (seeded) {
          sessionData.seedFromRecord = Prisma.DbNull;
          sessionData.runtimeSessionId = seeded;
        } else if (session.engine === AgentProvider.CLAUDE && session.runtimeSessionId
            && runtimeInitSessionId(durable) === session.runtimeSessionId) {
          // Claude sends no such event: its conversation was rebuilt from the record before it started, so its opening
          // that conversation is the handoff taken.
          sessionData.seedFromRecord = Prisma.DbNull;
        }
      }

      // Denormalize the latest assistant reply onto the session for the list's preview
      // line. Take the highest-seq assistant event in this batch with non-empty text;
      // seq is monotonic per session, so this only ever advances. The workspace's own reply
      // only: a sub-agent's text (parentToolUseId) is the report it hands its caller, and on a
      // session running background agents it keeps arriving after the turn has answered — as
      // the preview it read as the workspace talking, and as the retry signal below its "API
      // Error" armed a re-send of the person's message and its ordinary prose disarmed one.
      const lastAssistant = durable
        .filter(
          (e) =>
            e.type === RunEventType.ASSISTANT &&
            !(e.payload as { parentToolUseId?: string } | null)?.parentToolUseId,
        )
        .reduce<{ seq: number; text: string; turnId: string | null } | null>((acc, e) => {
          const text = (e.payload as { text?: string } | null)?.text?.trim();
          if (!text) return acc;
          return !acc || e.seq > acc.seq ? { seq: e.seq, text, turnId: e.turnId ?? null } : acc;
        }, null);
      // The same provider outage when a runtime reports it as the turn's error instead of as a reply
      // — Codex's model-at-capacity or exhausted-429 message. Only an error the retry would re-send past counts:
      // every other error line is the runtime narrating its own reconnects or a failure a re-send
      // reproduces, and neither is an answer, which is what a reply here would clear the streak for. Nor does one the
      // runner decided under a HARNESS code, whatever its text: its one re-send is settled with its turn
      // (sessions/harness-retry.ts), and an arm made here would stand in its place.
      const lastRetryableError = durable
        .filter(
          (e) =>
            e.type === RunEventType.ERROR &&
            !(e.payload as { parentToolUseId?: string } | null)?.parentToolUseId &&
            !harnessRetryDecides(runnerFailureCode((e.payload as { failureCode?: unknown } | null)?.failureCode)),
        )
        .reduce<{ seq: number; text: string; turnId: string | null } | null>((acc, e) => {
          const text = (e.payload as { message?: string } | null)?.message?.trim();
          if (!text || !isRetryableApiErrorText(text)) return acc;
          return !acc || e.seq > acc.seq ? { seq: e.seq, text, turnId: e.turnId ?? null } : acc;
        }, null);
      // Denormalize the "frontier" activity for the sidebar's live status line. The
      // highest-seq durable event is the workspace's latest known state: a tool_use means a
      // tool is in flight (its tool_result hasn't landed yet) → surface its name; any
      // other frontier (assistant text, tool_result, turn end) means no tool is running
      // → clear it. Batches arrive in seq order, so the latest batch's frontier is the
      // latest overall. An empty (all-streaming) batch leaves the prior value untouched.
      let frontier: { seq: number; tool: string | null } | null = null;
      // The pending question, denormalized alongside the tool: the message text when a user turn
      // arrives (a turn just started, no reply yet) → the list shows it while awaiting the reply;
      // an event that *answers* it clears it, flipping the row back to the reply once it lands.
      // Everything else leaves it standing — an interrupt, a turn ending or a system handshake
      // ends the turn without answering, and clearing on those left a session interrupted before
      // its first reply with no preview at all. `undefined` = no event in this batch decided
      // either way, so the stored value stays. Stored full; the list query truncates it
      // (left(…, PREVIEW_LEN)).
      let pendingUserText: string | null | undefined;
      // Who sent that message, beside it (`lastUserFrom`): the session its card names when another
      // session sent the turn — the card stored with this very echo, so the row and the transcript
      // name the same session the same way — and null for the owner's words, the platform's, or an
      // echo with no turn to read a sender from. Decided wherever pendingUserText is.
      let pendingUserFrom: SessionMessageFrom | null = null;
      // Or that Orbit wrote it (`lastUserFromOrbit`): a turn the control plane wrote itself, read off
      // the turn's key and the cards stored with this very echo (orbit-message.ts), so the row says
      // "Orbit" for exactly the turns the conversation draws as the platform's — with the card of a
      // coordinator's notification, which the row's line is written from.
      let pendingUserOrbit: OrbitMessageFrom | null = null;
      // Or who outside Orbit sent it (a Feishu group's member, 0502), off the same turn's card.
      let pendingUserExternal: ExternalMessageFrom | null = null;
      let currentWorkAcknowledged = 0;
      const acknowledgedTurnIds = acknowledgedRuntimeTurnIds(durable);
      if (acknowledgedTurnIds.length > 0) {
        const acknowledgedAt = new Date();
        const steers = await tx.conversationTurn.updateMany({
          where: {
            sessionId,
            id: { in: acknowledgedTurnIds },
            kind: 'steer',
            sendIntent: 'CURRENT_WORK',
            OR: [
              { deliveryStatus: null },
              { deliveryStatus: 'UNCONFIRMED' },
            ],
          },
          data: {
            deliveryStatus: 'ACKNOWLEDGED',
            deliveryAcknowledgedAt: acknowledgedAt,
            // A strict engine-read ACK may arrive after a runner-loss boundary. Resolve the
            // ambiguity rather than preserving contradictory ACK+UNCONFIRMED fields.
            deliveryFailureCode: null,
            deliveryFailureReason: null,
            deliveryTerminalAt: null,
          },
        });
        currentWorkAcknowledged = steers.count;
      }
      for (const e of durable) {
        // Sub-workspace (Task/Workspace) events carry the spawning call's parentToolUseId. Skip
        // them: while a sub-workspace runs, its own tool_use/tool_result would clobber then
        // clear the parent's frontier, dropping the sidebar out of "Running…" even though
        // the parent's Task call is still in flight. The parent's own tool_use has no
        // parentToolUseId, so it stays the frontier until its tool_result lands.
        if ((e.payload as { parentToolUseId?: string } | null)?.parentToolUseId) continue;
        if (frontier && e.seq <= frontier.seq) continue;
        const tool =
          e.type === RunEventType.TOOL_USE
            ? String((e.payload as { name?: string } | null)?.name ?? '')
                .trim()
                .slice(0, 60) || null
            : null;
        if (e.type === RunEventType.USER) {
          // The runner echoes its full delivered input, including generated references, list state
          // and coordinator context. The turn is the source of truth for the person's text; only
          // old/recovered events with no matching row fall back to the echo. A known null content
          // is an attachment-only turn and must not preview generated context as if they typed it.
          const echoed =
            (e.payload as { text?: string; content?: string } | null)?.text
            ?? (e.payload as { content?: string } | null)?.content
            ?? '';
          const text = e.turnId && ownerUserText.has(e.turnId)
            ? ownerUserText.get(e.turnId)
            : echoed;
          pendingUserText = text?.trim() || null;
          const cards = e.turnId ? turnCards.get(e.turnId) : undefined;
          const card = cards?.sessionMessage;
          pendingUserFrom = card ? { sessionId: card.fromSessionId, title: card.fromTitle } : null;
          const turn = e.turnId ? userTurnById.get(e.turnId) : undefined;
          pendingUserOrbit = turn
            ? orbitMessageOf(turn, cards, { id: sessionId, promptByOrbit: session.promptByOrbit })
            : null;
          pendingUserExternal = cards?.externalSender ?? null;
        } else if (ANSWERS_USER_TURN.has(e.type)) {
          pendingUserText = null;
          pendingUserFrom = null;
          pendingUserOrbit = null;
          pendingUserExternal = null;
        }
        frontier = { seq: e.seq, tool };
      }
      // Current context-window occupancy (Session.contextTokens/contextWindow), denormalized off
      // the turn_end event that already carries it for the clients' gauge. Highest seq in the
      // batch wins, and only a positive number counts: a runtime that doesn't report it sends 0,
      // which must leave the last known value standing rather than blanking it mid-session.
      //
      // The window is read off that same event rather than reduced separately, because the pair is
      // one reading: the denominator only describes this numerator if it came from the same model
      // at the same moment. A runner too old to send one leaves the stored window alone — stale by
      // one release beats mismatched.
      const context = durable.reduce<{ seq: number; tokens: number; window: number } | null>((acc, e) => {
        const payload = e.payload as { contextTokens?: unknown; contextWindow?: unknown } | null;
        const tokens = payload?.contextTokens;
        if (typeof tokens !== 'number' || !Number.isFinite(tokens) || tokens <= 0) return acc;
        if (acc && e.seq <= acc.seq) return acc;
        const window = payload?.contextWindow;
        const usable = typeof window === 'number' && Number.isFinite(window) && window > 0;
        return { seq: e.seq, tokens: Math.round(tokens), window: usable ? Math.round(window as number) : 0 };
      }, null);
      // A reply that is only the provider saying it cannot answer right now — the account's
      // quota spent, or the API overloaded — is the failure that fixes itself: the same
      // message succeeds once the window rolls over or the far side recovers. Arm a retry for
      // that moment. Detected here rather than in the runner so it also covers runners too old
      // to know about this — they self-update on their own schedule and outlive a release. The
      // engine's last word decides: a reply after an outage error means the provider answered.
      const lastWord = lastRetryableError && (!lastAssistant || lastRetryableError.seq > lastAssistant.seq)
        ? lastRetryableError
        : lastAssistant;
      const retry = lastWord
        ? await this.retryPlanFor(tx, sessionId, runner.id, lastWord.text, lastWord.turnId != null, lastWord.seq)
        : {};
      // Whether the engine is generating right now — see Session.engineTurnActive. Tracked
      // separately from the frontier above because it must survive a tool_result (a tool
      // finishing clears lastToolUse but the turn runs on) and because `status` cannot answer
      // it: a turn the runtime started for itself never reaches /turn-complete, so the session
      // stays AWAITING_INPUT for its whole duration.
      const engineTurnActive = engineTurnActiveAfter(durable);
      // The session's Agent Tools report (Session.agentTools): the newest one in the batch, kept whole.
      const agentTools = latestAgentToolsReport(durable);
      // And the mode the engine says it runs in, or that the runner corrected it to (actual-permission-mode.ts).
      const modeRecorded = await recordEngineReportedModes(tx, sessionId, durable);
      // What the engine is doing in a stretch where it produces nothing else — see
      // Session.enginePhase. Reduced separately from engineTurnActive above because the two
      // answer different questions off overlapping events: a compaction is not a turn, and the
      // output that ends one is exactly what makes the turn active.
      const enginePhase = enginePhaseAfter(durable);
      const enginePhaseSince = enginePhaseSinceAfter(session.enginePhase ?? null, enginePhase, new Date());
      // When the engine first spoke for this run — see Session.engineStartedAt. `undefined`
      // from the reducer above means nothing in this batch came from the engine at all, which
      // is the case that matters: the runner emits the user turn itself (seq 1) seconds before
      // the runtime is up, so "any durable event" would end the starting state while the CLI
      // was still booting. Every value it does return — a spawn handshake, a generation event
      // from a reused warm process, a turn ending — is the engine talking.
      // Fill only while unset, like runtimeSessionId above: one-shot per run (the claim clears
      // it), so a redelivered batch cannot push the stamp later than the first arrival. A streamed
      // delta counts too: it is never stored, and a warm process's plain-text reply stores nothing
      // until it ends (engineStreamedIn).
      const engineStarted = !session.engineStartedAt && (engineTurnActive !== undefined || engineStreamedIn(events));
      if (engineStarted) sessionData.engineStartedAt = new Date();
      Object.assign(sessionData, {
        ...(lastAssistant ? { lastAssistantText: lastAssistant.text } : {}),
        ...(frontier ? { lastToolUse: frontier.tool } : {}),
        ...(context ? { contextTokens: context.tokens } : {}),
        ...(context?.window ? { contextWindow: context.window } : {}),
        ...(engineTurnActive !== undefined ? { engineTurnActive } : {}),
        ...(agentTools ? { agentTools: agentTools as Prisma.InputJsonValue } : {}),
        // null is a decision here (the phase is over), undefined is "this batch said nothing
        // about it" — so only the first may be written over the stored value.
        ...(enginePhase !== undefined ? { enginePhase } : {}),
        // Moves only when the phase changes — see enginePhaseSinceAfter for why a keepalive must not.
        ...(enginePhaseSince !== undefined ? { enginePhaseSince } : {}),
        // undefined = nothing in this batch either asked or answered; keep the stored
        // message rather than writing null over it. Its sender is written with it, every time.
        ...(pendingUserText !== undefined
          ? pendingMessageColumns(pendingUserText, pendingUserFrom, pendingUserOrbit, pendingUserExternal)
          : {}),
        ...retry,
      });
      // The calls the batch's tool_results return, by the id each names: the cards those calls asked are
      // collected below. A result that names no call (the id-less ones old runtimes produced) returns none.
      const returnedToolUseIds = events
        .filter((e) => e.type === RunEventType.TOOL_RESULT)
        .map((e) => String((e.payload as { toolUseId?: unknown }).toolUseId ?? ''))
        .filter((id) => id !== '');

      // Maintain the running background-shell set (Session.runningBgShells), which drives the
      // "Background running" status on the list + header. Added on a background launch (keyed by
      // its tool_use id), removed on that task's terminal <task-notification> — which the runner
      // also synthesizes when the launching runtime stops, since its children die with it — and
      // cleared on a respawn handshake (see bgReset). A runner-hosted job adopted after a
      // self-update is put back by its `running` report (see bgRunning).
      // Two tools launch one: Bash with run_in_background, and Monitor, a watcher that has no such
      // flag because backgrounding is all it does. Both report in through the same
      // <task-notification> carrying the launch tool_use id (a Monitor's per-event pings carry
      // neither id nor status, so only its terminal one clears the set), which is what lets
      // bgEnded below retire either kind without knowing which it was.
      // Atomic array ops stay idempotent under event-batch retries.
      //
      // A launch counts only once its own result says the process started — the runner's bg-guard
      // hook refuses Bash(run_in_background) outright (runner-go hook_bg_guard.go), and a shell
      // that died on its way up is refused by nobody: both leave a tool_use whose result names no
      // shell, and neither ever gets a terminal <task-notification>, since the runner retires only
      // the shells it registered. Counting the tool_use alone therefore wedged the id in this set,
      // and "N background processes running" on the session, for good (task
      // 34ScjH8o8Bv1NvkPYCkoe). The verdict is read from the call as run_event pairs it
      // (common/run-event-tool-calls.ts) rather than from the batch, for two reasons: the read is
      // where the pair is joined (name+input from the tool_use, text from its result, whichever
      // batch each came in), and it is durable — the same reading applied to an id already in the
      // set is what heals one that got in that way (bgRefused below).
      const batchToolIds = new Set<string>();
      for (const e of events) {
        const isUse = e.type === RunEventType.TOOL_USE;
        if (!isUse && e.type !== RunEventType.TOOL_RESULT) continue;
        // Both halves, because the 250ms flush may put a launch in one batch and its result in the
        // next, and the result is the half that decides.
        const id = String(
          (e.payload as { id?: unknown; toolUseId?: unknown })[isUse ? 'id' : 'toolUseId'] ?? '',
        );
        if (id) batchToolIds.add(id);
      }
      // What is read back of the batch's tool calls once its events are stored: the launch rows of
      // the batch's own calls and of the shells the set already holds, and the cards the returned
      // calls collected. A card whose call has now returned can never be answered, and a
      // self-driven stretch never reaches /turn-complete, where the other collections run — so it
      // is collected here, by the ingest that records the return (see reapApprovalsOfReturnedCalls).
      // On its own the batch reads them (readBackToolCalls); a merged link call collecting its
      // writes reads every batch's at once (readBackCallToolCalls) and hands back this batch's reads.
      const toolCalls: ToolCallLookups = {
        sessionId,
        returned: returnedToolUseIds,
        launchCandidates: [...new Set<string>([...batchToolIds, ...session.runningBgShells])],
      };
      const { launchRows, abandonedApprovals } = merged?.runEvents
        ? ((yield { step: 'tools', lookups: toolCalls }) as ToolCallReads)
        : await readBackToolCalls(tx, toolCalls);
      const bgConfirmed = new Set<string>();
      const bgRefused = new Set<string>();
      for (const row of launchRows) {
        const id = row.toolUseId;
        if (!id) continue;
        const kind = bgLaunchKind(row.name, row.input);
        // Neither a launch (every other tool) nor a launch with its result in yet (outstanding, or
        // lost with the engine): nothing to confirm, and nothing to hold against it either.
        if (!kind || row.output == null) continue;
        if (bgLaunchConfirmed(kind, row.output)) bgConfirmed.add(id);
        else bgRefused.add(id);
      }
      // A runtime may use one tool_use id for more than one call, so an id can have more than one
      // launch: any that confirms it is the answer.
      for (const id of bgConfirmed) bgRefused.delete(id);
      const bgStarted = [...batchToolIds].filter((id) => bgConfirmed.has(id));
      // The runtime's own sub-agents (Claude Code's Agent tool, formerly Task) and its workflows (the
      // Workflow tool, which runs a whole team of them) work on after their launch tool_result
      // ("Async agent launched" / "Workflow launched in background") lands, and the parent then
      // streams its own top-scope system progress events, so lastToolUse can't stay on the call.
      // Track them the same way as background shells — by their launch tool_use id, cleared by the
      // same terminal background_task (bgEnded) — so the list can show "Running Agent…" the whole
      // time one runs. These are the RUNTIME's tool names, not Orbit's: the 08-14 Agent→Workspace
      // rename rewrote 'Agent' here too, and no call named 'Workspace' exists, so from then on this
      // set never saw a sub-agent. Only top-level launches count; a sub-agent's own nested tool_use
      // carries parentToolUseId, so skip those.
      const subStarted = events
        .filter(
          (e) =>
            e.type === RunEventType.TOOL_USE &&
            RUNTIME_SUBAGENT_TOOLS.has(String((e.payload as { name?: string }).name ?? '')) &&
            !(e.payload as { parentToolUseId?: string }).parentToolUseId,
        )
        .map((e) => String((e.payload as { id?: unknown }).id ?? ''))
        .filter(Boolean);
      const bgEnded = events
        .filter(
          (e) =>
            e.type === RunEventType.BACKGROUND_TASK &&
            ['completed', 'failed', 'killed', 'stopped'].includes(
              String((e.payload as { status?: unknown }).status ?? ''),
            ),
        )
        .map((e) => String((e.payload as { toolUseId?: unknown }).toolUseId ?? ''))
        .filter(Boolean);
      // A *synchronous* sub-agent (Agent run inline) reports completion as its own top-level
      // tool_result, never a <task-notification> — so without this it stays in runningSubagents
      // forever and the list is stuck on "Running Agent…". A sub-agent's own nested tool_results
      // carry parentToolUseId (skip those), and an async agent's immediate "Async agent launched"
      // ack — like a workflow's launch receipt — is also a top-level tool_result for its id, but
      // that one runs on and is cleared later by its terminal background_task (bgEnded), so exclude
      // it. Any other tool_result id here is harmless: it's simply absent from runningSubagents, so
      // array_remove is a no-op.
      const subEnded = events
        .filter(
          (e) =>
            e.type === RunEventType.TOOL_RESULT &&
            !(e.payload as { parentToolUseId?: string }).parentToolUseId &&
            !isAsyncAgentLaunchAck((e.payload as { content?: unknown }).content) &&
            !workflowLaunchReceipt((e.payload as { content?: unknown }).content) &&
            !orbitWorkflowLaunchReceipt((e.payload as { content?: unknown }).content) &&
            // A background SubAgent's `{ runId, status: "running" }`: it runs on, and its terminal
            // background_task clears it.
            !delegateLaunchReceipt((e.payload as { content?: unknown }).content),
        )
        .map((e) => String((e.payload as { toolUseId?: unknown }).toolUseId ?? ''))
        .filter(Boolean);
      // A respawn handshake means a fresh provider process: whatever the previous one had running
      // died with it. Only `resumed` qualifies, because the runner emits that one itself, exactly
      // when it restarts an engine in place.
      //
      // `init` used to count too, as a backstop for a runner killed outright. It cannot: Claude
      // Code emits an `init` at the head of EVERY query, including the self-driven turns it starts
      // for a background-task notification (see Session.engineTurnActive). So the wake-up that
      // proved a background task was alive was also what erased the record of it, and a session
      // watching a live Monitor reported no background work at all. The crash case is covered
      // where the handoff is actually observable: /takeover-leases clears the same two sets when a
      // different process takes the session over, and every claim and reclaim goes through it.
      const bgReset = events.some(
        (e) =>
          e.type === RunEventType.SYSTEM &&
          String((e.payload as { subtype?: unknown }).subtype ?? '') === 'resumed',
      );
      // A runner-hosted job (runner-go background_job.go) also reports itself with a `running`
      // background_task: at launch, beside the tool_use bgStarted counts, and again when a runner
      // that re-executed into a self-update adopts it. That second report is the only thing that
      // can put the job back: the new process's /takeover-leases has just cleared this set, and it
      // does not re-send the tool_use, since a second one would be stored as a second call. Only a
      // report carrying a `kind` counts — that is what marks a runner-hosted job, as
      // background-jobs-context.ts reads it too — because an engine's own shell carries none, and
      // that shell died with its engine.
      // A SubAgent still running, reported again behind a `resumed` handshake (runner-go subagent.go
      // announceSubagents): its delegate call goes back into the running SubAgents, never the job sets.
      const subRunning = events
        .filter((e) => {
          if (e.type !== RunEventType.BACKGROUND_TASK) return false;
          // A workflow (runner-go subagent_workflow.go) is re-announced by its own id, and runs SubAgents as one.
          const { status, subagentRunId, workflowRunId } = e.payload as { status?: unknown; subagentRunId?: unknown; workflowRunId?: unknown };
          const runId = subagentRunId || workflowRunId;
          return status === 'running' && typeof runId === 'string' && runId !== '';
        })
        .map((e) => String((e.payload as { toolUseId?: unknown }).toolUseId ?? ''))
        .filter(Boolean);
      const bgRunningReports = events
        .filter((e) => {
          if (e.type !== RunEventType.BACKGROUND_TASK) return false;
          const { status, kind, subagentRunId, workflowRunId } = e.payload as {
            status?: unknown; kind?: unknown; subagentRunId?: unknown; workflowRunId?: unknown;
          };
          if (typeof subagentRunId === 'string' && subagentRunId !== '') return false;
          if (typeof workflowRunId === 'string' && workflowRunId !== '') return false;
          return status === 'running' && typeof kind === 'string' && kind !== '';
        })
        .map((e) => {
          const { toolUseId, kind, idleMs } = e.payload as {
            toolUseId?: unknown;
            kind?: unknown;
            idleMs?: unknown;
          };
          return {
            id: String(toolUseId ?? ''),
            kind: String(kind ?? ''),
            // How long the job had produced nothing when this report was sent, on the runner's own
            // clock (runner-go bgJob.idleMs). A runner that predates the field sends none, which is
            // "unknown", not "silent" — see background-job-activity.ts.
            idleMs: typeof idleMs === 'number' && Number.isFinite(idleMs) ? idleMs : null,
          };
        })
        .filter((report) => report.id !== '');
      const bgRunning = bgRunningReports.map((report) => report.id);
      // Which of those reports are WORK rather than something left standing. `service` is the one
      // kind the runner defines as never ending (a dev server, a watcher) — it is what a workspace
      // deliberately leaves up, so it keeps the static glyph and stays out of Session.runningBgJobs.
      // Everything else (`job`, `watch`) has a terminal report coming, which is what makes "there is
      // work in flight here" a claim the control plane can stand behind. An engine's own shell is
      // absent from these reports entirely (only a runner-hosted job states a kind) and so is never
      // marked active whatever it is doing — see the column's note in schema.prisma.
      const bgJobRunning = bgRunningReports
        .filter((report) => report.kind !== 'service')
        .map((report) => report.id);
      // The two running sets, folded in the order the separate statements used to apply them:
      // reset, then the launches, then the terminal notifications, then the synchronous
      // sub-workspace completions. Computed from the values read under the row lock rather than
      // from the row itself, because this transaction gets exactly one write of it (I3) — and set
      // semantics make that identical to the sequence of `array_append`/`array_remove` it
      // replaces, including under an event-batch retry, which replays the same ids onto the same
      // starting state.
      let shells = bgReset ? [] : [...session.runningBgShells];
      let jobs = bgReset ? [] : [...session.runningBgJobs];
      let subagents = bgReset ? [] : [...session.runningSubagents];
      // The launch verdict above, applied to what the set already holds: an id whose launch the
      // record refutes is not a running process. This is also how a set already wedged that way
      // heals — the refused call's result event holds the hook's refusal as its content, so
      // the next batch of any kind drops the id, rather than waiting for a process that never
      // existed to report its death. An id with no launch row at all is left alone: a runner-hosted
      // `bgj_` job states itself with a `running` report instead, and silence is not evidence
      // against either.
      if (bgRefused.size > 0) shells = shells.filter((id) => !bgRefused.has(id));
      for (const id of bgStarted) shells = [...shells.filter((v) => v !== id), id];
      // A `running` report counts with the launches, and adds only an id that is missing — the
      // adoption. At launch the tool_use has already added it, and moving it would write the row
      // for nothing.
      for (const id of bgRunning) if (!shells.includes(id)) shells = [...shells, id];
      // Same fold, narrower set: a shell an engine launched is in `shells` and never here.
      for (const id of bgJobRunning) if (!jobs.includes(id)) jobs = [...jobs, id];
      for (const id of subStarted) subagents = [...subagents.filter((v) => v !== id), id];
      for (const id of subRunning) if (!subagents.includes(id)) subagents = [...subagents, id];
      // A terminal background_task id belongs to either a background shell or a sub-workspace;
      // removing from the set that doesn't hold it is a no-op, so clear from both.
      for (const id of bgEnded) {
        shells = shells.filter((v) => v !== id);
        jobs = jobs.filter((v) => v !== id);
        subagents = subagents.filter((v) => v !== id);
      }
      if (subEnded.length > 0) {
        const done = new Set(subEnded);
        subagents = subagents.filter((v) => !done.has(v));
      }
      // Only when they actually moved, so an ordinary tool_result — the vast majority — does not
      // put the hot Session row into this write at all.
      if (!sameIds(shells, session.runningBgShells)) sessionData.runningBgShells = shells;
      if (!sameIds(jobs, session.runningBgJobs)) sessionData.runningBgJobs = jobs;
      if (!sameIds(subagents, session.runningSubagents)) sessionData.runningSubagents = subagents;
      // A batch that moved what is executing stamps the row with its newest event's time, on the runner's clock: a beat
      // composed before that instant, and written after this batch, is older news and does not replace these sets
      // (runners/runner-executing-sets.ts). Never moved back: a late retry of an older batch keeps the newer stamp.
      const executingMoved = sessionData.runningBgShells !== undefined || sessionData.runningBgJobs !== undefined
        || sessionData.runningSubagents !== undefined
        || (engineTurnActive !== undefined && engineTurnActive !== session.engineTurnActive);
      const batchAt = executingMoved ? newestEventTime(events) : null;
      if (batchAt && (!session.executingEventAt || batchAt > session.executingEventAt)) {
        sessionData.executingEventAt = batchAt;
      }
      // When each of those jobs last produced output, folded from the same reports and pruned to the
      // same set. This is what makes the marker mean "work in flight AND still moving": a job whose
      // entry here is older than the threshold stops counting as in flight while staying in
      // `runningBgShells`, which is the process that is genuinely still up. Recorded here rather
      // than decided here — see background-job-activity.ts for why a duration from the runner, and
      // not a timestamp, is what crosses the machine boundary, and why the threshold is applied by
      // the readers instead of being stored.
      //
      // A heartbeat from a job that is producing nothing recomputes the same instant (the silence it
      // reports grows exactly as the time since the last report does), so the comparison keeps an
      // idle job's minute-by-minute report from writing the row for nothing.
      const activity = bgJobActivityAfterReports(
        session.runningBgJobActivity,
        jobs,
        bgRunningReports,
        Date.now(),
      );
      if (!sameBgJobActivity(activity, session.runningBgJobActivity)) {
        sessionData.runningBgJobActivity = activity;
      }

      if (Object.keys(sessionData).length > 0) {
        // The row comes back as its id alone: nothing here reads it, and all 140 of its columns, returned, made this
        // the batch's costliest statement for both the database and Prisma (task O2's measurement). A merged link call
        // collecting its writes writes every session's at once (writeCallSessions).
        if (merged?.runEvents) yield { step: 'session', data: sessionData };
        else await tx.session.update({ where: { id: sessionId }, data: sessionData, select: { id: true } });
      }
      // A Claude session its account's usage limit just moved (retryPlanFor) still has its engine up on
      // the old account. A reload naming the provider re-spawns it with the new account's
      // CLAUDE_CONFIG_DIR (reloadProviderEnv), and the inbox hands it out ahead of the re-send.
      const accountReload = retry.claudeAccount !== undefined;
      if (accountReload) {
        const last = await tx.conversationTurn.findFirst({
          where: { sessionId },
          orderBy: { seq: 'desc' },
          select: { seq: true },
        });
        await tx.conversationTurn.create({
          data: {
            sessionId,
            seq: (last?.seq ?? 0) + 1,
            kind: 'reload',
            content: JSON.stringify({ provider: AgentProvider.CLAUDE }),
            clientTurnId: `account-switch:${randomUUID()}`,
            senderClient: 'orbit',
            status: 'PENDING',
          },
        });
      }
      // The cards a job that has just ended was reading: nothing is left to take their answer, and the
      // turn ending — where they were collected before — may be hours off (reapApprovalsOfEndedJobs).
      const jobCardsCollected = await reapApprovalsOfEndedJobs(tx, sessionId, bgEnded);
      return {
        session, currentWorkAcknowledged, abandonedApprovals: [...abandonedApprovals, ...jobCardsCollected],
        accountReload, events, durable, alreadyStored: stored.size,
        restated, seqConflicts, door: link ? 'link' : 'https',
        sessionUpdated: engineStarted || enginePhaseSince !== undefined || modeRecorded,
        lastBgJobEnded: session.runningBgJobs.length > 0 && jobs.length === 0,
      };
    };
    return ingest.call(this);
  }

  /** The round a completion held back while the run waited, once the last wait has ended (tasks/acceptance-after-wait.ts). */
  private async queueAcceptanceAfterLastWait(sessionId: string): Promise<void> {
    if (!this.sessions) return;
    await queueAcceptanceAfterLastWait({ prisma: this.prisma, sessions: this.sessions, logger: this.logger }, sessionId);
  }

  /**
   * What is announced of a batch once its ingest has committed (ingestEvents). For a batch of a merged link call
   * (`merged`, ingestLinkEventCall) the call tells the other replicas of every batch in one statement, so its
   * events go to this replica's streams alone; and the spend fuse is asked only for a session the call found
   * coordinating a project.
   */
  private async announceIngest(
    sessionId: string,
    eventOutcome: IngestOutcome,
    merged?: { coordinator: boolean },
  ): Promise<void> {
    // What the attempt that committed stored: the whole batch, or for a link batch what was not already stored.
    const { events, durable } = eventOutcome;
    /** Alone: the other replicas' notice of the batch, null once sent, or why it could not be (publishBatch). */
    let told: Promise<unknown> | undefined;
    if (eventOutcome.seqConflicts.length > 0) {
      // Each of them is an event nothing will store, acknowledged with the batch (run-event-seq-conflicts.ts).
      const { seqConflicts, door } = eventOutcome;
      const total = countRunEventSeqConflicts(door, seqConflicts.length);
      this.logger.error(`session ${sessionId}: ${seqConflicts.length} event(s) sent over ${door === 'link' ? 'the runner link' : 'HTTPS'} `
        + `are not stored, because the session already holds another event at their seq; ${describeRunEventSeqConflicts(seqConflicts)} `
        + `(${total} such event(s) over ${door === 'link' ? 'the link' : 'HTTPS'} since this server started)`);
    }

    if (eventOutcome.accountReload) this.realtime.notifyInbox(sessionId);
    if (eventOutcome.lastBgJobEnded) await this.queueAcceptanceAfterLastWait(sessionId);
    // One frame per collected card, as a takeover sends: the clients re-read the conversation's
    // count on it, and one still drawing the card drops it.
    for (const id of eventOutcome.abandonedApprovals) {
      this.realtime.publish(sessionId, {
        seq: 0,
        type: RunEventType.APPROVAL_RESOLVED,
        payload: { id, status: APPROVAL_ABANDONED_STATUS },
        ts: new Date().toISOString(),
      });
    }

    // Broadcast to live subscribers while the session is open;
    // once finalized, don't let late/replayed events spam the live stream — they
    // remain in the persisted transcript and appear on replay. NB: must include
    // AWAITING_INPUT, not just RUNNING — the runner emits a turn's final batch
    // (last text_delta + the authoritative `assistant` + `turn_end`) into its 250ms
    // buffer, then immediately calls /turn-complete, which parks the session at
    // AWAITING_INPUT. So that buffered batch almost always arrives here AFTER the
    // park; gating on RUNNING alone dropped every turn's tail from the live stream.
    // PENDING matters for the same reason when a new message races that buffered tail.
    if (eventOutcome.currentWorkAcknowledged > 0) {
      this.realtime.publishQueuedTurnsChanged(sessionId);
    }
    if (isHeld(eventOutcome.session)) {
      // A `system` progress ping was not stored above (the ingest filter), and it renders as
      // nothing on every client, so spending a frame on it would only cost the reader bandwidth. The replay paths
      // drop the same events (notNoiseSql), so live and replayed transcripts agree. Published
      // as one batch: the other replicas hear of it once, not once per event (publishBatch). A merged
      // call tells them itself (ingestLinkEventCall), so only this replica is left. Alone, the batch is
      // answered once they have heard: a notice that could not be sent fails the answer once the rest is
      // announced, and the batch sent again finds its seqs stored and announces them again (restated).
      // Refresh clients that read the starting state and permission semantics from the session row.
      const published = events.filter((e) => !isNoiseSystemEvent(e));
      if (merged) this.realtime.publishBatchHere(sessionId, published, eventOutcome.sessionUpdated, eventOutcome.restated);
      else {
        told = (async () => {
          try {
            await this.realtime.publishBatch(sessionId, published, eventOutcome.sessionUpdated, eventOutcome.restated);
            return null;
          } catch (error) {
            return error;
          }
        })();
      }
    }
    // A start the checkout's .agents configuration refused is put to the owner on the session that created this one.
    const refusedConfig = refusedAgyConfigOf(durable);
    if (refusedConfig) void tellParentOfAgyRefusal(this.prisma, this.realtime, sessionId, refusedConfig);
    // Settings › Translation (reply-translation.ts): a reply or suggestion this batch stored whole is translated
    // for an owner with translation on, in the background. The owner's switch is read only for a batch that holds
    // something to translate — most hold none.
    const replies = durable.filter((e) => translatableText(e.type, e.payload) !== null);
    for (const turnId of new Set(replies.map((e) => e.turnId))) {
      const target = await replyLanguages(this.prisma, eventOutcome.session, sessionId, turnId).catch(() => null);
      if (target) translateStoredEvents(this.translationDeps(), sessionId, target.langs, replies.filter((e) => e.turnId === turnId));
    }
    // Two of the three facts the spend fuse is read on (contract §6.1 F5): this batch committed a
    // turn nobody delivered, or a call that opened a session. Decided from the batch already in
    // hand rather than by asking the fuse on every ingest — this is the hottest path there is, and
    // a batch carrying neither is the overwhelming majority. A merged call asked, for all of its
    // sessions at once, which ones coordinate a project with the coordinator on, which is the first
    // thing the fuse asks, and the only sessions it goes on for.
    const fused = !merged || merged.coordinator;
    const engineTurnEnd = durable.find((e) => e.type === RunEventType.TURN_END && !e.turnId);
    if (engineTurnEnd) {
      // A turn nobody delivered is one the engine started itself (a background task reporting in,
      // a scheduled wake-up). It never reaches /turn-complete, so this is where its recap is asked
      // for; without it the list kept the recap from before the turn that wrote the conclusion.
      void this.recapAfterTurn(sessionId);
      // And where such a turn's run is found to have stopped, for the same reason.
      await this.tasks?.deliverRunStoppedAfterCommit(sessionId, { engineTurnEndSeq: engineTurnEnd.seq });
      if (fused) await this.fuse?.afterCoordinatorSpend(sessionId, 'run_event');
    } else if (events.some((e) => e.type === RunEventType.TOOL_USE)) {
      if (fused) await this.fuse?.afterCoordinatorSpend(sessionId, 'tool_call');
    }
    const untold = await told;
    if (untold) {
      this.logger.error(`session ${sessionId}: a batch committed, and the other apiservers could not be told of it `
        + `(${(untold as Error)?.message ?? String(untold)}); failing its answer, so that it is sent again and announced again`);
      throw untold;
    }
  }

  /**
   * Which seqs of a link batch the session already holds a row at, an event's or a tombstone's: read inside the ingest's
   * transaction, under the session lock.
   */
  private async storedSeqs(
    tx: Prisma.TransactionClient,
    sessionId: string,
    events: readonly NormalizedRunEvent[],
    tombstones: readonly LinkTombstone[],
  ): Promise<Set<number>> {
    const seqs = [...events.map((e) => e.seq), ...tombstones.map((t) => t.seq)];
    if (seqs.length === 0) return new Set();
    const rows = await tx.runEvent.findMany({
      where: {
        sessionId,
        seq: { gte: seqs.reduce((a, b) => Math.min(a, b)), lte: seqs.reduce((a, b) => Math.max(a, b)) },
      },
      select: { seq: true },
    });
    return new Set(rows.map((row) => row.seq));
  }

  /**
   * The release report of the new runner protocol (SESSION_RELEASE_V1, plan step 6.1, design §3): the runner's run is
   * over and the session is released. The finalize with no status word: what the release is comes from the facts the
   * server holds (readRelease, runner-api/run-release.ts), and everything a finalize writes beside the status is
   * written as it writes it. Refused from a request that does not declare the protocol.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/release')
  async release(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() body: RunReleaseRequest,
    @Headers(RUNNER_CAPABILITIES_HEADER) capabilities?: string | string[],
  ): Promise<RunFinalizeResponse> {
    // Whose session this is, before anything about the request is judged (finalize asks it again).
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    if (!declaresSessionRelease(runnerSupportsCapability(capabilities, SESSION_RELEASE_V1), body, SESSION_RELEASE_V1)) {
      throw new BadRequestException(`a release report is part of ${SESSION_RELEASE_V1}, which this request does not declare`);
    }
    const cutOff = (body as { cutOffTurnOutcome?: unknown } | undefined)?.cutOffTurnOutcome;
    if (cutOff !== undefined && cutOff !== 'FAILED') {
      throw new BadRequestException("cutOffTurnOutcome may only be 'FAILED'");
    }
    // No status word is read from a release, whatever the body carries: finalize reads `status` only when `release` is
    // null.
    const { status: _ignored, ...report } = (body ?? {}) as RunReleaseRequest & { status?: unknown };
    return this.finalize(runner, sessionId, report as RunFinalizeRequest, { cutOffTurnOutcome: cutOff });
  }

  /**
   * A run's end: the old protocol's finalize (`release` null, which is what the route passes: the runner's terminal
   * status word decides), and the body of the new protocol's release report above (the facts decide, readRelease).
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/finalize')
  async finalize(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() body: RunFinalizeRequest,
    release: { cutOffTurnOutcome?: 'FAILED' } | null = null,
  ): Promise<RunFinalizeResponse> {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    // See turnComplete: the engine's last words (`result`, `error`) and the branch's per-file
    // patches all land in text/jsonb here, and a NUL in any of them fails the whole statement.
    const dto = stripNul(body);
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    // Finalize in ONE row-locked transaction. Complete/remove/reaper also write this row,
    // so the locked re-read is the only snapshot allowed to decide the final status and
    // checkout lifetime. The process fence is evaluated from that same locked snapshot,
    // so a predecessor cannot finalize after takeover. Billing is accrued per-turn by
    // /turn-complete.
    // Retried whole: one locked re-read decides the final status and the checkout lifetime, and a
    // re-run re-reads it. A session another writer finalized first is seen as finalized, which is
    // the answer this already gives.
    // The commit at the run's end (or its park checkpoint) refused for want of a git identity is paused, not lost: the
    // work stays in the checkout, the session's Commit is what puts it on the branch, and the owner's answer presses it.
    const identity = dto.captureError ? gitIdentityRefusal(dto.captureErrorCode, dto.captureErrorRoot) : null;
    const paused: { request: PausedForGitIdentity | null } = { request: null };
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      paused.request = null;
      await this.lockSessionLeaseOwner(tx, sessionId, runner.id, leaseOwner);
      if (!release && !TERMINAL.includes(dto.status as string)) {
        throw new BadRequestException('finalization status must be terminal');
      }
      const current = await tx.session.findUniqueOrThrow({
        where: { id: sessionId },
      });
      // The new protocol's release, read from the locked row (runner-api/run-release.ts). FAILED_TURN is the hold a
      // failed turn left: its turn report already recorded the failure, drained the queue, armed any retry and told
      // the task, so this release writes only what a release writes.
      // The old protocol's finalize reads that hold the same way: a runner that declared the protocol on its failed turn
      // and not on its end (a mixed or downgraded process) still releases it as the failure it is. No row the old
      // protocol writes has that shape, whose failed turn released its session at once.
      const reading = release
        ? readRelease(current, release.cutOffTurnOutcome)
        : (readRelease(current, undefined) === 'FAILED_TURN' ? 'FAILED_TURN' as const : null);
      const failureReported = reading === 'FAILED_TURN';
      // A branch the session was not created with is accepted only from a codeless task's run, which makes
      // its branch at finalize (design §3, B2); any other such report is not written (codeless-checkout.ts).
      dto.branch = await acceptedFinalizeBranch(tx, current, dto.branch);

      // If cancel/end won the row lock, its reason is authoritative regardless of what
      // the runner reports. TASK_DONE settles SUCCEEDED; task-cancel/user-end/idle and
      // hard complete/delete/cancel settle CANCELLED through the fallback.
      // A release: a failure reads FAILED; an end asked settles as the old protocol's cancel does; a stop nobody asked
      // for is CANCELLED, the word the runner's own stop reports today.
      const effectiveStatus: RunStatus = reading
        ? (reading === 'FAILED_TURN' || reading === 'FAILED_CUT_OFF'
          ? RunStatus.FAILED
          : (reading === 'END_ASKED' ? (gracefulEndStatus(current.endReason) as RunStatus | null) : null) ?? RunStatus.CANCELLED)
        : current.cancelRequestedAt
          ? ((gracefulEndStatus(current.endReason) as RunStatus | null) ?? RunStatus.CANCELLED)
          : (dto.status as RunStatus);
      // Filing timestamps are canonical for new rows; endReason checks keep legacy rows
      // safe. Only Open sessions retain their checkout for a future resume.
      const keepCheckout =
        (current.completedAt ?? current.archivedAt) == null &&
        current.deletedAt == null &&
        current.endReason !== SessionEndReason.COMPLETED &&
        current.endReason !== SessionEndReason.DELETED &&
        // A release after a failed turn keeps the checkout as the old protocol's finalize after one does: that
        // finalize read the turn's teardown cancel and answered for CANCELLED.
        !(!failureReported && producedNothingBeforeFailing(current.numTurns, effectiveStatus, dto));
      // A run the runner refused or stopped because its Claude connection to Anthropic is in a region Anthropic does
      // not offer Claude in (docs/claude-region-check-contract.md §10) ends here, and the session does not: it is
      // neither FAILED nor drained, its task is told nothing, and its checkout is kept. Not for a session somebody is
      // ending, whose own reason stands.
      if (
        (release ? reading !== 'END_ASKED' : dto.status === RunStatus.FAILED)
        && !current.cancelRequestedAt
        && (dto.subtype === CLAUDE_REGION_REFUSED_SUBTYPE || dto.subtype === CLAUDE_REGION_STOPPED_SUBTYPE)
      ) {
        return this.restRegionGatedRun(tx, sessionId, dto, dto.subtype === CLAUDE_REGION_STOPPED_SUBTYPE);
      }
      // A run the provider's quota killed before it could speak: claude/codex refuse at startup and
      // that refusal is the process's last words, not an assistant reply, so it never passes the
      // event path that arms the retry (retryPlanFor) — the only record of when work can resume was
      // prose inside `error`. Arm the same retry from it, so `retryAt` answers "when does this come
      // back" for every quota failure rather than only the ones that got far enough to talk. Never
      // an overwrite: an ingestion-armed retry already knows more than the terminal message does.
      // A failure its turn report already settled arms nothing and records nothing more here.
      const failedRun = effectiveStatus === RunStatus.FAILED && !failureReported;
      // The failure's kind: the runner's, else the legacy markers of its error (runFailureIs).
      const failure = { failureKind: dto.failure?.kind, error: dto.error };
      // Orbit's own models stopped it, as at turn-complete.
      const orbitStop = failedRun ? orbitModelsStopOf(current, dto.error) : null;
      const quotaSpent =
        failedRun && !orbitStop && current.retryAt == null && runFailureIs(failure, [RunFailureKind.USAGE_LIMIT]);
      // A run that ended because its account refused the sign-in, on the runner's own login for its
      // engine. Most often the runner's check before it starts the engine (engineAuthPreflight) finds
      // the account signed out and ends the run with the message it took undelivered. Moved below.
      const signInEngine =
        failedRun
        && current.retryAt == null
        && !quotaSpent
        // Without a kind, the runtime's "Failed to authenticate" alone, as this path always read it (isAuthErrorText).
        && runFailureIs(failure, [RunFailureKind.CREDENTIAL_REFUSED], { credential: 'authenticate' })
        && isAccountEngine(current.provider)
        && isBuiltinProvider(current.provider, current.providerBuiltin)
        && (recordedEngine(current.engine) ?? current.provider) === current.provider
          ? current.provider
          : null;
      // Which Codex or Claude account the run spent is the session's pick or else its workspace's to
      // say, and only that account's quota says when it frees up.
      const workspace =
        (quotaSpent || signInEngine) && accountEnvVar(current.provider) && current.workspaceId
          ? await tx.workspace.findUnique({
              where: { id: current.workspaceId },
              select: {
                env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
              },
            })
          : null;
      // A pool credential that ended the run is waited out the same way, from the pool's rows rather than
      // the words (QueueService.sharedPoolRetryAt, for a session on somebody else's pool — its keys and,
      // for a pool of somebody's own, the accounts they run too): now while another can take the work —
      // and a pool's own owner's session from its ChatGPT accounts (QueueService.loginPoolRetryAt), now
      // while another can take it, else until the first of them comes back.
      const keyRetryAt =
        failedRun
        && current.retryAt == null
        && !quotaSpent
        && !isBuiltinProvider(current.provider, current.providerBuiltin)
          ? ((await this.queue.sharedPoolRetryAt(tx, current, new Date()))
            ?? (await this.queue.loginPoolRetryAt(tx, current, new Date())))
          : null;
      // A completed or trashed session is out of the auto-retry sweep: an arm written now could never fire.
      const filed = current.completedAt != null || current.archivedAt != null || current.deletedAt != null;
      const quotaRetryAt = filed ? null : quotaSpent
        ? await this.quotaRetryAt(tx, runner.id, current, dto.error!, workspace, null, dto.failure?.until)
        : keyRetryAt
          ? new Date(keyRetryAt.getTime() + Math.floor(Math.random() * QUOTA_RETRY_JITTER_MS))
          : null;
      // On Automatic, a refused sign-in moves the session to another of the runner's accounts that can
      // run, and the retry armed here re-sends the message the run ended under, at once and on that
      // account. The sweep finds that message by the claim's stamp (lostDelivery), and the claim that
      // picks it up carries the conversation across. Pinned, decided by its workspace, or with no other
      // account signed in, nothing moves and nothing is armed: signing in again is the remedy, as it was.
      const signInRunner = signInEngine ? await accountRunnerFor(tx, runner.id, current) : null;
      const signInMove = signInEngine && (signInRunner?.capabilities ?? []).includes(ACCOUNT_MOVE_CAPABILITY[signInEngine])
        ? accountAfterSignOut(
            signInEngine,
            { account: current[ACCOUNT_CHOICE[signInEngine]], pinned: current[ACCOUNT_PINNED[signInEngine]] },
            workspace,
            signInRunner,
            new Date(),
            current.model,
          )
        : null;
      const signInRetryAt = signInMove && !filed ? new Date() : null;
      const signInColumns: Prisma.SessionUncheckedUpdateManyInput = signInMove && signInEngine && signInRunner && !filed
        ? {
            [ACCOUNT_CHOICE[signInEngine]]: signInMove.to,
            ...(signInMove.defaultRemoved ? { [ACCOUNT_PINNED[signInEngine]]: false } : {}),
            // Owed only when no other line is, as at the claim (QueueService.accountsForClaim).
            ...(current.poolSwitchNotice ? {} : { poolSwitchNotice: accountSwitchNotice(signInEngine, signInMove, signInRunner) ?? undefined }),
            retryAt: signInRetryAt,
          }
        : {};
      // A transient startup failure that ended the run before any turn was taken from the inbox
      // (e.g. a filesystem I/O error inspecting `.agents` or an ACP startup exit): its error event
      // arrived with no turnId, so `retryPlanFor` did not arm at ingestion. Arm the transient
      // backoff ladder from the terminal message unless a non-retryable failure kind says otherwise.
      const transientRetryAt =
        failedRun
        && !filed
        && !orbitStop
        && !current.cancelRequestedAt
        && current.retryAt == null
        && !quotaRetryAt
        && !signInRetryAt
        && !runFailureIs(failure, [
          RunFailureKind.ACCOUNT_ACTION_REQUIRED,
          RunFailureKind.ACCESS_DENIED,
          RunFailureKind.REQUEST_REFUSED,
          RunFailureKind.CREDENTIAL_REFUSED,
        ])
        && isRetryableApiErrorText(dto.error)
          ? apiErrorRetryAt(current.retryAttempts ?? 0, new Date())
          : null;

      // The runner failed the session with no end asked: released by the engine's failure (design §12.1 W6).
      const engineFailed = !current.cancelRequestedAt && failedRun;
      // Released with no end asked and no failure (the runner's word SUCCEEDED or CANCELLED): the turn the release cuts
      // off ends CANCELLED, as the one an end nobody honoured cut off does (design §12.1 W7), so the session's copy of
      // the last outcome is this run's, not one a revive kept from the run before (R3/R4, the coordinator's option A,
      // 2026-11-21). An end that was asked for and honoured cuts its turn off the same way, whatever word the runner
      // finalizes with: the engine's own report of that turn is sent under the session's context, which the end
      // cancels, so this release is the only record of it (design §12.2 N1). Only the turn in flight was cut off by an
      // end; a turn still queued never ran. Not the hold a failed turn left (FAILED_TURN): its turn already carries the
      // FAILED, and nothing queued behind it may overwrite the session's copy. R2's rule without its last resort: the
      // work turn in flight, else (no end asked) the oldest queued one; read here, under the Session lock
      // lockSessionLeaseOwner took, so the copy below is written only when there is one.
      const cutOffTurn = !engineFailed && !failureReported
        ? await carryingTurnOf(tx, sessionId, { orLatest: false, inFlightOnly: current.cancelRequestedAt != null })
        : null;
      // The failure columns this release writes, the code among them (migration 2324): a start the runner refused at
      // its checkout records the refusal's own code (`<CODE>: <reason>`, readDispatchRefusal), else the runner's code,
      // else UNCLASSIFIED (failureCodeOf). The turn that carries the failure records the same code below.
      const releaseFailure = runFailureColumns(orbitStop ? { ...dto, ...orbitModelsStopFailure(orbitStop) } : dto, failedRun, {
        decided: failedRun ? readDispatchRefusal(dto.error, current)?.code ?? null : null,
        ...(orbitStop ? { decided: orbitStop } : {}),
      });
      // A run that ended on a failure of Orbit's own (a HARNESS code: the engine did not come up) with no failed turn
      // reported is re-sent once, 30 seconds later, and only when the runner measured that nothing had run
      // (`nothingRan`, else `admission`; absent, nothing is armed): sessions/harness-retry.ts. Never over an arm already
      // standing or one decided above, never for an end somebody asked for, and never on a session filed away.
      const harnessRetry = engineFailed && !filed && current.retryAt == null && !quotaRetryAt && !signInRetryAt
        ? harnessRetryAt(
            { code: releaseFailure.failureCode, nothingRan: dto.nothingRan ?? dto.admission, attempts: current.retryAttempts },
            new Date(),
          )
        : null;
      // Where that rule decides, the transient ladder above does not, as at turn-complete: one retry, not five.
      const ladderRetryAt = harnessRetryDecides(releaseFailure.failureCode) ? null : transientRetryAt;
      // Only a LIVE session is finalized (updateMany count); duplicate/late completion
      // is a safe no-op but still returns the result derived from this locked snapshot.
      const res = await tx.session.updateMany({
        where: { id: sessionId, ...turnStateFilter(['IN_FLIGHT', 'ABANDONED', null]) },
        data: {
          // Released: no turn, slot or claim (session_turn_state_released_chk).
          turnState: null,
          result: dto.result,
          error: dto.error,
          // The runner's classification of the failure it ends with, in the statement that writes `error` (design §5.1).
          // A failed turn's report already wrote its own, which this release keeps.
          ...(failureReported ? {} : releaseFailure),
          // `claudeSessionId` is a legacy alias older runners still send; both name the same
          // id, so it only serves as a fallback here and is never persisted on its own.
          runtimeSessionId: dto.runtimeSessionId ?? dto.claudeSessionId ?? undefined,
          finishedAt: new Date(),
          // The engine failed with no end asked (design §12.1 W6): the failure is the carrying turn's, recorded below,
          // and copied here in the release's own write. Any other release: the CANCELLED of the turn it cut off, recorded
          // below, when there is one.
          ...(engineFailed ? { lastTurnOutcome: 'FAILED' } : cutOffTurn ? { lastTurnOutcome: 'CANCELLED' } : {}),
          // Worktree isolation outcome reported by the runner: the branch it committed
          // the work to, the base it forked from, what it did (worktree/shared-nogit),
          // and the per-file diff summary. Each left untouched when the runner omits it.
          branch: dto.branch ?? undefined,
          baseSha: dto.baseSha ?? undefined,
          // The worktree's actual HEAD branch at completion → the bar flags divergence from the
          // tracked `branch` / offers Adopt for a session that finished on a checkout -b branch.
          ...(dto.worktreeBranch !== undefined ? { worktreeBranch: dto.worktreeBranch } : {}),
          // And that branch's tip after the finalize commit, which the delivered identity of a DONE
          // task is frozen from below (§10.5 O-L4). Written when reported: an older runner, and a park
          // checkpoint the next resume undoes, leave the tip the last live report gave.
          ...(storableBranchSha(dto.branchSha) ? { branchSha: dto.branchSha } : {}),
          // The branch's commits, for the status bar's commit list: written when reported, beside its tip.
          ...branchCommitsData(dto.branchCommits),
          ...(dto.isolationStatus === 'worktree' ? { moveSyncRef: null, moveSyncSha: null } : {}),
          isolationStatus: dto.isolationStatus ?? undefined,
          ...(dto.changedFiles !== undefined
            ? {
                changedFiles: dto.changedFiles as unknown as Prisma.InputJsonValue,
              }
            : {}),
          // Candidate branches for the ended session's "Merge to…" dropdown (older runners omit it).
          ...(dto.mergeTargets !== undefined ? { mergeTargets: dto.mergeTargets } : {}),
          ...(dto.defaultMergeTarget !== undefined ? { mergeDefaultTarget: dto.defaultMergeTarget } : {}),
          // What the runner MEASURED the checkout to be once finalization was done with it. This
          // used to be an unconditional `false`, on the reasoning that finalizeWorktree had just
          // committed everything — and so, on the runs where staging or committing failed, the
          // control plane overwrote the last true thing anyone knew about that checkout with the
          // assumption. The session then read as clean and merge-ready while its whole output sat
          // uncommitted, and the Commit action that could have rescued it was hidden by the same
          // false flag. A runner too old to report keeps the historical answer.
          ...(dto.worktreeDirty !== undefined ? { worktreeDirty: dto.worktreeDirty } : { worktreeDirty: false }),
          // A finalize that could not put the work on the branch is a failed commit, and it is
          // shown as one: same field, same place in the status bar, git's own words. Only ever
          // written on failure — a successful finalize leaves whatever the session's own Commit
          // actions last recorded alone — and never over a commit still in flight, whose own
          // outcome is the more specific answer to the same question and is still owed to the row.
          ...(dto.captureError && current.commitStatus !== 'pending'
            ? {
                commitStatus: 'error',
                commitError: dto.captureError.slice(0, 1000),
                // Paused on a missing git identity (below): the session says so, and what answers it.
                ...(identity ? { commitResultMessage: gitIdentityPausedLine(await runnerNameOf(tx, runner.id), identity.root) } : {}),
              }
            : {}),
          // The session is ending — Claude (and its background children) are gone, so neither
          // the background-shell set nor any in-flight sub-workspace (Task/Workspace) can still be live.
          // Clearing runningSubagents here is the teardown backstop for a sub-workspace that never got
          // its own terminal signal (e.g. an async workspace killed with the session), so the list
          // can't stay stuck on "Running Workspace…".
          ...CLEARED_RUNNING_WORK,
          ...(quotaRetryAt ? { retryAt: quotaRetryAt } : {}),
          ...(harnessRetry ? { retryAt: harnessRetry } : {}),
          ...(ladderRetryAt ? { retryAt: ladderRetryAt } : {}),
          ...signInColumns,
        },
      });
      const retryAt = quotaRetryAt ?? signInRetryAt ?? harnessRetry ?? ladderRetryAt ?? current.retryAt;
      if (res.count === 0) return { finalized: false, effectiveStatus, keepCheckout, retryAt };
      if (current.endReason === SessionEndReason.MOVED && dto.moveSyncId) {
        await recordMovePush(tx, runner.id, sessionId, 'release', dto);
      }
      // The turn that carries the engine's failure, under the Session lock taken above and before the drain below
      // answers it: the one in flight, else the one the claim was for, else, with nothing queued (the events the
      // runner's link gave up were the last turn's), the latest (common/carrying-turn.ts).
      if (engineFailed) {
        const carrying = await carryingTurnOf(tx, sessionId, { orLatest: true });
        if (carrying) {
          await recordCarryingTurnOutcome(tx, carrying, 'FAILED', dto.error ?? null, releaseFailure.failureCode ?? UNCLASSIFIED_FAILURE);
        }
      }
      // The turn a release that is not the engine's failure cut off, read above, before the drain below answers it.
      if (cutOffTurn) await recordCarryingTurnOutcome(tx, cutOffTurn, 'CANCELLED', dto.error ?? null);
      // A runner that reports success on a finalize nobody asked for: released engine_exited, which no reader takes for
      // finished work (common/session-release.ts releaseFinishedTheWork: no end reason). No current runner sends it;
      // said here if one does.
      if (!release && reportsSuccessWithNoEnd(current, dto.status as string)) {
        this.logger.warn(`session ${sessionId}: the runner reported success with no end requested; released engine_exited`);
      }
      // This finish may be the one a DONE task's identity was waiting for: its work has stopped moving
      // once every work session has finished (§10.5 O-L4 3).
      const delivered = await settleDeliveredIdentityAfterFinish(tx, current);
      await retireSessionInboxGeneration(tx, sessionId);
      // Persist the committed branch's per-file diffs to the side table (see turn-complete) —
      // off the session payload, fetched on demand when a file's diff is opened.
      if (dto.changedDiff !== undefined) {
        await tx.sessionDiff.upsert({
          where: { sessionId },
          create: {
            sessionId,
            patches: dto.changedDiff as unknown as Prisma.InputJsonValue,
          },
          update: {
            patches: dto.changedDiff as unknown as Prisma.InputJsonValue,
          },
        });
      }
      const currentWork = await terminalizePendingCurrentWorkSteers(tx, sessionId, {
        includeInFlight: true,
        inFlightOutcome: 'UNCONFIRMED',
        code: CURRENT_WORK_SESSION_FINALIZED,
        reason:
          `Delivery could not be confirmed before the runner finalized the session as ${effectiveStatus}.`,
      });
      const currentWorkTerminalized = currentWork.terminalizedTurnIds.length;
      // A Watch wake still queued goes with the drain below, unrun: its delivery stops reading
      // DELIVERED first (watches/watch-wake-drain.ts).
      await deadLetterQueuedWatchWakes(tx, sessionId, {
        code: 'OBSERVER_SESSION_ENDED',
        ending: `the runner finalized it as ${effectiveStatus}`,
      });
      // And an exception item queued for this conversation (projects/project-open-item.ts).
      await returnQueuedTurns(tx, sessionId, { code: 'SESSION_ENDED', ending: true });
      // And what rides on session requests, after the status write above, for the reason the failed
      // turn's drain gives (sessions/session-request.ts) — the turn still in flight included, since
      // the drain below answers it without its engine having finished it.
      await settleUnrunSessionRequests(tx, sessionId, {
        code: 'SESSION_ENDED',
        closesRequests: true,
        retryArmed: retryAt != null,
      });
      // And a wakeup filed onto a `bg-wake:` turn still queued, which the drain below answers unrun: held
      // for an armed retry or dropped, and taken out of its loop's runs (wake-turn-withdraw.ts).
      const droppedWakeups = await settleUnrunWakeTurns(tx, sessionId, { drained: true });
      // Drain any queued turns so nothing can be leased after the session ends. A turn HELD for its
      // translation is never leased and stays as it is (DRAIN_SKIPS_HELD).
      await tx.conversationTurn.updateMany({
        where: { sessionId, status: { notIn: DRAIN_SKIPS_HELD } },
        data: { status: 'ANSWERED', answeredAt: new Date() },
      });
      // Every turn of this session has just ended, so every tool call still waiting on one is now
      // unanswerable. Same predicate as the turn boundary, evaluated after the drain that made it
      // true rather than before it.
      await reapApprovalsOfEndedTurns(tx, sessionId);
      // An Agent check this run was, ended without its verdict (projects/criterion-check-ended.ts).
      const checksSettled = failureReported || retryAt != null ? [] : await settleChecksOfEndedRun(
        tx,
        { sessionId, taskId: current.taskId },
        `the runner finalized its run as ${effectiveStatus}${dto.error ? ` (${dto.error})` : ''}`,
      );
      // Abnormal end (FAILED/CANCELLED): if the workspace never got to finalize its
      // task, reclaim a now-stalled IN_PROGRESS task so it stops looking like it's
      // still running. A genuine FAILED run lands the task at FAILED (needs a human);
      // a CANCELLED (user end) goes back to OPEN (retryable). SUCCEEDED is left alone —
      // the workspace owns DONE.
      let taskReclaimed = false;
      let dispatchRefused = false;
      // A failure its turn report settled: the task is told now, as the old protocol's failed turn tells it in the write
      // that releases its session.
      if (failureReported && current.taskId) {
        taskReclaimed = await releaseTaskAfterFailedTurn(tx, sessionId, current);
      }
      // Not with the one retry of an Orbit fault armed above: the run goes on in 30 seconds, and its task is told
      // nothing yet, as a failed turn with a retry armed tells it nothing (turnComplete's retryPending). Spent, the
      // same end comes back with none armed and tells it here.
      if (current.taskId && orbitStop) {
        taskReclaimed = await reclaimStalledTask(tx, current.taskId);
      } else if (current.taskId && effectiveStatus !== RunStatus.SUCCEEDED && !failureReported && !harnessRetry) {
        taskReclaimed = await reclaimStalledTask(
          tx,
          current.taskId,
          effectiveStatus === RunStatus.FAILED ? TaskStatus.FAILED : TaskStatus.OPEN,
          // A genuine failure also opens the project's exception item, in this transaction (contract
          // §4.3 C). A cancel does not: nobody's judgment is owed about work somebody stopped.
          effectiveStatus === RunStatus.FAILED
            ? {
                sessionId,
                how: 'RUNNER_FINALIZED_FAILED',
                error: dto.error || dto.result || 'run failed',
              }
            : undefined,
        );
        // Genuine failure (not a user cancel): leave a note on the task explaining it. A run the
        // runner refused at its checkout never started, so its note is the refusal itself, recorded
        // on the task beside it — the generic note says to run the task again, which is the one
        // thing that cannot help (tasks/task-dispatch-refusal.ts).
        if (effectiveStatus === RunStatus.FAILED) {
          const refused = readDispatchRefusal(dto.error, current);
          if (refused) {
            const at = new Date();
            await recordDispatchRefusal(tx, current.taskId, current, refused, at);
            dispatchRefused = true;
          } else {
            await postRunFailureComment(tx, current.taskId, sessionId, dto.error || dto.result || 'run failed');
          }
        }
      }
      // The run ended without getting its work onto its branch. Say so on the task, whatever the
      // run's own status was — a SUCCEEDED run whose acceptance command passed is exactly the case
      // that needs it, because nothing else about that task will ever mention the absence. The
      // acceptance ran against the working tree, which is where the work still is.
      if (current.taskId && dto.captureError) {
        await postWorkNotOnBranchComment(
          tx,
          current.taskId,
          dto.branch ?? current.branch,
          dto.captureError.slice(0, 1000),
        );
      }
      if (identity) {
        const projectId = await taskProjectId(tx, current.taskId);
        paused.request = await pauseForGitIdentity(tx, {
          ownerId: current.ownerId,
          runnerId: runner.id,
          root: identity.root,
          askingSessionId: sessionId,
          projectId,
          write: { kind: 'COMMIT', sessionId, taskId: current.taskId, projectId },
        });
      }
      return {
        finalized: true,
        effectiveStatus,
        // Whether the release was a failure, for account health and the replacement after the commit (§6.3, §7.3): a
        // failed turn's release too (a reported failed turn always releases FAILED), whose turn report recorded the
        // failure while the session was still live.
        releasedFailed: failedRun || failureReported,
        keepCheckout,
        retryAt,
        taskReclaimed,
        dispatchRefused,
        identityUnknown: delivered === 'IDENTITY_UNKNOWN',
        // This finish froze a DONE task's identity and decided the route its DONE left to it (§12.15
        // P-M1): a task that delivered nothing releases its dependents on this edge.
        identityFrozen: delivered === 'FROZEN',
        ownerId: current.ownerId,
        taskId: current.taskId,
        currentWorkTerminalized,
        // A session the runner finalizes while it runs a turn ends that turn here — completed, failed or
        // stopped — rather than at a turn-complete; one already parked has had its turn's end settled.
        failureReported,
        // A release after a failed turn: that turn's report owed the check, and made it.
        repairCheck: failureReported ? null : repairCheckAfter(current, turnStateOf(current) === 'IN_FLIGHT',
          effectiveStatus === RunStatus.SUCCEEDED),
        droppedWakeups,
        checksSettled,
      };
    }, loggedRetry(this.logger, 'runnerApi.finalize'));
    if (paused.request) await this.announceGitIdentityRequest(paused.request);
    // A run the region check refused or stopped (§10): the session goes on, so no settlement is announced. Its row
    // and its queue changed, and the runner's slot is free for another session.
    if ('regionRested' in outcome) {
      if (outcome.regionRested) {
        this.realtime.publishSessionUpdated(sessionId);
        this.realtime.publishQueuedTurnsChanged(sessionId);
        this.queue.notifySessionQueued(runner.id);
      }
      return { ok: true, keepCheckout: outcome.keepCheckout };
    }
    if (!outcome.finalized) return { ok: true, keepCheckout: outcome.keepCheckout };
    // What the run's end says of the account it spent (§6.3), now that its release and its failure kind are committed:
    // awaited, so the next dispatch reads it, and never in the way: it logs its own failure.
    // Idempotent per session, so a failed turn's report having told it already changes nothing.
    const releasedFailed = 'releasedFailed' in outcome && outcome.releasedFailed === true;
    await this.accountHealth?.afterRunEnd(sessionId, { failed: releasedFailed, until: dto.failure?.until ?? null });
    // A task run its account refused at admission is replaced at once (§7.3), off the response path: here once the
    // release has freed the task, which a failed turn's report may not have yet. Outside a project, hand a genuine
    // run failure to the creating session (independent of whether the task was IN_PROGRESS / reclaimed), deferring
    // only while a replacement dispatch is attempted.
    let deferredToReplacement = false;
    const finalizeDispatchRefused = 'dispatchRefused' in outcome && outcome.dispatchRefused === true;
    if (releasedFailed && !outcome.retryAt && !finalizeDispatchRefused && outcome.taskId && this.sessions) {
      const delivered = await deliverRunFailureToCreator(
        this.prisma, this.sessions, outcome.taskId, sessionId, { deferToReplacement: Boolean(this.tasks) },
      ).catch((error) => {
        this.logger.warn(
          `task failure of ${outcome.taskId} not handed to its creating session: `
          + `${error instanceof Error ? error.message : error}`,
        );
        return 'SKIPPED' as const;
      });
      deferredToReplacement = delivered === 'DEFERRED';
    }
    if (releasedFailed) this.replaceRefusedRun(sessionId, deferredToReplacement ? outcome.taskId : null);
    if (this.landingCandidates) {
      void this.landingCandidates.handleSessionEnded(sessionId, 'CRASH').catch((error) => this.logger.warn(
        `landing candidate finalize hook for ${sessionId} failed: `
        + `${error instanceof Error ? error.message : error}`,
      ));
    }
    // The one-shot wakeups this finalize dropped with its FAILED session, no retry armed: their owner is
    // told, once, now that the drop has committed (contract §4).
    signalDrainedWakeups(this.push, this.logger, outcome.droppedWakeups ?? []);
    if ('checksSettled' in outcome) {
      await reprojectAfterSettledChecks(this.prisma, outcome.checksSettled, this.logger);
    }

    if (
      'taskReclaimed' in outcome
      && outcome.taskReclaimed
      && outcome.taskId
    ) {
      this.realtime.publishTaskChanged(sessionId, outcome.taskId);
      // A failed turn's task, told at its release: what the old protocol's failed turn delivers after its commit.
      if ('failureReported' in outcome && outcome.failureReported) {
        await this.tasks?.deliverTaskExceptionsAfterCommit(outcome.taskId)
          .catch((error) => this.logger.warn(
            `task exception delivery after the release of ${sessionId} failed: `
            + `${error instanceof Error ? error.message : error}`,
          ));
      }
      // The exception item this finalize opened, handed over (contract §4.4 X-D4 1). Before today
      // this door reclaimed the task and told nobody at all.
      await this.openItems?.deliverForTasks([outcome.taskId]);
    }
    // The item a DONE task's unknown identity opened when this finish settled its work (O-T1), or the
    // WORK_ELSEWHERE one its frozen identity opened (§12.15 P-M1).
    if ('identityUnknown' in outcome && (outcome.identityUnknown || outcome.identityFrozen) && outcome.taskId) {
      await this.openItems?.deliverForTasks([outcome.taskId]);
    }
    // §12.15 P-M1, J10's second edge for a DONE written while its work moved: the finish decided the
    // route, and a task that delivered nothing releases its dependents now. A predicate the 60 s
    // ready sweep asks too, so a process that dies here costs one sweep.
    if ('identityFrozen' in outcome && outcome.identityFrozen && outcome.taskId && outcome.ownerId) {
      await this.tasks?.dispatchDependentsOfSettledWork(outcome.ownerId, outcome.taskId).catch((error) =>
        this.logger.warn(`dependents of task ${outcome.taskId} not dispatched after its work settled: ${
          error instanceof Error ? error.message : error}`));
    }
    // The refusal this finalize recorded: the task row moved, and the project's coordinator is told,
    // because nothing else about a start that never became a run would tell anybody.
    if ('dispatchRefused' in outcome && outcome.dispatchRefused && outcome.taskId) {
      if (!outcome.taskReclaimed) this.realtime.publishTaskChanged(sessionId, outcome.taskId);
      if (this.tasks) {
        await this.tasks.deliverDispatchRefusalAfterCommit(outcome.taskId);
      } else if (this.sessions) {
        await deliverDispatchRefusalToCreator(this.prisma, this.sessions, outcome.taskId)
          .catch((error) => this.logger.warn(
            `dispatch-refusal creator delivery for ${outcome.taskId} failed: `
            + `${error instanceof Error ? error.message : error}`,
          ));
      }
    }
    // §12.5 W6: a failed landing handed to this work session while it was on its way to its DONE's end
    // is delivered now that the end is over — the landing-fix turn revives it. Nothing for any other.
    if ('taskId' in outcome && outcome.taskId) await this.openItems?.offerLandingFixesTo(sessionId);
    if ('currentWorkTerminalized' in outcome && (outcome.currentWorkTerminalized ?? 0) > 0) {
      this.realtime.publishQueuedTurnsChanged(sessionId);
    }
    // As after a settled turn: a merge recovery may be owed a check, off the response path.
    if ('repairCheck' in outcome && outcome.repairCheck) {
      void this.checkRecoveryAfterTurn(sessionId, outcome.repairCheck, new Date());
    }

    this.realtime.publish(sessionId, {
      seq: Number.MAX_SAFE_INTEGER,
      type: RunEventType.STATUS,
      ts: new Date().toISOString(),
      // See turn-complete: an armed retry means this end is not the outcome yet, so the event
      // carries the moment it resumes and publish() withholds the settlement announcement.
      payload: {
        status: outcome.effectiveStatus,
        final: true,
        ...(outcome.retryAt ? { retryAt: outcome.retryAt.toISOString() } : {}),
      },
    });
    return { ok: true, keepCheckout: outcome.keepCheckout };
  }

  /**
   * The end of a run the region check refused or stopped (docs/claude-region-check-contract.md §10), inside finalize's
   * transaction and under its session lock: the run is over, the session is not.
   *
   *   - Refused (`region_refused`): the runner never started the engine. The session goes back in the queue as a hold,
   *     PENDING with the sentence, and every message it was sent stays queued for the claim that follows the hold's
   *     release (§11).
   *   - Stopped (`region_stopped`): a confirmed flip stopped the turn the engine was running (④). That turn is answered
   *     and not replayed, and what was sent to it as current work is written off as finalize writes it off. The session
   *     rests AWAITING_INPUT with the stopped sentence, resumable — or PENDING under the hold when messages wait.
   *
   * Either way its checkout is kept and what the runner reports of it is written as every finalize writes it, what the
   * run had running went with its process, no task is reclaimed and no queue is drained. Answered as finalize answers
   * a session it did not finalize, with `regionRested` saying whether this report moved it.
   */
  private async restRegionGatedRun(
    tx: Prisma.TransactionClient,
    sessionId: string,
    dto: RunFinalizeRequest,
    stopped: boolean,
  ) {
    if (stopped) {
      await tx.conversationTurn.updateMany({
        where: { sessionId, kind: { in: ['message', 'shell'] }, status: 'IN_FLIGHT' },
        data: { status: 'ANSWERED', answeredAt: new Date() },
      });
      await terminalizePendingCurrentWorkSteers(tx, sessionId, {
        includeInFlight: true,
        inFlightOutcome: 'UNCONFIRMED',
        code: CURRENT_WORK_SESSION_FINALIZED,
        reason: 'Delivery could not be confirmed before the runner stopped the turn for its region.',
      });
    }
    const waiting = await tx.conversationTurn.count({
      where: { sessionId, kind: { in: ['message', 'shell'] }, status: 'PENDING' },
    });
    const status = stopped && waiting === 0 ? RunStatus.AWAITING_INPUT : RunStatus.PENDING;
    const rested = await tx.session.updateMany({
      where: { id: sessionId, ...turnStateFilter(['IN_FLIGHT', 'ABANDONED', null]) },
      data: {
        turnState: turnStateOfWord(status),
        error: dto.error || dto.result || null,
        engineTurnActive: false,
        ...CLEARED_RUNNING_WORK,
        branch: dto.branch ?? undefined,
        baseSha: dto.baseSha ?? undefined,
        ...(dto.worktreeBranch !== undefined ? { worktreeBranch: dto.worktreeBranch } : {}),
        ...(storableBranchSha(dto.branchSha) ? { branchSha: dto.branchSha } : {}),
        // The branch's commits, for the status bar's commit list: written when reported, beside its tip.
        ...branchCommitsData(dto.branchCommits),
        isolationStatus: dto.isolationStatus ?? undefined,
        ...(dto.changedFiles !== undefined ? { changedFiles: dto.changedFiles as unknown as Prisma.InputJsonValue } : {}),
        ...(dto.mergeTargets !== undefined ? { mergeTargets: dto.mergeTargets } : {}),
        ...(dto.defaultMergeTarget !== undefined ? { mergeDefaultTarget: dto.defaultMergeTarget } : {}),
        ...(dto.worktreeDirty !== undefined ? { worktreeDirty: dto.worktreeDirty } : {}),
      },
    });
    if (rested.count > 0) {
      if (dto.changedDiff !== undefined) {
        const patches = dto.changedDiff as unknown as Prisma.InputJsonValue;
        await tx.sessionDiff.upsert({ where: { sessionId }, create: { sessionId, patches }, update: { patches } });
      }
      // A tool call still waiting on the stopped turn can no longer be answered.
      await reapApprovalsOfEndedTurns(tx, sessionId);
    }
    return {
      finalized: false as const,
      effectiveStatus: status,
      keepCheckout: true,
      retryAt: null,
      regionRested: rested.count > 0,
    };
  }

  /**
   * Settle a session's pending transcript import — the runner's import step, which is the whole
   * of the claim that carries it and spawns no engine after it. `ok` clears the
   * `importSourceCwd` marker (CAS, so a retried ok after a lost reply is a no-op), may carry the
   * real title read out of the transcript, moves the session to the fork the runner placed when it
   * says it forked (sessions/import-fork.ts), and parks the session: AWAITING_INPUT, or PENDING when
   * a message is already queued, so the claim it was holding is released and the engine starts
   * with the first message instead. A failure moves the session to Trash (FAILED + deletedAt)
   * with the reason, and the runner reports that run end via /finalize as usual, whose LIVE
   * filter leaves this Trash'd row alone.
   */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/import-result')
  async importResult(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() body: { leaseOwner?: string; ok?: boolean; error?: string; title?: string; forked?: boolean },
  ) {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    // See turnComplete: the title is read out of the transcript file being imported, so it is
    // workspace bytes reaching a text column.
    const dto = stripNul(body);
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner);
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      await this.lockSessionLeaseOwner(tx, sessionId, runner.id, leaseOwner);
      if (dto?.ok) {
        // The import is the whole of this claim's work and it spawns no engine, so this receipt
        // is the last thing the runner does before releasing it — which makes this the only place
        // that can move the session off RUNNING. Nothing else ever would: a RUNNING row with no
        // engine holds a runner slot and is never offered to a claim again, so leaving it here
        // would strand the session the import just made readable.
        //
        // Where it stops is decided the way a completed turn's park is (see turn-complete): a
        // message that arrived while the import was running is already queued and needs a runner,
        // so the session goes back to PENDING and the next claim is what spawns the engine for it.
        // With nothing queued there is no turn to run, and AWAITING_INPUT leaves the session
        // claimable by the first message a person sends — that claim is the one that spawns,
        // --resuming the transcript this one placed.
        //
        // A session cancelled mid-import parks too. The 'end' turn that cancel queued has no
        // engine to consume it either way, and parking is what releases the slot; the row reads
        // as ended from cancelRequestedAt, and getSendable refuses to arm it with a new message.
        const pendingExecutable = await tx.conversationTurn.count({
          where: { sessionId, kind: { in: ['message', 'shell'] }, status: 'PENDING' },
        });
        // A fork: resuming the transcript where it lay would have shared the file with the
        // conversation it came from, so the runner placed a copy under importForkSessionId of
        // this session's Claude id, and the session resumes that from now on. Derived, never
        // taken from the request: the fork is the one id a runner may move a session to.
        const resumed = dto.forked === true
          ? (await tx.session.findUnique({ where: { id: sessionId }, select: { runtimeSessionId: true } }))
            ?.runtimeSessionId ?? null
          : null;
        const fork = resumed ? importForkSessionId(resumed) : undefined;
        // CAS on the pending marker: a replayed ok (the runner crashed between this POST and its
        // reply) matches nothing and reports applied:false instead of applying twice. Same for a
        // row some other writer already finalized — the status guard keeps this from resurrecting
        // one, and the marker it leaves behind is inert on a session that can no longer be claimed.
        const res = await tx.session.updateMany({
          where: { id: sessionId, importSourceCwd: { not: null }, ...turnStateFilter(['IN_FLIGHT']) },
          data: {
            importSourceCwd: null,
            // The runner read a real title out of the transcript; it wins over the placeholder.
            ...(dto.title ? { title: dto.title } : {}),
            ...(fork ? { runtimeSessionId: fork } : {}),
            turnState: pendingExecutable > 0 ? 'QUEUED' : null,
          },
        });
        // Applied is what clients have to reconcile — the row's status moved, not just its title.
        // A fork is answered with the id the session resumes, so the runner keeps its copy only
        // when it is the one read: the fork once written, or on a replay the id the first attempt
        // wrote. A control plane that predates forks answers without it.
        return {
          applied: res.count > 0,
          failed: false,
          announced: res.count > 0,
          ...(dto.forked === true ? { runtimeSessionId: res.count > 0 && fork ? fork : resumed } : {}),
        };
      }
      // The transcript could not be read, verified or replayed. Unconditional: an import that
      // failed has no other state to write, and no second attempt is expected to succeed.
      await tx.session.update({
        where: { id: sessionId },
        data: {
          turnState: null,
          error: dto.error ?? 'import failed',
          deletedAt: new Date(),
          // Released with the status, as every terminal write is (design §4.2).
          finishedAt: new Date(),
        },
      });
      return { applied: false, failed: true, announced: true };
    }, loggedRetry(this.logger, 'runnerApi.importResult'));
    // Wake live clients: the imported session just got its real title (or went to Trash).
    if (outcome.announced) this.realtime.publishSessionUpdated(sessionId);
    // A transcript Claude never titled still reads as its placeholder: name it from its first
    // prompt, which the events this import just stored hold (SessionsService.nameUntitledImport).
    if (outcome.applied && !dto.title) void this.sessions?.nameUntitledImport(sessionId);
    return { ok: true, ...outcome };
  }

  /** Startup worktree GC support: given the session ids of leftover checkouts on the runner,
   *  return which are safe to remove. A checkout is kept while its session still exists, is
   *  neither Completed nor deleted, and is still assigned to this runner — it stays resumable, so
   *  idle-parked sessions survive a runner restart. Everything else (Completed, deleted, missing,
   *  or moved to a workspace on another runner — docs/session-folders-move-design.md §5.4) is
   *  removable leftover. The runner keeps a checkout's branch, and never removes a dirty one.
   *
   *  `resumable` is a second answer, about the sessions that are kept: the ones at rest here, whose
   *  next message brings them back through a new checkout of the branch named beside them. All it
   *  says is that; a runner short of disk decides from the checkout itself whether one of them can go
   *  (docs/runner-troubleshooting.md). A runner that predates it reads `removable` alone, which
   *  this does not change.
   *
   *  `ended` is a third, also about sessions that are kept: the ones that are over (endedOn), whose checkouts go
   *  before those of sessions somebody is waiting on, and by the same rule. They are not `removable`, because
   *  nobody marked them Completed: that answer frees a checkout with whatever git ignores in it, and the uploads,
   *  SubAgent records and transcripts a later message would need. One that a message would resume is in `resumable`
   *  as well, which is all a runner that predates `ended` reads. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/worktrees-removable')
  async worktreesRemovable(
    @CurrentRunner() runner: { id: string; ownerId?: string },
    @Body() dto: WorktreesRemovableRequest,
  ): Promise<WorktreesRemovableResponse> {
    const ids = (dto.ids ?? []).slice(0, 1000);
    const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    const valid = ids.filter((id) => UUID.test(id));
    const keepRows = valid.length
      ? await this.prisma.session.findMany({
          where: {
            id: { in: valid },
            completedAt: null,
            archivedAt: null,
            deletedAt: null,
            // Assigned here, or to no runner and of an account this runner works for. A team's session stays assigned
            // to a runner its person took back, and its checkout is kept as any other's. Whatever another account's
            // session of that id is doing is not this runner's to learn, and a checkout none of these names is leftover.
            OR: [
              { assignedRunnerId: runner.id },
              {
                assignedRunnerId: null,
                ...(runner.ownerId !== undefined
                  ? { OR: [{ ownerId: runner.ownerId }, { owner: { members: { some: { addedRunners: { some: { runnerId: runner.id } } } } } }] }
                  : {}),
              },
            ],
          },
          select: {
            id: true,
            ...TURN_STATE_SELECT,
            completedAt: true,
            archivedAt: true,
            deletedAt: true,
            cancelRequestedAt: true,
            startedAt: true,
            numTurns: true,
            runtimeSessionId: true,
            assignedRunnerId: true,
            branch: true,
            openedBy: true,
            endReason: true,
            retryAt: true,
          },
        })
      : [];
    // Detached read-only landing sessions (LANDING_VERIFIER and POLICY_GATE) leave completedAt null
    // and branch null after submitting their report or verdict. A finished/idle verifier is never
    // resumed (retries allocate a new session id); an idle policy gate is only resumed while a
    // candidate in PREPARING/PLANNING/VERIFYING/JUDGING still names it as policySessionId.
    const isIdleLandingSession = (r: (typeof keepRows)[number]) => {
      const turn = turnStateOf(r);
      return turn !== 'QUEUED' && turn !== 'IN_FLIGHT' && (r.startedAt != null || r.finishedAt != null);
    };
    const idlePolicyGateIds = keepRows
      .filter((r) => r.openedBy === 'POLICY_GATE' && isIdleLandingSession(r))
      .map((r) => r.id);
    const livePolicyGateIds = new Set(
      idlePolicyGateIds.length
        ? (
            await this.prisma.projectLandingCandidate.findMany({
              where: {
                policySessionId: { in: idlePolicyGateIds },
                state: { in: ['PREPARING', 'PLANNING', 'VERIFYING', 'JUDGING'] },
              },
              select: { policySessionId: true },
            })
          )
            .map((c) => c.policySessionId)
            .filter((id): id is string => id !== null)
        : [],
    );
    const keptRows = keepRows.filter((r) => {
      if (r.openedBy === 'LANDING_VERIFIER' && isIdleLandingSession(r)) return false;
      if (r.openedBy === 'POLICY_GATE' && isIdleLandingSession(r) && !livePolicyGateIds.has(r.id)) return false;
      return true;
    });
    const keep = new Set(keptRows.map((r) => r.id));
    return {
      removable: ids.filter((id) => !keep.has(id)),
      resumable: keptRows.flatMap((r) =>
        r.branch != null && restsResumableOn(runner.id, r) ? [{ id: r.id, branch: r.branch }] : [],
      ),
      ended: keptRows.flatMap((r) => (endedOn(runner.id, r) ? [{ id: r.id, branch: r.branch }] : [])),
    };
  }

  /** Outcome of a heartbeat-delivered MergeCommand — persist it so the worktree status bar
   *  can show merged ✓ / conflict / error. mergedAt + cleared error on success; the message
   *  (git stderr / failed precondition) is kept for conflict/error. `released` is not an
   *  outcome: a runner that drained before touching the repo hands the claim back. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/merge-result')
  async mergeResult(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: SessionMergeResultRequest,
  ) {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    if (
      dto?.status !== 'merged' &&
      dto?.status !== 'conflict' &&
      dto?.status !== 'error' &&
      dto?.status !== 'released' &&
      dto?.status !== 'pull_request'
    ) {
      throw new BadRequestException('invalid merge result status');
    }
    const operationId = parseLeaseGeneration(dto?.operationId, 'operationId');
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner, 'leaseOwner');
    if (!!operationId !== !!leaseOwner) {
      throw new BadRequestException('operationId and leaseOwner must be provided together');
    }
    const released = dto.status === 'released';
    // Handing a claim back is only meaningful for the owner-bearing protocol: a legacy
    // request has no recorded owner to clear.
    if (released && !operationId) {
      throw new BadRequestException('released requires the claimed operation');
    }
    const merged = dto.status === 'merged';
    // Set by the §7 authority below, and read by the receipt writer further down. Declared out here
    // because `withTransactionRetry` may run the closure again, and each run re-derives it.
    let landedCheckpointId: string | null = null;
    // The project a receipt was actually WRITTEN for, carried out of the transaction so its
    // completion-input facts can be delivered once it has committed. A set rather than a variable
    // because `withTransactionRetry` may run the closure again and would otherwise leave a project
    // named by an attempt that was thrown away — re-adding the same id is a no-op, and the closure
    // adds nothing on the paths that write no receipt.
    // ...and the task whose work it landed, because that is what the dispatch edge is keyed on
    // (§2.5 J10). A Map rather than a Set for the same reason it was a Set: re-adding the same
    // project on a retried attempt overwrites rather than accumulates.
    const receiptProjects = new Map<string, string | null>();
    // The landed receipts this request recorded, for the landing subject they settle after the
    // commit (§2.9 LS3 / errata E5). Keyed by project and task so a retried closure overwrites
    // rather than accumulates.
    const landedReceipts = new Map<string, { projectId: string; taskId: string; result: 'MERGED' | 'ALREADY_MERGED' }>();
    // The owner items the receipt opened (§10.6 O-R3), pushed once after the commit (§7.6 V12). Keyed by
    // project, so a retried closure overwrites rather than accumulates.
    const openedOwnerItems = new Map<string, string[]>();
    // The landed merge this request recorded, which the wiki follows after the commit (contract
    // `docs.follow.triggers.merge`). Keyed by session, so a retried closure overwrites rather than accumulates.
    const landedMerges = new Map<string, { sessionId: string; sourceSha: string; targetBranch: string }>();
    // docs/design/protected-branch-landing.md §4.6: the pull request a `pull_request` result left this Merge waiting
    // on, for the door to open after the commit. Reset by every attempt of the closure.
    let waitingPullRequestId: string | null = null;
    // A merge git had no name or email for wrote nothing: it is paused and the owner asked for one, not failed.
    const identity = dto.status === 'error' ? gitIdentityRefusal(dto.code, dto.root) : null;
    const paused: { request: PausedForGitIdentity | null } = { request: null };
    // Retried whole. The worktree-op claim is re-read under its row lock inside the closure, so a
    // re-run either still owns the operation it is reporting on or finds it reclaimed — the same
    // two outcomes a first attempt has.
    await withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          status: string;
          turnState: string | null;
          finishedAt: Date | null;
          inboxLeaseOwner: string | null;
          mergeStatus: string | null;
          mergeOperationId: string | null;
          mergeOperationOwner: string | null;
          ownerId: string;
          taskId: string | null;
          branch: string | null;
          mergeTarget: string | null;
          mergeCheckpointId: string | null;
          mergeRecoveryAction: string | null;
          mergeRecovery: unknown;
          mergeRequestedBy: string | null;
          mergeRequestedById: string | null;
          mergeOwnerTokenFor: string | null;
          mergePinnedSha: string | null;
          branchSha: string | null;
        }>
      >`
        SELECT ${legacySessionStatusSql('"session"')} AS "status", ${sessionTurnStateSql('"session"')} AS "turnState", "finished_at" AS "finishedAt", "inbox_lease_owner" AS "inboxLeaseOwner",
               "merge_status" AS "mergeStatus",
               "merge_operation_id" AS "mergeOperationId",
               "merge_operation_owner" AS "mergeOperationOwner",
               "owner_id" AS "ownerId", "task_id" AS "taskId",
               "branch", "merge_target" AS "mergeTarget",
               "merge_checkpoint_id" AS "mergeCheckpointId",
               "merge_recovery_action" AS "mergeRecoveryAction",
               "merge_recovery" AS "mergeRecovery",
               "merge_requested_by" AS "mergeRequestedBy",
               "merge_requested_by_id" AS "mergeRequestedById",
               "merge_owner_token_for" AS "mergeOwnerTokenFor",
               "merge_pinned_sha" AS "mergePinnedSha",
               "branch_sha" AS "branchSha"
        FROM "session"
        WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runner.id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new ForbiddenException('session does not belong to this runner');
      }
      const current = locked[0];
      // A terminal merge has no live supervisor and is claimed by the operation owner.
      // An open merge additionally remains fenced to the current Session owner.
      const legacyAttempt =
        !operationId &&
        !leaseOwner &&
        current.mergeStatus === 'pending' &&
        current.mergeOperationId === null &&
        current.mergeOperationOwner === null;
      const modernAttempt =
        !!operationId &&
        !!leaseOwner &&
        current.mergeStatus === 'pending' &&
        current.mergeOperationId === operationId &&
        current.mergeOperationOwner === leaseOwner &&
        (!isHeld(current) || current.inboxLeaseOwner === leaseOwner);
      if (!legacyAttempt && !modernAttempt) {
        throw new ConflictException('merge operation is no longer current');
      }
      if (released) {
        // Back to the state the click produced: still pending, nobody executing. The
        // request survives the restart and the successor process claims it.
        await tx.session.update({
          where: { id: sessionId },
          data: { mergeOperationOwner: null },
        });
        return;
      }
      waitingPullRequestId = null;
      if (dto.status === 'pull_request') {
        waitingPullRequestId = await recordSessionMergePullRequest(tx, { sessionId, current, dto, modern: modernAttempt });
        return;
      }
      const approved = readMergeRecovery(current.mergeRecovery);
      const reported = readMergeRecovery(dto.recovery);
      // Done (`confirm-landed`) is fenced on the previewId of the result it closes, as every other recovery
      // action is, and the runner mints one only for a check that goes on to build a candidate. A check that
      // found the session already on origin comes back without one, so it is given one of its own here.
      const recovery = reported?.code === 'ALREADY_LANDED' && !reported.previewId
        ? { ...reported, previewId: randomUUID().replace(/-/g, '') }
        : reported;
      if (current.mergeRecoveryAction === 'preview' && merged) {
        throw new ConflictException('a read-only recovery preview cannot report a landing');
      }
      if (dto.recovery && (!recovery ||
          JSON.stringify(dto.recovery).length > 1_200_000)) {
        throw new BadRequestException('invalid or oversized merge recovery result');
      }
      if (merged && current.mergeRecoveryAction &&
          (!approved || !recovery || !['DONE', 'LOCAL_SYNC_PENDING'].includes(recovery.code) ||
           !mergeRecoveryReady({ ...approved, code: 'READY' }) || !/^[0-9a-f]{40}$/.test(dto.mergedSha ?? '') ||
           dto.sourceSha !== approved.sourceSha || dto.targetBranch !== approved.targetBranch ||
           !['previewId', 'repoRoot', 'sourceSha', 'localSha', 'remoteSha', 'candidateSha', 'candidateTreeSha', 'rebaseBaseSha', 'targetBranch']
             .every((key) => recovery[key as keyof MergeRecovery] === approved[key as keyof MergeRecovery]))) {
        throw new ConflictException('the reported landing differs from the approved recovery candidate');
      }
      // `[K6]` §7, fail-closed, and deliberately BEFORE every write below.
      //
      // The runner is handed `requiredSourceSha` and is the only party that can compare it against
      // a working tree — but an older runner never reads it and a broken one can ignore it, and
      // either would then report a merge of some other commit. What followed used to be: the
      // projection is written (`branch_merged`, `merged_source_sha`), then a receipt is written,
      // and because no checkpoint matches that commit the receipt gets a NULL `checkpoint_id` —
      // which is precisely the shape 0152's own trigger is required to let through, for the old
      // replicas that legitimately produce it. An unverified tip would land as a fact.
      //
      // So the decision is taken here, from what THIS server persisted when it authorised the
      // operation, under the same row lock and inside the same fence that just proved this report
      // belongs to the operation in flight. A refusal rolls the whole transaction back: no
      // projection, no receipt, no state change of any kind. Only a LANDED claim is judged — a
      // conflict or an error is the truth about an attempt somebody made, and refusing those would
      // delete the audit and wedge the operation that is trying to report itself finished.
      const reportedSourceSha = (dto.sourceSha ?? '').trim().toLowerCase() || null;
      if (merged) {
        const authority = await reportedLandingAuthority(tx, {
          ownerId: current.ownerId,
          taskId: current.taskId,
          mergeCheckpointId: current.mergeCheckpointId,
          sourceSha: reportedSourceSha,
        });
        if (authority.decision !== 'ALLOWED') {
          throw new ConflictException(`${authority.decision}: ${authority.detail}`);
        }
        landedCheckpointId = authority.checkpointId;
      }

      // A merge refused for want of a git identity is paused: the owner's request records it, and answering that
      // request queues it again through Merge. A recovery action is the owner's own press on a check they are looking
      // at, and keeps the runner's answer as before. No receipt is written for it — nothing was attempted
      // on the repository, so there is no outcome to record — and the session reads the pause, not git's words.
      paused.request = null;
      if (identity && current.mergeRecoveryAction === null) {
        const projectId = await taskProjectId(tx, current.taskId);
        paused.request = await pauseForGitIdentity(tx, {
          ownerId: current.ownerId,
          runnerId: runner.id,
          root: identity.root,
          askingSessionId: sessionId,
          projectId,
          write: {
            kind: 'MERGE', sessionId, taskId: current.taskId, projectId,
            mergeTarget: current.mergeTarget,
            ...(current.mergePinnedSha ? { pinnedSourceSha: current.mergePinnedSha } : {}),
            requestedBy: current.mergeRequestedBy === 'USER' || current.mergeRequestedBy === 'AGENT' ? current.mergeRequestedBy : null,
            ...(current.mergeRequestedById ? { requestedById: current.mergeRequestedById } : {}),
          },
        });
      }
      const pausedFor = paused.request;
      if (pausedFor && identity) {
        await tx.session.update({
          where: { id: sessionId },
          data: {
            mergeStatus: 'error',
            mergeError: gitIdentityPausedLine(pausedFor.runnerName, identity.root),
          },
        });
        return;
      }
      // A landing that leaves no recovery standing ends the recovery action with it. LOCAL_SYNC_PENDING is the
      // landing still being finished: it keeps both, for sync-local.
      const recoveryKept = !!recovery && recovery.code !== 'DONE';
      const failure = mergeFailureMessage(current.mergePinnedSha, dto);
      const leftCommits = merged && pinnedMergeLeftCommits(current, dto.sourceSha);
      await tx.session.update({
        where: { id: sessionId },
        data: {
          mergeStatus: dto.status,
          mergeRecovery: recoveryKept ? recovery as unknown as Prisma.InputJsonValue : Prisma.DbNull,
          ...(merged && !recoveryKept ? { mergeRecoveryAction: null } : {}),
          mergeError: merged && recovery?.code !== 'LOCAL_SYNC_PENDING' ? null : failure,
          ...(!['preview', 'sync-local'].includes(current.mergeRecoveryAction ?? '') ? { mergedAt: merged ? new Date() : null } : {}),
          // A successful merge is authoritative even when ancestry/patch-id heuristics cannot
          // recognize its conflict-adapted replay.
          ...(merged
            ? {
                branchMerged: !leftCommits,
                mergedSourceSha: dto.sourceSha ?? null,
                // Landing is the session changing for its owner: its row moves (session.listed_at, session-listed-at.ts).
                listedAt: new Date(),
              }
            : {}),
          // On a successful merge, advance the recorded fork point to the merge tip.
          ...(merged && dto.mergedSha && !leftCommits && current.mergeRecoveryAction !== 'sync-local' ? { baseSha: dto.mergedSha } : {}),
        },
      });

      // §13.7 MR3: Orbit's own merge leaves a receipt too.
      //
      // Written in THIS transaction so a recorded merge and the session state it produced commit
      // together — a receipt that survives a rolled-back merge would be the worst row in the table.
      // Skipped only when the runner named no source tip: a receipt whose `sourceSha` is a guess
      // cannot be re-checked, and this table's whole value is that its rows can be.
      const sha = (value: string | undefined) => {
        const v = (value ?? '').trim().toLowerCase();
        return /^[0-9a-f]{40}$/.test(v) ? v : null;
      };
      const sourceSha = sha(dto.sourceSha);
      const mergedSha = sha(dto.mergedSha);
      const targetBranch = (dto.targetBranch ?? current.mergeTarget ?? '').trim();
      const sourceBranch = (current.branch ?? '').trim();
      // A success that cannot say where the target ended up is refused by 0128's CHECK, and
      // failing the merge-result write over it would turn a completed merge into an error the
      // runner retries forever. It is the same rule as the missing source tip: no checkable row,
      // no receipt.
      const checkable = current.mergeRecoveryAction !== 'preview' && current.mergeRecoveryAction !== 'sync-local' && sourceSha !== null && targetBranch !== '' && sourceBranch !== ''
        && (!merged || mergedSha !== null);
      if (checkable && sourceSha) {
        const task = current.taskId
          ? await tx.task.findUnique({
              where: { id: current.taskId },
              select: { projectId: true },
            })
          : null;
        if (task?.projectId) receiptProjects.set(task.projectId, current.taskId ?? null);
        // `[K6]` §7 / §13.7 MR2: a merge that moved nothing is `ALREADY_MERGED`, not `MERGED`.
        // Both are landed, so every projection below treats them alike; what the distinction
        // keeps is the one fact a reader cannot re-derive later — whether this request advanced
        // the target or found the work already there. Older runners never set the flag and keep
        // producing `MERGED`, which is what they always meant.
        const receiptResult = merged
          ? (dto.alreadyMerged ? 'ALREADY_MERGED' as const : 'MERGED' as const)
          : dto.status === 'conflict' ? 'CONFLICT' as const : 'ERROR' as const;
        const written = await MergeReceiptService.fromRunnerMergeResult(tx, {
          ownerId: current.ownerId,
          sessionId,
          taskId: current.taskId,
          projectId: task?.projectId ?? null,
          result: receiptResult,
          sourceBranch,
          sourceSha,
          targetBranch,
          targetShaBefore: sha(dto.targetShaBefore),
          // A merge that did not happen moved no target, so only a success names one.
          targetShaAfter: merged ? mergedSha : null,
          rebaseBaseSha: sha(dto.rebaseBaseSha),
          conflicts: dto.status === 'conflict' ? (dto.conflicts ?? []) : [],
          message: failure,
          operationId: dto.operationId ?? null,
          // §10.6 O-R3: who pressed Merge, as the door recorded it when it queued this operation.
          requestedBy: current.mergeRequestedBy === 'USER' || current.mergeRequestedBy === 'AGENT'
            ? current.mergeRequestedBy
            : null,
          requestedById: current.mergeRequestedById,
          // CP4: which verified point this landing is about, when there is one. Null for every
          // merge not under convergence management, which is almost all of them.
          // The checkpoint the SERVER authorised, for a landing it has just proved is that
          // checkpoint's commit. Looking one up FROM the reported sha would return null for
          // exactly the report that most needs to be refused, and a null here is what makes
          // 0152's acceptance trigger stand down.
          checkpointId:
            landedCheckpointId ??
            (await checkpointIdForCommit(tx, {
              ownerId: current.ownerId,
              taskId: current.taskId,
              commitSha: sourceSha,
            })),
          // docs/design/protected-branch-landing.md §5.2: pushed with the owner's own token, as the credential door
          // answered it for this very operation — never on the runner's word alone.
          ...(merged && dto.pushedAs === 'OWNER' && operationId && current.mergeOwnerTokenFor === operationId
            ? { pushedAs: { pushedAs: 'OWNER' as const, bypassedRules: storedBypassedRules(dto.bypassedRules) } }
            : {}),
        });
        if (task?.projectId) openedOwnerItems.set(task.projectId, written.ownerItemIds);
        if (receiptResult === 'MERGED' || receiptResult === 'ALREADY_MERGED') {
          landedMerges.set(sessionId, { sessionId, sourceSha, targetBranch });
        }
        if (task?.projectId && current.taskId
            && (receiptResult === 'MERGED' || receiptResult === 'ALREADY_MERGED')) {
          landedReceipts.set(`${task.projectId}:${current.taskId}`, {
            projectId: task.projectId,
            taskId: current.taskId,
            result: receiptResult,
          });
        }
      }
    }, loggedRetry(this.logger, 'runnerApi.mergeResult'));
    // The third receipt writer's own post-commit edge, and the reason it is written out here rather
    // than inside the closure above: `fromRunnerMergeResult` writes the receipt in THIS
    // transaction, so a delivery made from inside it would derive every fact from a world the
    // receipt is not yet in. `MergeReceiptService.record` takes this same edge for the other two
    // writers; here the transaction is ours, so the call is too. Failures are logged inside it —
    // the merge and the receipt are committed and a coordinator that could not be reached does not
    // un-record them.
    for (const [projectId, landedTaskId] of receiptProjects) {
      await this.mergeReceipts?.deliverProjectFactsAfterCommit(projectId, landedTaskId, {
        ownerItemIds: openedOwnerItems.get(projectId),
      });
    }
    // A merge into main is a fact the wiki follows (contract `docs.follow.triggers.merge`): after the commit, logged
    // and never raised.
    for (const landed of landedMerges.values()) await followWikiDocsAfterSessionMerge(this.prisma, landed);
    // §2.9 LS3 / errata E5: the merge also landed a task segment whose candidate this request
    // retired (M-T13). Its own transaction, after the receipt committed.
    for (const landed of landedReceipts.values()) {
      await settleTaskSegmentAfterReceipt(this.prisma, landed)
        .catch((error) => this.logger.warn(
          `landing settlement after merge-result failed: ${(error as Error)?.message ?? error}`));
    }
    if (paused.request) await this.announceGitIdentityRequest(paused.request);
    // §4.6 step 3: the Merge waits on its pull request, which the door opens on GitHub now that the row committed.
    if (waitingPullRequestId) await this.pullRequestDoor?.advance([waitingPullRequestId]);
    // §5.5: a Push as me Merge's outcome stays on its workspace.
    if (!released) await this.pushAsMe?.afterMergeResult(sessionId, dto);
    // The checkout is free again. A message the user sent while this merge executed is
    // parked PENDING behind the claim fence (see trySessionClaim); re-drive the queue so it
    // gets a slot now instead of on the next ≤5s poll. Not on `released`: the operation is
    // still pending and a successor process re-runs it.
    if (!released) this.queue.notifySessionQueued(runner.id);
    if (!released) this.sessions?.mergeSettled();
    return { ok: true };
  }

  /**
   * After the commit that paused a write on a missing git identity: the session the request shows in is now waiting on
   * its owner, so its row moves up and its signal changes, as any filing's does; a request this write filed is pushed to
   * the owner once. Never raised: the result is recorded either way.
   */
  private async announceGitIdentityRequest(paused: PausedForGitIdentity): Promise<void> {
    try {
      const request = await this.prisma.ownerRequest.findUnique({
        where: { id: paused.requestId }, select: { ownerId: true },
      });
      if (!request) return;
      await this.prisma.session.updateMany({ where: { id: paused.askedBySessionId }, data: { listedAt: new Date() } });
      this.realtime.publishOwnerSignalChanged(request.ownerId, [paused.askedBySessionId]);
      if (paused.created) void this.push.notifyOwnerRequest(paused.requestId);
    } catch (error) {
      this.logger.warn(`announcing git identity request ${paused.requestId} failed: ${(error as Error).message}`);
    }
  }

  /** Outcome of a heartbeat-delivered CommitCommand — persist it so the worktree status bar
   *  can flip from Commit to Merge. On success the worktree is clean (worktreeDirty=false),
   *  so the bar shows Merge without waiting for the next live-diff heartbeat; 'nochange' is
   *  also clean. An error keeps the Commit button (commitError carries git's message, and
   *  commitResultMessage the runner's plain sentence about why and what to do, when it has one).
   *  A success keeps the runner's message in commitResultMessage — e.g. that it evicted the
   *  session's parked engine before committing, which nothing else records.
   *  `released` is not an outcome: a runner that drained before touching the repo hands
   *  the claim back. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/commit-result')
  async commitResult(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() dto: SessionCommitResultRequest,
  ) {
    await this.assertEngineSessionById(sessionId, (runner as { ownerId?: string }).ownerId);
    if (
      dto?.status !== 'committed' &&
      dto?.status !== 'nochange' &&
      dto?.status !== 'error' &&
      dto?.status !== 'released'
    ) {
      throw new BadRequestException('invalid commit result status');
    }
    const operationId = parseLeaseGeneration(dto?.operationId, 'operationId');
    const leaseOwner = parseLeaseGeneration(dto?.leaseOwner, 'leaseOwner');
    if (!!operationId !== !!leaseOwner) {
      throw new BadRequestException('operationId and leaseOwner must be provided together');
    }
    const released = dto.status === 'released';
    if (released && !operationId) {
      throw new BadRequestException('released requires the claimed operation');
    }
    const clean = dto.status === 'committed' || dto.status === 'nochange';
    // A commit git had no name or email for wrote nothing: it is paused, and the owner asked for one, not failed.
    const identity = dto.status === 'error' ? gitIdentityRefusal(dto.code, dto.root) : null;
    const paused: { request: PausedForGitIdentity | null } = { request: null };
    // Retried whole, on the same claim fence as the merge result above.
    await withTransactionRetry(this.prisma, async (tx) => {
      paused.request = null;
      const locked = await tx.$queryRaw<
        Array<{
          status: string;
          turnState: string | null;
          finishedAt: Date | null;
          inboxLeaseOwner: string | null;
          commitStatus: string | null;
          commitOperationId: string | null;
          commitOperationOwner: string | null;
          ownerId: string;
          taskId: string | null;
        }>
      >`
        SELECT ${legacySessionStatusSql('"session"')} AS "status", ${sessionTurnStateSql('"session"')} AS "turnState", "finished_at" AS "finishedAt", "inbox_lease_owner" AS "inboxLeaseOwner",
               "commit_status" AS "commitStatus",
               "commit_operation_id" AS "commitOperationId",
               "commit_operation_owner" AS "commitOperationOwner",
               "owner_id" AS "ownerId", "task_id" AS "taskId"
        FROM "session"
        WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runner.id}::uuid
        FOR UPDATE
      `;
      if (locked.length === 0) {
        throw new ForbiddenException('session does not belong to this runner');
      }
      const current = locked[0];
      const legacyAttempt =
        !operationId &&
        !leaseOwner &&
        isParked(current) &&
        current.commitStatus === 'pending' &&
        current.commitOperationId === null &&
        current.commitOperationOwner === null;
      const modernAttempt =
        !!operationId &&
        !!leaseOwner &&
        current.commitStatus === 'pending' &&
        current.commitOperationId === operationId &&
        current.commitOperationOwner === leaseOwner &&
        // The command was admitted while idle. Lifecycle terminalization may win
        // before its receipt POST; accept that exact process/epoch so Resume can
        // safely wait for completion instead of stranding a claimed operation.
        (isReleased(current) ||
          (isParked(current) && current.inboxLeaseOwner === leaseOwner));
      if (!legacyAttempt && !modernAttempt) {
        throw new ConflictException('commit operation is no longer current');
      }
      if (released) {
        // Back to the state the click produced: still pending, nobody executing. The
        // request survives the restart and the successor process claims it.
        await tx.session.update({
          where: { id: sessionId },
          data: { commitOperationOwner: null },
        });
        return;
      }
      if (identity) {
        const projectId = await taskProjectId(tx, current.taskId);
        paused.request = await pauseForGitIdentity(tx, {
          ownerId: current.ownerId,
          runnerId: runner.id,
          root: identity.root,
          askingSessionId: sessionId,
          projectId,
          write: { kind: 'COMMIT', sessionId, taskId: current.taskId, projectId },
        });
      }
      const pausedFor = paused.request;
      await tx.session.update({
        where: { id: sessionId },
        data: {
          commitStatus: dto.status,
          commitError: dto.status === 'error' ? (dto.message ?? null) : null,
          // The runner's own words about the outcome: what it did, for a commit that went through;
          // why it failed and what to do, for one that did not (git's words stay in commitError).
          commitResultMessage: clean
            ? (dto.message ?? null)
            : pausedFor && identity
              ? gitIdentityPausedLine(pausedFor.runnerName, identity.root)
            : dto.status === 'error'
              ? dto.summary?.trim().slice(0, 1000) || null
              : null,
          ...(clean ? { worktreeDirty: false } : {}),
        },
      });
    }, loggedRetry(this.logger, 'runnerApi.commitResult'));
    if (paused.request) await this.announceGitIdentityRequest(paused.request);
    // Mirror mergeResult: release a message queued behind this commit now that the
    // checkout is free, rather than waiting for the queue's periodic poll.
    if (!released) this.queue.notifySessionQueued(runner.id);
    return { ok: true };
  }

  /** A freshly recomputed live worktree diff, pushed in response to a 'diff' inbox control
   *  turn (the web opened a file whose stored patch lagged), or at the end of a turn the engine
   *  ran on its own, which never reaches turnComplete. Overwrites the session's
   *  changedFiles and the SessionDiff side-table patches together, so the file list and the
   *  per-file diffs are consistent again. Guarded to OPEN + this runner (mirrors the heartbeat
   *  guard) so a straggler can't clobber a just-finalized session's committed diff. */
  @UseGuards(RunnerAuthGuard)
  @Post('sessions/:id/diff')
  @HttpCode(202)
  async diffResult(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Body() body: SessionDiffResultRequest,
  ) {
    // See turnComplete: these patches are file content, and `git diff` only hides a NUL behind
    // "Binary files differ" when it sits in the first 8000 bytes.
    const dto = stripNul(body);
    await this.assertSessionOwnership(sessionId, runner.id, (runner as { ownerId?: string }).ownerId);
    // See turnComplete: a healed base with an omitted legacy `omitempty` slice means the newly
    // computed snapshot is empty, never that the old changedFiles still belong to the new base.
    const changedFilesSnapshot =
      dto.changedFiles ?? (dto.baseSha !== undefined ? [] : undefined);
    const branchMerged = await this.reconcileReportedBranchMerged(
      sessionId,
      runner.id,
      dto.branchMerged,
      dto.branchSha,
    );
    const updated = await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        assignedRunnerId: runner.id,
        ...heldFilter(),
      },
      data: {
        ...(changedFilesSnapshot !== undefined
          ? {
              ...(dto.baseSha !== undefined ? { baseSha: dto.baseSha } : {}),
              changedFiles: changedFilesSnapshot as unknown as Prisma.InputJsonValue,
            }
          : {}),
        ...(dto.worktreeDirty !== undefined ? { worktreeDirty: dto.worktreeDirty } : {}),
        // Recomputed with the diff, so opening the drawer refreshes "✓ In main" for an idle
        // session merged out-of-band (older runners omit it → left untouched).
        ...(branchMerged !== undefined ? { branchMerged } : {}),
        // The worktree's actual HEAD branch → flags divergence / offers Adopt (older runners omit).
        ...(dto.worktreeBranch !== undefined ? { worktreeBranch: dto.worktreeBranch } : {}),
        // The branch tip a confirmation review is held to (0370) — moved by a Commit, which is what
        // pushes this diff: written when reported.
        ...(storableBranchSha(dto.branchSha) ? { branchSha: dto.branchSha } : {}),
        // The branch's commits, for the status bar's commit list: written when reported, beside its tip.
        ...branchCommitsData(dto.branchCommits),
      },
    });
    if (updated.count > 0 && dto.branchMerged === true) {
      await this.clearLandedMergeFailure(sessionId, runner.id);
    }
    if (updated.count > 0) await settleQueuedCommit(this.prisma, sessionId);
    // Only persist the patches once we've confirmed the session is still live (count > 0);
    // a no-op update means it finalized, so its committed diff must stay authoritative.
    if (updated.count > 0 && dto.changedDiff !== undefined) {
      await this.prisma.sessionDiff.upsert({
        where: { sessionId },
        create: {
          sessionId,
          patches: dto.changedDiff as unknown as Prisma.InputJsonValue,
        },
        update: {
          patches: dto.changedDiff as unknown as Prisma.InputJsonValue,
        },
      });
    }
    return { ok: true };
  }

  /**
   * Return the runtime session UUID + workDir so `orbit resume` can reattach locally, with the engine
   * whose conversation it is (docs/provider-engine-contract.md §6.3). `provider` carries the engine
   * too: an older `orbit resume` picks the CLI it reattaches with from it, and a session on a key or a
   * pool used to come back as `claude` there whatever ran it.
   */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Get('sessions/:id/meta')
  async getSessionMeta(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
  ): Promise<{
    engine: AgentProvider;
    provider: AgentProvider;
    sessionUuid: string;
    runtimeSessionId?: string;
    workDir: string | null;
    title: string;
  }> {
    const session = await this.assertSessionServed(sessionId, runner);
    const runtimeSessionId = session.runtimeSessionId ?? undefined;
    if (!runtimeSessionId) {
      throw new NotFoundException('session has no runtime session ID');
    }
    const engine = await sessionEngine(this.prisma, session);
    // A conversation whose engine was never recorded, on a credential that is gone: no CLI can be
    // named for it without guessing, and a guess reattaches the id to a conversation it is not.
    if (!engine) throw new ConflictException({ code: 'SESSION_ENGINE_UNKNOWN', message: SESSION_ENGINE_UNKNOWN_MESSAGE });
    const legacyWorkspace = !multiMachineReads() && session.workspaceId
      ? await this.prisma.workspace.findUnique({ where: { id: session.workspaceId }, select: { workDir: true } })
      : null;
    const workDir = multiMachineReads()
      ? (await sessionMachineCheckout(this.prisma, session.id))?.workDir
      : legacyWorkspace?.workDir;
    return {
      engine,
      provider: engine,
      sessionUuid: runtimeSessionId,
      runtimeSessionId,
      workDir: workDir ?? null,
      title: session.title,
    };
  }

  /**
   * The session's stored transcript, oldest-first, so a runner can rebuild the runtime's own
   * local conversation file when it is gone — a machine that never ran this session, a wiped
   * ~/.claude, a moved cwd (see transcript_rebuild.go). Without it `claude --resume` just says
   * "No conversation found with session ID".
   *
   * Payloads come back WHOLE: unlike the clients' `/events/page`, a rebuilt transcript assembled
   * from preview-truncated tool output would silently rewrite the workspace's own history. Paged on
   * `after` so a long session streams in bounded chunks.
   */
  @CalledByNamedCallers()
  @UseGuards(RunnerAuthGuard)
  @Get('sessions/:id/events')
  async sessionEvents(
    @CurrentRunner() runner: { id: string },
    @Param('id', PublicIdPipe) sessionId: string,
    @Query('after') after?: string,
    @Query('limit') limit?: string,
  ): Promise<{
    events: { seq: number; type: string; payload: unknown; ts: Date }[];
    hasMore: boolean;
  }> {
    await this.assertSessionServed(sessionId, runner);
    const asInt = (s: string | undefined, fallback: number): number => {
      const n = Number(s);
      return s !== undefined && s !== '' && Number.isFinite(n) ? Math.trunc(n) : fallback;
    };
    const take = Math.min(Math.max(asInt(limit, 500), 1), 1000);
    const afterSeq = asInt(after, 0);
    const rows = await this.prisma.$queryRaw<
      { seq: number; type: string; payload: unknown; ts: Date }[]
    >`
      SELECT seq, type, payload, created_at AS "ts"
      FROM run_event
      WHERE session_id = ${sessionId}::uuid
        AND seq > ${afterSeq}
        AND ${replayableEventSql}
      ORDER BY seq ASC
      LIMIT ${take + 1}
    `; // one extra row: its presence means newer events remain
    const hasMore = rows.length > take;
    return { events: hasMore ? rows.slice(0, take) : rows, hasMore };
  }

  /**
   * Serialize runner-originated writes on the Session row and fence them to the process
   * identity installed by takeover. `IS NOT DISTINCT FROM` deliberately lets legacy
   * runners that omit leaseOwner write only while the Session owner is still NULL.
   */
  private async lockSessionLeaseOwner(
    tx: Prisma.TransactionClient,
    sessionId: string,
    runnerId: string,
    leaseOwner: string | null,
  ): Promise<void> {
    const locked = await tx.$queryRaw<Array<{ id: string; leaseOwnerMatches: boolean }>>`
      SELECT id,
             ("inbox_lease_owner" IS NOT DISTINCT FROM ${leaseOwner}::uuid) AS "leaseOwnerMatches"
      FROM "session"
      WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runnerId}::uuid
      FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new ForbiddenException('session does not belong to this runner');
    }
    if (!locked[0].leaseOwnerMatches) {
      throw new ConflictException('runner process no longer owns this session');
    }
  }

  /**
   * lockSessionLeaseOwner for a session whose engine may never have started under this claim: assigned to this runner
   * (refused otherwise), and whether its inbox lease owner is this process or none yet. A claim takes no lease; only an
   * engine activating its generation does (activate-leases), so a claim a full runner never started has none.
   */
  private async lockSessionLeaseOwnerOrNone(
    tx: Prisma.TransactionClient,
    sessionId: string,
    runnerId: string,
    leaseOwner: string | null,
  ): Promise<boolean> {
    const locked = await tx.$queryRaw<Array<{ id: string; leaseOwnerMatches: boolean }>>`
      SELECT id,
             ("inbox_lease_owner" IS NULL OR "inbox_lease_owner" IS NOT DISTINCT FROM ${leaseOwner}::uuid) AS "leaseOwnerMatches"
      FROM "session"
      WHERE id = ${sessionId}::uuid AND "assigned_runner_id" = ${runnerId}::uuid
      FOR UPDATE
    `;
    if (locked.length === 0) {
      throw new ForbiddenException('session does not belong to this runner');
    }
    return locked[0].leaseOwnerMatches;
  }

  /**
   * lockSessionLeaseOwner's fence for every session of a merged link call at once (ingestLinkEventCall): ONE statement,
   * sorted by id, so no two transactions take the same pair of sessions in opposite orders (common/lock-order.ts: rows of
   * one relation are taken in one statement, in id order), and SKIP LOCKED, so the call waits for no session another
   * writer holds: that batch is sent alone, and waits for its session there, as a batch always has. For each session
   * it locked that is assigned to the batch's runner: whether the batch's process holds its inbox lease, whether it is
   * a landing (assertEngineSessionById's question, which the events route asks first), and whether it coordinates a
   * project (the spend fuse's first question, announceIngest). The projects are read, not locked.
   */
  private async lockLinkCallSessions(
    tx: Prisma.TransactionClient,
    fences: ReadonlyArray<{ sessionId: string; runnerId: string; leaseOwner: string | null }>,
  ): Promise<Map<string, { leaseOwnerMatches: boolean; landing: boolean; coordinator: boolean }>> {
    if (fences.length === 0) return new Map();
    const rows = await tx.$queryRaw<Array<{ id: string; leaseOwnerMatches: boolean; kind: string; coordinator: boolean }>>`
      SELECT s."id"::text AS "id",
             (s."inbox_lease_owner" IS NOT DISTINCT FROM f.lease_owner) AS "leaseOwnerMatches",
             s."kind" AS "kind",
             EXISTS (
               SELECT 1 FROM "project" p WHERE p."coordinator_session_id" = s."id"
             ) AS "coordinator"
        FROM "session" s
        JOIN unnest(
               ${fences.map((f) => f.sessionId)}::uuid[],
               ${fences.map((f) => f.runnerId)}::uuid[],
               ${fences.map((f) => f.leaseOwner)}::uuid[]
             ) AS f(session_id, runner_id, lease_owner)
          ON s."id" = f.session_id AND s."assigned_runner_id" = f.runner_id
       ORDER BY s."id"
         FOR UPDATE OF s SKIP LOCKED
    `;
    return new Map(rows.map((row) => [row.id, {
      leaseOwnerMatches: row.leaseOwnerMatches,
      landing: row.kind === SESSION_KIND_LANDING,
      coordinator: row.coordinator,
    }]));
  }

  /**
   * What this reply does to the session's armed retry — the fields to write, or `{}` to leave
   * both where they are. `text` is the turn's latest assistant message, which for both
   * self-healing failures is the entire reply.
   *
   * Four outcomes:
   *  - an exhausted quota → arm for the moment it resets, or another account frees up first
   *    (below), leaving the attempt count alone: the sweeper counts against it while the snapshot
   *    keeps reporting the quota spent.
   *  - a refused sign-in → on Automatic, move to another of the runner's accounts that can run
   *    and re-send there at once (below); otherwise clear the count, as for anything else.
   *  - a transient provider error → arm for one backoff step out, or hand back once the steps
   *    are spent. A task's run is armed like any other. Resuming this session keeps its checkout
   *    and its conversation, where the task's own retry starts a new session from nothing — and
   *    left to that, a run started by hand was not retried at all: its owner had to send
   *    "continue" themselves. The task's retry waits while this one is armed (tasks.service
   *    RUN_RETRY_ARMED), and the attempt is not over until it is spent (attempt-ended-unsettled).
   *  - anything else, including an error a re-send would reproduce → the run of failures is
   *    over, so clear the count. This is the ONLY thing that clears it: doing it when a retry
   *    is dispatched instead would restart the backoff at every attempt, and a provider that
   *    fails identically every time would be re-sent to forever.
   *
   * `delivered` is whether the reply belongs to a turn somebody sent — false for one the runtime
   * started for itself (a background agent or workflow reporting in; its events carry no turn id,
   * the same "turn nobody delivered" the spend fuse reads). Such a failure leaves both fields
   * alone: a retry re-sends the person's latest message, and that message was answered before
   * this turn began, so arming here re-sent an already-answered question until one attempt got
   * through. The notification that woke it is not lost — the runtime hands it over with the next
   * message it is sent. Its account's usage limit still says that account is spent, though: a session
   * on Automatic moves off it as below, and only the re-send is left out. Left where it was, its engine
   * stayed on the spent account and every background agent still running in it met the same limit —
   * on 2026-10-02 a session sat there until its owner moved it by hand.
   *
   * `seq` is the reply's own place in the session's events, from which the reply before it is found
   * (waitsForWarmCache).
   */
  private async retryPlanFor(
    tx: RetryPlanTransaction,
    sessionId: string,
    runnerId: string,
    text: string,
    delivered = true,
    seq: number | null = null,
  ): Promise<{
    retryAt?: Date | null;
    retryAttempts?: number;
    claudeAccount?: string;
    claudeAccountPinned?: boolean;
    poolSwitchNotice?: string;
  }> {
    const quotaSpent = isUsageLimitErrorText(text);
    const rateLimited = isRateLimitApiErrorText(text);
    const signInRefused = !quotaSpent && isAuthErrorText(text);
    if (!quotaSpent && !signInRefused && !isRetryableApiErrorText(text)) return { retryAt: null, retryAttempts: 0 };
    if (!delivered && !quotaSpent && !signInRefused) return {};
    const session = await tx.session.findUnique({
      where: { id: sessionId },
      select: {
        ownerId: true,
        provider: true,
        model: true,
        retryAttempts: true,
        codexAccount: true,
        claudeAccount: true,
        claudeAccountPinned: true,
        antigravityAccount: true,
        antigravityAccountPinned: true,
        // The Kimi or Cursor CLI account the run spent, whose quota alone says when it frees up (quotaRetryAt).
        kimiAccount: true,
        cursorAccount: true,
        poolSwitchNotice: true,
        poolCodexAccountId: true,
        poolKeyId: true,
        ...WORK_PEOPLE,
        // A completed or trashed session is out of the auto-retry sweep: an arm written now could never fire.
        completedAt: true,
        archivedAt: true,
        deletedAt: true,
        workspace: { select: { env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true } },
      },
    });
    if (!session) return {};
    if (session.completedAt || session.archivedAt || session.deletedAt) return {};
    // A built-in Claude session whose account refused its sign-in — the runtime said "Failed to
    // authenticate" — moves on Automatic to another of the runner's accounts that can run, and is
    // re-sent there at once, as a usage limit moves it below. The events path queues the reload that
    // re-spawns its engine there. Pinned, decided by its workspace, or with no other account signed
    // in, it stays and nothing is armed: signing in again is the remedy, and the transcript offers it.
    // A turn nobody delivered, with a "Switched to" line still owed, ran on the engine that move is
    // replacing, so its refusal moves nothing again.
    if (signInRefused) {
      if (!delivered && session.poolSwitchNotice) return {};
      const runner = session.provider === AgentProvider.CLAUDE ? await accountRunnerFor(tx, runnerId, session) : null;
      const move = runner?.capabilities.includes(CLAUDE_ACCOUNT_MOVE_V1)
        ? accountAfterSignOut(
            'claude',
            { account: session.claudeAccount, pinned: session.claudeAccountPinned },
            session.workspace,
            runner,
            new Date(),
          )
        : null;
      if (!move || !runner) return { retryAt: null, retryAttempts: 0 };
      return {
        ...(delivered ? { retryAt: new Date() } : {}),
        claudeAccount: move.to,
        ...(move.defaultRemoved ? { claudeAccountPinned: false } : {}),
        poolSwitchNotice: accountSwitchNotice('claude', move, runner) ?? undefined,
      };
    }
    if (!quotaSpent) {
      // A rate limit is the one transient failure a pool can be asked about rather than answered with the
      // ladder below: the gateway records a short throttle on the credential when a 429 outlasts the wait
      // it may hold a request open for (providers/pool-gateway.service.ts throttledUntil), so the pool
      // knows the moment this session can run again — and answers `now` when another credential of the
      // pool can take it, which the re-send's claim then moves the session to. Both return null while the
      // credential the session is on can still run, which is also what they answer for a session on no
      // pool at all: the failure was not the credential's, or there is none to speak for it, and the
      // ladder stands.
      // The budget is asked first and separately: the pool answers *when* the session can run, the
      // budget is what stops a credential from being re-sent to forever, and the sweep spends an attempt
      // per re-send whatever armed it.
      if (rateLimited && apiErrorRetryBudgetLeft(session.retryAttempts)) {
        const at =
          (await this.queue.sharedPoolRetryAt(this.prisma, session, new Date(), POOL_RATE_LIMIT_WAIT_MS)) ??
          (await this.queue.loginPoolRetryAt(this.prisma, session, new Date(), POOL_RATE_LIMIT_WAIT_MS));
        if (at) return { retryAt: at };
      }
      return { retryAt: apiErrorRetryAt(session.retryAttempts, new Date()) };
    }
    // A turn nobody delivered, in a session that still owes its "Switched to" line, ran on the engine
    // that line's move is replacing: the account it found spent is the one already left, and taking it
    // for the new one moved the session again — back onto the spent one when the snapshot lags.
    if (!delivered && session.poolSwitchNotice) return {};
    // A limit on one model ("You've hit your Fable limit · resets Dec 9, …") leaves the account's other
    // models running, so its answer is another model, which the quota card offers — not another account,
    // nor a re-send armed for a reset days out that the reader has most likely moved past by then
    // (docs/mocks/quota-model-limit). The card's switch arms that re-send for whoever wants it.
    if (quotaLimitModel(text)) return { retryAt: null, retryAttempts: 0 };
    // A built-in Claude session on Automatic — nobody picked its account by hand, and its workspace
    // leaves the account to Orbit — moves to another of the runner's accounts with room and is re-sent
    // at once: the events path queues the reload that re-spawns its engine there, and the runner
    // carries the conversation across (CLAUDE_ACCOUNT_MOVE_V1). A task's run too: it is armed like any
    // other session (above), and left on the spent account it waited for the reset while another had
    // room — on 2026-10-02, 36 minutes for a 5-hour window, with Default at 1%.
    //
    // With no other account to move to, it waits for the first account to free up, this one or another
    // (accountAfterUsageLimitAt), and the retry's dispatch moves it there. Armed for this account's reset
    // alone, it waited out a weekly limit beside an account whose 5 hours came back the same evening —
    // on 2026-10-08, a coordinator was armed five days out.
    //
    // Only as far as the other accounts have room for it. Moving costs the account it moves to the whole
    // conversation (accountShare), so one past its share of the runner's sessions takes no more of them,
    // and a re-send on its way waits for this account's reset instead, when that comes before the cache
    // here dies (waitsForWarmCache). A message somebody sends in the meantime moves it all the same
    // (accountBeforeDispatch).
    let elsewhere: Date | null = null;
    if (session.provider === AgentProvider.CLAUDE) {
      const row = await accountRunnerFor(tx, runnerId, session);
      const now = new Date();
      const carries = !!row?.capabilities.includes(CLAUDE_ACCOUNT_MOVE_V1);
      const runner = row && carries ? await withActiveSessions(tx, runnerId, row, now) : row;
      const own = { account: session.claudeAccount, pinned: session.claudeAccountPinned };
      const move = carries ? accountAfterUsageLimit('claude', own, session.workspace, runner, now) : null;
      const waits = !!move && !move.defaultRemoved && delivered && seq !== null
        && await this.waitsOutClaudeLimit(tx, sessionId, seq, text, row, move.from, now);
      if (move && runner && !waits) {
        return {
          ...(delivered ? { retryAt: new Date() } : {}),
          claudeAccount: move.to,
          // Off a Default its owner removed from Orbit, a session pinned there is pinned nowhere.
          ...(move.defaultRemoved ? { claudeAccountPinned: false } : {}),
          poolSwitchNotice: accountSwitchNotice('claude', move, runner) ?? undefined,
        };
      }
      elsewhere = carries && !waits ? accountAfterUsageLimitAt('claude', own, session.workspace, runner, now) : null;
    }
    if (!delivered) return {};
    const at = await this.quotaRetryAt(tx, runnerId, session, text, session.workspace, elsewhere);
    // No defensible moment → leave any earlier arming standing rather than replacing it with
    // nothing; the card falls back to a manual retry.
    return at ? { retryAt: at } : {};
  }

  /**
   * Whether a Claude session its usage limit just stopped on `account` waits for that account's reset
   * rather than move (waitsForWarmCache). The reset is the moment its retry would be armed for
   * (quotaRetryAt), and its last answered call the reply before the one that said so: this session's
   * cache has lived since then, whatever else its turn has done.
   */
  private async waitsOutClaudeLimit(
    tx: RetryPlanTransaction,
    sessionId: string,
    seq: number,
    text: string,
    runner: { planUsage: unknown; engines: unknown } | null,
    account: string,
    now: Date,
  ): Promise<boolean> {
    const resetsAt = parseQuotaResetAt(text, now) ?? usageLimitResetsAt(
      withEnginePlanUsage(runner?.planUsage as PlanUsage | null, sanitizeRunnerEngines(runner?.engines)),
      AgentProvider.CLAUDE,
      now,
      account,
    );
    if (!resetsAt) return false;
    const reply = await tx.runEvent.findFirst({
      where: { sessionId, type: RunEventType.ASSISTANT, seq: { lt: seq } },
      orderBy: { seq: 'desc' },
      select: { createdAt: true },
    });
    return waitsForWarmCache(resetsAt, reply?.createdAt ?? null, now);
  }

  /**
   * The retry a built-in Codex, Kimi or Cursor CLI session's usage limit arms: at once, on another of the
   * runner's accounts with room, when its workspace leaves the account to Orbit (accountAfterUsageLimit)
   * and its runner can carry the conversation there (CODEX_ACCOUNT_MOVE_V1, KIMI_ACCOUNT_MOVE_V1,
   * CURSOR_ACCOUNT_MOVE_V1 — which no runner declares before Cursor CLI's conversations are proved to
   * move, docs/cursor-runtime-contract.md §13.3) — or at this account's reset, or another's that comes
   * first (quotaRetryAt). Null when no reset can be read either: nothing says when to try again, and the
   * session stays FAILED, one message away from resuming.
   */
  private async usageLimitRetry(
    tx: UsageLimitTransaction,
    runnerId: string,
    engine: 'codex' | 'antigravity' | 'kimi' | 'cursor',
    session: SpendingWork & {
      provider: string;
      model?: string | null;
      codexAccount: string | null;
      codexAccountPinned: boolean;
      antigravityAccount: string | null;
      antigravityAccountPinned: boolean;
      kimiAccount: string | null;
      kimiAccountPinned: boolean;
      cursorAccount: string | null;
      cursorAccountPinned: boolean;
      workspaceId: string | null;
    },
    text: string,
    failureUntil?: string | null,
  ): Promise<{ retryAt: Date; move?: { to: string; notice: string | null; unpin?: boolean } } | null> {
    const now = new Date();
    const row = await accountRunnerFor(tx, runnerId, session);
    const workspace = session.workspaceId
      ? await tx.workspace.findUnique({
          where: { id: session.workspaceId },
          select: { env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true },
        })
      : null;
    const own = { account: session[ACCOUNT_CHOICE[engine]], pinned: session[ACCOUNT_PINNED[engine]] };
    const carries = !!row?.capabilities.includes(ACCOUNT_MOVE_CAPABILITY[engine]);
    // As for a Claude session (retryPlanFor), an account past its share of the runner's sessions takes no more.
    const runner = row && carries ? await withActiveSessions(tx, runnerId, row, now) : row;
    const move = carries
      ? accountAfterUsageLimit(engine, own, workspace, runner, now, session.model)
      : null;
    if (move && runner) {
      // Off a Default its owner removed from Orbit, a session pinned there is pinned nowhere.
      return {
        retryAt: now,
        move: { to: move.to, notice: accountSwitchNotice(engine, move, runner), ...(move.defaultRemoved ? { unpin: true } : {}) },
      };
    }
    const elsewhere = carries
      ? accountAfterUsageLimitAt(engine, own, workspace, runner, now, session.model)
      : null;
    const at = await this.quotaRetryAt(tx, runnerId, session, text, workspace, elsewhere, failureUntil);
    return at ? { retryAt: at } : null;
  }

  /**
   * When a quota-killed run may be re-sent, from two sources in this order. The runtime's own
   * sentence is available on the spot but is prose ("resets 6:20pm (Europe/Berlin)") and Codex's
   * phrasing pins no time zone at all; the runner's quota snapshot is machine-readable but
   * refreshes on its own cadence, so it can still be describing the pre-limit world at this
   * instant. Text first for immediacy, snapshot as the fallback — and the sweeper re-checks the
   * snapshot before it fires, so a wrong-but-early guess costs a deferral, never a wasted turn.
   * null when neither can name a moment.
   *
   * An account pool comes before both (QueueService.accountPoolResumesAt): the limit this text names
   * is one member's, and a pool's slug is in no runner's snapshot. Room on another member re-sends
   * now, every member spent waits for the first of them to reset, and a pool that reports nothing to
   * go by falls through to the two sources above like any other quota.
   *
   * The jitter is not cosmetic: a quota is an *account*-wide fact, so every session that hit it
   * comes due at the same instant, and releasing them together would reproduce the outage against
   * the freshly reset window.
   *
   * `text` is whichever words carried the refusal — the assistant reply that ingestion saw, or the
   * terminal `error` of a run that never got to speak. The account picked for the session, else the
   * one its workspace picked, and the workspace's env say which of the runner's Codex or Claude
   * accounts the run spent (runAccount): the snapshot read is that account's, never another's.
   *
   * `elsewhere` is when another of the runner's accounts can take the session instead
   * (accountAfterUsageLimitAt), from a caller that just found none with room to move it to. Whichever
   * comes first, it or this account's own reset, is when the retry goes — and on another account, the
   * retry's dispatch moves the session there (accountBeforeDispatch).
   *
   * Cursor CLI says neither: its sentence names no time ("Upgrade your plan to continue"), and its
   * snapshot counts the account spent only once the runner has seen this very turn, in a heartbeat after
   * it. So its account's own reset is when the dashboard says its included usage resets
   * (usageLimitResetsAt: GetCurrentPeriodUsage's period end, or a paid plan's includedUsageResetsAt —
   * docs/cursor-runtime-contract.md §11). An account the dashboard has not answered for names no reset,
   * and nothing is armed: the card offers a manual retry.
   */
  private async quotaRetryAt(
    tx: QuotaRetryTransaction,
    runnerId: string,
    session: SpendingWork & {
      provider: string;
      providerBuiltin?: boolean;
      model?: string | null;
      codexAccount: string | null;
      claudeAccount?: string | null;
      antigravityAccount?: string | null;
      kimiAccount?: string | null;
      cursorAccount?: string | null;
    },
    text: string,
    workspace: ({ env: unknown } & WorkspaceAccountChoices) | null | undefined,
    elsewhere: Date | null = null,
    failureUntil: string | null = null,
  ): Promise<Date | null> {
    const now = new Date();
    const runner = await accountRunnerFor(tx, runnerId, session);
    // Only a configured provider's slug can name a pool.
    const builtin = isBuiltinProvider(
      session.provider, session.providerBuiltin ?? (session.provider !== AgentProvider.DSH),
    );
    const pool = builtin
      ? null
      : await this.queue.accountPoolResumesAt(session.ownerId, session.provider, now, spenderOf(session));
    // The runner's report is about its own sign-ins: it says when a session on one of them can run
    // again, and nothing about a key, whose quota is the key's (docs/provider-engine-contract.md §4.5).
    const onRunnerLogin = builtin && isAccountEngine(session.provider);
    const parsedUntil = failureUntil ? new Date(failureUntil) : null;
    const runnerUntil = parsedUntil && !Number.isNaN(parsedUntil.getTime()) && parsedUntil > now ? parsedUntil : null;
    const own =
      pool ??
      runnerUntil ??
      parseQuotaResetAt(text, now) ??
      (!onRunnerLogin ? null : usageLimitResetsAt(
        withEnginePlanUsage(runner?.planUsage as PlanUsage | null, sanitizeRunnerEngines(runner?.engines)),
        session.provider,
        now,
        runAccount(
          session.provider,
          workspace?.env,
          {
            codexAccount: session.codexAccount ?? workspace?.codexAccount,
            claudeAccount: session.claudeAccount ?? workspace?.claudeAccount,
            antigravityAccount: session.antigravityAccount ?? workspace?.antigravityAccount,
            kimiAccount: session.kimiAccount ?? workspace?.kimiAccount,
            cursorAccount: session.cursorAccount ?? workspace?.cursorAccount,
          },
          runner,
          now,
        ),
        session.model,
      ));
    const at = elsewhere && (!own || elsewhere < own) ? elsewhere : own;
    return at ? new Date(at.getTime() + Math.floor(Math.random() * QUOTA_RETRY_JITTER_MS)) : null;
  }

  /**
   * The engine-path guard for a door that names the session only by id (§2.9 LS6): a LANDING row is
   * the platform's own container, never something a runner may report into or act on.
   */
  private assertEngineSessionById(sessionId: string, ownerId?: string): Promise<void> {
    return assertEngineSessionRowById(this.prisma, sessionId, ownerId);
  }

  /**
   * A heartbeat names sessions in its body — supervised ids, worktree snapshots, expired commit
   * attempts. A LANDING row may be named by none of them (§2.9 LS6); the whole heartbeat is refused
   * rather than the offending field silently dropped, because no runner ever hosts one.
   */
  private async assertNoLandingSessionNamed(
    sessionIds: readonly (string | undefined | null)[],
    ownerId?: string,
  ): Promise<void> {
    const ids = [
      ...new Set(
        sessionIds
          .filter((id): id is string => typeof id === 'string' && SESSION_ID_RE.test(id))
          .map((id) => id.toLowerCase()),
      ),
    ];
    if (ids.length === 0) return;
    // A unit double that does not model the session table cannot answer; production always can.
    const delegate = (this.prisma as unknown as { session?: { findFirst?: unknown } }).session;
    if (typeof delegate?.findFirst !== 'function') return;
    const landing = await this.prisma.session.findFirst({
      // Owner-scoped: another account's landing id must answer exactly as any other id of theirs,
      // not as 409 SESSION_IS_PLATFORM_DRIVEN (which would confirm the id exists and is a landing).
      where: { id: { in: ids }, ...(ownerId ? { ownerId } : {}), sessionKind: 'LANDING' },
      select: { sessionKind: true },
    });
    if (landing) assertEngineSessionRow(landing);
  }

  /**
   * A card's door: the runner hosting the session, or — for a card a remote SubAgent's child asks under its parent
   * (docs/subagent-design.md §10.3) — the run's target runner, for a run of this session only.
   */
  private async assertSessionOrSubagentTarget(sessionId: string, runner: { id: string }, subagentRunId?: string) {
    const ownerId = (runner as { ownerId?: string }).ownerId;
    let runId: string | null = null;
    try {
      runId = subagentRunId ? toUuid(stripNul(subagentRunId).trim()) : null;
    } catch {
      runId = null;
    }
    if (runId) {
      const run = await this.prisma.subagentRun.findFirst({
        where: { id: runId, sessionId, targetRunnerId: runner.id },
        select: { ownerId: true },
      });
      const session = run ? await this.prisma.session.findUnique({ where: { id: sessionId } }) : null;
      if (session && session.ownerId === run?.ownerId) {
        assertEngineSessionRow(session);
        return session;
      }
    }
    return this.assertSessionOwnership(sessionId, runner.id, ownerId);
  }

  private async assertSessionOwnership(sessionId: string, runnerId: string, ownerId?: string) {
    const session = await this.prisma.session.findUnique({
      where: { id: sessionId },
    });
    // Before the ownership comparison, but only for a row of this caller's own account: a runner is
    // refused its own LANDING as a structural fact (409 SESSION_IS_PLATFORM_DRIVEN), while another
    // account's landing is answered exactly as any other id of theirs is.
    if (session && (ownerId === undefined || session.ownerId === ownerId)) assertEngineSessionRow(session);
    if (!session || session.assignedRunnerId !== runnerId) {
      throw new ForbiddenException('session does not belong to this runner');
    }
    return session;
  }

  /** `assertSessionOwnership` where the runner is handed something of the session rather than reporting on it: a member's own
   * runner only while it works for the session or something of it still runs there (added-runner.ts). */
  private async assertSessionServed(sessionId: string, runner: { id: string }) {
    const ownerId = (runner as { ownerId?: string }).ownerId;
    const session = await this.assertSessionOwnership(sessionId, runner.id, ownerId);
    if (ownerId !== undefined && session.ownerId !== ownerId) await assertSessionServed(this.prisma, runner.id, session);
    return session;
  }

  /** A merge that failed (conflict or error) and then landed anyway — the branch rebased and merged by hand, or pushed
   * from the command line — kept its failure on the row, so every client went on drawing "Merge conflict" for a
   * branch already in its target. Once the runner reports the branch merged, that failure is history: clear it, and
   * the bar reads "✓ In main". A failure with a merge recovery open is left to the recovery panel. */
  private async clearLandedMergeFailure(sessionId: string, runnerId: string, leaseOwner?: string): Promise<void> {
    await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        assignedRunnerId: runnerId,
        ...heldFilter(),
        mergeStatus: { in: ['conflict', 'error'] },
        mergeRecovery: { equals: Prisma.AnyNull },
        ...(leaseOwner !== undefined ? { inboxLeaseOwner: leaseOwner } : {}),
      },
      data: { mergeStatus: null, mergeError: null },
    });
  }

  /** Reconcile the runner's heuristic merged verdict with the exact source tip captured by a
   * successful Orbit merge. `branchMerged=false` is deliberately conservative: ancestry and
   * patch-id both fail when a rebase adapts overlapping target changes. If the reported branch
   * SHA still equals mergedSourceSha, keep the successful merge authoritative and normalize the
   * snapshot to true. A missing reported SHA is inconclusive and preserves a stored exact marker;
   * only two present, different SHAs prove new commits landed. Legacy merge results without an
   * exact marker retain the historical false-clears behavior.
   */
  private async reconcileReportedBranchMerged(
    sessionId: string,
    runnerId: string,
    reported?: boolean,
    branchSha?: string,
    leaseOwner?: string,
  ): Promise<boolean | undefined> {
    if (reported !== false) return reported;
    const merged = await this.prisma.session.findFirst({
      where: {
        id: sessionId,
        assignedRunnerId: runnerId,
        ...heldFilter(),
        mergeStatus: 'merged',
        ...(leaseOwner !== undefined ? { inboxLeaseOwner: leaseOwner } : {}),
      },
      select: {
        mergedSourceSha: true,
        mergeOperationId: true,
        mergeOperationOwner: true,
      },
    });
    if (!merged) return false;
    if (merged.mergedSourceSha && (!branchSha || merged.mergedSourceSha === branchSha)) {
      return true;
    }

    await this.prisma.session.updateMany({
      where: {
        id: sessionId,
        assignedRunnerId: runnerId,
        ...heldFilter(),
        mergeStatus: 'merged',
        // Fence a racing fresh merge-result: the source tip may be identical
        // across attempts, so bind the cleanup to the exact operation receipt too.
        mergedSourceSha: merged.mergedSourceSha,
        mergeOperationId: merged.mergeOperationId,
        mergeOperationOwner: merged.mergeOperationOwner,
        ...(leaseOwner !== undefined ? { inboxLeaseOwner: leaseOwner } : {}),
      },
      data: {
        mergeStatus: null,
        mergeOperationId: null,
        mergeOperationOwner: null,
        mergeError: null,
        mergedSourceSha: null,
      },
    });
    return false;
  }
}

/** At most this many sessions in one drain-scoped claim: one runner's engines at work. */
const DRAIN_SCOPE_MAX = 256;
const DRAIN_SCOPE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The session ids of a `drainScope` claim parameter: the UUIDs in it, at most DRAIN_SCOPE_MAX. */
export function parseDrainScope(raw: string): string[] {
  return raw.split(',').map((id) => id.trim()).filter((id) => DRAIN_SCOPE_ID.test(id)).slice(0, DRAIN_SCOPE_MAX);
}

/** The session-row write for a report's `branchCommits`: nothing when it carried no list. */
function branchCommitsData(value: unknown): { branchCommits?: Prisma.InputJsonValue } {
  const commits = storableBranchCommits(value);
  return commits === undefined ? {} : { branchCommits: commits as unknown as Prisma.InputJsonValue };
}
