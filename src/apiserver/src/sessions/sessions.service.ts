import { readSessionCoordinatorHandoffs } from '../projects/coordinator-handoff';
import { CLEARED_RUN_FAILURE } from '../runner-api/run-failure-columns';
import type {
  AgyHooksTrustCardInput, BackgroundJobStopResponse, BackgroundJobTailResponse, GuestQueuedMessage, HelpAskMarker, SessionPermissionModeChangePage, SubagentRunStatus, SubagentRunUpdateResponse, SubagentRunView, SubagentSlotWait, WorkflowRunView } from '@orbit/shared';
import { AGY_HOOKS_TRUST_COPY, BG_JOB_STOPPED_BY_OWNER, BG_JOB_TAIL_MAX_BYTES, BG_OUTPUT_TAIL_V1, BG_OWNER_STOP_V1, newFolderPath, SOURCE_FIX_ACTIONS } from '@orbit/shared';
import { RunnerHints } from '../realtime/runner-hints';
import { boundTailLines } from './background-job-tail';
import { attemptsOf, modelLabels, subagentRunView } from '../runner-api/subagent-run';
import { STOPPED_BEFORE_CLAIM_RESULT } from '../runner-api/subagent-remote';
import { fileSubagentWake } from '../runner-api/subagent-wake';
import { reapApprovalsOfEndedSubagents } from './abandoned-approvals';
import { runningSessionCounts } from '../runners/runner-background-holders';
import { WORKFLOW_RUN_VIEW_SELECT, workflowRunView } from '../runner-api/workflow-run';
import { EVIDENCE_REVIEW_TURN_KEY_PREFIX } from './watch-turn-key';
import { checkedWorkSubdir } from './work-subdir';
import {
  chatWorktreeRequired, resolveSessionMachineStart, resolveWorkspaceMachineStart, type SessionStartInput, type SkippedMachineRecord,
} from './session-machine-start';
import { forkRunnerNotAttached, machineManualOnly, runnerNotAttached, subjectRunnerRequired } from './machine-selection';
import { visibleQuestions, questionsWithCoordinator } from './run-question';
import { isRunNotifyTurn, runNotifyContent } from './run-notify';
import {
  SESSION_MERGE_RECOVERY_V1, readMergeRecovery, mergeRecoveryConfirmable, mergeRecoveryContinuePrompt, mergeRecoveryPrompt,
  mergeRecoveryReady, type MergeRecovery, type MergeRecoveryAction, type SessionActivity, type SessionSettings,
  type SessionUsage, type SessionRestartResponse,
} from '@orbit/shared';
import {
  BadRequestException,
  ConflictException,
  GatewayTimeoutException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
  OnModuleDestroy,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import {
  type ConversationTurn,
  Prisma,
  type LandingHold,
  type Session,
  SessionDispatchOrigin,
  SessionRunSource,
  type WorkVisibility,
} from '@prisma/client';
import { appendBackgroundWakeContext, isBackgroundWakeTurn } from '../runner-api/background-job-wake';
import { appendScheduledWakeupContext, endWakeupLoop, readSessionWakeups } from '../runner-api/scheduled-wakeup';
import { checkOnlyCommandRules, checkOnlyRuleRefusal, runAccessLevel, runTrigger, SCHEDULE_CHECK_ONLY_RULE_REFUSED } from '../schedules/schedule-access';
import { settleUnrunWakeTurns } from '../runner-api/wake-turn-withdraw';
import { linkNotFound } from '../share-links/share-link';
import { freshRunningBgJobs } from './background-job-activity';
import { runModelOn } from '../common/runtime-model';
import {
  bgJobsStalled,
  movingBgJobs,
  SANDBOX_ON_ITS_WAY_STATES,
  SESSION_EXECUTING_EXCEPT_BG_JOB_WHERE,
  SESSION_RUNNING_BG_JOB_WHERE,
} from '../common/session-working';
import { readCreatedTasksActive, readOneSessionBackgroundFields, readSessionBackgroundFields, sessionActivitySql } from './task-work-carrier';
import {
  LEGACY_STATUS_SELECT, legacySessionStatus, legacySessionStatusSql, readLandingSettlements, statusWordFilter, withoutWordFacts,
} from './session-legacy-words';
import {
  isParked, sessionTurnStateSql, type TurnState, type TurnStateFacts, TURN_STATE_SELECT, turnStateAfterTurnEnqueued,
  turnStateFilter, turnStateOf,
} from './session-turn-state';
import { deriveSessionPhase, readOneSessionPhaseFields, readSessionPhaseFields } from './session-phase';
import { CLEARED_RUNNING_WORK, KEEP_BACKGROUND_WORK_END_CONTENT } from './running-work';
import { isHeldForLostRunner, releaseLostRun } from './lost-runner-run';
import { resolveLegacyArtifactPath, runEventPayloadMentions } from './legacy-artifact-path';
import { isWorktreeArtifactPath, readWorktreeArtifactRequest, worktreeFileAnswerKey } from './worktree-artifact';
import { isOrbitAuthoredTurn, isOrbitAuthoredTurnOf, openingTurnId, openingTurnKey } from './orbit-authored-turn';
import { importForkSessionId } from './import-fork';
import { assertMayMoveRuns, assertSessionMayReach, type SessionAct } from './session-reach';
import {
  readSteerWithdrawRequest,
  steerWithdrawAnswer,
  steerWithdrawContent,
  STEER_WITHDRAW_POLL_MS,
  STEER_WITHDRAW_WAIT_MS,
} from './steer-withdraw';
import { deleteTurnsKeepingAttachments } from './withdrawn-turn-attachments';
import {
  buildSessionListing, listingPage, type ListingActivity, type ListingCoordinator, type ListingFolder, type ListingRowFacts, type ListingSession,
  type ListingView,
} from './session-listing';
import {
  projectsMembershipCandidatesSql, readSessionProjectMembership, sessionInProjectSql, sessionProjectMembershipSql,
} from './session-project-membership';
import {
  externalSenderColumns,
  externalSenderOf,
  lastUserFromExternalOf,
  lastUserFromOf,
  lastUserFromOrbitOf,
  pendingMessageColumns,
  readSessionMessageFrom,
  type ExternalTurnSender,
} from './session-message';
import { isAppClient, senderClientColumns, type TurnSenderClient } from './turn-sender-client';
import {
  type ConfigChangeOrigin,
  configTurnKey,
  PERMISSION_MODE_CHANGES_INCLUDE,
  permissionModeChangesOfDetail,
  readPermissionModeChangePage,
} from './actual-permission-mode';
import { readOrbitMessageFrom } from './orbit-message';
import { claimPermissionMode, claimPermissionModeLogLine } from '../queue/claim-permission-mode';
import {
  closeRequestsTheRetryWillNotResend,
  isSessionReplyTurn,
  queuedRepliesContent,
  readOpenRequestPeers,
  type OpenRequestPeers,
  settleUnrunSessionRequests,
} from './session-request';
import { readTurnCards, type TurnCards } from './turn-cards';
import { readConfirmationsUnderReview } from '../tasks/owner-confirmation-read';
import {
  isConfirmationReviewContentTurn,
  queuedConfirmationReviewContent,
} from '../tasks/owner-confirmation-review-turn';

import { createHash, randomUUID } from 'crypto';
import { promises as fs } from 'fs';
import path from 'path';
import {
  ApprovalDecisionRequest,
  ApprovalInfo,
  ApprovalStatus,
  AgentProvider,
  isOpenCodeFreeModelId,
  openCodeKeyOf,
  type BgShell,
  CLAUDE_HISTORY_MAX_TRANSCRIPTS,
  deriveBackgroundShells,
  deriveSessionFilingState,
  deriveSessionLifecycleState,
  type EventSearchHit,
  type EventSearchResponse,
  fastModeAvailable,
  type RunnerModelCatalog,
  FilePatch,
  MAX_PROMPT_CHARS,
  PermissionMode,
  type PermissionRule,
  type ProjectIntegrationLogPage,
  RunEventType,
  SessionEndReason,
  SessionFilingState,
  SessionLifecycleState,
  type SessionMoveFolder,
  type SessionMoveTarget,
  type SessionMoveTargets,
  type SessionResumeBlockedReason,
  type SessionTurnIntent,
  type SessionTurnPlacement,
  SessionRunState,
  SessionState,
  type SessionProjectMembership,
  type SessionLandingView,
  type SessionSearchHit,
  type SessionSourceRefusalDetail,
  type SourceRefusalCode,
  type SourceState,
  STEER_WITHDRAW_ERRORS,
  supportsMidTurnSteer,
  supportsSteerWithdraw,
  supportsTargetBoundCurrentWorkSteer,
  uuidToBase62,
  toUuid,
  accountToMoveTo,
  isAccountEngine,
  planUsageBlockedUntil,
  withEnginePlanUsage,
  type AccountEngine,
  type PlanUsage,
  type WikiChatContext,
  type DriveChatContext,
  type SchedulePageChatContext,
  type TranslationActionResponse,
  type TranslationLanguage,
  type ApprovalTranslation,
  type QuestionAnswers,
  type ReplyTranslationRetryResponse,
  type TurnTranslation,
  RunStatus,
} from '@orbit/shared';
import {
  ANCHOR_ROLE,
  anchoredSeed,
  projectTaskRunAnchor,
  sessionAnchor,
  taskRunAnchor,
  type AnchorSeed,
  type TaskRunsWith,
} from '../workspaces/start-anchor';
import {
  LANDING_INTERNAL_OPENED_BY,
  lastProviderByWorkspace,
  SESSION_OPENED_BY_PERSON,
  type AgentProviderSeed,
  type SessionOpenedBy,
  type SeedMachine,
} from '../workspaces/workspace-provider';
import { VISIBLE_WORKSPACE, visibleWorkspaceSql } from '../workspaces/visible-workspace';
import { SESSION_MACHINE_MOVE_V1 } from './session-machine-move';
import { machineIdFor, multiMachineReads, PRIMARY_AUTO_MACHINE, reconcileMachineFromWorkspace } from '../workspaces/workspace-machine';
import { GithubConnectionService } from '../github/github-connection.service';
import { githubRepoUrl } from '../github/github-workspace.service';
import { PrismaService } from '../prisma/prisma.service';
import { PREPARED_STATEMENT } from '../prisma/prisma-client';
import { returnedToolCalls, toolCallKey, toolUseInputSql } from '../common/run-event-tool-calls';
import { diskBelowFloor, RUNNER_DISK_BELOW_FLOOR } from '../common/runner-disk-gate';
import { queuedReasonSql } from './queued-reason-sql';
import {
  BOUNCED_TURN_WHERE,
  RUNNER_UNREACHABLE_BOUNCE_CODE,
  isBouncedTurn,
  runnerAwayOf,
} from '../realtime/unreachable-conversation';
import {
  reprojectAfterSettledChecks,
  settleChecksOfEndedRun,
  type SettledCriterionCheck,
} from '../projects/criterion-check-ended';
import {
  TaskWorkFacts,
  isExecutionClaimConflict,
  isLockNotAvailable,
  taskWorkRefusal,
} from '../tasks/task-supersession';
import {
  TaskRunFenceLost,
  taskAlreadyRunning,
  taskRunProviderSwitchConfirmation,
  type TaskRunEffectFence,
} from '../tasks/task-run-receipt';
import { readTaskRouteSummaries } from '../tasks/task-route-decision';
import {
  accountDefaultPermissionMode,
  DEFAULT_PERMISSION_MODE,
  isWiderThanStarter,
  modeLimitsWhatItStarts,
  modesItMayStart,
  runningPermissionMode,
  resolvePermissionMode,
  widerModeRefusal,
} from '../common/permission-mode';
import { cursorDefaultPermissionMode } from '../common/permission-semantics';
import { PatRefusal, refuseOwnerFieldsToToken } from '../auth/pat-scope.decorator';
import {
  askerInSession, askerOf, askerSql, openingSenderOf, personOf, preferencesHolderOf, SESSION_ASKER, WORK_PEOPLE, WORK_PREFERENCES,
} from '../auth/work-people';
import { NOBODY, newWorkVisibility, hiddenWork, seenSql, seenWhere, seesAll, viewerFrom, viewerKey, visibleWhere, workAmong, type WorkReader, type WorkSeen, type WorkViewer } from '../auth/work-visibility';
import type { AuthCredential } from '../common/current-user.decorator';
import { AGY_HOOKS_TRUST_TOOL_NAME, AGY_HOOKS_USE_BYPASS_MESSAGE, recordAgyHookTrust } from './agy-hook-trust';
import { orchestrationEnabled } from '../common/orchestration-switch';
import { isStopping } from '../common/graceful-stop';
import { backgroundJobCardRules, normalizePermissionRules } from '../common/permission-rules';
import { reachesPastOneMcpTool } from './remember-rules';
import { runnerActiveTurns, runnerBackgroundHeldSessions, runnerQueuedSubagents, runnerSubagentSlots } from '../common/session-tree-sql';
import { queuedRunnerUpdateOf } from '../common/runner-self-update';
import { queuedGateLateral, queuedRunNowOf } from './queued-gate';
import { grantRunNow, refuseRunNowForSession, RUN_NOW_REFUSED } from './run-now';
import { grantStartAnyway, refuseStartAnywayForSession } from './start-anyway';
import { QueueService } from '../queue/queue.service';
import { mergeDispatchGate } from '../projects/task-checkpoint.service';
import {
  ownerItemsForRow,
  ownerRequestsForRow,
  taskMovesForRow,
  ownerDecisionsBySession,
  readOwnerDecisionSignals,
  readOwnerDecisionsBySession,
  type OwnerDecisionSignal,
  type OwnerDecisionsOnSession,
  sessionWaitingKind,
} from '../projects/owner-decision-signal';
import {
  candidateCommitSourceColumns,
  chatSourceColumns,
  decideSessionSource,
  forkSourceLine,
  SESSION_SOURCE_TASK_SELECT,
  type SessionSourceDecision,
  type SessionSourceTaskRow,
} from '../projects/session-source';
import type { SourceCodebaseInput } from '../projects/source-selector';
import { SourceResolutionRefusal } from '../projects/source-selector';
import { forkRefusalBody } from '../tasks/task-fork';
import { isCodelessTaskRun } from './codeless-checkout';
import { readWikiChatContext, sameWikiChatContext, wikiContextOutsideChat } from '../wiki/wiki-chat-context';
import { readSchedulePageChatContext, sameSchedulePageChatContext } from '../schedules/schedule-page-chat-note';
import { driveContextOutsideChat, readDriveChatContext, sameDriveChatContext } from '../drive/drive-chat-context';
import { flagDriveUsage } from '../drive/drive-usage-sql';
import { chatFiledItsOpening, sessionChatOrigin } from './chat-opening';
import { sessionChatPlaces } from './session-chat-place';
import {
  LANDING_FIX_TURN_KEY_PREFIX,
  deterministicTurnAttachmentCopyId,
} from './landing-fix-turn-key';
import { branchName, LIVE_BINDING_WHERE } from '../projects/project-criterion-landing';
import { landingHoldsInUse, mustWaitFor } from '../projects/landing-hold-check';
import { recordMergeLeftInTx, recordMergeWaitsInTx, recordSkipInTx, type DelayedLeft } from '../projects/landing-hold-figures';
import { lockHoldInTx } from '../projects/landing-hold-line';
import { settleDeliveredIdentityAfterFinish } from '../projects/project-integration-job';
import { INTEGRATION_ITEM_KINDS, openItemBeingRedone, openItemInWorkSessionHands, openItemOwed, openItemVisible } from '../projects/project-open-item';
import {
  QUEUED_MERGE_CLEARED, mergeHoldDto, queuedBehindHold, queuedCommit, queuedMergeBranch, queuedMergeDto, withoutQueuedMergeColumns,
} from './queued-merge';
import { landingContainerStatus, readSourceLanding } from '../projects/landing-session';
import { readLandingIntegrationLog, type IntegrationLogSelectors } from '../projects/project-integration-log';
import {
  MATCHED_BY_CONTENT,
  MERGE_RECEIPT_RESULTS,
  MergeReceiptRow,
  mergeReceiptIdempotencyKey,
  mergeReceiptRow,
  mergeStatusForResult,
} from './merge-receipt';
import { approvalRequestEvent, RealtimeService } from '../realtime/realtime.service';
import { MAX_UPLOAD_BYTES } from '../attachments/attachments.media';
import { trashHoldOf } from '../files/file-retention';
import { FilesService } from '../files/files.service';
import { attachmentDisposition } from '../files/user-file-response';
import { readFreeTrialRequest } from '../free-model-trial/free-model-trial';
import { newWorkspaceTrialSeed } from '../workspaces/trial-default';
import {
  CreateSessionDto,
  MoveSessionDto,
  SessionConfigDto,
  AUTOMATIC_ACCOUNT,
  SessionInterruptDto,
  SessionLandingSummary,
  SessionResumeDto,
  SessionTurnDto,
} from './dto';
import {
  cloneRootOn,
  folderNameOf,
  folderOfRepoName,
  freeWorkspaceName,
  newFolderWorkDirOn,
  readNewWorkspace,
  type NewWorkspaceGithubAsk,
  type NewWorkspaceRunner,
  type NewWorkspaceTarget,
} from './new-workspace';
import {
  enqueueBeautifySession,
  importPlaceholderTitle,
  MAX_KNOWN_TAGS_PROMPTED,
  makeBranchName,
  sanitizeTitle,
  titleFromAttachments,
  titleFromPrompt,
} from './naming';
import { enqueueRecap, type RecapOutcome } from './recap';
import { answerersOf } from '../push/work-recipient';
import { translate } from './translation';
import { translationInto } from './card-translation';
import { repliesForReader, translateApprovalCard, agentDecision, retranslateEvent, translatableText, type TranslationDeps } from './reply-translation';
import {
  DRAIN_SKIPS_HELD,
  HELD_TURN_STATUS,
  accountAgentLanguage,
  CLEARED_FAILURE_COLUMNS,
  failedTurnColumns,
  heldTurnColumns,
  isSlashCommand,
  logOwnerTranslationFailure,
  readOptimizedTranslation,
  translationLanguages,
  replyLanguages,
  workTranslation,
  turnTranslationOf,
  turnTranslationQueue,
} from './turn-translation';
import {
  broaden,
  normalizeSearchQuery,
  type NormalizedSearchQuery,
  stripEmphasis,
} from './search-query';
import {
  isNoiseSystemEvent,
  NON_REPLAYABLE_EVENT_TYPES,
  replayableEventSql,
} from '../common/system-noise';
import {
  SERVICE_TOKEN_CONCURRENCY,
  SPAWN_TREE_OUTSTANDING,
} from '../common/session-scheduling';
import {
  HELD_SESSION_STATUSES,
  heldFilter,
  isHeld,
  isHeldPastClaim,
  isReleased,
  releaseFinishedTheWork,
  RELEASE_FAILURE_SELECT,
  RELEASE_WORK_SELECT,
  releaseWasFailure,
  releaseWasFailureFilter,
  type ReleaseFailureFacts,
} from '../common/session-release';
import { GENERATING_SESSION_FILTER, isSessionGenerating } from '../common/session-generating';
import {
  countLiveApprovals,
  liveSubagentCards,
  readByLiveBackgroundJob,
  readByRunningSubagent,
  runningSubagentCards,
} from './abandoned-approvals';
import { assertAdmin, assertInCharge, decidersFor } from '../auth/work-decisions';
import { answeredBy } from '../owner-requests/request-deciders';
import { RESOURCE_CARDS, ASKED_CARD, askersOf, assertAnswersCard, cardDeciders } from './card-deciders';
import { holdsWorkspaceWriteValues, withoutEnvValues } from './workspace-write-card-values';
import { loggedRetry, withTransactionRetry } from '../common/transaction-retry';
import {
  parseSessionSettingsPatch, reloadCarriesEnv, RESTART_RELOAD_CONTENT, sameEnv, sessionSettingsOf, stringEnv,
} from './session-settings';
import { sessionTokenTotals } from '../runner-api/running-totals';
import {
  normalizeBuiltinPermissionMode,
  normalizeEffortForProvider,
  normalizeEffortForRuntimeModel,
} from '../common/runtime-provider';
import { isBuiltinProvider, openCodeKeyRows, resolveProviderExec } from '../providers/custom-provider';
import { recordedEngine, sessionEngine, sessionEnginesOf, type SessionEngineFacts } from '../providers/session-engine';
import {
  credentialPairLabels,
  engineImmutable,
  sessionEngineUnknown,
  requestedEngine,
  resolveEngineProvider,
  resolveSessionSwitch,
  switchTargetSlug,
  type EngineProviderDeps,
  type EngineProviderResolution,
  type SessionSwitch,
} from '../providers/engine-provider';
import { ownsModel, withPreset } from '../providers/preset-overlay';
import {
  newTerminalResumeHandoffOwner,
  pendingWorktreeOperationMayBeExecuting,
  mergeFencesTurn,
  retireSessionInboxGeneration,
} from '../common/session-inbox-fence';
import {
  TaskCompletionPolicyValue,
  taskStartOwnedByCompletion,
} from '../projects/task-aggregation';
import {
  pageAround,
  type PageRow,
  parseAroundTarget,
  toPageEvent,
  type TranscriptAnchor,
  transcriptAnchorSql,
  type TranscriptPage,
  type TranscriptRecordKind,
} from './transcript-around';
import { announceSystemLine, writeSystemLine } from './session-system-line';
import {
  assertMaySwitchEngine, engineSwitchNotice, engineSwitchRefused, maySwitchEngine, seedAfterEngineSwitch,
} from './engine-switch';
import {
  collectSearchableTimelineMarkers,
  matchTimelineMarkers,
  placeMarkerInWindow,
  projectSessionTimelineMarkers,
  projectViewerTimelineMarkers,
  resolveTimelineMarkerTarget,
  TIMELINE_SESSION_SELECT,
  toTimelineSessionContext,
} from './timeline-markers';
import { readSessionTurns } from './session-turns';
import { ownerSentColumns } from './session-owner-last-sent';
import {
  managedRunnerFailedRefusal, managedRunnerStartingNote, mergePendingNext, nextTurnStartingRefusal,
  resumeBlockedRefusal, sessionRecoveryBody, sessionRefusal, spawnDiskBelowFloorRefusal, spawnRunnerOfflineRefusal,
} from './session-recovery';
import { isClaudeRegionError } from '../runners/runner-region';
import { ORBIT_MODELS_PROVIDER_SLUG } from '../providers/orbit-models';
import { clearKeptMount } from '../managed-runners/kept-mount';
import { lockSandboxAccount } from '../managed-runners/managed-sandbox-capacity';
import { managedFirstSessionKey } from '../managed-runners/managed-runner-supply';
import { SANDBOX_NOT_AT_REST, sandboxQueuedSessions } from '../managed-runners/sandbox-queue';
import {
  MANAGED_RUNNER_DEMAND,
  demandAnswer,
  NOT_MANAGED,
  type ManagedDemandSource,
  type ManagedRunnerDemand,
  type ManagedRunnerDemandAnswer,
} from '../managed-runners/managed-runner-demand';
import { antigravityState, hasGeminiEnvKey } from '../common/antigravity-readiness';
import {
  DSH_RUNNER_UPGRADE_ERROR,
  cursorRunnerRefusal,
  GROK_RUNNER_UPGRADE_ERROR,
  PI_RUNNER_UPGRADE_ERROR,
  dshRuntimeUnavailable,
} from '../runner-api/runner-provider-support';
import {
  MACHINE_ADDED, type MachineAdded, machineRefusal, machinesTaking, onlyPersonOf, runnerRefusal, runnersIn,
} from '../runners/added-runner';
import { ACCOUNT_ID_PATTERN } from '../runners/dto';
import {
  accountLabel,
  accountSwitchNotice,
  automaticAccount,
  reportedRunAccount,
  workspaceLeavesAccountToOrbit,
  type WorkspaceAccountChoices,
} from '../providers/plan-usage-accounts';
import { everyLogin, loginsFor, RUNNER_LOGINS, withoutAccounts, withoutLoginFolders } from '../providers/runner-logins';
import { countedAccountBeforeDispatch } from '../providers/active-sessions';
import { withAccountHealth } from '../providers/account-health-blocked';
import {
  ACCOUNT_CHOICE,
  ACCOUNT_PINNED,
  DEFAULT_ACCOUNT,
  accountBlockOn,
  accountInPlaceOf,
  accountsOn,
  defaultRemovedOn,
  remainingAccount,
  type AccountRunner,
} from '../providers/account';
import { sanitizeRunnerEngines, usedRunnerEngines } from '../common/runner-engines';
import { runnerAccountPausedUntil } from '../common/account-pause';
import { swapClaudeAccountRecords, type ClaudeAccountSwapApplied } from '../runners/claude-account-swap';
import { ACCOUNT_MOVE_CAPABILITY, cursorMoveRefusal } from '../providers/account-move-capability';
import { sessionPoolCodexLogin } from '../providers/codex-login';
import {
  CURRENT_WORK_INTERRUPTED,
  CURRENT_WORK_INTERRUPTED_REASON,
  CURRENT_WORK_SESSION_ENDED,
  stopOvertookTarget,
  terminalizePendingCurrentWorkSteers,
} from './current-work-delivery';
import { deadLetterQueuedWatchWakes } from '../watches/watch-wake-drain';
import { handBackLandingFixesOfSession, returnQueuedTurns } from '../projects/project-open-item';
import { type OpenListBase, OpenListDeltaStore } from './open-list-delta';
import { countOpenListSince } from './open-list-since-metrics';
import { type OpenListVersionParts, openListEtag, readOpenListVersion, readOpenListVersionParts } from './open-list-version';
import {
  SESSION_KIND_CONVERSATION,
  SESSION_KIND_LANDING,
  assertEngineSession as assertEngineSessionRow,
} from './engine-session';
import { returnWaitingSessionsToOpen } from './return-to-open';
import { expirePendingAskedBy } from '../owner-requests/owner-request-endings';
import { readLandingView } from '../projects/landing-view';
import {
  deriveSessionCapabilities,
  type LegacyStatusWord,
  withSessionCapabilities,
  withSessionState,
} from './session-state';
import {
  MOVE_REFUSAL,
  accountsAfterMove,
  branchAfterMove,
  branchIsMerged,
  changedFileCount,
  handoffAfterMove,
  mergeTargetOf,
  moveConversation,
  moveIsHandoff,
  moveNeedsRunnerOnline,
  moveTargetRefusal,
  moveTargetOf,
  runnerLabel,
  sessionMoveVerdict,
  unchangedButRecap,
} from './session-move';
import {
  RUNNER_BEATS,
  runnerIsOnline,
  runnerPresenceSql,
  withRunnerPresence,
} from '../runners/runner-presence';
import { PULL_REQUEST_VIEW_SELECT, pullRequestViewOf } from '../projects/pull-request-landing';
import { cardSubject, recordForTeam } from '../accounts/team-audit';

/** A POST /sessions request's own key (CreateSessionDto.clientRequestId): a UUID fits, as does any opaque token like it. */
const CLIENT_REQUEST_ID_PATTERN = /^[A-Za-z0-9-]{8,100}$/;

/**
 * A turn the control plane queued with no words of anybody's, whose content is written in at delivery:
 * a background job's or a wakeup's wake, the outcomes of the session's own requests handed back, or a
 * confirmation request's review handed to its reviewer and a reviewer's return handed to the run
 * (tasks/owner-confirmation-review-turn.ts).
 */
function isPlatformContentTurn(clientTurnId: string | null | undefined): boolean {
  return isRunNotifyTurn(clientTurnId)
    || isBackgroundWakeTurn(clientTurnId)
    || isSessionReplyTurn(clientTurnId)
    || isConfirmationReviewContentTurn(clientTurnId);
}


// The furthest ahead a hand-armed retry may be scheduled (armAutoRetry). Just past the longest
// window a provider actually reports — a weekly quota — so a bad clock parks a session for days
// at worst, never indefinitely.
const MAX_ARM_AHEAD_MS = 8 * 24 * 60 * 60 * 1000;

/** How often `stopWork` tries a session whose turn is changing hands, and how long it waits in between. */
const STOP_TRIES = 5;
const STOP_RETRY_MS = 400;

/** How long a finished Open-list build answers the reads of its version (`sharedOpenList`). */
const OPEN_LIST_BUILD_KEEP_MS = 5_000;

/** What `listOverlay` reads a row's overlay from: the row's own columns, as the row query or the probe reads them. */
type ListOverlayInput = TurnStateFacts & {
  id: string;
  status: RunStatus;
  engineTurnActive: boolean | null;
  taskId: string | null;
  runningBgShells: string[];
  runningSubagentCount: number;
};

/** A session of `GET /sessions/listing`'s scope as `SessionsService.sessionListing` reads it: what the listing's rules
 *  place it by, and the columns its list row's attention section is read from (`listingRowFacts`). */
type ListingScoped = Omit<ListingSession, 'row'> & ListOverlayInput & {
  retryAt: Date | null;
  lastTurnOutcome: string | null;
  endReason: string | null;
  runningSubagents: string[];
  runningBgJobs: string[];
};

/** One project's answer in `SessionsService.projectPlacement`. */
export type ProjectPlacement = {
  projectId: string;
  coordinator: Awaited<ReturnType<SessionsService['listRowsByIds']>>[number] | null;
  waiting: Awaited<ReturnType<SessionsService['listRowsByIds']>>[number][];
  sessionCount: number;
};

/** The part of a list row `listOverlay` reads, keyed in the order the row carries them. */
type ListOverlay = {
  questionWithCoordinator: { count: number; since: string; dueAt: string } | null;
  pendingApprovals: number;
  waitingKind: ReturnType<typeof sessionWaitingKind>;
  confirmationUnderReview: (Awaited<ReturnType<typeof readConfirmationsUnderReview>> extends Map<string, infer V> ? V : never) | null;
  ownerItems: ReturnType<typeof ownerItemsForRow>;
  ownerRequests: ReturnType<typeof ownerRequestsForRow>;
  taskMoves: ReturnType<typeof taskMovesForRow>;
  awaitingReplyFrom: OpenRequestPeers['awaitingReplyFrom'];
  owesReplyTo: OpenRequestPeers['owesReplyTo'];
};

/**
 * The version sources (`open_list_epoch`, open-list-version.ts) whose writes a `since=` read finds row
 * by row instead of building the whole list (`SessionsService.openListProbe`):
 *
 * - read by the row query, and each covered by the probe's mark of the rows that read it: `session`
 *   (the row's own columns; a queued row, whose gate counts other sessions, is rebuilt on every read),
 *   `conversation_turn` (the turn in flight, on a PENDING or RUNNING row), `task` (the title and the
 *   project of the task, context task and root's tasks a row names), `project` and `coordinator_wake`
 *   (the project a row's membership resolves to, and its title and status), `workspace` (the name,
 *   model and effort a row shows; its clone and disk columns gate only a queued row), `watch`
 *   (whether a row waits on one) and `managed_sandbox` (whether its sandboxes all wait for room, and
 *   whether one has not started yet);
 * - not read by the row query of a conversation at all, only by `listOverlay`, which such a read
 *   reads for every row and compares row by row.
 *
 * Every other source — a session's tags and scheduled wake-ups, and any source added after this list
 * — sends the read to a whole build, which is what every read did before.
 */
const OPEN_LIST_ROW_SOURCES: ReadonlySet<string> = new Set([
  'session', 'conversation_turn', 'task', 'project', 'coordinator_wake', 'workspace', 'watch', 'managed_sandbox',
]);
const OPEN_LIST_OVERLAY_SOURCES: ReadonlySet<string> = new Set([
  'approval', 'session_request', 'owner_decision',
  'confirmation_request', 'confirmation_claim', 'confirmation_review', 'confirmation_review_record',
  'completion_evidence', 'evidence_decision', 'criteria_decision', 'criteria_authorship',
  'ratified_intent', 'ratified_commit', 'standard_set_confirmation', 'criterion_definition', 'task_status_count',
  // A LANDING row's summary reads these, and so does every coordinator conversation in the flat list:
  // project_open_item (OPEN owner items), promotion and integration_job (an item's owed state), codebase
  // (a merge approval's main branch) and merge_receipt (a LANDING_UNOBSERVED item, via taskLandingSql).
  // None of them leaves the hint token (docs/list-freshness-scope-hints.md §5.4, D1 withdrawn).
  'promotion', 'integration_job', 'project_open_item', 'merge_receipt', 'codebase', 'landing_candidate',
]);

/** Whether every source that moved between two reads of the counters is one a `since=` read finds row by row. */
export function openListMovesAreRowLocal(before: Record<string, string>, after: Record<string, string>): boolean {
  for (const source of new Set([...Object.keys(before), ...Object.keys(after)])) {
    if (before[source] === after[source]) continue;
    if (!OPEN_LIST_ROW_SOURCES.has(source) && !OPEN_LIST_OVERLAY_SOURCES.has(source)) return false;
  }
  return true;
}

/** One row of the probe: the overlay's inputs, its mark, and whether it is rebuilt whatever the mark says. */
type OpenListProbeRow = ListOverlayInput & { token: string; always: boolean; coordinator: boolean };

/**
 * The sources whose writes can move a row's overlay only through that row itself (whose token then
 * moves too) — every other source a `since=` read accepts sends it to read the overlay of every row.
 */
const OPEN_LIST_ROW_ONLY_SOURCES: ReadonlySet<string> = new Set(['session', 'conversation_turn', 'workspace', 'watch']);

/** The overlay of a row nothing is waiting on, which a row keeps while nothing it reads moves. */
let emptyOverlayHash: string | undefined;
function emptyOverlayMark(): string {
  emptyOverlayHash ??= shortHash({
    questionWithCoordinator: null,
    pendingApprovals: 0,
    waitingKind: sessionWaitingKind(0, undefined),
    confirmationUnderReview: null,
    ownerItems: ownerItemsForRow(undefined),
    ownerRequests: ownerRequestsForRow(undefined),
    taskMoves: taskMovesForRow(undefined),
    awaitingReplyFrom: [],
    owesReplyTo: [],
  } satisfies ListOverlay);
  return emptyOverlayHash;
}

/** The overlay fields of a built row, as `listOverlay` answers them for the row. */
function overlayOf(row: ListOverlay): ListOverlay {
  return {
    questionWithCoordinator: row.questionWithCoordinator,
    pendingApprovals: row.pendingApprovals,
    waitingKind: row.waitingKind,
    confirmationUnderReview: row.confirmationUnderReview,
    ownerItems: row.ownerItems,
    ownerRequests: row.ownerRequests,
    taskMoves: row.taskMoves,
    awaitingReplyFrom: row.awaitingReplyFrom,
    owesReplyTo: row.owesReplyTo,
  };
}

function shortHash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('base64url').slice(0, 22);
}

// A lease this close to expiry is not a usable CURRENT_WORK target: capability resolution and the
// insert still have to commit before the runner can poll. The final check uses PostgreSQL's clock.
const CURRENT_WORK_LEASE_SAFETY_MS = 1_000;

// A single prompt / turn message past this size freezes the web & macOS clients (one giant
// text node lays out synchronously on the main thread), so reject it here as the server-side
// backstop to the composer's own client-side cap.
function assertPromptSize(text: string, field: 'prompt' | 'message'): void {
  if (text.length > MAX_PROMPT_CHARS) {
    throw new BadRequestException(
      `${field} is too long: ${text.length} characters (max ${MAX_PROMPT_CHARS})`,
    );
  }
}

/**
 * How far a headless caller may see: always one runner, optionally one workspace within it. Built
 * from the credential, never from anything the caller passes, and applied identically to reads
 * and to sends so no route can accidentally be broader than another.
 */
export type RunnerSessionScope = { assignedRunnerId: string; workspaceId?: string | null };

/**
 * Who pressed Merge (§10.6 O-R3): `USER` for a request that carried the account owner's credential and
 * no acting session, `AGENT` for one made from a session. Kept with the operation (0454) and copied
 * into the receipt its result writes, where O-R3 reads it.
 */
export type MergeRequester = 'USER' | 'AGENT';

type TurnPlacement = SessionTurnPlacement;

/** A waiting turn, with the cards the runner's echo will carry (`TurnCards`, turn-cards.ts): an
 *  exception item's delivery (§4.4 X-D2), a task run's brief, another session's message, and every
 *  other card a turn the control plane opened is drawn as — so the card a client paints while this
 *  turn waits is not a different rendering of a different reading. Absent on every turn a person
 *  typed — and on this base rather than on one view, because BOTH projections carry them and both
 *  ends draw the queue (`listQueuedTurns`). A client taking another session's message off the queue
 *  unrun hands none of it back to the owner's composer: the words are the sending session's. */
interface ListedQueuedTurn extends TurnCards {
  turnId: string;
  kind: string;
  content: string;
  /** `name` is what the file was called when it was attached, absent when nobody said. */
  attachments: Array<{ id: string; mimeType: string; name?: string }>;
  /** The control plane wrote this turn itself (`isOrbitAuthoredTurn`): nobody typed its words, so a
   *  client taking it off the queue unrun hands none of them back to the composer. Absent on every
   *  turn somebody sent. */
  authoredByOrbit?: true;
  /** Session translation (@orbit/shared TurnTranslation): this is the owner's message translated, or
   *  being translated, for the engine. `content` is then the translation delivered — or, while the turn is
   *  TRANSLATING or FAILED and so not delivered, the owner's words as well. Absent otherwise. */
  translation?: TurnTranslation;
}

interface ListedActiveTurn extends ListedQueuedTurn {
  placement: TurnPlacement;
  createdAt: string;
  targetTurnId?: string;
  delivery?: 'failed' | 'unconfirmed';
  deliveryCode?: string;
  deliveryReason?: string;
  /** The session's opening prompt (the `initial-` turn), listed until the runner echoes it. A client
   *  that drew the prompt itself when it created the session reads this to know it is the same one. */
  opening?: true;
}

const CURRENT_WORK_UNAVAILABLE = 'CURRENT_WORK_UNAVAILABLE';

/** The card the runner files before a single task create (runner-go `taskCreateApprovalToolName`):
 *  the one card whose yes may also start what it creates (`ApprovalDecisionRequest.startAfterCreate`). */
const TASK_CREATE_APPROVAL_TOOL = 'orbit_task_create';

/**
 * Whether a message by `sentById` may go into this running turn. In a team another member's waits behind it and runs as a
 * turn of its own (docs/team-design.md §5.1): one turn with two senders would ask one of them about the other's words.
 */
const takesMessageBy = (live: { askerId?: string | null }, sentById: string | null | undefined): boolean =>
  !sentById || !live.askerId || live.askerId === sentById;

const ANOTHER_MEMBERS_TURN = "another member's turn is running, so this message waits for the next one";

function currentWorkUnavailable(
  reason:
    | 'NO_CURRENT_WORK'
    | 'ANOTHER_MEMBERS_TURN'
    | 'TARGET_LEASE_EXPIRED'
    | 'STEER_UNSUPPORTED'
    | 'SHELL_UNSUPPORTED',
  message: string,
): ConflictException {
  return new ConflictException({ code: CURRENT_WORK_UNAVAILABLE, reason, message });
}

/** Hash every authored/configuration field that makes one resume a distinct logical operation.
 * Undefined configuration is encoded explicitly as null, while empty strings remain authored
 * values. Attachment order is not semantic on the wire, so normalize it before hashing. */
function resumeRequestFingerprint(dto: SessionResumeDto): string {
  return createHash('sha256')
    .update(JSON.stringify({
      content: dto.content,
      kind: dto.kind ?? 'message',
      intent: dto.intent ?? null,
      attachmentIds: [...new Set(dto.attachmentIds ?? [])].sort(),
      model: dto.model ?? null,
      permissionMode: dto.permissionMode ?? null,
      effort: dto.effort ?? null,
      provider: dto.provider ?? null,
      // Hashed only when named, so a replay from before engines were a field keeps its fingerprint.
      ...(dto.engine !== undefined ? { engine: dto.engine } : {}),
    }))
    .digest('hex');
}

/**
 * The id of the copy a send makes of a file an earlier turn of this session already carries (see
 * `assertLinkableAttachments`). Derived from the request rather than drawn at random so that a
 * replay of the same send names the same copy: the receipt check compares the files a turn holds
 * with the ones its request named, and a random id would make every response-lost replay of a
 * re-send read as a different payload.
 */
function resentAttachmentId(sessionId: string, clientTurnId: string, sourceId: string): string {
  return deterministicTurnAttachmentCopyId(sessionId, clientTurnId, sourceId);
}

/** The ids a turn written for this request holds, sorted: each one it named, except that a file an
 *  earlier turn carries is there as its copy. `stored` is what the turn holds now — a named id in
 *  it was linked as-is, one outside it was already another turn's when the request came in. */
function expectedTurnAttachments(
  sessionId: string,
  clientTurnId: string,
  attachmentIds: string[] | undefined,
  stored: readonly string[],
): string[] {
  return [...new Set(attachmentIds ?? [])]
    .map((id) => (stored.includes(id) ? id : resentAttachmentId(sessionId, clientTurnId, id)))
    .sort();
}

/**
 * The mode a session another session opens (`session_create`) starts in when it names none: Auto, whatever the
 * account default, as a task run does. The account default is a person's pick for the sessions they open; a Plan
 * default made an agent's child refuse every command it was opened to run.
 */
const SPAWN_UNNAMED_PERMISSION_MODE = PermissionMode.AUTO;

/** The mode a session gets when nobody names one, as create() stores it. */
function modeOfNoneNamed(owner: { preferences: unknown } | null, engine: string | null): PermissionMode {
  const accountDefault = accountDefaultPermissionMode(owner);
  return engine === AgentProvider.CURSOR
    ? cursorDefaultPermissionMode(accountDefault)
    : accountDefault ?? DEFAULT_PERMISSION_MODE;
}

/** A header value the id middleware could not decode is left as it arrived, and Prisma would 500 on it. */
const UUID_SHAPE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Guards the two spawn paths a machine drives — `orbit mcp` / `orbit session create` and the
 * headless service-token bridge. Their caller is a model or a script, not a form with a picker, so
 * an invented mode would be stored verbatim and only surface when the claim hands it to the CLI:
 * far from the call that caused it, on the new session's very first turn.
 */
function assertKnownPermissionMode(mode: string | undefined): void {
  if (mode === undefined) return;
  const modes = Object.values(PermissionMode) as string[];
  if (!modes.includes(mode)) {
    throw new BadRequestException(`unknown permissionMode "${mode}"; use one of: ${modes.join(', ')}`);
  }
}

function runnerScopeWhere(scope: RunnerSessionScope | undefined) {
  if (!scope) return {};
  return {
    assignedRunnerId: scope.assignedRunnerId,
    ...(scope.workspaceId ? { workspaceId: scope.workspaceId } : {}),
  };
}

function legacyArtifactMime(filePath: string): string {
  switch (path.extname(filePath).toLowerCase()) {
    case '.png':
      return 'image/png';
    case '.jpg':
    case '.jpeg':
      return 'image/jpeg';
    case '.gif':
      return 'image/gif';
    case '.webp':
      return 'image/webp';
    case '.svg':
      return 'image/svg+xml';
    case '.pdf':
      return 'application/pdf';
    case '.json':
      return 'application/json';
    case '.txt':
    case '.md':
      return 'text/plain; charset=utf-8';
    default:
      return 'application/octet-stream';
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * How much of `cwd` a workspace's `workDir` accounts for, or -1 when the path is outside it.
 * Used to decide which workspace an imported Claude transcript belongs to.
 *
 * A workDir is stored exactly as the user typed it, which for most workspaces is home-relative
 * (`~/orbit`), while a transcript always records an absolute cwd (`/root/orbit`). The control
 * plane does not know the runner's home — one account's machines span `/root` and
 * `/home/husong` — so a `~/` workDir is read as "this tail under SOME home": the tail has to
 * appear at a directory boundary one component deep or more, with nothing or a subpath after
 * it. That is deliberately the looser question. The binding one is the runner's, which expands
 * the tilde against its own home before it copies anything (transcript_import.go); this check
 * exists so the caller does not wait for a runner to refuse the obvious cases. An absolute
 * workDir keeps its exact prefix meaning, unrelaxed.
 *
 * The answer is the matched prefix's length rather than a boolean so the tightest-workspace-wins
 * pick compares the two forms on the same footing: `~/orbit` accounts for 11 characters of
 * `/root/orbit/src`, not 7.
 */
function workDirPrefixLength(workDir: string, cwd: string): number {
  const holds = (dir: string): boolean =>
    cwd === dir || cwd.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);
  if (!workDir.startsWith('~' + path.sep)) return holds(workDir) ? workDir.length : -1;
  const tail = workDir.slice(2);
  // Walk the cwd's own separators, so the tail is only ever tried at a directory boundary
  // (`~/orbit` is not inside `/root/orbital`). Starting past index 0 keeps the home at least one
  // component long, which every home is.
  for (let sep = cwd.indexOf(path.sep, 1); sep !== -1; sep = cwd.indexOf(path.sep, sep + 1)) {
    const underThisHome = cwd.slice(0, sep + 1) + tail;
    if (holds(underThisHome)) return underThisHome.length;
  }
  return -1;
}

/**
 * The corpus half of `stripEmphasis`, in SQL — the query half lives in search-query.ts and the two
 * must always be applied together.
 *
 * This expression is also, character for character, what migration 0095 builds
 * session_search_trgm and run_event_text_trgm on. A trigram index over an expression is only used
 * by a query that repeats that expression exactly, so if these two ever drift the search still
 * returns the right rows — by scanning every one of them (measured 450ms against 5ms on the
 * session tier here). Change one, change the other.
 *
 * Nested replace() rather than the regexp_replace(…, '[*\`]', …) that reads more obviously: same
 * result, ~5x the speed (125ms against 356ms over 20k message bodies). replace() hands back the
 * source unchanged when there is nothing to remove, so the ~60% of rows carrying no marks cost a
 * scan instead of a rebuild — and this runs on every row a trigram index admits, since a trigram
 * match is approximate and always rechecked.
 */
const stripMarks = (col: Prisma.Sql): Prisma.Sql =>
  Prisma.sql`replace(replace(${col}, '*', ''), '\`', '')`;

/** Where in-session find stops counting matches. See `eventTotal`. */
const EVENT_TOTAL_CAP = 1000;

/**
 * The corpus in-session find searches: one row per renderable event of one session, with every
 * string a transcript card can show flattened into a single `text` column, so the match and the
 * snippet can never disagree about where the hit is.
 *
 * A `WITH` body, shared by the page query and the count — written once because the two have to
 * search exactly the same text, and a count over a corpus the page didn't use is just a wrong
 * number.
 *
 * The two JSON casts (a tool's input, and a tool_result whose content is an array of blocks
 * rather than a plain string) search the JSON *encoding*, so a query containing a quote or a
 * newline won't match inside them — acceptable for what people actually search for (a path, a
 * name, a phrase).
 *
 * Asterisks and backticks are dropped (stripMarks, which the ⌘K palette shares and stripEmphasis
 * strips the query with) because what is stored is markdown source and what the user is searching
 * for is what they read: "the merge button" has to find "the **merge** button", and 9.5k
 * assistant events here carry bold. Underscore is deliberately kept — it is a character in half
 * the identifiers anyone would search for, not decoration.
 */
const eventBodySql = (id: string): Prisma.Sql => Prisma.sql`
  body AS (
    SELECT
      e.seq, e.type, e.created_at, e.payload,
      ${stripMarks(Prisma.sql`
        concat_ws(' ',
          CASE WHEN e.type = 'user'
               THEN (COALESCE(
                 (SELECT ARRAY[ct.content]
                    FROM conversation_turn ct
                   WHERE ct.id = e.turn_id AND ct.session_id = e.session_id),
                 ARRAY[e.payload->>'text']
               ))[1]
               ELSE e.payload->>'text' END,
          e.payload->>'name',
          (e.payload->'input')::text,
          CASE WHEN jsonb_typeof(e.payload->'content') = 'string'
               THEN e.payload->>'content'
               ELSE (e.payload->'content')::text END,
          e.payload->>'message'
        )
      `)} AS text
    FROM run_event e
    -- A user event is the runner's delivery echo and may include generated reference/list/role
    -- blocks. The correlated primary-key lookup reads what the person authored while preserving
    -- run_event's backwards index/early-LIMIT plan; a join makes Postgres hash and sort the whole
    -- session. ARRAY distinguishes a found row with NULL content (attachment-only) from no row,
    -- which alone falls back to the echo for old/recovered events.
    WHERE e.session_id = ${id}::uuid
      AND e.type IN ('user', 'assistant', 'thinking', 'tool_use', 'tool_result', 'error')
  )`;

/** "This event matches": every term ANDed, and a term's alternatives ORed (see SearchTerm). */
const eventMatchSql = (norm: NormalizedSearchQuery): Prisma.Sql =>
  Prisma.join(
    norm.patterns.map(
      (term) =>
        Prisma.sql`(${Prisma.join(
          term.map((p) => Prisma.sql`text ILIKE ${p}`),
          ' OR ',
        )})`,
    ),
    ' AND ',
  );

/**
 * What the resume door answers.
 *
 * Written out rather than inferred because the door is now REENTRANT: a confirmed provider switch
 * stops the run in the way and re-enters `resume` to continue the message, and TypeScript cannot
 * infer a return type through a cycle. Spelling it here also makes the one field the clients gained
 * a declared part of the contract instead of a shape that happens to fall out of one branch.
 */
export interface SessionResumeAnswer {
  turnId: string;
  seq: number;
  kind: string;
  placement: TurnPlacement;
  targetTurnId?: string;
  /** Whether THIS request restarted an engine, as opposed to joining one that was already up. */
  revived: boolean;
  /**
   * The session this message was delivered to, when that is not the one it was addressed to: the
   * run holding the task's execution claim, as a PUBLIC id. Absent means it landed where it was
   * sent. Clients follow it — this is how a person stops talking to a run that was replaced.
   */
  routedToSessionId?: string;
}

/**
 * Why a conversation cannot be handed a message: the closed set `receiveBlockedReasonFor` answers
 * with, and the word the agent's `ensure` door reports as its reason for opening a replacement.
 *
 * Most of it IS resumability — what a revive would refuse, a message cannot be delivered through —
 * which is why it borrows `SessionResumeBlockedReason` rather than restating it. The two additions
 * are the cases a resume's vocabulary has no name for: one where the row it describes is gone, and
 * one where the row is perfectly healthy.
 */
export type SessionReceiveBlockedReason =
  | SessionResumeBlockedReason
  /** The row the pointer names is not there at all — purged, or never this owner's. */
  | 'SESSION_GONE'
  /** §13.6 SU6: the run this conversation belongs to was replaced or abandoned. */
  | 'RUN_RETIRED';

/** What SessionsService.resolveProviderSwitch answers: the session's engine — before the switch and
 *  after it, since a switch moves the credential and never the engine — the credential it is on after
 *  the write (the requested one, or the current one when nothing was asked for), and whether the
 *  model it runs survives the move. */
interface ResolvedProviderSwitch extends SessionSwitch {
  keepsModel: boolean;
}

/** A switch of engine ready to write (SessionsService.prepareEngineSwitch). */
interface EngineSwitch {
  from: AgentProvider;
  /** The runner it was judged on. */
  runnerId: string;
  next: ResolvedProviderSwitch;
  accounts: Partial<Pick<Session, `${AccountEngine}Account` | `${AccountEngine}AccountPinned`>>;
  permissionMode: string | null;
  effort: string | null;
}

/**
 * This session will not take another message: it has ended, or it is in Trash. Typed rather than
 * left as prose, because a caller that must tell "this landing is spent, re-home the message" apart
 * from "the write failed" cannot afford to read error strings — the two answers lead opposite ways,
 * and one of them silently discards a real failure. Still a 409 with the same text on the wire.
 */
export class SessionNotSendable extends ConflictException {
  /** SESSION_TRASHED: only a person restores it (session-recovery.ts). */
  static trashed(sessionId: string): SessionNotSendable {
    return new SessionNotSendable(sessionRecoveryBody('SESSION_TRASHED', 'the session is in Trash; restore it before sending a message', {
      resources: [{ type: 'SESSION', id: sessionId }],
      extra: { sessionId, resumeBlockedReason: 'TRASHED', errorKey: 'server.errSessionInTrash' },
    }));
  }

  /** SESSION_ENDED: sent without resumeIfEnded, so as sent it is never accepted. */
  static ended(sessionId: string): SessionNotSendable {
    return new SessionNotSendable(sessionRecoveryBody('SESSION_ENDED', 'the session has ended', {
      resources: [{ type: 'SESSION', id: sessionId }],
      extra: { sessionId, errorKey: 'server.errSessionEnded' },
    }));
  }
}

/** What SessionsService.checkAfterRepairTurn did about a merge recovery after a repair session's turn. */
export type RepairTurnCheck =
  /** A preview is queued, as the owner's Check again queues one. */
  | 'QUEUED'
  /** The session runs a turn of its own; the check waits for its end. */
  | 'DEFERRED'
  /** Its own turn ended and no repair turn's check was waiting for it. */
  | 'NOTHING_OWED'
  | 'NO_RECOVERY'
  /** LOCAL_SYNC_PENDING, PUSH_FAILED or REMOTE_NOT_VERIFIED: a landing being finished. */
  | 'LANDING_UNFINISHED'
  /** The recovery was checked after the turn ended. */
  | 'ALREADY_CHECKED'
  /** A merge or commit of the session is in flight. */
  | 'OPERATION_IN_FLIGHT'
  /** Its runner does not declare SESSION_MERGE_RECOVERY_V1. */
  | 'RUNNER_CANNOT_CHECK';

/**
 * The account Automatic starts a session moved onto the built-in `engine` on (accountOnProviderSwitch):
 * automaticAccount, when its workspace leaves the account to Orbit. Null leaves the session's own
 * column as it was.
 *
 * A session that has already said something has a conversation to take along, so only a runner that
 * carries one to another account is handed a new one (the capability switchAccount asks for too);
 * an older runner resumes it where it was, as before.
 */
function automaticAccountOnSwitch(
  session: {
    numTurns: number;
    workspace: ({ env: unknown } & WorkspaceAccountChoices) | null;
    assignedRunner: (AccountRunner & { capabilities: string[] }) | null;
  },
  engine: AccountEngine,
  now: Date,
  model: string | null | undefined,
): string | null {
  const runner = session.assignedRunner;
  if (!runner) return null;
  if (session.numTurns > 0 && !runnerCarriesAccounts(runner, engine)) return null;
  return automaticAccount(engine, session.workspace, runner, now, model);
}

/** Whether `runner` carries a conversation from one of its `engine` accounts to another. */
function runnerCarriesAccounts(runner: { capabilities: string[] }, engine: AccountEngine): boolean {
  return (runner.capabilities ?? []).includes(ACCOUNT_MOVE_CAPABILITY[engine]);
}

/** A session's runner as its detail serves it: the engines as the runner list serves them — named,
 *  paused, without a Default removed from Orbit (usedRunnerEngines) — and none of the columns they
 *  are read from. `theirs`: whether the reader asked for the session; its accounts are nobody else's to read. */
function servedRunner<R extends {
  engines: unknown; accountNames: unknown; accountPauses: unknown; defaultRemoved: unknown; ownerId: unknown; logins: unknown; noLoginFor?: unknown;
}>(row: R, theirs: boolean) {
  const {
    accountNames: _accountNames, accountPauses: _accountPauses, defaultRemoved: _defaultRemoved, ownerId: _ownerId, logins: _logins,
    noLoginFor: _noLoginFor, ...runner
  } = row;
  const engines = usedRunnerEngines(row);
  return { ...runner, engines: theirs ? engines : withoutAccounts(engines) };
}

/** The account columns a provider switch writes (accountOnProviderSwitch); empty writes none. */
interface AccountSwitchWrite {
  codexAccount?: string;
  codexAccountPinned?: boolean;
  claudeAccount?: string;
  claudeAccountPinned?: boolean;
  antigravityAccount?: string;
  antigravityAccountPinned?: boolean;
  kimiAccount?: string;
  kimiAccountPinned?: boolean;
  cursorAccount?: string;
  cursorAccountPinned?: boolean;
}

/** completeProjectSessions' gate: the owner's project, and one that is DONE or CANCELLED. */
function refuseUnlessProjectFinished(project: { status: string } | null | undefined): void {
  if (!project) throw new NotFoundException('project not found');
  if (project.status !== 'DONE' && project.status !== 'CANCELLED') {
    throw new ConflictException({
      code: 'PROJECT_STILL_OPEN',
      message:
        `This project is ${project.status}: its sessions move to Completed together only once it is `
        + 'DONE or CANCELLED. Nothing was moved.',
    });
  }
}

/** A seed as the resolution read it: an anchor's carries the session it came from (start-anchor.ts). */
type ReadSeed = AgentProviderSeed & Partial<Pick<AnchorSeed, 'anchor'>>;

/**
 * The columns "Resolve in session" clears on its session row (resume → createTurn's
 * `clearSettledWorktreeState`): a settled merge or commit result, whose failure the rebase it asks for
 * makes stale. One still pending is an operation queued or running, and is left to finish. Read from the
 * row as locked by the write it goes into.
 */
function settledWorktreeStateCleared(session: Pick<Session, 'mergeStatus' | 'commitStatus'>): Prisma.SessionUncheckedUpdateInput {
  return {
    // A Merge waiting on its pull request (`pull_request`, docs/design/protected-branch-landing.md §4.6) has not
    // settled either: GitHub's merge of it is what the pull request door records against this row.
    ...(session.mergeStatus && session.mergeStatus !== 'pending' && session.mergeStatus !== 'pull_request'
      ? {
          mergeStatus: null,
          mergeOperationId: null,
          mergeOperationOwner: null,
          mergeError: null,
          mergedAt: null,
          mergedSourceSha: null,
          branchMerged: null,
        }
      : {}),
    ...(session.commitStatus && session.commitStatus !== 'pending'
      ? {
          commitStatus: null,
          commitOperationId: null,
          commitOperationOwner: null,
          commitError: null,
          commitResultMessage: null,
        }
      : {}),
  };
}

/** The merge repair as the detail embeds it: `startedAt` and `finishedAt` it always had, the other facts read for
 *  its status words only. */
function mergeRepairOf<T extends { lastTurnOutcome: unknown; importSourceCwd: unknown; sessionKind: unknown }>(repair: T) {
  const { lastTurnOutcome: _outcome, importSourceCwd: _import, sessionKind: _kind, ...rest } = repair;
  return rest;
}

@Injectable()
export class SessionsService implements OnModuleDestroy {
  private readonly logger = new Logger(SessionsService.name);
  /** The snapshots `listOpenSince` answers a cursor against — see open-list-delta.ts. */
  private readonly openListDelta = new OpenListDeltaStore();
  /** Open lists, and `sessionListing`'s scopes, built at a version and shared by the reads that ask for the same one
   *  (`sharedBuild`). */
  private readonly openListBuilds = new Map<string, { builtAt: number; rows: Promise<unknown> }>();
  /** The newest read of each unversioned list, while it runs or waits to (`coalescedList`). */
  private readonly listReads = new Map<string, { started: boolean; rows: Promise<unknown> }>();
  /** How long a steer's withdrawal waits for the runner's answer (steer-withdraw.ts). A field so a
   *  spec can wait less for an answer it knows is not coming. */
  protected steerWithdrawWaitMs = STEER_WITHDRAW_WAIT_MS;

  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: QueueService,
    private readonly realtime: RealtimeService,
    /**
     * Demand for a managed runner (managed-runners/managed-runner-demand.ts): a session queued or
     * revived for one wakes it. It answers `managed: false` without reading anything while the
     * switch is off, and for every self-managed runner; absent in the specs that build this service
     * by hand, which is the same.
     */
    @Optional() @Inject(MANAGED_RUNNER_DEMAND) private readonly managedDemand?: ManagedRunnerDemand,
    /**
     * Where attachment bytes are kept and read (files/files.service.ts): a worktree file a runner sent
     * for preview, a legacy artifact. Nest's one instance; the specs that build this service by hand get
     * their own over the same prisma and the same environment, which behaves the same.
     */
    @Optional() files?: FilesService,
    /**
     * Each account's GitHub connection (github/github-connection.service.ts): a `newWorkspace.github` asks it whether
     * the caller can see the repository now. Absent in the specs that build this service by hand, where a GitHub
     * workspace is refused as GitHub not being connected.
     */
    @Optional() private readonly githubConnections?: GithubConnectionService,
    /**
     * Finds the completion doors (projects/completion-input-router.service.ts) when a finish has to
     * re-derive project facts (§12.15 P-M1). Resolved lazily, and the router imported at the call: a
     * value import here closes a file cycle through the judgment service that leaves `SessionsService`
     * undefined at its decoration. Absent in the specs that build this service by hand.
     */
    @Optional() private readonly moduleRef?: ModuleRef,
    /**
     * The runner link's NATS connection (realtime/runner-hints.ts), which asks a session's runner for the newest lines
     * of a bg_run job (readBackgroundJobTail). Absent in the specs that build this service by hand, where that read
     * answers RUNNER_LINK_UNAVAILABLE.
     */
    @Optional() private readonly runnerHints?: RunnerHints,
  ) {
    this.files = files ?? new FilesService(prisma);
  }

  private readonly files: FilesService;

  /**
   * Work for `runnerId` has just been recorded — a session or a turn queued — or is about to be, as
   * a revive asks before the offline gate: a managed runner asleep, draining or waiting for capacity
   * is asked to wake. Never throws.
   */
  private wakeManagedRunner(runnerId: string | null | undefined, source: ManagedDemandSource): Promise<ManagedRunnerDemandAnswer> {
    return this.managedDemand ? this.managedDemand.requested(runnerId, source) : Promise.resolve(NOT_MANAGED);
  }

  /**
   * Do a write UNDER the right to do it, in one transaction.
   *
   * The lease on a run request (0137) fences the receipt's own rows — who may bind a plan, who may
   * freeze an answer — and that is not the same as fencing the EFFECT. Without this, a holder whose
   * lease expired mid-flight is already inside `session.create`, a takeover binds its own plan and
   * answers, and the old holder then commits a Session for a request that has moved on. The receipt
   * would refuse its `completeRunReceipt` afterwards, which is a report, not a prevention.
   *
   * So the write takes the receipt row FIRST, `FOR UPDATE`, and proves it is still `BOUND` to this
   * holder and attempt. The lock is held to commit, so a takeover cannot bind past a holder that is
   * legitimately mid-write, and a holder that has been taken over cannot write at all.
   *
   * With no fence — every caller that is not a task run — this is the bare write it always was.
   */
  private async writeFenced<T>(
    fence: TaskRunEffectFence | undefined,
    write: (client: PrismaService | Prisma.TransactionClient) => Promise<T>,
    /** A transaction even without a fence: `write` makes more than one statement that must commit together. */
    opts: { transaction?: boolean } = {},
  ): Promise<T> {
    if (!fence && !opts.transaction) return write(this.prisma);
    return withTransactionRetry(this.prisma, async (tx) => {
      if (fence) await this.assertFenceHeld(tx, fence);
      return write(tx);
    }, loggedRetry(this.logger, 'sessions.writeFenced'));
  }

  /**
   * After the commit that released a run held for its lost runner (`create`'s `releasesLostRun`): the run's STATUS, as
   * the reaper publishes one for a run it releases — `final` with no `retryAt`, the settlement the hold withheld — and a
   * cancel for its runner, which a runner recovering from the partition reads as the reaper's.
   */
  private announceLostRunReleased(sessionId: string): void {
    void this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { assignedRunnerId: true, error: true, ...LEGACY_STATUS_SELECT },
    }).then((run) => {
      if (!run) return;
      if (run.assignedRunnerId) this.realtime.requestCancel(run.assignedRunnerId, sessionId);
      this.realtime.publish(sessionId, {
        seq: Number.MAX_SAFE_INTEGER,
        type: RunEventType.STATUS,
        ts: new Date().toISOString(),
        payload: { status: legacySessionStatus(run), final: true, ...(run.error ? { reason: run.error } : {}) },
      });
    }).catch((error: unknown) => {
      this.logger.warn(`the release of lost run ${sessionId} was not announced: ${(error as Error).message}`);
    });
  }

  /**
   * Take the run request's row and prove this delivery still owns it — inside the caller's
   * transaction, so the lock is held until whatever it fences commits.
   *
   * `FOR UPDATE` rather than a bare read: a takeover's `UPDATE … SET lease_holder` has to WAIT for
   * a holder that is legitimately mid-write, instead of overtaking it and leaving two writers.
   */
  private async assertFenceHeld(
    tx: Prisma.TransactionClient,
    fence: TaskRunEffectFence,
  ): Promise<void> {
    const [held] = await tx.$queryRaw<Array<{ attempt: number }>>(Prisma.sql`
      SELECT "attempt" FROM "task_run_request"
       WHERE "owner_id" = ${fence.ownerId}::uuid
         AND "action_kind" = ${fence.actionKind}
         AND "request_token" = ${fence.requestToken}
         AND "status" = 'BOUND'
         AND "lease_holder" = ${fence.leaseHolder}
         AND "attempt" = ${fence.attempt}
         FOR UPDATE
    `);
    // FAIL CLOSED. No row means this delivery no longer owns the request — its lease expired and
    // somebody took it over — and the one thing it must not do is write the effect anyway.
    if (!held) throw new TaskRunFenceLost(fence.requestToken);
  }

  /**
   * Ensure any workspace/runner a session references belongs to the caller — without
   * this a user could pin a session to another tenant's runner and have Claude
   * Code execute on a machine they don't own (cross-tenant RCE).
   */
  private async assertOwnedRunner(ownerId: string, runnerId: string, person: string): Promise<void> {
    const runner = await this.prisma.runner.findFirst({ where: { id: runnerId, ...runnersIn(ownerId) }, select: { id: true } });
    if (!runner) throw new ForbiddenException('runner not found');
    const refusal = await runnerRefusal(this.prisma, runnerId, ownerId, person);
    if (refusal) throw refusal;
  }

  // `source` is retained as internal provenance for backwards compatibility. Current clients
  // no longer split out a System list, and task-linked runs are always "user" so older clients
  // also place them in Open. `source` is not on CreateSessionDto, so HTTP clients can't spoof it.
  async create(
    ownerId: string,
    dto: CreateSessionDto,
    opts?: {
      /**
       * The person this session is for (docs/team-design.md §5): whoever is asking, or for one Orbit opens, whoever
       * answers for what it is opened from (auth/work-people.ts). Every door passes it, except that a session executing a
       * task is for the task's person. Absent, it is the account's own person, whom only a personal account has: a team's
       * session that names nobody is refused by the database.
       */
      requestedById?: string;
      /** Who may see it (docs/team-design.md §7.1): TEAM where Orbit opens it for the whole team, or what its person chose as
       *  they started it. Absent, their default (auth/work-visibility.ts newWorkVisibility). Never an agent's word. */
      visibility?: WorkVisibility;
      source?: string;
      batch?: { id: string; maxConcurrent: number };
      /** Spawn-tree membership. Independent of `batch`: a tree is open-ended and
       *  server-capped, a batch run is a closed set with a user-chosen cap. */
      tree?: { rootSessionId: string; depth: number };
      parentSessionId?: string;
      dispatchOrigin?: SessionDispatchOrigin;
      runSource?: SessionRunSource;
      /**
       * §13.8: open this session with no worktree, whatever its workspace's default is.
       *
       * A conversation about a task does not change code, so a branch and a worktree for it are an
       * unmerged branch left behind by a reply to a comment — which reads as work somebody
       * abandoned. Set by the @-mention delivery sweep, and by `spawnFromSession` when the calling
       * session asks for `worktree: false`.
       */
      noWorktree?: boolean;
      /**
       * The mode this session starts in when the request names none, in place of the account default. It is
       * resolved as the account default is (a root runner or Cursor CLI substitutes one it keeps), not refused
       * as a named mode would be. Set by `spawnFromSession`: a session another session opens starts in Auto.
       */
      unnamedPermissionMode?: PermissionMode;
      /**
       * §13.8: the task this session is ABOUT rather than one it executes.
       *
       * INTERNAL, and deliberately not on `CreateSessionDto`: a public field would need Base62
       * decoding and an owner check of its own, and the only writer is the @-mention delivery
       * sweep, which already knows the task is the one it read the comment from. Mutually exclusive
       * with `dto.taskId` at the database (0131's CHECK).
       */
      contextTaskId?: string;
      /**
       * §13.8: the id this session must be created WITH.
       *
       * Also internal. The delivery ledger binds a target id BEFORE creating the session, so a
       * worker that dies between the two retries with the SAME id — and the create either succeeds
       * or collides with the row it already wrote, instead of opening a second conversation.
       */
      id?: string;
      /**
       * The run request this Session is being written FOR, and the proof that this caller still
       * holds it (0137).
       *
       * Passed through rather than checked by the caller, because a check the caller makes BEFORE
       * the write is not a fence: a lease can expire between it and the insert, a takeover can bind
       * its own plan, and the old holder would still commit a Session the request no longer wants.
       * Given one, the insert happens inside a transaction that first takes the receipt row and
       * proves it is still `BOUND` to this holder and attempt — so the write and the right to make
       * it commit together, or neither does.
       */
      fence?: TaskRunEffectFence;
      /**
       * §13.6 SU6: this Session exists to DO the task's work, not to look at it.
       *
       * Only the paths that start work set it — Run Now, the sweeps, the Project dispatcher — and
       * 0130's guard is its only reader: it is what lets the database refuse a repeat of replaced
       * work while still allowing somebody to open a session against the replaced attempt and read
       * what it did. Defaults false, which is what an ordinary session_create means.
       */
      startsTaskWork?: boolean;
      /**
       * Internal title ownership for a dedicated Project coordinator. The project service supplies
       * the canonical project title with this bit; public session creation cannot claim it.
       */
      titleManagedByProject?: boolean;
      /**
       * The platform wrote `dto.prompt`, not a person (0493): set by the doors that open a session with
       * a prompt of their own — a project's coordinator, a judgment, a task list's dispatch console, an
       * @-mention's reply. Its opening turn is then Orbit's on the row and the queue
       * (`isOrbitAuthoredTurnOf`). Internal: public session creation cannot claim it.
       */
      promptByOrbit?: boolean;
      /**
       * The HTTP create door's credential. A personal access token may not choose `permissionMode`
       * at all, to any value, for the reason `updateConfig` refuses it one (§5.1 of
       * docs/personal-access-token-design.md): a session opened in a mode that runs without asking
       * would take approvals — which only a login may answer — out of its way. Without one the
       * session opens in the account's default mode, as every session that names none does.
       */
      credential?: AuthCredential;
      /**
       * Wiki contract `chat.create`: this session is a chat of that space. Internal, and set only by the
       * chat door (wiki/wiki-chat.ts), which read the space under this owner and found the workspace
       * eligible. The session is written by `writeChat`: in one transaction it re-reads that the
       * workspace still runs its sessions in worktrees (409, and nothing is made, when it no longer
       * does), writes `wiki_chat_space_id` and the SR54 selector into the row's own INSERT, and files
       * the first turn as the owner's message door files one.
       */
      wikiChat?: {
        spaceId: string;
        clientTurnId: string;
        wikiContext: WikiChatContext | null;
        /** The workspace's repository identity, frozen as the selector's (SR54, SR36). */
        repository: { repoUrl: string; rootCommitSha: string | null };
      };
      /**
       * This session is a Drive chat (drive/drive-chat.ts): set only by that door, with `openedBy` DRIVE_CHAT. Written
       * by `writeChat` as a wiki chat is — the session row and its first turn, the owner's words under the client's
       * UUID carrying the folder and selection as ids, in one transaction — but it needs no worktree and freezes no
       * selector: a Drive chat works on the drive, not on a repository.
       */
      driveChat?: {
        clientTurnId: string;
        driveContext: DriveChatContext | null;
      };
      /**
       * Who outside Orbit sent the opening message (docs/feishu-bot-design.md §8.2): a member of a connected Feishu
       * group whose mention opened this session (feishu-group.service.ts). Internal, like `createTurn`'s. The
       * opening turn is then laid down now, carrying the sender, rather than by the claim, which knows of none.
       */
      externalSender?: ExternalTurnSender;
      /**
       * The help center's Ask (help/help-ask.ts, migration 0850): this session answers a question read-only. Internal,
       * set only by the Ask door, which checked the machine. It belongs to no workspace, executes no task and opens with
       * words; `session.help_ask` is written in the row's own INSERT, and 0850's guard refuses every later write of it.
       */
      helpAsk?: HelpAskMarker;
      /**
       * The owner's own door (POST /sessions, Wiki chat, Drive chat, Scheduled chat/change): with
       * Settings › Translation on, the opening message is laid down HELD in the session's own INSERT
       * transaction and translated before the claim may hand the session out (turn-translation.ts).
       * Words typed by a person only: a task run, a shell-first or attachments-only opening, a Help
       * Ask and a Feishu mention are not translated.
       */
      translate?: boolean;
      /**
       * The opening message, translated already by a door that refuses it whole when the translation fails
       * (dingtalk-direct.service.ts), as `createTurn`'s `translated`: `dto.prompt` is what the owner typed, kept
       * for display, and `content` is what the engine receives. The opening turn is laid down with the session, DONE.
       * For a plain session of a workspace only.
       */
      translated?: { content: string; from: TranslationLanguage };
      /**
       * Which Orbit door opened this conversation on its own (Session.openedBy, migration 0670). Absent
       * is PERSON: a person's own new session, the one the workspace default is read from
       * (workspace-provider.ts). Internal: public session creation cannot claim it.
       */
      openedBy?: SessionOpenedBy;
      /**
       * The account owner wrote this session's opening (POST /sessions, SessionsController.create): a conversation
       * they open with words or files and no task counts as their send (session-owner-last-sent.ts). Internal.
       */
      ownerSent?: boolean;
      /**
       * The client a person opened it from (Session.openingSenderClient, migration 2313): an app (POST /sessions, a
       * Wiki, Drive or Scheduled chat, with a login and no acting session) or Feishu. It puts the session first in its
       * runner's queue until it runs (personWaitingSql), and an app's opening on a runner with no free slot starts over
       * its limit (startNewSessionOverLimit). Absent for a token, a session on the owner's behalf and Orbit's own doors.
       * Internal.
       */
      openingSenderClient?: TurnSenderClient;
      /**
       * The session this start follows when the request names neither an engine nor a provider
       * (start-anchor.ts, docs/workspace-default-model-design.md §2.1): a project's coordinator for its
       * task runs, the previous coordinator for a new one, the parent for an MCP child. Null falls back
       * to the workspace's seed. Internal: public session creation cannot claim it.
       */
      anchor?: () => Promise<AnchorSeed | null>;
      /**
       * The scheduled task's run this session serves (docs/scheduled-tasks-design.md §6.3). Internal: set only by
       * the schedule starter (schedules/schedule-runs.service.ts), together with `runSource: SCHEDULE`, in the
       * session's own INSERT so no claim can see the session before it names its run.
       */
      scheduleRunId?: string;
      /**
       * The schedule this session changes, and the opening Orbit drew for it (docs/scheduled-tasks-design.md §8.2).
       * Internal: set only by its Change… door (schedules/schedule-change-conversation.ts), with
       * `runSource: SCHEDULE_CHANGE`.
       */
      changeSchedule?: { scheduleId: string; opening: unknown };
      /**
       * Agent-First Landing §10.2: read-only `POLICY_GATE` or `LANDING_VERIFIER` session pinned to
       * `refs/heads/orbit/candidate/<candidateId>` at `candidateCommitSha` (`SourceKind = CANDIDATE_COMMIT`).
       * Written in the session's own INSERT so no claim sees an unbound selector. Internal.
       */
      candidateCommit?: {
        codebase: SourceCodebaseInput;
        candidateId: string;
        candidateCommitSha: string;
      };
      /**
       * This session is the Scheduled page's chat (docs/scheduled-chat-design.md §4.3). Internal: set only by its door
       * (schedules/schedule-page-chat.ts). `session.schedule_chat_at` is written in the row's own INSERT, and 2246's
       * guard refuses every later write of it; the session is otherwise an ordinary MANUAL one.
       */
      scheduleChat?: boolean;
      /**
       * The run this session replaces: its task's run the reaper kept held for its lost runner, whose retry is spent
       * (sessions/lost-runner-run.ts). Released by `releaseLostRun` in the transaction that inserts this session, after
       * its run request's fence and before the insert, so the task has one live session throughout and the old run is
       * released only by the replacement that takes its place. A run no longer releasable (resumed, its retry armed or
       * claimed again) is left as it is, and the insert meets it at the execution claim index. Internal: set only by the
       * task scheduler's CREATE plan that names it (TasksService.planWorkspaceRun).
       */
      releasesLostRun?: string;
      /**
       * Where a task run's frozen plan placed it, and why it did not start on the machines it passed over. The plan
       * names its machine, so this create is an explicit pick that records nothing of its own; the record is the
       * placement's (TasksService.runPlacement). Internal: set only by the task scheduler.
       */
      skippedMachines?: SkippedMachineRecord[];
    },
  ) {
    // Accepting the free-model trial is the owner's own decision, as a permission mode is.
    refuseOwnerFieldsToToken(opts?.credential, { permissionMode: dto.permissionMode, freeTrialConsent: dto.freeTrialConsent });
    // A repeat of a request that already made its session answers with that session, before anything is checked
    // against the state of now or written: the first one's answer may have been lost on the way back (migration 1730).
    if (dto.clientRequestId !== undefined) {
      if (typeof dto.clientRequestId !== 'string' || !CLIENT_REQUEST_ID_PATTERN.test(dto.clientRequestId)) {
        throw new BadRequestException('clientRequestId must be 8 to 100 letters, digits or hyphens');
      }
      const made = await this.sessionMadeByRequest(ownerId, dto.clientRequestId);
      if (made) return made;
    }
    // CreateSessionDto is an interface, so nothing upstream checked the type: a string "false" must not
    // quietly keep a worktree the caller asked to leave out.
    if (dto.worktree != null && typeof dto.worktree !== 'boolean') {
      throw new BadRequestException('worktree must be a boolean');
    }
    // `worktree: false` from any caller is the same deliberate override the internal doors pass as noWorktree.
    const noWorktree = opts?.noWorktree === true || dto.worktree === false;
    // The folder below workDir the session runs in: checked here, before anything is read or written.
    const workSubdir = checkedWorkSubdir(dto.workSubdir, noWorktree);
    const wikiChat = opts?.wikiChat;
    const driveChat = opts?.driveChat;
    // A chat is a conversation of its workspace and nothing else: it executes no task, makes no
    // workspace and opens with words (wiki contract `chat.create`). The door never asks for more.
    if (wikiChat && (dto.taskId || dto.newWorkspace != null || dto.shell || !dto.workspaceId || noWorktree)) {
      throw new Error('a wiki chat is a session of its workspace that executes no task and opens with words');
    }
    if (driveChat && (wikiChat || dto.taskId || dto.newWorkspace != null || dto.shell || !dto.workspaceId || opts?.openedBy !== 'DRIVE_CHAT')) {
      throw new Error('a Drive chat is a session of its workspace, opened by DRIVE_CHAT, that executes no task and opens with words');
    }
    // An Ask is a question on a machine and nothing else: no workspace, no task, no shell (help/help-ask.ts).
    if (opts?.helpAsk && (dto.taskId || dto.workspaceId || dto.newWorkspace != null || dto.shell || !dto.assignedRunnerId)) {
      throw new Error('an Ask is a session of a machine, in no workspace, that executes no task and opens with words');
    }
    // Attachments with no words are a whole opening message, as they are on any later turn: the
    // runtime is handed the files either way. A shell command is nothing without its words.
    const attachmentsAlone =
      dto.prompt === '' && !dto.shell && (dto.attachmentIds?.length ?? 0) > 0;
    if (!dto.prompt && !attachmentsAlone) throw new BadRequestException('prompt is required');
    assertPromptSize(dto.prompt, 'prompt');
    if (opts?.translated) assertPromptSize(opts.translated.content, 'prompt');
    // An account id, never a path: which account is stored here, and where it lives is only ever
    // what the runner reports. CreateSessionDto is an interface, so nothing upstream checked it.
    if (
      dto.codexAccount != null &&
      (typeof dto.codexAccount !== 'string' || !ACCOUNT_ID_PATTERN.test(dto.codexAccount))
    ) {
      throw new BadRequestException('codexAccount must be "default" or the id of one of the runner\'s accounts');
    }
    if (
      dto.claudeAccount != null &&
      (typeof dto.claudeAccount !== 'string' || !ACCOUNT_ID_PATTERN.test(dto.claudeAccount))
    ) {
      throw new BadRequestException('claudeAccount must be "default" or the id of one of the runner\'s accounts');
    }
    if (
      dto.antigravityAccount != null &&
      (typeof dto.antigravityAccount !== 'string' || !ACCOUNT_ID_PATTERN.test(dto.antigravityAccount))
    ) {
      throw new BadRequestException('antigravityAccount must be "default" or the id of one of the runner\'s accounts');
    }
    if (
      dto.kimiAccount != null &&
      (typeof dto.kimiAccount !== 'string' || !ACCOUNT_ID_PATTERN.test(dto.kimiAccount))
    ) {
      throw new BadRequestException('kimiAccount must be "default" or the id of one of the runner\'s accounts');
    }
    if (
      dto.cursorAccount != null &&
      (typeof dto.cursorAccount !== 'string' || !ACCOUNT_ID_PATTERN.test(dto.cursorAccount))
    ) {
      throw new BadRequestException('cursorAccount must be "default" or the id of one of the runner\'s accounts');
    }
    // A free-model trial session (docs/opencode-free-model-trial-plan.md): OpenCode's built-in provider on a pinned free
    // model, resolved as a request naming that pair is. Whether this owner, workspace and runner are offered it, and its
    // consent, is checked once the runner is known (assertFreeTrialOffered, below).
    const freeTrial = readFreeTrialRequest(dto);
    const asked: CreateSessionDto = freeTrial
      ? { ...dto, engine: AgentProvider.OPENCODE, provider: AgentProvider.OPENCODE, model: freeTrial.model }
      : dto;
    // A workspace this session makes, on the machine the request names, in the transaction that creates it
    // (docs/first-workspace-contract.md §3). Read and refused before anything else is resolved, so another account's
    // machine is a 403 whatever the rest of the body says. Every check below then reads it as a workspace with no
    // settings of its own, which is what it will be.
    const newWorkspace = dto.newWorkspace == null ? null : await this.newWorkspaceFor(ownerId, dto, opts?.credential, opts?.requestedById);
    if (dto.machineId != null) {
      if (typeof dto.machineId !== 'string' || !dto.machineId.trim()) throw new BadRequestException('invalid machineId');
      if (!dto.workspaceId) throw new BadRequestException('machineId requires workspaceId');
    }
    // The owner's account-level permission default, materialized onto the session below when the
    // caller picked none. Task runs, coordinator judgments and the web/native composers name one.
    // The claim resolves session ?? account ?? auto anyway, so this doesn't change what the
    // runner spawns with; it stops a NULL column from *reading* as one particular mode in every
    // client's Mode pill — a stale pill that the next resume writes back, silently changing a
    // session that was really running the account's mode.
    // Only looked up when the caller named no mode: the web/native composers always send one,
    // so the common path stays at the query count it had before this moved off the workspace.
    const person = opts?.requestedById
      ?? (dto.taskId
        ? personOf(await this.prisma.task.findFirst({ where: { id: dto.taskId, ownerId }, select: WORK_PEOPLE }))
        : undefined)
      ?? ownerId;
    const accountPermissionMode = dto.permissionMode
      ? undefined
      : opts?.unnamedPermissionMode ?? accountDefaultPermissionMode(
          await this.prisma.user.findUnique({
            where: { id: person },
            select: { preferences: true },
          }),
        );
    // The same shape, for the same reason, one field over: the effort a caller that named none
    // inherits. Every surface a person picks effort on writes it back as the account default
    // (`UserPreferences.defaultEffort`), so "no effort in this request" means "whatever I last
    // chose", never "the engine's own default".
    //
    // It used to be resolved by CALLERS instead — `session_create` and the service-token bridge
    // each call `resolveDefaultEffort` before this method — which left every other server-started
    // session at the engine default: a task run, a coordinator, a judgment session all began at
    // Default while the account said `max`. Resolved here, the rule holds wherever a session comes
    // from, and the two callers above simply arrive with `dto.effort` already set.
    //
    // `undefined` is the only value that means "unasked": an empty string is the composer's
    // explicit *Default*, and it must not be overwritten by a remembered pick.
    const accountEffort =
      dto.effort === undefined
        ? await this.resolveDefaultEffort(ownerId, dto.workspaceId, person)
        : undefined;
    const workspaceScope: Prisma.WorkspaceWhereInput = driveChat ? { deletedAt: null } : VISIBLE_WORKSPACE;
    const workspace = dto.workspaceId ? await this.prisma.workspace.findFirst({
      where: { id: dto.workspaceId, ownerId, ...workspaceScope },
      select: {
        runnerId: true, enableWorktree: true, enabled: true, env: true,
        codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
      },
    }) : null;
    if (dto.workspaceId && !workspace) throw new ForbiddenException('workspace not found');
    if (workspace?.enabled === false) throw new ForbiddenException('workspace is disabled');
    let enableWorktree = workspace?.enableWorktree ?? !!newWorkspace?.clone;
    if (wikiChat && !enableWorktree) throw chatWorktreeRequired();

    // The engine it runs on and the credential it spends, resolved together by the one rule every door
    // follows (providers/engine-provider.ts, docs/provider-engine-contract.md §3): the pair the caller
    // named, an engine alone (its own sign-in, OpenCode's own config, or DeepSeek Harness on the
    // default DeepSeek key), a provider alone (the engine it ran on before the split, so no older
    // caller changes engine) — else where this project last started, derived rather than stored (see
    // workspace-provider.ts for why a workspace holds no provider of its own). Anything named is
    // resolved rather than trusted: a command-line caller typed it, and no picker checked it first.
    // A workspace made with this session has no id for workspace-provider to seed yet. Give an
    // unnamed start on a managed runner the same initial provider as an existing empty workspace.
    // It has none to seed the free-model trial, or Orbit's own models, from either (trial-default.ts).
    const trialSeed = newWorkspace && !asked.engine && !asked.provider && !opts?.anchor
      ? await newWorkspaceTrialSeed(this.prisma, ownerId, newWorkspace.runnerId)
      : null;
    let newWorkspaceProvider: string | undefined;
    if (newWorkspace && !asked.engine && !asked.provider && !opts?.anchor && trialSeed?.provider !== ORBIT_MODELS_PROVIDER_SLUG) {
      const managed = await this.prisma.managedRunner.findUnique({
        where: { runnerId: newWorkspace.runnerId }, select: { initialProvider: true },
      });
      if (managed) newWorkspaceProvider = managed.initialProvider ?? await managedFirstSessionKey(this.prisma, ownerId, newWorkspace.runnerId) ?? undefined;
      // Recorded for want of a model of the owner's, which they have now: the seed is that one.
      if (newWorkspaceProvider === ORBIT_MODELS_PROVIDER_SLUG) newWorkspaceProvider = undefined;
    }
    // §3.2: a session opened from a folder's page is filed in that folder, which has to be one of
    // the caller's folders in the workspace this session is created in. A plain read: a folder
    // never changes workspace, and one deleted before the INSERT fails its foreign key there.
    const folderId = dto.folderId || null;
    if (folderId) {
      // CreateSessionDto is an interface, so nothing upstream checked the type: a number here would
      // reach Prisma as one and come back a 500.
      const folder = dto.workspaceId && typeof folderId === 'string'
        ? await this.prisma.sessionFolder.findFirst({
            where: { id: folderId, ownerId, workspaceId: dto.workspaceId },
            select: { id: true },
          })
        : null;
      if (!folder) throw new BadRequestException('folderId must be a folder of this workspace');
    }
    // Linking to a task: it must belong to the same user (no cross-tenant linking). The same read
    // carries §4's inputs, so which code this run starts from is decided from the row this caller
    // was just proved to own rather than from a second lookup that could answer differently.
    let sourceTask: SessionSourceTaskRow | null = null;
    if (dto.taskId) {
      const task = await this.prisma.task.findFirst({
        where: { id: dto.taskId, ownerId },
        select: SESSION_SOURCE_TASK_SELECT,
      });
      if (!task) throw new ForbiddenException('task not found');
      sourceTask = task;
    }
    // The fourth resolution chain: WHICH COMMIT this run starts from
    // (`docs/project-source-contract.md`). Resolved here, before the insert, because its answer is
    // nine columns of that same insert (SR28) — a session that is claimable before its selector is
    // written is a session a claim starts Legacy.
    //
    // Deliberately reads only the task and its project's code binding: no workDir, no `defaultMergeTarget`
    // (SR1/SR3), and of the workspace one yes or no: whether it is known to be off that codebase (SR17).
    // Machine admission happens below and takes the fork runner as a constraint. A session that executes no
    // task, or whose project has no binding in force, resolves `UNBOUND` and behaves exactly as it did before
    // migration 0231 (SR45).
    //
    // A wiki chat is the one session that executes no task and still freezes a selector: origin/main,
    // by a constant rule rather than the table (SR54).
    const source: Pick<SessionSourceDecision, 'columns' | 'forkRunnerId' | 'subjectRunner'> & Partial<Pick<SessionSourceDecision, 'reason'>> = opts?.candidateCommit
      ? { columns: candidateCommitSourceColumns(opts.candidateCommit) }
      : wikiChat
        ? { columns: chatSourceColumns(wikiChat.repository) }
        : await decideSessionSource(this.prisma, sourceTask, dto.workspaceId).catch((error: unknown) => {
          // SR55's resolution-time refusal (a binding added to the project after the fork was filed),
          // answered in the shape the task's create door answers it in, rather than as a bare error.
          if (error instanceof SourceResolutionRefusal && error.code === 'FORK_IN_BOUND_PROJECT') {
            throw new ConflictException(forkRefusalBody('FORK_IN_BOUND_PROJECT', error.message, error.detail));
          }
          // §10.1 answers this one 409 too: most often a verification whose subject has no commit yet (SR19).
          if (error instanceof SourceResolutionRefusal && error.code === 'BASE_SHA_UNAVAILABLE') {
            throw new ConflictException({
              code: error.code, kind: 'REFUSAL', requiredAction: SOURCE_FIX_ACTIONS[error.code], message: error.message, detail: error.detail,
            });
          }
          throw error;
        });
    if (source.forkRunnerId && !workspace) throw forkRunnerNotAttached();
    if (source.subjectRunner && !workspace) throw subjectRunnerRequired(source.subjectRunner.name);
    // A run only one machine can start must use its attachment even while ordinary starts still read the rollout mirror.
    const selectMachine = !!workspace && (source.forkRunnerId || source.subjectRunner || multiMachineReads() || dto.machineId != null ||
      (dto.assignedRunnerId != null && dto.assignedRunnerId !== workspace.runnerId));
    const legacyRunnerId = selectMachine ? undefined : dto.assignedRunnerId ?? workspace?.runnerId;
    if (!selectMachine) {
      if (!legacyRunnerId) throw new BadRequestException('pick a workspace bound to a runner, or pass assignedRunnerId');
      await this.assertOwnedRunner(ownerId, legacyRunnerId, person);
    }
    const sourceRemote = source.columns.sourceState !== 'UNBOUND' && source.columns.sourceRefAuthority === 'REMOTE'
      ? (source.columns.sourceCodebaseId
          ? (await this.prisma.projectCodebase.findUnique({
              where: { id: source.columns.sourceCodebaseId },
              select: { remoteName: true },
            }))?.remoteName ?? 'origin'
          : 'origin')
      : undefined;
    const input: SessionStartInput = {
      ownerId, requestedById: person, dto: { ...asked, provider: asked.provider ?? newWorkspaceProvider ?? trialSeed?.provider },
      workspace: workspace ?? undefined, accountPermissionMode, accountEffort, anchor: opts?.anchor,
      freeTrial, newWorkspaceTrialSeed: trialSeed, spawn: !!opts?.tree,
      worktree: wikiChat ? 'wiki' : source.columns.sourceKind === 'SESSION_FORK' ? 'fork' : undefined,
      sourceRemote,
      sourceRepoUrl: source.columns.sourceRepoUrl ?? undefined,
    };
    const ownerPick = opts?.credential?.kind === 'LOGIN' || opts?.credential?.kind === 'PAT';
    const start = selectMachine
      ? await resolveWorkspaceMachineStart(this.prisma, this.engineProviderDeps(), input, {
          assignedRunnerId: dto.assignedRunnerId, machineId: dto.machineId, ownerPick,
          forkRunnerId: source.forkRunnerId, subjectRunner: source.subjectRunner, taskId: dto.taskId,
        })
      : { ...await resolveSessionMachineStart(this.prisma, this.engineProviderDeps(), input, legacyRunnerId!), skippedMachines: [] };
    const assignedRunnerId = start.runnerId;
    const skippedMachines = start.skippedMachines.length ? start.skippedMachines : opts?.skippedMachines ?? [];
    const { engine: runtime } = start.columns;
    // Validate any compose-page image refs up front (caller's, still unscoped) so a bad
    // one fails the request before a session is created. They're scoped to the session
    // below and linked to the seeded first turn when the runner claims it (queue.service).
    const attachmentIds = await this.assertScopableAttachments(ownerId, dto.attachmentIds);
    // PENDING so the assigned runner claims it and spawns the long-lived claude
    // process; it then awaits turns via the inbox.
    // Persist a title and worktree branch synchronously. Naming is cosmetic and must never hold
    // session creation (especially a large task batch) open on an external model. An explicit
    // title is authoritative; otherwise the display title can be beautified in the bounded
    // background queue below. The branch is fixed before the runner can claim the session and is
    // never changed afterwards because a runner may already have created its git worktree.
    // DTO is intentionally an interface, so normalize a runtime JSON null even though TypeScript
    // callers only see string | undefined. Empty string remains an explicit caller choice.
    const explicitTitle = dto.title ?? undefined;
    const hasExplicitTitle = explicitTitle !== undefined;
    const title =
      explicitTitle ??
      (attachmentsAlone
        ? // No words to name it by: the session is named for the files it was opened with.
          titleFromAttachments(
            (
              await this.prisma.attachment.findMany({
                where: { id: { in: attachmentIds } },
                orderBy: { createdAt: 'asc' },
                select: { fileName: true },
              })
            ).map((a) => a.fileName),
          )
        : titleFromPrompt(dto.prompt));
    // A forked task's run always gets its own branch, whatever the workspace says (SR55, design §2.4):
    // a pinned run with no branch is refused at checkout (WORKTREE_REQUIRED), and running it in the
    // shared workDir would put it in the very directory the session it forked from may be writing.
    //
    // So does every other run that starts from a SOURCE, a project task's: the workspace's setting is for
    // sessions that name no commit, and with it off each start of the task was refused the same way.
    //
    // A codeless task's run gets no branch here (design §3, B2): it is still isolated, in a checkout the claim
    // asks for detached, and its branch is made at finalize only if the run changed something.
    const codelessRun = isCodelessTaskRun({
      taskId: sourceTask?.id ?? null,
      sourceKind: source.columns.sourceKind ?? null,
      task: sourceTask,
    });
    const pinnedRun = source.columns.sourceState !== 'UNBOUND';
    let branch = (enableWorktree || pinnedRun) && !codelessRun && source.columns.sourceKind !== 'CANDIDATE_COMMIT'
      ? makeBranchName(title)
      : null;
    // §13.8: a conversation gets no worktree, nor does a session that asked for none (`worktree: false`, a
    // terminal's). Applied after the workspace's default is read, so it is a deliberate override rather than a
    // second source of the default.
    if (noWorktree) {
      enableWorktree = false;
      branch = null;
    }
    const runtimeSessionId = randomUUID();
    // The session INSERT, written by itself (writeFenced) or, for a session that makes its workspace, inside that
    // transaction with the workspace it made (createInNewWorkspace).
    const insertSessionRow = async (client: PrismaService | Prisma.TransactionClient, madeWorkspaceId: string | undefined, workspaceMachineId: string | null) => client.session.create({
      data: {
        ...(opts?.id ? { id: opts.id } : {}),
        ...(dto.clientRequestId ? { clientRequestId: dto.clientRequestId } : {}),
        title,
        titleManagedByProject: opts?.titleManagedByProject ?? false,
        titleBeforeProjectManagement: null,
        promptByOrbit: opts?.promptByOrbit ?? false,
        openedBy: opts?.openedBy ?? SESSION_OPENED_BY_PERSON,
        // The owner's own opening, as their message at the turn door counts (session-owner-last-sent.ts).
        ...(opts?.ownerSent && !dto.taskId && !dto.shell && (dto.prompt?.trim() || dto.attachmentIds?.length)
          ? { ownerLastSentAt: new Date() }
          : {}),
        branch,
        workSubdir,
        prompt: dto.prompt,
        // Its first turn waits for a claim (plan §2.2 #18).
        turnState: 'QUEUED',
        ...(start.noTeamKey ? { error: start.noTeamKey } : {}),
        ...start.columns,
        // Pre-generate the Claude session id so the runner spawns with --session-id.
        // Codex/Kimi/OpenCode/Antigravity create and return their own thread id after process init.
        runtimeSessionId: runtime === AgentProvider.CLAUDE ? runtimeSessionId : null,
        // Old replicas omit this post-0079 column and receive its false default. That lets claim
        // distinguish their legacy null-model inheritance from new Runtime-default semantics.
        usesRuntimeDefaultModel: true,
        // Stored as asked rather than clamped here, unlike effort above: whether this session
        // has a fast lane depends on the MODEL it ends up running (and for Codex on that model's
        // row in the runner's catalogue), and a request that named none inherits the runner's
        // Runtime default, which only the claim resolves. So the constraint is applied once, at
        // dispatch (`fastModeAvailable` in queue.service and the reclaim payload), and a session
        // whose effective model has no fast lane simply dispatches without one instead of being
        // refused at create.
        fastMode: dto.fastMode === true,
        workspaceId: madeWorkspaceId ?? dto.workspaceId,
        // Made with its workspace: what a client draws "Created workspace …" from (docs/first-workspace-contract.md §3.3).
        createdWorkspace: madeWorkspaceId !== undefined,
        assignedRunnerId,
        // The machine it runs on (docs/workspace-machines-design.md §3.1 item 2), from this statement.
        workspaceMachineId,
        ...(skippedMachines.length ? { skippedMachines } : {}),
        taskId: dto.taskId,
        folderId,
        // §13.8: what this session is ABOUT, when it is not executing it. Mutually exclusive with
        // `taskId` at the database (0131), so the two cannot both be set by accident.
        contextTaskId: opts?.contextTaskId ?? null,
        dispatchOrigin: opts?.dispatchOrigin ?? SessionDispatchOrigin.USER,
        runSource: opts?.runSource ?? SessionRunSource.MANUAL,
        ...(opts?.scheduleRunId ? { scheduleRunId: opts.scheduleRunId } : {}),
        ...(opts?.changeSchedule
          ? {
            changeScheduleId: opts.changeSchedule.scheduleId,
            scheduleChangeOpening: opts.changeSchedule.opening as Prisma.InputJsonValue,
          }
          : {}),
        // The page chat for its whole life, from this statement (migration 2246); the guard refuses every later write.
        ...(opts?.scheduleChat ? { scheduleChatAt: new Date() } : {}),
        startsTaskWork: opts?.startsTaskWork ?? false,
        // A task session must remain discoverable in Open even if an internal caller
        // accidentally asks for the legacy "system" provenance.
        source: dto.taskId ? 'user' : (opts?.source ?? 'user'),
        batchId: opts?.batch?.id ?? null,
        batchMaxConcurrent: opts?.batch?.maxConcurrent ?? null,
        rootSessionId: opts?.tree?.rootSessionId ?? null,
        spawnDepth: opts?.tree?.depth ?? 0,
        parentSessionId: opts?.parentSessionId ?? null,
        creatorId: person,
        requestedById: person,
        visibility: opts?.visibility ?? await newWorkVisibility(client, ownerId, person, opts?.parentSessionId),
        ownerId,
        openingSenderClient: opts?.openingSenderClient?.client ?? null,
        // SR28: the SOURCE selector is frozen by THIS statement, not a follow-up UPDATE. The
        // database agrees — migration 0231's freeze guard refuses every later write to these nine
        // columns, so there is no second statement that could write them.
        ...source.columns,
        // SR18: why the task's run starts where it does, or from no commit.
        sourceReason: sourceTask ? source.reason?.because : undefined,
        // A chat for its whole life, from this statement (wiki contract `chat.binding`); 0476's guard
        // refuses every later write of it.
        ...(wikiChat ? { wikiChatSpaceId: wikiChat.spaceId } : {}),
        // An Ask for its whole life, from this statement (migration 0850); the guard refuses every later write of it.
        ...(opts?.helpAsk ? { helpAsk: opts.helpAsk as unknown as Prisma.InputJsonValue } : {}),
      },
    });
    // The account's acceptance of the free-model trial, in the transaction that inserts its first trial session (every
    // path below runs this in one): kept from the first acceptance, never moved by a later one. Before the INSERT, so the
    // user row is taken before the session.
    const attachmentId = start.machineId ?? await machineIdFor(this.prisma, dto.workspaceId, assignedRunnerId);
    const insertSession = async (client: PrismaService | Prisma.TransactionClient, madeWorkspaceId?: string) => {
      if (start.recordTrialConsent) {
        await client.user.updateMany({
          where: { id: ownerId, freeModelTrialConsentedAt: null },
          data: { freeModelTrialConsentedAt: new Date() },
        });
      }
      // Lock the exact attachment evaluated above. A detach/re-attach cannot substitute a different checkout,
      // and a concurrent change to MANUAL cannot authorize a runner or an automatic start.
      let workspaceMachineId = attachmentId;
      if (workspaceMachineId) {
        const [active] = await client.$queryRaw<Array<{ schedulingMode: string }>>`
          SELECT m.scheduling_mode AS "schedulingMode"
            FROM (SELECT ws.id FROM workspace ws WHERE ws.id = ${dto.workspaceId}::uuid AND ws.owner_id = ${ownerId}::uuid
                    AND ${driveChat ? Prisma.sql`ws.deleted_at IS NULL` : visibleWorkspaceSql('ws')} FOR KEY SHARE) w
            JOIN workspace_machine m ON m.workspace_id = w.id
           WHERE m.id = ${workspaceMachineId}::uuid AND m.runner_id = ${assignedRunnerId}::uuid
             AND m.owner_id = ${ownerId}::uuid AND m.deleted_at IS NULL FOR SHARE OF m`;
        if (!active) throw source.forkRunnerId ? forkRunnerNotAttached() : runnerNotAttached();
        if (active.schedulingMode === 'MANUAL' && !(ownerPick && (dto.machineId || dto.assignedRunnerId))) {
          throw machineManualOnly('This machine');
        }
      } else if (madeWorkspaceId) {
        workspaceMachineId = await machineIdFor(client, madeWorkspaceId, assignedRunnerId);
      }
      if (selectMachine && opts?.tree && opts.parentSessionId === opts.tree.rootSessionId) {
        await client.session.updateMany({
          where: { id: opts.parentSessionId, ownerId, rootSessionId: null },
          data: { rootSessionId: opts.tree.rootSessionId },
        });
      }
      if (lostRun) lostRunReleased = await releaseLostRun(client as Prisma.TransactionClient, lostRun);
      return insertSessionRow(client, madeWorkspaceId, workspaceMachineId ?? null);
    };
    // The run this one replaces, released in the insert's own transaction (`releasesLostRun`): only a task's run, on a
    // write that is that task's.
    const lostRun = opts?.releasesLostRun && dto.taskId ? { sessionId: opts.releasesLostRun, taskId: dto.taskId } : null;
    let lostRunReleased = false;
    // Settings › Translation: the language the opening message is translated from, or null.
    const optimizedTranslation = readOptimizedTranslation(dto.optimizedTranslation);
    const heldFrom = opts?.translate && dto.skipTranslation !== true && !dto.taskId && !opts.helpAsk && !dto.shell && !attachmentsAlone
      && !opts.externalSender && !opts.fence && dto.prompt.trim() && !isSlashCommand(dto.prompt)
      ? (await translationLanguages(this.prisma, person))?.owner ?? null
      : null;
    const session = await (newWorkspace
      ? this.createInNewWorkspace(ownerId, newWorkspace, insertSession, {
          attachmentIds,
          shell: dto.shell === true,
          attachmentsAlone,
          heldFrom,
        })
      : wikiChat || driveChat
        ? this.writeChat(
            dto.workspaceId!,
            dto.prompt,
            wikiChat
              ? { clientTurnId: wikiChat.clientTurnId, wikiContext: wikiChat.wikiContext, needsWorktree: true, heldFrom }
              : { clientTurnId: driveChat!.clientTurnId, driveContext: driveChat!.driveContext, needsWorktree: false, heldFrom },
            attachmentIds,
            insertSession,
          )
        : heldFrom
          ? this.createWithOpening(insertSession, (tx, created) => this.insertHeldOpeningLocked(tx, created, heldFrom))
          : opts?.translated
            ? this.createWithOpening(insertSession, (tx, created) => this.insertTranslatedOpeningLocked(tx, created, opts.translated!))
            : this.writeFenced(opts?.fence, insertSession, { transaction: !!(lostRun || start.recordTrialConsent || attachmentId) })
    ).catch(async (e: unknown) => {
      // The same request twice at once: the other one's INSERT won the key's index, so this one answers with the
      // session that one made. Re-read rather than parsed out of the error, as below.
      if (dto.clientRequestId && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2002') {
        const made = await this.sessionMadeByRequest(ownerId, dto.clientRequestId);
        if (made) return { replayed: made } as const;
      }
      // The folder checked above was deleted before this INSERT reached it: the same 400 as naming
      // a deleted one. Re-read rather than parsed out of the error, so a P2003 about any other key
      // this INSERT names is left saying what it was really about.
      if (
        folderId &&
        e instanceof Prisma.PrismaClientKnownRequestError &&
        e.code === 'P2003' &&
        (await this.prisma.sessionFolder.count({ where: { id: folderId } })) === 0
      ) {
        throw new BadRequestException('folderId must be a folder of this workspace');
      }
      throw e;
    });
    if ('replayed' in session) return session.replayed;
    // Scope the compose-page uploads to this session now that it exists. They stay
    // turn-less until the runner seeds the first turn (queue.service links them to it),
    // and cascade-delete with the session. A session that made its workspace did this, and the
    // two seeds below, inside that transaction (createInNewWorkspace); a wiki chat linked them to
    // its first turn inside its own (writeChat).
    if (attachmentIds.length > 0 && !newWorkspace && !wikiChat && !driveChat) {
      await this.prisma.attachment.updateMany({
        // `taskId: null` for the same reason the validator carries it, but here it is the
        // CONCURRENT case: an upload that became a task's input between that check and this write
        // is skipped, leaving it as the task's, rather than raising 0241's CHECK mid-create.
        where: { id: { in: attachmentIds }, sessionId: null, turnId: null, taskId: null },
        data: { sessionId: session.id },
      });
      // A held or translated opening is already laid down, so no claim will seed it and link them: link them now.
      if (heldFrom || opts?.translated) await this.linkHeldOpeningAttachments(this.prisma, session.id);
    }
    // A shell-first session (composed from a `!cmd` draft): seed its first turn as a 'shell'
    // turn now, using the SAME fixed clientTurnId the claim uses, so buildSession sees a turn
    // already exists and skips its default message seed. The command runs on the runner and
    // is never fed to claude as a prompt; claude still spawns (with --session-id) and idles.
    if (dto.shell && !newWorkspace) {
      await this.insertTurn(session.id, {
        kind: 'shell',
        content: dto.prompt,
        clientTurnId: SessionsService.initialTurnClientId(session.id),
        ...openingSenderOf(session),
      });
    }
    // Opened with attachments alone: seed its first turn now too. The claim reads an empty prompt
    // as an imported transcript's and lays no turn down, so without this the files would never
    // reach the engine.
    if (attachmentsAlone && !newWorkspace) await this.seedOpeningTurn(session);
    // Opened by somebody outside Orbit: the opening turn says who, so it is laid down now with them on it.
    else if (opts?.externalSender && !newWorkspace && !dto.shell) await this.seedOpeningTurn(session, opts.externalSender);
    // A held opening starts being translated now that its session exists for everyone to see.
    if (heldFrom) {
      const openingClientTurnId =
        wikiChat?.clientTurnId ?? driveChat?.clientTurnId ?? SessionsService.initialTurnClientId(session.id);
      const opening = await this.prisma.conversationTurn.findUnique({
        where: { sessionId_clientTurnId: { sessionId: session.id, clientTurnId: openingClientTurnId } },
        select: { id: true },
      });
      if (opening) this.startTurnTranslation(ownerId, session.id, opening.id, optimizedTranslation);
    }
    // A person's new conversation from the app, sent with words or files, does not wait behind a full runner. A
    // translated opening is still HELD here, so Run now refuses it; its release asks again (releaseHeldTurn).
    if (isAppClient(opts?.openingSenderClient?.client) && !session.taskId
      && (dto.prompt?.trim() || attachmentIds.length > 0)) {
      await this.startNewSessionOverLimit(ownerId, session.id);
    }
    this.queue.notifySessionQueued(session.assignedRunnerId);
    // The run this one replaced is released: its clients are told it settled, as the reaper tells them of a run it
    // released (no `retryAt`, so the settlement is announced), and its runner, should it come back, to let go of it.
    if (lostRun && lostRunReleased) this.announceLostRunReleased(lostRun.sessionId);
    // A task run, a delegation or a message opening a session on a sleeping managed runner wakes it.
    await this.wakeManagedRunner(session.assignedRunnerId, 'session');
    // Push the new session to the owner's control-plane stream (GET /api/events) so other
    // clients see it appear without polling.
    this.realtime.publishSessionCreated(session.id);
    // A session a person started *is* the project's new provider default — the derivation reads
    // exactly these rows (workspaces/workspace-provider.ts) — so every client's cached workspace payload just
    // went stale. Nothing else announced that: `session.created` refreshes session lists, not the
    // workspace list, so a native client kept seeding New Session from whatever ran before until the
    // app was relaunched. Web only hid the bug by refetching workspaces on window focus.
    // Gated on the same rows the derivation reads, so a task run or a workspace-spawned child — which
    // deliberately cannot move the default — doesn't wake every client for nothing.
    if (session.workspaceId && !session.taskId && !session.parentSessionId) {
      // The workspace's provider-default display changed, but no Task row did. Keeping this
      // explicit prevents an ordinary New Session from triggering a full task-list refresh.
      this.realtime.publishWorkspaceChanged(session.id, session.workspaceId, false);
    }
    // Only unnamed sessions need cosmetic naming. Task runs and user-supplied titles never call
    // a model, and neither does a session with no words to read — its file names stand.
    // The branch is deliberately left as-is when the display title is later improved.
    if (!hasExplicitTitle && !attachmentsAlone) {
      void this.beautifySessionLater(session, dto.prompt, title);
    }
    // Title ownership/provenance is an internal synchronization mechanism, not a public setting.
    const {
      titleManagedByProject: _titleManagedByProject,
      titleBeforeProjectManagement: _titleBeforeProjectManagement,
      // Read where the row is (orbit-authored-turn.ts); the row already says it as `lastUserFromOrbit`.
      promptByOrbit: _promptByOrbit,
      // Read by the claim's order (personWaitingSql), not by clients.
      openingSenderClient: _openingSenderClient,
      // Read by the workspace default (workspace-provider.ts), not by clients.
      openedBy: _openedBy,
      // The create request's own key, not something about the session.
      clientRequestId: _clientRequestId,
      ...publicSession
    } = session;
    return withSessionState(withoutQueuedMergeColumns(publicSession));
  }

  /** The session an earlier POST /sessions with this key made, answered as `create` answered it then (migration 1730). */
  private async sessionMadeByRequest(ownerId: string, clientRequestId: string) {
    const session = await this.prisma.session.findFirst({ where: { ownerId, clientRequestId } });
    if (!session) return null;
    const {
      titleManagedByProject: _titleManagedByProject,
      titleBeforeProjectManagement: _titleBeforeProjectManagement,
      promptByOrbit: _promptByOrbit,
      // Read by the claim's order (personWaitingSql), not by clients.
      openingSenderClient: _openingSenderClient,
      openedBy: _openedBy,
      clientRequestId: _clientRequestId,
      ...publicSession
    } = session;
    return withSessionState(withoutQueuedMergeColumns(publicSession));
  }

  /**
   * The workspace `create` is asked to make with the session (docs/first-workspace-contract.md §3.1), or the refusal:
   * 400 for a request that does not name one folder on one machine (readNewWorkspace), 403 for a machine that is not
   * the caller's, 409 for a new folder on a runner that cannot make one — it has not reported where its folders go, or
   * does not declare that it makes them. Reads only.
   *
   * A workspace is what POST /workspaces makes, and an access token makes one only with the scope that route asks for:
   * `sessions:write` alone does not let a token decide which folder its sessions may write in. (A token confined to
   * workspaces never gets here: this route requires it to name one.)
   */
  private async newWorkspaceFor(
    ownerId: string,
    dto: CreateSessionDto,
    credential: AuthCredential | undefined,
    personId: string | undefined,
  ): Promise<NewWorkspaceTarget> {
    const ask = readNewWorkspace(dto.newWorkspace, dto);
    if (credential?.kind === 'PAT' && !credential.scopes.includes('workspaces:write')) {
      throw new PatRefusal({
        code: 'PAT_SCOPE_MISSING',
        scope: 'workspaces:write',
        message: 'This access token was not granted the workspaces:write scope a new workspace needs',
      });
    }
    const runner = await this.prisma.runner.findFirst({
      where: { id: ask.runnerId, ownerId },
      select: { id: true, reposRoot: true, capabilities: true, capabilitiesReportedAt: true, managedRunner: { select: { id: true } }, status: true, ...RUNNER_BEATS },
    });
    if (!runner) throw new ForbiddenException('runner not found');
    if (ask.workDir !== undefined) {
      return { runnerId: runner.id, workDir: ask.workDir, name: folderNameOf(ask.workDir), autoCreateWorkDir: false };
    }
    if (ask.github !== undefined) return this.githubWorkspaceFor(ownerId, runner, ask.github, personId);
    return {
      runnerId: runner.id,
      workDir: newFolderWorkDirOn(runner, ask.newFolder),
      name: ask.newFolder,
      autoCreateWorkDir: true,
    };
  }

  /**
   * `newWorkspace.github` (docs/github-workspace-design.md §5.3), after readNewWorkspace's 400s and the machine's 403,
   * refused in the design's order and reading only: 409 GITHUB_NOT_CONNECTED (none, or one GitHub no longer takes; GitHub
   * off on this Orbit is the 409 GITHUB_NOT_CONFIGURED in its place), 403 GITHUB_REPO_FORBIDDEN (GitHub, asked now with
   * the caller's own user token, does not show the caller this repository), 409 CLONE_UNSUPPORTED (the runner has not
   * reported its reposRoot, or does not declare clone-workdir/v1). What is left is refused by `create` as for any other
   * new workspace. The folder is the one asked for, else the repository's name; the URL is the repository's current
   * one, without a credential. POST /workspaces `github` (WorkspacesService.create) is held to the same refusals.
   */
  async githubWorkspaceFor(
    ownerId: string,
    runner: { id: string } & NewWorkspaceRunner,
    ask: NewWorkspaceGithubAsk,
    /** Who is asking: a repository is picked from what their own GitHub connection sees (docs/team-design.md §8.2). */
    personId = ownerId,
  ): Promise<NewWorkspaceTarget> {
    if (!this.githubConnections) {
      throw new ConflictException({ code: 'GITHUB_NOT_CONNECTED', message: 'Connect GitHub in Settings → Integrations first.' });
    }
    const repo = await this.githubConnections.reachableRepository(personId, ask.repoId, { fresh: true });
    if (!repo) {
      throw new ForbiddenException({
        code: 'GITHUB_REPO_FORBIDDEN',
        message: 'Your GitHub account cannot reach that repository through Orbit\'s GitHub App. Add it to the App on GitHub, or pick another.',
      });
    }
    const cloneRoot = cloneRootOn(runner);
    const name = repo.fullName.split('/').pop() ?? '';
    const folder = ask.folder ?? folderOfRepoName(name);
    if (!folder) {
      throw new BadRequestException(`The repository's name ${JSON.stringify(name)} is not a folder name: send newWorkspace.github.folder`);
    }
    return {
      runnerId: runner.id,
      workDir: newFolderPath(cloneRoot, folder),
      name: folder,
      autoCreateWorkDir: false,
      clone: {
        repoUrl: githubRepoUrl(repo.fullName),
        githubRepoId: BigInt(repo.id),
        githubInstallationId: BigInt(repo.installationId),
        cloneRef: ask.ref,
      },
    };
  }

  /**
   * A wiki chat's one transaction (wiki contract `chat.create.makes`): its workspace re-read under the row's
   * lock — one deleted, or no longer running its sessions in worktrees, since the door looked is refused and
   * nothing is made — then the session row, its chat column and SOURCE selector in that INSERT, then its
   * first turn. The turn is filed as the owner's message door files one (`createTurn`): the words as they
   * were written, under the client's UUID, with an explicit routing intent, so they are first-hand
   * (`reviewModes.tiered.auto.ownerWords`); and it carries the page and selection as ids, which delivery
   * reads (chat.notes). Neither seeder lays an opening turn down for a chat (`ensurePromptSeeded`,
   * queue.buildSession): this one is it. The pictures and files sent with it (board 43) join it here too: uploads the
   * caller made before any session existed (`assertScopableAttachments`), scoped to this session and linked to this
   * turn in the same statement, so delivery hands them over with the words as it does a later message's. Locks: the
   * workspace (15) FOR SHARE, the session (30) it inserts, the turn and the attachment rows it links (60).
   */
  private async writeChat<S extends { id: string } & Parameters<typeof openingSenderOf>[0]>(
    workspaceId: string,
    content: string,
    chat: {
      clientTurnId: string;
      wikiContext?: WikiChatContext | null;
      /** A Drive chat's folder and selection, as ids (migration 1680). */
      driveContext?: DriveChatContext | null;
      /** A wiki chat never runs in a shared checkout; a Drive chat works on the drive and may. */
      needsWorktree: boolean;
      /** Settings › Translation: when set, lay the opening turn down HELD until translated. */
      heldFrom?: TranslationLanguage | null;
    },
    attachmentIds: readonly string[],
    insertSession: (tx: Prisma.TransactionClient) => PromiseLike<S>,
  ): Promise<S> {
    return withTransactionRetry(this.prisma, async (tx) => {
      const [workspace] = await tx.$queryRaw<Array<{ enableWorktree: boolean }>>`
        SELECT "enable_worktree" AS "enableWorktree" FROM "workspace"
         WHERE "id" = ${workspaceId}::uuid AND "deleted_at" IS NULL
           FOR SHARE`;
      if (!workspace) throw new ForbiddenException('workspace not found');
      if (chat.needsWorktree && !workspace.enableWorktree) throw chatWorktreeRequired();
      const session = await insertSession(tx);
      const turn = await this.insertTurnLocked(tx, session.id, {
        kind: 'message',
        content,
        clientTurnId: chat.clientTurnId,
        ...openingSenderOf(session),
        sendIntent: 'NEXT_TURN',
        ...(chat.wikiContext ? { wikiContext: chat.wikiContext as unknown as Prisma.InputJsonValue } : {}),
        ...(chat.driveContext ? { driveContext: chat.driveContext as unknown as Prisma.InputJsonValue } : {}),
        ...(chat.heldFrom ? heldTurnColumns(content, chat.heldFrom) : {}),
      });
      if (attachmentIds.length > 0) {
        // Still unscoped, as `create` found them; one taken by a task or another session since is left where it went.
        await tx.attachment.updateMany({
          where: { id: { in: [...attachmentIds] }, sessionId: null, turnId: null, taskId: null },
          data: { sessionId: session.id, turnId: turn.id },
        });
      }
      return session;
    }, loggedRetry(this.logger, 'sessions.writeChat'));
  }

  /** pg_advisory_xact_lock namespace for the per-account workspace-name serializer (createInNewWorkspace). */
  private static readonly WORKSPACE_NAME_LOCK_NAMESPACE = 4000457;

  /**
   * `create` with `newWorkspace` (docs/first-workspace-contract.md §3.2): the workspace, then the session by the ordinary
   * path, then its first message, in one transaction — a failure anywhere leaves none of them, and above all no
   * workspace without the session it was made for.
   *
   * The name is the folder's, with " 2", " 3", … when the account already has a live workspace of that name, picked
   * under a per-account advisory lock so two requests at the same moment never take the same one. The first message is
   * what `create` writes after the INSERT on every other path: the uploads the session adopts and, for a shell-first or
   * attachments-only opening, the opening turn. An ordinary prompt becomes turn 1 at the claim, as for every session.
   *
   * After the commit the runner is marked changed: its next heartbeat lists the new directory (`agentDirs`). One log
   * line says how it ended, either way: nothing else on this path does.
   */
  private async createInNewWorkspace<S extends { id: string; prompt: string; importedAt: Date | null; wikiChatSpaceId: string | null }
    & Parameters<typeof openingSenderOf>[0]>(
    ownerId: string,
    target: NewWorkspaceTarget,
    insertSession: (tx: Prisma.TransactionClient, workspaceId: string) => PromiseLike<S>,
    opening: { attachmentIds: readonly string[]; shell: boolean; attachmentsAlone: boolean; heldFrom?: TranslationLanguage | null },
  ): Promise<S> {
    const lockKey = parseInt(createHash('sha256').update(ownerId).digest('hex').slice(0, 8), 16) & 0x7fffffff;
    const made = await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SessionsService.WORKSPACE_NAME_LOCK_NAMESPACE}, ${lockKey})`;
      // Names the owner sees: the owner's Drive-chat workspace (named Drive) is not one, so their own Drive folder
      // is not made "Drive 2" for it.
      const taken = await tx.workspace.findMany({
        where: { ownerId, ...VISIBLE_WORKSPACE, name: { startsWith: target.name } },
        select: { name: true },
      });
      const workspace = await tx.workspace.create({
        data: {
          ownerId,
          name: freeWorkspaceName(target.name, taken.map((w) => w.name)),
          runnerId: target.runnerId,
          workDir: target.workDir,
          // Isolation off, as every new workspace starts (board 04, settled item 3) — except a clone from GitHub, whose
          // point is landing work back to the repository, which needs each session on its own branch.
          enableWorktree: !!target.clone,
          autoCreateWorkDir: target.autoCreateWorkDir,
          // A clone (docs/github-workspace-design.md §5.3): PENDING until the runner reports it, and its sessions with it.
          ...(target.clone ? { ...target.clone, source: 'GITHUB' as const, cloneState: 'PENDING' } : {}),
        },
        select: { id: true, name: true },
      });
      // Its first machine row, which the legacy runner/workDir/clone columns just written mirror (§3.3).
      await reconcileMachineFromWorkspace(tx, workspace.id);
      const created = await insertSession(tx, workspace.id);
      if (opening.attachmentIds.length > 0) {
        await tx.attachment.updateMany({
          where: { id: { in: [...opening.attachmentIds] }, sessionId: null, turnId: null, taskId: null },
          data: { sessionId: created.id },
        });
      }
      if (opening.shell) {
        await this.insertTurnLocked(tx, created.id, {
          kind: 'shell',
          content: created.prompt,
          clientTurnId: SessionsService.initialTurnClientId(created.id),
          ...openingSenderOf(created),
        });
      }
      if (opening.attachmentsAlone) await this.ensurePromptSeeded(tx, created);
      if (opening.heldFrom) {
        await this.insertHeldOpeningLocked(tx, created, opening.heldFrom);
        await this.linkHeldOpeningAttachments(tx, created.id);
      }
      return { created, workspace };
    }, loggedRetry(this.logger, 'sessions.createInNewWorkspace')).catch((error: unknown) => {
      // The error's code or class, not its message, which can quote the values it was writing.
      this.logger.warn(`workspace ${JSON.stringify(target.name)} for owner ${ownerId} on runner ${target.runnerId} at ${JSON.stringify(target.workDir)} not created: ${(error as { code?: string })?.code ?? (error as Error)?.name}`);
      throw error;
    });
    this.logger.log(`workspace ${made.workspace.id} ${JSON.stringify(made.workspace.name)} for owner ${ownerId} on runner ${target.runnerId} at ${JSON.stringify(target.workDir)} created with session ${made.created.id}`);
    this.realtime.markRunnerChanged(target.runnerId);
    return made.created;
  }

  /** pg_advisory_xact_lock namespace for the import-claim serializer (see importSession). */
  private static readonly IMPORT_LOCK_NAMESPACE = 4000274;

  private static readonly CLAUDE_SESSION_ID_RE =
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

  /**
   * Create a session by importing a local Claude Code transcript.
   *
   * The row is written PENDING with `runtimeSessionId` = the Claude session id and a non-null
   * `importSourceCwd` (the transcript's original cwd, or the workspace workDir for the web path,
   * where the runner locates the file itself). The runner then, inside one claim: copies the
   * transcript into the session's `~/.claude/projects/<slug>/` directory (forking it under
   * `importForkSessionId` when that copy would be the transcript itself), replays it as run
   * events so Orbit can read and search the conversation, and clears the marker (or Trashes the
   * session) via POST /runner/sessions/:id/import-result — and spawns no engine, because an
   * import has no user turn behind it to run. The session parks at AWAITING_INPUT, and the
   * engine starts on the first message, resuming the transcript placed here.
   *
   * `importedAt` is written in the same row and is what carries that: it is the durable record
   * that this session's conversation already exists on disk, which is what the claim's `resume`
   * answer reads, and what keeps the opening-prompt seeders off a session whose prompt is empty
   * by construction.
   */
  async importSession(
    ownerId: string,
    dto: {
      /** The Claude Code session id whose `<uuid>.jsonl` transcript to import. */
      claudeSessionId: string;
      /** The transcript's recorded cwd, when the caller has it (CLI path). */
      sourceCwd?: string;
      workspaceId?: string;
      title?: string;
    },
    opts?: {
      /** The runner that called this import (CLI door) — the transcript lives on its disk. */
      assignedRunnerId?: string;
      /** The person it is for — see `create`'s own. */
      requestedById?: string;
      /** The session whose agent asks (CLI door): the import is for whoever asked it. */
      fromSessionId?: string;
    },
  ) {
    if (!SessionsService.CLAUDE_SESSION_ID_RE.test(dto.claudeSessionId)) {
      throw new BadRequestException('claudeSessionId must be a UUID');
    }
    const person = opts?.requestedById ?? (await askerInSession(this.prisma, opts?.fromSessionId)) ?? ownerId;
    // The reporting runner already has the transcript. Without one, use the primary AUTO machine.
    const runnerId = opts?.assignedRunnerId;
    const onThisMachine = runnerId ? ' on this machine' : '';
    const select = {
      id: true, name: true, enableWorktree: true, enabled: true,
      machines: {
        ...(runnerId ? { where: { runnerId, deletedAt: null, ...machinesTaking(person) } } : PRIMARY_AUTO_MACHINE),
        take: 1,
        select: { id: true, runnerId: true, workDir: true },
      },
    } as const satisfies Prisma.WorkspaceSelect;
    let workspace: Prisma.WorkspaceGetPayload<{ select: typeof select }>;
    if (dto.workspaceId) {
      const picked = await this.prisma.workspace.findFirst({
        where: { id: dto.workspaceId, ownerId, deletedAt: null },
        select,
      });
      if (!picked) throw new ForbiddenException('workspace not found');
      if (picked.enabled === false) throw new ForbiddenException('workspace is disabled');
      if (runnerId && !picked.machines.length) {
        throw new BadRequestException(
          `workspace ${picked.name} is on another machine, and the transcript is on this one; pick a workspace on this machine`,
        );
      }
      workspace = picked;
    } else {
      // Longest workDir prefix wins. Equal matches on this runner are the caller's to choose between.
      const cwd = dto.sourceCwd;
      if (!cwd) throw new BadRequestException('pick a workspace or pass the transcript cwd');
      const candidates = await this.prisma.workspace.findMany({
        where: { ownerId, ...VISIBLE_WORKSPACE },
        select,
      });
      const matches = candidates
        .map((c) => ({ c, matched: c.machines[0]?.workDir ? workDirPrefixLength(c.machines[0].workDir, cwd) : -1 }))
        .filter((s) => s.matched >= 0);
      const longest = Math.max(-1, ...matches.map((s) => s.matched));
      const tightest = matches.filter((s) => s.matched === longest).map((s) => s.c);
      if (tightest.length === 0) {
        throw new BadRequestException(
          `no workspace of yours${onThisMachine} contains the transcript's cwd ${cwd}; pass --workspace to pick one`,
        );
      }
      const open = tightest.filter((c) => c.enabled !== false);
      if (open.length === 0) throw new ForbiddenException('workspace is disabled');
      if (open.length > 1) {
        throw new BadRequestException(
          `${open.length} workspaces${onThisMachine} contain the transcript's cwd ${cwd}: `
            + open.map((c) => `${c.name} (${uuidToBase62(c.id)})`).join(', ')
            + '; pass --workspace to pick one',
        );
      }
      workspace = open[0];
    }
    const machine = workspace.machines[0];
    if (!machine) throw new BadRequestException('pick a workspace bound to an automatic runner');
    if (!machine.workDir) throw new BadRequestException('the workspace has no work directory');
    if (dto.sourceCwd && workDirPrefixLength(machine.workDir, dto.sourceCwd) < 0) {
      throw new BadRequestException(
        `the transcript's cwd ${dto.sourceCwd} is not inside workspace ${workspace.name} (${machine.workDir})`,
      );
    }
    const assignedRunnerId = machine.runnerId;
    const accountPermissionMode = accountDefaultPermissionMode(
      await this.prisma.user.findUnique({
        where: { id: person },
        select: { preferences: true },
      }),
    );
    const accountEffort = await this.resolveDefaultEffort(ownerId, dto.workspaceId, person);
    const title = dto.title ?? importPlaceholderTitle(dto.claudeSessionId);
    const enableWorktree = workspace.enableWorktree;
    const branch = enableWorktree ? makeBranchName(title) : null;
    const sourceCwd = dto.sourceCwd ?? machine.workDir;
    // The lock key is a hash of the Claude session id, so two concurrent imports of the same
    // transcript serialize and the second one sees the first's row. Namespace is a constant
    // distinct from the claim serializer's, so imports never queue behind claims.
    const lockKey = parseInt(createHash('sha256').update(dto.claudeSessionId).digest('hex').slice(0, 8), 16) & 0x7fffffff;
    const session = await withTransactionRetry(
      this.prisma,
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SessionsService.IMPORT_LOCK_NAMESPACE}, ${lockKey})`;
        // Rejection ③: a Claude transcript can be imported once — the imported session IS the
        // continuation of it, whether it resumes the transcript itself or the fork a runner placed
        // beside it (import-fork.ts). A Trashed one does not count: deleting the import frees the id.
        // Once per account: a session of another account with this engine id is not this
        // account's to be told about — not that it exists, nor its id or title — nor in its way.
        const claimed = await tx.session.findFirst({
          where: {
            ownerId,
            runtimeSessionId: { in: [dto.claudeSessionId, importForkSessionId(dto.claudeSessionId)] },
            deletedAt: null,
          },
          select: { id: true, title: true },
        });
        if (claimed) {
          const theirs = (await hiddenWork(tx, { ownerId, people: [person] }, [claimed.id])).size > 0;
          throw new ConflictException(theirs
            ? 'this Claude session is already imported as an Orbit session of another member'
            : `this Claude session is already imported as Orbit session ${claimed.id} ("${claimed.title}")`);
        }
        return tx.session.create({
          data: {
            title,
            branch,
            prompt: '',
            // Its first turn waits for a claim (plan §2.2 #19).
            turnState: 'QUEUED',
            provider: AgentProvider.CLAUDE,
            providerBuiltin: true,
            // A Claude Code transcript is a Claude Code conversation.
            engine: AgentProvider.CLAUDE,
            // The Claude session id is pre-generated FOR us, by claude, when the transcript was
            // recorded; the runner resumes it instead of minting one.
            runtimeSessionId: dto.claudeSessionId,
            // Non-null = import PENDING: the runner performs the import step and clears this.
            importSourceCwd: sourceCwd,
            // Durable provenance, unlike the marker above: this is never cleared, so "remove the
            // conversations this directory's history brought in" still has something to select on
            // long after every replay has landed.
            importedAt: new Date(),
            // No model pin: the claim resolves the runner's Runtime default, as a fresh session
            // without an explicit pick does.
            model: null,
            usesRuntimeDefaultModel: true,
            // Left honest at 0: no turn has run here, and none can until the first message (an
            // import settles no turn, and the claim it arrives on spawns no engine). The
            // `--resume` this session's spawn needs comes from `importedAt` instead — the durable
            // statement that its conversation already exists on disk (queue.buildSession).
            numTurns: 0,
            permissionMode: accountPermissionMode,
            effort: normalizeEffortForProvider(AgentProvider.CLAUDE, accountEffort),
            workspaceId: workspace.id,
            assignedRunnerId,
            workspaceMachineId: machine.id,
            creatorId: person,
            requestedById: person,
            visibility: await newWorkVisibility(tx, ownerId, person, opts?.fromSessionId),
            ownerId,
          },
        });
      },
      loggedRetry(this.logger, 'session.import'),
    );
    this.queue.notifySessionQueued(session.assignedRunnerId);
    await this.wakeManagedRunner(session.assignedRunnerId, 'session');
    this.realtime.publishSessionCreated(session.id);
    // The workspace by name too, so whoever asked sees at once where the import landed.
    return { ...withSessionState(withoutQueuedMergeColumns(session)), workspace: { id: workspace.id, name: workspace.name } };
  }

  /**
   * Import several of one directory's transcripts at once — the batch behind "this directory
   * already has Claude Code history in it" on the new-workspace form.
   *
   * A wrapper, not a second import: every transcript goes through `importSession` above, so each
   * refusal it states (already imported, no real conversation, recorded somewhere this workspace
   * does not contain) reads the same whether one arrived or two hundred did.
   *
   * Per-item refusals are collected rather than thrown. Consent here was given for a directory's
   * history as a whole, and the most ordinary case in a directory somebody has been working in is
   * that one conversation was already imported last week — failing the batch over it would break
   * the offer exactly where it is most useful. What IS thrown is a refusal about the request
   * itself: a workspace that is not the caller's must not arrive as N per-item failures that read
   * as though the transcripts were the problem.
   *
   * Nothing here waits for a transcript to be read. Each import is one row the runner claims and
   * replays on its own schedule, so this returns as soon as the rows exist — which is what lets
   * the workspace be usable the moment it is created, however much history was accepted.
   */
  async importBatch(
    ownerId: string,
    dto: {
      workspaceId: string;
      transcripts: Array<{ claudeSessionId: string; title?: string }>;
    },
    opts?: { requestedById?: string },
  ) {
    const items = dto?.transcripts ?? [];
    if (!dto?.workspaceId) throw new BadRequestException('pick a workspace to import into');
    if (items.length === 0) throw new BadRequestException('nothing to import');
    if (items.length > CLAUDE_HISTORY_MAX_TRANSCRIPTS) {
      throw new BadRequestException(
        `at most ${CLAUDE_HISTORY_MAX_TRANSCRIPTS} transcripts at a time — that is what one scan reports`,
      );
    }
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: dto.workspaceId, ownerId, deletedAt: null },
      select: { id: true },
    });
    if (!workspace) throw new ForbiddenException('workspace not found');
    const sessionIds: string[] = [];
    const skipped: Array<{ claudeSessionId: string; reason: string }> = [];
    for (const item of items) {
      try {
        const session = await this.importSession(ownerId, {
          claudeSessionId: item?.claudeSessionId,
          workspaceId: dto.workspaceId,
          // The name the conversation already carries on disk, so the list reads as the work the
          // user remembers instead of two hundred rows of "Imported session 4e453ab7". The runner
          // rewrites it from the transcript itself once the replay lands, either way.
          title: item?.title,
        }, opts);
        sessionIds.push(session.id);
      } catch (err) {
        skipped.push({
          claudeSessionId: item?.claudeSessionId,
          reason: err instanceof Error ? err.message : 'import refused',
        });
      }
    }
    return { imported: sessionIds.length, skipped, sessionIds };
  }

  /** How many of a workspace's live sessions came in as imported transcripts — what the offer to
   *  remove them again has to be able to say out loud before anyone presses it. */
  async countImported(reader: WorkReader, workspaceId: string) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    const count = await this.prisma.session.count({
      where: { ...seenWhere(reader, 'session'), workspaceId, importedAt: { not: null }, deletedAt: null },
    });
    return { count };
  }

  /**
   * Remove every session a directory's history brought into one workspace.
   *
   * The other half of what the import offer promises. Consent was given for a whole directory's
   * history at once — nobody chose two hundred conversations one by one — so withdrawing it has to
   * work at the same granularity, or the warning that they "can be removed later" is a sentence
   * nobody can act on.
   *
   * Each one goes through `remove` above rather than a bulk UPDATE: an imported session is a
   * session, and it has to leave by the same door as any other, with the same end transition and
   * the same notification to whoever is watching it. One that ends or is deleted concurrently is
   * already where this was taking it, so it is counted as gone rather than failing the sweep.
   */
  async removeImported(reader: WorkReader, workspaceId: string) {
    if (!workspaceId) throw new BadRequestException('workspaceId is required');
    const { ownerId } = viewerFrom(reader);
    const sessions = await this.prisma.session.findMany({
      where: { ...seenWhere(reader, 'session'), workspaceId, importedAt: { not: null }, deletedAt: null },
      select: { id: true },
    });
    let removed = 0;
    for (const session of sessions) {
      try {
        await this.remove(ownerId, session.id);
        removed++;
      } catch (err) {
        this.logger.warn(
          `removeImported: leaving ${session.id} — ${err instanceof Error ? err.message : 'unknown'}`,
        );
      }
    }
    return { removed, requested: sessions.length };
  }

  /**
   * Name an imported session whose transcript carried no title of its own. Claude Code writes an
   * `ai-title` record only for some interactive conversations — never for one run through
   * `claude -p` or the Agent SDK — so without this such a session kept "Imported session 4e453ab7"
   * for good: it has no prompt of its own, so neither naming path a new session gets ever runs.
   *
   * The import has already stored the conversation as run events, so its first real prompt is
   * read from there and named the way a new session's is: the prompt's first line at once, then
   * beautifySessionLater's cleaner title where a key allows. Text Claude Code itself put in the
   * user's turn — `<command-name>`/`<local-command-stdout>` wrappers, the "Caveat:" line before
   * them — is not what the person asked, so it is passed over. Every write is a CAS on the
   * placeholder, so a rename made in the meantime stands. Fire-and-forget; errors are swallowed.
   */
  async nameUntitledImport(sessionId: string): Promise<void> {
    try {
      const session = await this.prisma.session.findUnique({
        where: { id: sessionId },
        select: {
          id: true,
          ownerId: true,
          title: true,
          runtimeSessionId: true,
        },
      });
      if (!session?.runtimeSessionId) return;
      const placeholder = importPlaceholderTitle(session.runtimeSessionId);
      if (session.title !== placeholder) return;
      const userEvents = await this.prisma.runEvent.findMany({
        where: { sessionId, type: 'user' },
        orderBy: { seq: 'asc' },
        select: { payload: true },
        take: 20,
      });
      const prompt = userEvents
        .map((e) => (e.payload as { text?: unknown } | null)?.text)
        .find(
          (t): t is string =>
            typeof t === 'string' && t.trim() !== '' && !/^\s*(<|Caveat:)/.test(t),
        );
      if (!prompt) return;
      const fallback = titleFromPrompt(prompt);
      const res = await this.prisma.session.updateMany({
        where: { id: sessionId, title: placeholder, titleManagedByProject: false },
        data: { title: fallback },
      });
      if (res.count === 0) return;
      this.realtime.publishSessionUpdated(sessionId);
      await this.beautifySessionLater(session, prompt, fallback);
    } catch {
      // best-effort; the placeholder simply stays
    }
  }

  /**
   * Background naming for a session that started with a prompt-derived title: a cleaner display
   * title, plus a couple of semantic tags to file it under. Asked only of DeepSeek on the server's
   * key: without DEEPSEEK_API_KEY nothing is asked, and the session keeps the title cut from its
   * prompt; the session's own provider is never spent on naming. The shared bounded queue prevents a create
   * burst from fanning out calls. Swap the title only while it is still the exact fallback we wrote,
   * so a user rename (or any concurrent change) is never clobbered. Re-publishes the session so live
   * clients pick up both. Fire-and-forget: never awaited, swallows all errors.
   */
  private async beautifySessionLater(
    session: { id: string; ownerId: string },
    prompt: string,
    fallbackTitle: string,
  ): Promise<void> {
    const { id: sessionId, ownerId } = session;
    try {
      if (!process.env.DEEPSEEK_API_KEY?.trim()) return;
      // The owner's own vocabulary, offered to the model as reuse candidates. System tags are
      // colors ("Red"), not semantics, so they are never candidates and are never auto-applied.
      const known = await this.prisma.sessionTag.findMany({
        where: { ownerId, isSystem: false },
        orderBy: { createdAt: 'asc' },
        select: { id: true, name: true },
        take: MAX_KNOWN_TAGS_PROMPTED,
      });
      const { title, tags } = await enqueueBeautifySession({
        prompt,
        knownTags: known.map((t) => t.name),
      });
      let changed = false;
      if (title && title !== fallbackTitle) {
        const res = await this.prisma.session.updateMany({
          where: { id: sessionId, title: fallbackTitle, titleManagedByProject: false },
          data: { title },
        });
        changed = res.count > 0;
      }
      if (tags.length > 0 && (await this.applyAutoTags(sessionId, tags, known))) {
        changed = true;
      }
      if (changed) this.realtime.publishSessionUpdated(sessionId);
    } catch {
      // best-effort; the raw fallback title simply stays
    }
  }

  /**
   * The title the engine running a session gave it (POST /runner/sessions/:id/naming): set only while
   * the session still reads `replaces` — the title its claim carried — and no project owns its title,
   * the same compare-and-set beautifySessionLater makes, so a rename made in the meantime stands.
   * Returns whether it landed, after announcing it.
   */
  async applyEngineTitle(sessionId: string, replaces: string, title: string): Promise<boolean> {
    const named = sanitizeTitle(title);
    if (!named || named === replaces) return false;
    const res = await this.prisma.session.updateMany({
      where: { id: sessionId, title: replaces, titleManagedByProject: false },
      data: { title: named },
    });
    if (res.count === 0) return false;
    this.realtime.publishSessionUpdated(sessionId);
    return true;
  }

  /**
   * File a freshly created session under the model's labels, only among the tags this owner
   * already has: auto-tagging never adds to the library, which only a person (or an agent they
   * ask) grows — an auto-grown library became a wall of one-session tags that buried the session
   * menu. Returns whether anything was linked.
   *
   * `known` is the candidate list from before the call, so a name the model echoed back maps to
   * the row it came from — matched case-insensitively, because "Login" and "login" are one tag to
   * a person but two rows under the (owner, name) unique.
   */
  private async applyAutoTags(
    sessionId: string,
    names: string[],
    known: { id: string; name: string }[],
  ): Promise<boolean> {
    // Never argue with a person. Tagging by hand while DeepSeek was still in flight is a decision;
    // this is a guess. Same compare-and-set spirit as the title swap above.
    if ((await this.prisma.sessionTagLink.count({ where: { sessionId } })) > 0) return false;
    const byName = new Map(known.map((t) => [t.name.toLowerCase(), t.id]));
    const tagIds = [...new Set(names.map((name) => byName.get(name.toLowerCase())).filter((id): id is string => !!id))];
    if (tagIds.length === 0) return false;
    await this.prisma.sessionTagLink.createMany({
      data: tagIds.map((tagId) => ({ sessionId, tagId })),
      skipDuplicates: true,
    });
    return true;
  }

  // ── L3 orchestration: an in-session workspace spawning/managing OTHER sessions ──
  // The runner-token session_* tools are the only callers. Resource containment is
  // SPAWN_TREE_OUTSTANDING (how much unfinished work a tree may hold) and the tree
  // concurrency cap (how fast it drains) — both counted on the tree, both self-releasing.
  //
  // Depth is not one of those. It bounded resources only by proxy, and a bad one: a
  // 5-deep tree of three sessions costs nothing, while a 1-deep fan-out of five hundred
  // costs everything, so measuring depth penalised decomposition and waved through the
  // shape that actually hurts. What depth genuinely bounds is *context fidelity*.
  // session_create hands the child a self-contained brief and no prior context, so every
  // level is one more lossy re-encoding of the original intent by an LLM — a telephone
  // game whose error compounds with each hop. Five is where a brief stops resembling what
  // the user asked for, not where the machine runs out of room.
  //
  // Read from the row (spawn_depth), so a corrupt or cyclic parent chain cannot be walked
  // into — the reason the old bounded walk existed, and why it could never report a depth
  // past the cap it was guarding with.
  private static readonly MAX_SPAWN_DEPTH = 5;

  /** Rolling window for {@link SPAWN_TREE_RATE}. */
  private static readonly SPAWN_RATE_WINDOW_MS = 60 * 60_000;
  /**
   * How many sessions one tree may start per hour.
   *
   * The outstanding cap bounds how *large* a tree gets; this bounds how *fast* it churns.
   * They catch different failures. A loop in workspace space — A spawns B, B messages A back
   * with session_send, A spawns again — never trips the outstanding cap if each child
   * finishes quickly, and never trips the depth guard at all because it stays one level
   * deep. It just burns tokens forever. Depth was supposed to prevent recursion and cannot
   * see this shape; a rate can.
   *
   * Far above deliberate use: a dispatcher spawning one child per incoming human message
   * lives in the single digits per hour.
   */
  private static readonly SPAWN_TREE_RATE = 60;

  /** How many of a full tree's unsettled sessions a SPAWN_TREE_OUTSTANDING_LIMIT refusal names. */
  private static readonly SPAWN_BLOCKERS_NAMED = 20;

  /**
   * Spawn a child session from a parent session's workspace (orbit mcp `session_create`). The
   * parent's workspace must have orchestration enabled; the child is attributed to the parent
   * (parentSessionId) and joins the parent's spawn tree so fan-out stays concurrency-capped.
   * Enforces the depth guard. Returns a compact handle to poll via get().
   */
  async spawnFromSession(
    ownerId: string,
    parentSessionId: string,
    dto: {
      prompt: string;
      workspaceId?: string;
      workspaceName?: string;
      machineId?: string;
      assignedRunnerId?: string;
      /** @deprecated Pre-rename names, still sent by `orbit mcp` and every shipped runner. */
      agentId?: string;
      agentName?: string;
      title?: string;
      model?: string;
      /** The child's engine, resolved with `provider` as on create (engine-provider.ts). */
      engine?: string;
      provider?: string;
      /** The child's own permission posture, never wider than the parent's: a wider one named is
       *  refused. Omitted, it is Auto (not the account default), or the parent's own mode where Auto is wider. */
      permissionMode?: string;
      /** `false` opens the child in the workspace's own checkout, with no branch and no worktree, whatever the
       *  workspace's default. It can only turn isolation off: anything else leaves the workspace's setting. */
      worktree?: boolean;
    },
  ): Promise<{
    id: string;
    status: LegacyStatusWord;
    runStatus: LegacyStatusWord;
    sessionState: SessionState;
    runState: SessionRunState;
    lifecycleState: SessionLifecycleState;
    /** @deprecated Compatibility representation of lifecycleState. */
    filingState: SessionFilingState;
    title: string;
    /** Wire name kept: `orbit mcp` renders this straight back to the calling model. */
    agentName: string | null;
    workspaceMachineId?: string | null;
    skippedMachines?: Prisma.JsonValue;
    /** The engine the child runs on, beside the credential it spends. */
    engine: string | null;
    provider: string;
    /** Only when the account default was wider than the parent: the mode the child got instead, and why. */
    permissionMode?: string;
    permissionModeNote?: string;
    /** Only when the target workspace's managed runner is still coming up: the child waits for it. */
    runnerState?: ReturnType<typeof managedRunnerStartingNote>['runnerState'];
    next?: ReturnType<typeof managedRunnerStartingNote>['next'];
  }> {
    if (!dto.prompt) throw new BadRequestException('prompt is required');
    assertKnownPermissionMode(dto.permissionMode);
    const parent = await this.prisma.session.findFirst({
      where: { id: parentSessionId, ownerId },
      select: {
        id: true,
        rootSessionId: true,
        spawnDepth: true,
        workspaceId: true,
        permissionMode: true,
        actualPermissionMode: true,
        engine: true,
        ...SESSION_ASKER,
        ...WORK_PREFERENCES,
      },
    });
    if (!parent) throw new NotFoundException('parent session not found');
    if (!parent.workspaceId || !orchestrationEnabled(preferencesHolderOf(parent))) {
      // Only the account owner turns orchestration on: a person's switch, never the caller's.
      throw sessionRefusal('ORCHESTRATION_DISABLED', 'orchestration is not enabled for this account', {
        resources: [{ type: 'SESSION', id: parentSessionId }],
        extra: { sessionId: parentSessionId },
      });
    }
    if (parent.spawnDepth >= SessionsService.MAX_SPAWN_DEPTH) {
      // Policy NEVER and RETURN_TO_PARENT: the same spawn is never offered again from this depth.
      throw sessionRefusal('SPAWN_DEPTH_LIMIT', `spawn depth limit (${SessionsService.MAX_SPAWN_DEPTH}) reached`, {
        resources: [
          { type: 'SESSION', id: parentSessionId },
          ...(parent.rootSessionId && parent.rootSessionId !== parentSessionId
            ? [{ type: 'SESSION' as const, id: parent.rootSessionId }]
            : []),
        ],
        extra: { sessionId: parentSessionId, spawnDepth: parent.spawnDepth, maxSpawnDepth: SessionsService.MAX_SPAWN_DEPTH },
      });
    }
    // The whole tree shares one id — rooted at the session it grew from — so the claim queue
    // caps how many of it run concurrently, on top of the runner's own max_concurrent. Per
    // parent instead would multiply level by level (3 -> 9 -> 27) and be sidestepped by
    // inserting another intermediate session.
    const rootSessionId = parent.rootSessionId ?? parentSessionId;
    // Admission control, separate from the tree's concurrency cap: that one paces how fast the
    // tree drains, this one refuses to let it grow further. The refusal is the point — it is
    // the only backpressure the calling workspace ever sees. Queuing silently instead would leave
    // it believing the work was dispatched while the backlog grows without bound.
    //
    // Unsettled, not open: a child parked at AWAITING_INPUT has already handed back its result
    // (that is precisely when session_create(wait) returns), and it parks there indefinitely.
    // Charging for it would make this quota monotonic and wedge the tree for good.
    const outstanding = await this.prisma.session.count({
      where: { rootSessionId, ...turnStateFilter(['QUEUED', 'IN_FLIGHT']) },
    });
    if (outstanding >= SPAWN_TREE_OUTSTANDING) {
      // The blockers by name, so the caller waits on them rather than on a timer: nothing but one
      // of these settling changes the answer. Not retryable, and no wait is offered.
      const blocking = await this.prisma.session.findMany({
        where: { rootSessionId, ...turnStateFilter(['QUEUED', 'IN_FLIGHT']) },
        select: { id: true },
        orderBy: { createdAt: 'asc' },
        take: SessionsService.SPAWN_BLOCKERS_NAMED,
      });
      throw sessionRefusal(
        'SPAWN_TREE_OUTSTANDING_LIMIT',
        `this run already has ${outstanding} unfinished sessions (limit ${SPAWN_TREE_OUTSTANDING}); ` +
          `wait for some to finish before starting more`,
        {
          resources: blocking.map((row) => ({ type: 'SESSION' as const, id: row.id })),
          extra: { sessionId: parentSessionId, rootSessionId, outstanding, limit: SPAWN_TREE_OUTSTANDING },
        },
      );
    }
    // And how fast it may churn. A tree whose children finish quickly can stay far under the
    // outstanding cap while spawning forever — the shape a session_send loop back to the
    // parent produces, which no depth guard can see because it never gets deeper than one.
    const startedThisHour = await this.prisma.session.count({
      where: {
        rootSessionId,
        createdAt: { gt: new Date(Date.now() - SessionsService.SPAWN_RATE_WINDOW_MS) },
      },
    });
    if (startedThisHour >= SessionsService.SPAWN_TREE_RATE) {
      // STOP_LOOP: the caller is churning, and the honest answer is to stop. retryAfterSeconds says
      // when the window would admit one more — information, not an invitation: no automatic resend.
      const windowStart = new Date(Date.now() - SessionsService.SPAWN_RATE_WINDOW_MS);
      const oldest = await this.prisma.session.findFirst({
        where: { rootSessionId, createdAt: { gt: windowStart } },
        orderBy: { createdAt: 'asc' },
        select: { createdAt: true },
      });
      const retryAfterSeconds = oldest
        ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + SessionsService.SPAWN_RATE_WINDOW_MS - Date.now()) / 1000))
        : Math.ceil(SessionsService.SPAWN_RATE_WINDOW_MS / 1000);
      throw sessionRefusal(
        'SPAWN_TREE_RATE_LIMIT',
        `this run has started ${startedThisHour} sessions in the past hour ` +
          `(limit ${SessionsService.SPAWN_TREE_RATE}); it is looping rather than making progress`,
        {
          resources: [{ type: 'SESSION', id: rootSessionId }],
          retryAfterSeconds,
          extra: { sessionId: parentSessionId, rootSessionId, startedThisHour, limit: SessionsService.SPAWN_TREE_RATE },
        },
      );
    }
    // Resolve an @-mentioned workspace name to its id (owner-scoped). An explicit workspaceId wins.
    const wantId = dto.workspaceId ?? dto.agentId;
    const wantName = dto.workspaceName ?? dto.agentName;
    const workspaceId =
      wantId ?? (wantName ? await this.resolveWorkspaceByName(ownerId, wantName) : undefined);
    const parentAnchor = () => sessionAnchor(this.prisma, ownerId, parentSessionId, ANCHOR_ROLE.parent);
    // Before anything is written, so a refused request leaves the parent as it found it.
    // The machine the named workspace runs on, when it is a managed runner (docs/managed-runner-design.md):
    // one that is FAILED, fencing or being deleted never comes back by itself, so a child queued there
    // would wait for ever. Refused before anything is written, and named as a person's to repair. One
    // still coming up is fine — the child waits for it — and the answer says so below.
    const useMachinePool = multiMachineReads() || dto.machineId != null;
    let targetRunnerId = !useMachinePool && workspaceId
      ? (await this.prisma.workspace.findFirst({ where: { id: workspaceId, ownerId }, select: { runnerId: true } }))?.runnerId ?? null
      : null;
    let targetManaged = targetRunnerId ? await this.wakeManagedRunner(targetRunnerId, 'session') : NOT_MANAGED;
    if (targetRunnerId && targetManaged.managed && !targetManaged.comingBack) {
      throw managedRunnerFailedRefusal(targetRunnerId, { type: 'WORKSPACE', id: workspaceId! }, targetManaged);
    }
    // The same for a runner that is offline (a managed one coming up is waited for, above) or below its Keep Free
    // (runner-disk-gate.ts): the claim would hold the child, and the agent that asked would wait on it with nothing to
    // say why. Refused, with the reason. A workspace not named is the parent's own.
    const spawnWorkspaceId = workspaceId ?? parent.workspaceId;
    const spawnTarget = useMachinePool ? null : await this.prisma.workspace.findFirst({
      where: { id: spawnWorkspaceId, ownerId },
      select: {
        workDirFreeBytes: true,
        runner: { select: { id: true, name: true, displayName: true, status: true, minFreeDiskMb: true, ...RUNNER_BEATS } },
      },
    });
    if (spawnTarget?.runner) {
      if (!targetManaged.managed && !runnerIsOnline(spawnTarget.runner)) {
        throw spawnRunnerOfflineRefusal(spawnTarget.runner, spawnWorkspaceId);
      }
      if (diskBelowFloor(spawnTarget.workDirFreeBytes, spawnTarget.runner.minFreeDiskMb)) {
        throw spawnDiskBelowFloorRefusal(spawnTarget.runner, spawnWorkspaceId);
      }
    }
    const narrowedTo = await this.assertChildModeOrNarrow(ownerId, parent, dto, workspaceId, parentAnchor);
    // A root joins its own tree the first time it spawns; before that it belongs to no tree
    // and must not be counted against one. Nothing else writes this column on the parent, so
    // an unconditional write of the same value is idempotent under concurrent spawns.
    // With machine selection, create initializes the root alongside the child after admission.
    if (!parent.rootSessionId && !useMachinePool) {
      await this.prisma.session.update({
        where: { id: parentSessionId },
        data: { rootSessionId },
      });
    }
    // Give the child a real effort like a normal new session would (the target workspace's own
    // effort, else the owner's account default). create() normalizes it for the selected runtime
    // model. Without this the child's effort is empty, so a codex child falls back to the
    // runner's codex config default — which can be invalid for its model → 400 on the first turn.
    const person = askerOf(parent);
    const effort = await this.resolveDefaultEffort(ownerId, workspaceId, person);
    const created = await this.create(
      ownerId,
      // An explicit provider is the child's binding; create() checks the caller can dispatch it.
      // Omitted, the child starts where the target project last started.
      {
        prompt: dto.prompt,
        title: dto.title,
        workspaceId: spawnWorkspaceId,
        assignedRunnerId: dto.assignedRunnerId,
        machineId: dto.machineId,
        model: dto.model,
        engine: dto.engine,
        provider: dto.provider,
        // Named from here on when narrowed, so an engine that cannot keep the mode refuses it as it
        // refuses any mode named for it, rather than running as something else.
        permissionMode: narrowedTo ?? dto.permissionMode,
        effort,
      },
      {
        // Orchestrated children appear in Open like any other session; the
        // parentSessionId link is what marks them as spawned/orchestrated.
        parentSessionId,
        requestedById: person,
        // Named neither, the child starts on its parent's pair, not the target workspace's seed
        // (docs/workspace-default-model-design.md §2.1).
        anchor: parentAnchor,
        tree: { rootSessionId, depth: parent.spawnDepth + 1 },
        unnamedPermissionMode: SPAWN_UNNAMED_PERMISSION_MODE,
        ...(dto.worktree === false ? { noWorktree: true } : {}),
      },
    );
    if (useMachinePool && created.assignedRunnerId) {
      const mapping = await this.prisma.managedRunner.findUnique({
        where: { runnerId: created.assignedRunnerId },
        select: { managementState: true, nextAttemptAt: true, lastError: true },
      });
      targetRunnerId = created.assignedRunnerId;
      targetManaged = mapping ? demandAnswer(mapping) : NOT_MANAGED;
    }
    // Surface the target workspace's name + provider so the web/native transcript can render a
    // rich "session created" card (title · workspace · provider) that links to the child.
    const targetWorkspace = created.workspaceId
      ? await this.prisma.workspace.findFirst({ where: { id: created.workspaceId }, select: { name: true } })
      : null;
    return {
      id: created.id,
      status: created.status,
      runStatus: created.runStatus,
      sessionState: created.sessionState,
      runState: created.runState,
      lifecycleState: created.lifecycleState,
      filingState: created.filingState,
      title: created.title,
      agentName: targetWorkspace?.name ?? null,
      workspaceMachineId: created.workspaceMachineId,
      ...(created.skippedMachines ? { skippedMachines: created.skippedMachines } : {}),
      engine: created.engine,
      provider: created.provider,
      // Accepted onto a managed runner still coming up: the child waits for its machine. Said, so the
      // answer does not read as "running", with the read that shows when it starts (session-recovery.ts).
      ...(targetRunnerId && targetManaged.managed && targetManaged.state !== 'READY'
        ? managedRunnerStartingNote(created.id, targetRunnerId, targetManaged)
        : {}),
      ...(narrowedTo
        ? {
            permissionMode: narrowedTo,
            permissionModeNote:
              `Started in "${narrowedTo}", this session's own mode: the account default is wider than ` +
              'this session may start. Where that mode asks, the new session waits on a card for a person.',
          }
        : {}),
    };
  }

  /**
   * What a session may start, for `spawnFromSession`: a wider mode named is refused, and Auto, what a
   * child that names none starts in, gives way to the parent's own mode where it is wider, which is returned. Undefined leaves the
   * request as it came. An Auto or Bypass parent reads nothing more.
   */
  private async assertChildModeOrNarrow(
    ownerId: string,
    parent: {
      permissionMode: string | null;
      actualPermissionMode: string | null;
      engine: string | null;
    } & Parameters<typeof preferencesHolderOf<{ preferences: unknown }>>[0],
    dto: { permissionMode?: string; engine?: string; provider?: string; model?: string },
    workspaceId: string | undefined,
    anchor: () => Promise<AnchorSeed | null>,
  ): Promise<string | undefined> {
    // R3: judged by the mode the parent is actually running in, not its stored intent.
    const starter = { mode: runningPermissionMode(parent, preferencesHolderOf(parent)), engine: parent.engine };
    if (!modeLimitsWhatItStarts(starter.mode)) return undefined;
    const engine = await this.engineOfStart(ownerId, { ...dto, workspaceId, anchor });
    if (dto.permissionMode) {
      if (!isWiderThanStarter(starter, dto.permissionMode, engine)) return undefined;
      throw widerModeRefusal(
        starter.mode,
        dto.permissionMode,
        engine,
        `Name a mode it may start (${modesItMayStart(starter, engine).join(', ')}). For a wider session, ask ` +
          "the account owner to start it, or to switch this session's mode.",
      );
    }
    const unnamed = engine === AgentProvider.CURSOR
      ? cursorDefaultPermissionMode(SPAWN_UNNAMED_PERMISSION_MODE)
      : SPAWN_UNNAMED_PERMISSION_MODE;
    return isWiderThanStarter(starter, unnamed, engine) ? starter.mode : undefined;
  }

  /**
   * Refuse a session opening another session in a wider mode. Task starts name Auto and a
   * coordinator rotation can inherit the account's default. A caller that is not a session of this owner has
   * nothing to compare: an owner's own door passes none, and the header it came from attributes, it
   * does not authorize.
   */
  async assertMayStartInMode(
    ownerId: string,
    actingSessionId: string | undefined,
    target: {
      engine?: string | null;
      provider?: string | null;
      model?: string | null;
      workspaceId?: string | null;
      machine?: SeedMachine;
      permissionMode?: PermissionMode;
      /** The start's anchor, as create() is handed it (start-anchor.ts). */
      anchor?: () => Promise<AnchorSeed | null>;
    },
    next: string,
  ): Promise<void> {
    if (!actingSessionId || !UUID_SHAPE.test(actingSessionId)) return;
    const acting = await this.prisma.session.findFirst({
      where: { id: actingSessionId, ownerId },
      select: { permissionMode: true, actualPermissionMode: true, engine: true, ...WORK_PREFERENCES },
    });
    if (!acting) return;
    // R3: the mode the acting session is actually running in.
    const starter = { mode: runningPermissionMode(acting, preferencesHolderOf(acting)), engine: acting.engine };
    if (!modeLimitsWhatItStarts(starter.mode)) return;
    const engine = await this.engineOfStart(ownerId, target);
    const mode = target.permissionMode ?? modeOfNoneNamed(preferencesHolderOf(acting), engine);
    if (isWiderThanStarter(starter, mode, engine)) throw widerModeRefusal(starter.mode, mode, engine, next);
  }

  /**
   * What a session may do to another that already exists (session-reach.ts). Every runner door that gives
   * a session a turn or ends one asks here, so an MCP call, the CLI and a bare HTTP request meet one check.
   * A header value the id middleware could not decode names no session of this owner, and `task_start`'s
   * header is attribution rather than proof, so it is treated as what it is: nobody to compare.
   */
  async assertMayReach(
    ownerId: string,
    callerSessionId: string,
    targetSessionId: string,
    act: SessionAct,
    clientTurnId?: string,
  ): Promise<{ narrower: boolean }> {
    if (!UUID_SHAPE.test(callerSessionId) || !UUID_SHAPE.test(targetSessionId)) return { narrower: false };
    return assertSessionMayReach(this.prisma, ownerId, callerSessionId, targetSessionId, act, clientTurnId);
  }

  /** Whether this session may move this task into a project (session-reach.ts), with the same reading of the header. */
  async assertMayMoveRuns(ownerId: string, callerSessionId: string, taskId: string): Promise<void> {
    if (UUID_SHAPE.test(callerSessionId)) await assertMayMoveRuns(this.prisma, ownerId, callerSessionId, taskId);
  }

  /** The engine a session started this way would run on, by create()'s own rule; null when it would be refused there. */
  private async engineOfStart(
    ownerId: string,
    target: {
      engine?: string | null;
      provider?: string | null;
      model?: string | null;
      workspaceId?: string | null;
      machine?: SeedMachine;
      anchor?: () => Promise<AnchorSeed | null>;
    },
  ): Promise<string | null> {
    try {
      return (await this.startResolution(ownerId, target)).engine;
    } catch {
      return null;
    }
  }

  /**
   * Refuse, with create()'s own refusal, a start that create() would refuse: for a door that has to know
   * before it does something it cannot take back (a coordinator handoff completes the outgoing coordinator
   * before its successor is created). Answers what the start resolves to.
   */
  async assertStartResolves(
    ownerId: string,
    target: { engine?: string | null; provider?: string | null; model?: string | null; workspaceId?: string | null },
  ): Promise<EngineProviderResolution> {
    return this.startResolution(ownerId, target);
  }

  /**
   * The engine and credential a new session started this way runs on: create()'s own resolution, which
   * engineOfStart and taskRunsWith read too, so what a surface shows is what a start gets. `seen` is
   * handed the seed when one is read (neither an engine nor a provider named).
   */
  private startResolution(
    ownerId: string,
    target: {
      engine?: string | null;
      provider?: string | null;
      model?: string | null;
      workspaceId?: string | null;
      machine?: SeedMachine;
      anchor?: () => Promise<AnchorSeed | null>;
    },
    seen?: (seed: ReadSeed | null) => void,
  ) {
    const seed = anchoredSeed(this.prisma, target.anchor, target.workspaceId, target.machine);
    return resolveEngineProvider(this.engineProviderDeps(), {
      ownerId,
      engine: target.engine ?? undefined,
      provider: target.provider ?? undefined,
      model: target.model ?? undefined,
      door: 'session',
      seed: seed && seen
        ? async () => {
          const read = await seed();
          seen(read);
          return read;
        }
        : seed,
    });
  }

  /**
   * What a task's next fresh run starts on (start-anchor.ts TaskRunsWith), by the resolution its
   * dispatch makes (TasksService.execute → create() with the task's pins and taskRunAnchor): the task
   * payload's `runsWith` and `orbit status` read this. Routing aside, a run created now gets this pair.
   * `projectId`, when given, is the project the task is filed under as a write leaves it (null: none), and
   * names the anchor instead of the task's stored project; a task not written yet has only that.
   */
  async taskRunsWith(
    ownerId: string,
    task: {
      id?: string | null;
      projectId?: string | null;
      engine?: string | null;
      provider?: string | null;
      model?: string | null;
      workspaceId?: string | null;
      machine?: SeedMachine;
    },
  ): Promise<TaskRunsWith> {
    const taskId = task.id;
    const projectId = task.projectId;
    const pinned = !!(task.engine || task.provider);
    let seed: ReadSeed | null | undefined;
    const target = {
      engine: task.engine,
      provider: task.provider,
      model: task.model,
      workspaceId: task.workspaceId, machine: task.machine,
      anchor: projectId !== undefined
        ? (projectId ? () => projectTaskRunAnchor(this.prisma, projectId) : undefined)
        : taskId ? () => taskRunAnchor(this.prisma, taskId) : undefined,
    };
    const source = (): Pick<TaskRunsWith, 'source' | 'anchorSessionId'> => pinned
      ? { source: 'TASK_PIN', anchorSessionId: null }
      : seed?.anchor
        ? { source: 'PROJECT_COORDINATOR', anchorSessionId: seed.anchor.sessionId }
        : { source: seed ? 'WORKSPACE' : 'DEFAULT', anchorSessionId: null };
    try {
      const resolved = await this.startResolution(ownerId, target, (read) => { seed = read; });
      return {
        engine: resolved.engine, provider: resolved.provider, providerBuiltin: resolved.providerBuiltin,
        model: resolved.model ?? null,
        ...source(), refusal: null,
      };
    } catch (e) {
      if (!(e instanceof BadRequestException)) throw e;
      const body = e.getResponse();
      const refusal = typeof body === 'string'
        ? body
        : typeof (body as { message?: unknown }).message === 'string' ? (body as { message: string }).message : e.message;
      return {
        engine: task.engine ?? seed?.engine ?? null,
        provider: task.provider ?? seed?.provider ?? null,
        providerBuiltin: !task.provider && (seed?.providerBuiltin ?? false),
        model: task.model ?? (seed?.anchor?.inheritModel ? (seed.model ?? null) : null),
        ...source(),
        refusal,
      };
    }
  }

  /** The effort a normal new session under this workspace would inherit: the workspace's own effort if
   *  set, else the owner's account default (UserPreferences.defaultEffort). create() normalizes
   *  it per provider. Returns undefined only when neither is set. */
  private async resolveDefaultEffort(ownerId: string, workspaceId?: string, person = ownerId): Promise<string | undefined> {
    if (workspaceId) {
      const workspace = await this.prisma.workspace.findFirst({
        where: { id: workspaceId, ownerId, deletedAt: null },
        select: { effort: true },
      });
      // Empty is an explicit "use this model's default" choice, not a missing value.
      if (workspace && workspace.effort !== null) return workspace.effort;
    }
    const user = await this.prisma.user.findUnique({
      where: { id: person },
      select: { preferences: true },
    });
    const prefs = (user?.preferences ?? {}) as { defaultEffort?: string };
    return prefs.defaultEffort || undefined;
  }

  /** Resolve an @-mentioned workspace name to its id within the owner. Throws on no/ambiguous match. */
  private async resolveWorkspaceByName(ownerId: string, name: string): Promise<string> {
    const matches = await this.prisma.workspace.findMany({
      where: { ownerId, name, ...VISIBLE_WORKSPACE },
      select: { id: true },
      take: 10,
    });
    if (matches.length === 0) {
      throw sessionRefusal('WORKSPACE_NAME_NOT_FOUND', `no workspace named "${name}"`, { extra: { workspaceName: name } });
    }
    if (matches.length > 1) {
      throw sessionRefusal('WORKSPACE_NAME_AMBIGUOUS', `multiple workspaces named "${name}"; use workspaceId`, {
        resources: matches.map((row) => ({ type: 'WORKSPACE' as const, id: row.id })),
        extra: { workspaceName: name },
      });
    }
    return matches[0].id;
  }

  /**
   * Headless callers (a launchd/cron bridge) authenticate with no session context: there is no
   * calling session to bind a signed credential to. Their reach is therefore capped at the
   * sessions that runner already hosts — it receives their prompts and streams their output, so
   * observing or messaging one grants no authority the machine did not already have. Sessions on
   * any other runner stay invisible. A service token may narrow this further to a single workspace.
   */
  async assertHostedByRunner(ownerId: string, scope: RunnerSessionScope, id: string): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId, deletedAt: null, ...runnerScopeWhere(scope) },
      select: { id: true },
    });
    // 404 rather than 403: a session hosted on another machine must not be distinguishable
    // from one that does not exist.
    if (!session) throw new NotFoundException('session not found');
  }

  /**
   * Start a session for a headless caller holding a session:create service token. Unlike
   * spawnFromSession there is no parent to inherit from, so the workspace pin on the token is the
   * whole authorization: the workspace must live on the runner the token was minted for.
   *
   * Every session one token starts shares a batch keyed on that token, so a bridge stuck in a
   * loop queues behind itself instead of flooding the machine — the same bound spawned children
   * get, applied to the credential rather than to a parent session.
   */
  async spawnForServiceToken(
    ownerId: string,
    scope: { assignedRunnerId: string; workspaceId: string; tokenId: string },
    dto: { prompt: string; machineId?: string; title?: string; model?: string; engine?: string; provider?: string; permissionMode?: string },
  ) {
    if (!dto.prompt) throw new BadRequestException('prompt is required');
    assertKnownPermissionMode(dto.permissionMode);
    const workspace = await this.prisma.workspace.findFirst({
      where: {
        id: scope.workspaceId,
        ownerId,
        ...(multiMachineReads()
          ? { machines: { some: { runnerId: scope.assignedRunnerId, deletedAt: null } } }
          : { runnerId: scope.assignedRunnerId }),
        deletedAt: null,
        enabled: true,
      },
      select: { id: true, name: true },
    });
    if (!workspace) throw new NotFoundException('workspace not found on this runner');
    const effort = await this.resolveDefaultEffort(ownerId, workspace.id);
    const created = await this.create(
      ownerId,
      // As with spawnFromSession: an explicit provider is the session's binding and create() checks
      // the caller can dispatch it, refusing one it cannot rather than starting on the default.
      {
        prompt: dto.prompt,
        title: dto.title,
        workspaceId: workspace.id,
        assignedRunnerId: scope.assignedRunnerId,
        machineId: dto.machineId,
        model: dto.model,
        engine: dto.engine,
        provider: dto.provider,
        permissionMode: dto.permissionMode,
        effort,
      },
      { batch: { id: scope.tokenId, maxConcurrent: SERVICE_TOKEN_CONCURRENCY }, openedBy: 'SERVICE_TOKEN' },
    );
    return {
      id: created.id,
      status: created.status,
      runStatus: created.runStatus,
      sessionState: created.sessionState,
      runState: created.runState,
      lifecycleState: created.lifecycleState,
      filingState: created.filingState,
      title: created.title,
      agentName: workspace.name,
      workspaceMachineId: created.workspaceMachineId,
      engine: created.engine,
      provider: created.provider,
    };
  }

  /** Owner-scoped session list for orchestration (orbit mcp `session_list`): compact rows with
   *  optional status / parent filter. Distinct from the UI `list` below (view tabs, previews).
   *  `scope` narrows the list to one runner's (optionally one workspace's) sessions for headless
   *  callers. */
  async listForOrchestration(
    reader: WorkReader,
    filters: { status?: string; parentSessionId?: string; folderId?: string; scope?: RunnerSessionScope },
  ) {
    const { ownerId } = viewerFrom(reader);
    const sessions = await this.prisma.session.findMany({
      where: {
        ownerId,
        deletedAt: null,
        // LS6: a flat list (MCP `session_list`, `orbit session list`, the runners' own list) is
        // conversations. Landing containers are reached by their link, or through the project
        // grouping's `includeLanding` (a later task), never here.
        sessionKind: SESSION_KIND_CONVERSATION,
        // Agent-First Landing §10.2: internal POLICY_GATE and LANDING_VERIFIER sessions belong to
        // their landing candidate record, never flat conversation lists.
        openedBy: { notIn: [...LANDING_INTERNAL_OPENED_BY] },
        // A scheduled task's run is reached by id (session_get), not listed (scheduled-tasks-design.md §7.4).
        runSource: { notIn: [SessionRunSource.SCHEDULE, SessionRunSource.SCHEDULE_CHANGE] as SessionRunSource[] },
        // The rows the projector gives that word (plan §6), a held row not yet backfilled by its stored word.
        AND: [visibleWhere(reader, 'session'), (filters.status && statusWordFilter(filters.status)) || {}],
        ...(filters.parentSessionId ? { parentSessionId: filters.parentSessionId } : {}),
        // One folder's sessions (session_move's folderId), still only the owner's by ownerId above.
        ...(filters.folderId ? { folderId: filters.folderId } : {}),
        ...runnerScopeWhere(filters.scope),
      },
      select: {
        ...LEGACY_STATUS_SELECT,
        id: true,
        title: true,
        completedAt: true,
        archivedAt: true,
        deletedAt: true,
        workspaceId: true,
        // The workspace folder it is filed in, so a caller can find a folder's sessions to move (session_move).
        folder: { select: { id: true, name: true } },
        parentSessionId: true,
        lastAssistantText: true,
        lastTurnAt: true,
        createdAt: true,
        // Who opened this conversation, as opposed to who owns it. USER is a person (every door a
        // client can press lands here), PROJECT_COORDINATOR is a project's one-shot judgment
        // session opened by a committed fact (`CoordinatorJudgmentService`), LEGACY_SWEEP is the
        // pre-0122 default. An orchestrating caller listing a project's sessions cannot otherwise
        // tell the coordinator conversation a person is in from a judgment that woke beside it —
        // they share an owner, a workspace and often a title stem.
        dispatchOrigin: true,
        // The engine it runs on and the credential it spends (docs/provider-engine-contract.md §6.1).
        engine: true,
        provider: true,
        providerBuiltin: true,
      },
      orderBy: [{ lastTurnAt: 'desc' }, { createdAt: 'desc' }],
      take: 100,
    });
    const [engines, phases] = await Promise.all([
      sessionEnginesOf(this.prisma, sessions.map((session) => ({ ...session, ownerId }))),
      readSessionPhaseFields(this.prisma, sessions.map((session) => session.id)),
    ]);
    return sessions.map(({ providerBuiltin: _providerBuiltin, ...session }) => ({
      ...withoutWordFacts(withSessionState({ ...session, engine: engines.get(session.id) ?? null })),
      // phase, released, lastTurnOutcome, waitingOn and failureReason, as every payload kind carries them.
      ...phases.get(session.id),
    }));
  }

  /**
   * Revision 42 (§12.5 W6, §12.7): a task's own work session reading its task's landing — `session_get` on the landing
   * session id its landing-fix turn names, or on `task_get`'s `integration.landTask.landingSessionId` — whether or not
   * the account has Session orchestration on. The landing is about the work this session wrote, and fixing it needs
   * the record.
   *
   * Answers only when the calling session is a work session of this runner that is not deleted, the id is a landing of the project this session's task is in, and that landing's task is this session's task; then it
   * is the same detail `getForOrchestration` serves for it. Null in every other case, which leaves the request to the
   * orchestration door and its refusals unchanged.
   */
  async ownTaskLandingForWorkSession(
    ownerId: string,
    runnerId: string,
    callingSessionId: string | undefined,
    id: string,
  ) {
    const raw = callingSessionId?.trim();
    if (!raw) return null;
    let caller: string;
    try {
      caller = toUuid(raw);
    } catch {
      return null;
    }
    const session = await this.prisma.session.findFirst({
      where: {
        // Not `cancel_requested_at`: a session revived for its landing-fix round keeps the end its task's DONE asked
        // for (R3 resumes it without clearing that), and this is exactly the session that must read its landing.
        id: caller, ownerId, assignedRunnerId: runnerId, startsTaskWork: true, deletedAt: null, taskId: { not: null },
      },
      select: { taskId: true, task: { select: { projectId: true } } },
    });
    if (!session?.taskId || !session.task?.projectId) return null;
    const landing = await this.prisma.projectLanding.findFirst({
      where: { sessionId: id, ownerId, taskId: session.taskId, projectId: session.task.projectId },
      select: { sessionId: true },
    });
    if (!landing) return null;
    return this.getForOrchestration(ownerId, landing.sessionId);
  }

  /**
   * Owner-scoped detail returned to an orchestrating workspace. Keep this deliberately
   * narrower than the UI detail query: the full Workspace row contains injected env,
   * MCP config, prompts, and other configuration that must not become model output.
   * `scope` narrows it to one runner's (optionally one workspace's) sessions for headless callers.
   */
  async getForOrchestration(ownerId: string, id: string, scope?: RunnerSessionScope) {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId, ...runnerScopeWhere(scope) },
      select: {
        id: true,
        title: true,
        prompt: true,
        // The facts the status words are derived from (session-legacy-words.ts), beside sessionKind, startedAt,
        // finishedAt and endReason below.
        ...TURN_STATE_SELECT,
        lastTurnOutcome: true,
        importSourceCwd: true,
        completedAt: true,
        archivedAt: true,
        deletedAt: true,
        sessionKind: true,
        engine: true,
        provider: true,
        providerBuiltin: true,
        model: true,
        effort: true,
        permissionMode: true,
        workspaceId: true,
        workspaceMachineId: true,
        // The workspace folder it is filed in (session_move's folderId), null when it is in none.
        folder: { select: { id: true, name: true } },
        skippedMachines: true,
        parentSessionId: true,
        taskId: true,
        assignedRunnerId: true,
        createdAt: true,
        startedAt: true,
        finishedAt: true,
        lastTurnAt: true,
        numTurns: true,
        costUsd: true,
        // How full the context window is right now (see Session.contextTokens). A headless caller
        // driving a long-lived session rotates it before it reaches the window, and turn count is
        // a poor stand-in: one turn returning a large tool_result moves this further than a
        // hundred short ones. The window ships with it because the fraction is what the caller
        // actually wants, and it is the half no reader can derive on its own.
        contextTokens: true,
        contextWindow: true,
        lastAssistantText: true,
        lastUserText: true,
        lastToolUse: true,
        result: true,
        error: true,
        endReason: true,
        // When a self-healing failure — a spent quota, a provider that was overloaded — is due to
        // be re-sent, and how many attempts it has already cost. The moment is the same one the
        // sweeper acts on, so a caller that schedules its own work around this session backs off
        // to a time Orbit already computed rather than parsing it back out of `error`.
        retryAt: true,
        retryAttempts: true,
        branch: true,
        changedFiles: true,
        isolationStatus: true,
        mergeStatus: true,
        mergeError: true,
        mergeTarget: true,
        mergedAt: true,
        branchMerged: true,
        worktreeBranch: true,
        workspace: { select: { id: true, name: true, model: true } },
        assignedRunner: { select: { id: true, name: true } },
      },
    });
    if (!session) {
      // LS1: the landing row is inserted only after the first claim commits, so a link opened
      // before that reaches the subject's pre-generated id. Render the same view from it.
      // A runner-scoped caller is not offered the fallback: a landing is on no runner, so it is
      // outside that scope exactly as a session of another machine is.
      const landing = scope ? null : await readLandingView(this.prisma, ownerId, id);
      if (landing) return SessionsService.landingOnlyDetail(id, landing);
      throw new NotFoundException('session not found');
    }
    const { providerBuiltin: _providerBuiltin, ...compact } = session;
    // The engine it runs on: recorded, else derived, null when nobody can tell (§6.1).
    const engine = await sessionEngine(this.prisma, { ...session, ownerId });
    // A LANDING row has no engine, no runner and no turns: its detail is the landing view (§2.9
    // LS6). The rest of this shape rides along unchanged so every client reads one payload.
    const landing = session.sessionKind === SESSION_KIND_LANDING
      ? await readLandingView(this.prisma, ownerId, id)
      : undefined;
    const { lastTurnOutcome: _lastTurnOutcome, importSourceCwd: _importSourceCwd, ...worded } = withSessionState({
      ...compact,
      engine,
      // When the session is woken next, when a wakeup last reached its engine, and its loop
      // (docs/long-running-loop-contract.md §3).
      wakeups: await readSessionWakeups(this.prisma, id),
      ...(landing ? { landing } : {}),
    }, landing);
    // phase, released, lastTurnOutcome, waitingOn and failureReason, as every payload kind carries them.
    return { ...worded, ...(await readOneSessionPhaseFields(this.prisma, id)) };
  }

  /**
   * `session_turns`: a bounded page of one of the owner's sessions' turns, newest first or around one turn
   * (session-turns.ts). Owner-scoped like getForOrchestration: another owner's session is not found.
   */
  turnsForOrchestration(ownerId: string, id: string, opts: { around?: string; limit?: number }) {
    return readSessionTurns(this.prisma, ownerId, id, opts);
  }

  /**
   * Cross-scope session search backing the clients' ⌘K palette.
   *
   * Distinct from `list` above in two ways that matter: it spans EVERY scope at once (Open,
   * Completed and Trash — "the one I'm thinking of" is usually filed away, and the hit
   * carries completedAt/deletedAt so the row can say where it lives), and it reaches into
   * conversation text, which no list payload ever carries.
   *
   * Three tiers:
   *  - id — a full UUID or Base62 public id matched exactly, or an 8–12 hex UUID prefix.
   *  - metadata — title / prompt / last reply / branch on the session row, plus the joined workspace
   *    and task names. Trigram-indexed (migration 0068) and runs for any query length.
   *  - conversation text — the durable `user` + `assistant` events. Gated on CONTENT_MIN_CHARS;
   *    see search-query.ts for why that floor is the index's, not a product decision.
   *
   * An empty query returns recents, so ⌘K doubles as a session switcher.
   *
   * Every tier searches the text with its markdown marks removed (see stripMarks), because what is
   * stored is markdown source and what the user is searching for is the line they read.
   *
   * Ordering is a score, not a tier ranking — see the `scored` CTE for why, and for the quota that
   * keeps the name tier from taking a page the palette has no way to scroll past. `total` reports
   * what the page left behind.
   *
   * `folderId` narrows every tier and the recents to the sessions filed in that folder: the palette
   * opened from a folder's page searches that folder first.
   */
  async search(reader: WorkReader, q: string | undefined, limit: number, folderId?: string | null) {
    const take = Math.min(Math.max(limit || 20, 1), 50);
    // Both sides lose `*` and backticks, exactly as in-session find does: the corpus in SQL, the
    // query here. Stripping the query first also means a query of nothing but marks normalizes to
    // null and answers with recents, rather than matching every row.
    const norm = normalizeSearchQuery(stripEmphasis(q ?? ''));
    if (!norm) {
      const recents = await this.searchRows(reader, null, take, folderId);
      return { q: '', contentSearched: false, total: recents.total, hits: recents.hits };
    }
    const first = await this.searchRows(reader, norm, take, folderId);
    if (first.total > 0) {
      return { q: norm.raw, contentSearched: norm.searchContent, total: first.total, hits: first.hits };
    }
    // Nothing contains the phrase. Rather than answer "no results" for a query that only got a
    // word wrong, ask the broader question — see `broaden` for why this is a second query and not
    // the first one's WHERE clause. The palette's own debounce keeps this off most keystrokes.
    const wide = broaden(norm);
    if (!wide) {
      return { q: norm.raw, contentSearched: norm.searchContent, total: 0, hits: [] };
    }
    const { hits, total } = await this.searchRows(reader, wide, take, folderId);
    return { q: norm.raw, contentSearched: wide.searchContent, total, hits };
  }

  /**
   * The search query itself (and, with `norm === null`, the plain recents list that backs an empty
   * palette). Raw SQL for the same reason `list` is: the snippet window has to be cut in SQL —
   * a match can sit 5 KB into a prompt or a message, so neither `left()` nor a Prisma `select`
   * can produce it, and shipping whole message bodies to slice them in Node would defeat the
   * point of a fast palette.
   */
  private async searchRows(
    reader: WorkReader,
    norm: NormalizedSearchQuery | null,
    take: number,
    folderId?: string | null,
  ): Promise<{ hits: SessionSearchHit[]; total: number }> {
    // In every branch, so that no title, text or count comes from a session the reader does not see.
    const seen = seenSql(reader, 'session', 's');
    // One folder's sessions only. Applied where the hits are scored (and to recents), so the count
    // the palette reports is the folder's, not the whole account's.
    const inFolder = folderId ? Prisma.sql`AND s.folder_id = ${folderId}::uuid` : Prisma.empty;
    type Row = {
      id: string;
      title: string;
      /** Resolved in SQL (sessionTurnStateSql): NULL when released or parked. */
      turnState: string | null;
      finishedAt: Date | null;
      lastTurnOutcome: string | null;
      startedAt: Date | null;
      importSourceCwd: string | null;
      sessionKind: string;
      workspaceId: string | null;
      workspaceName: string | null;
      runnerId: string | null;
      taskId: string | null;
      taskTitle: string | null;
      lastTurnAt: Date | null;
      listedAt: Date | null;
      createdAt: Date;
      completedAt: Date | null;
      archivedAt: Date | null;
      deletedAt: Date | null;
      endReason: string | null;
      matchField: SessionSearchHit['matchField'];
      snippet: string | null;
      /** Every session the query matched, before the tier quota and the LIMIT — the same window
       *  count in-session find already reports, repeated on every row. Absent on the recents
       *  branch, which isn't a search and whose total is just what it returned. */
      total?: number;
    };

    // "This text matches the query": one ILIKE against the phrase, or every term ANDed once the
    // query has been broadened (with a term's alternatives ORed — see SearchTerm). Every predicate
    // in this statement goes through here, so the tiers can never disagree about what a match is —
    // and each ILIKE stays its own indexable condition, which is what lets the planner BitmapAnd
    // them (measured 24ms for three words against 43ms for one, since ANDing narrows the candidate
    // set). Parenthesized because `retest` ORs the results together.
    const matches = (col: Prisma.Sql): Prisma.Sql =>
      Prisma.sql`(${Prisma.join(
        (norm?.patterns ?? [['']]).map(
          (term) =>
            Prisma.sql`(${Prisma.join(
              term.map((p) => Prisma.sql`${col} ILIKE ${p}`),
              ' OR ',
            )})`,
        ),
        ' AND ',
      )})`;

    // The conversation-text tier is composed in or out HERE, at SQL-build time, rather than being
    // gated by a `AND ${norm.searchContent}` bind parameter inside the query. A parameter can't be
    // folded away when the plan is prepared, so the sub-3-character case would still execute the
    // very scan the floor exists to prevent — the 533ms one.
    const authoredEventText = Prisma.sql`
      CASE WHEN e.type = 'user' AND ct.id IS NOT NULL
           THEN ct.content
           ELSE e.payload->>'text' END
    `;
    const contentCte =
      norm && norm.searchContent
        ? Prisma.sql`
            -- Stripped only AFTER the collapse to one row per session. The predicate below has to
            -- strip (that is what the index is built on, and every candidate row is rechecked
            -- against it), but the text carried out for the snippet does not: doing it here
            -- rebuilds a few hundred bodies instead of every matching message — 484ms against
            -- 566ms for a word matching 7.7k messages.
            SELECT session_id, ${stripMarks(Prisma.sql`raw_text`)} AS match_text
            FROM (
              -- One row per session: the most recent matching message. DISTINCT ON needs the
              -- leading ORDER BY key to be the grouping column, hence session_id then seq DESC.
              SELECT DISTINCT ON (e.session_id)
                e.session_id,
                ${authoredEventText} AS raw_text
              FROM run_event e
              -- Not merely a lookup: run_event has no owner column, so this join IS the
              -- authorization boundary for conversation text. Never drop it.
              JOIN session s ON s.id = e.session_id
              LEFT JOIN conversation_turn ct
                ON ct.id = e.turn_id AND ct.session_id = e.session_id
              WHERE ${seen}
                AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
                AND e.type IN ('user', 'assistant')
                -- Keep the exact indexed expression as the cheap candidate filter. On an ordinary
                -- delivery it contains the authored user text. A reclaimed continuation can
                -- differ, so candidate coverage remains exactly what the pre-existing echo index
                -- could provide. This avoids turning every conversation search into a table scan.
                AND ${matches(stripMarks(Prisma.sql`e.payload->>'text'`))}
                -- Then reject hits that exist only in Orbit-appended delivery context. This join
                -- runs over indexed candidates rather than turning the whole event tier into an
                -- unindexed scan; snippets below are cut from this same authored expression.
                AND ${matches(stripMarks(authoredEventText))}
              ORDER BY e.session_id, e.seq DESC
            ) c
          `
        : Prisma.sql`SELECT NULL::uuid AS session_id, NULL::text AS match_text WHERE false`;

    // The columns a hit may be attributed to, in rank order — the single source the three places
    // that must agree are generated from: the match_field CASE, the match_text CASE, and the
    // re-test predicate. Written out three times by hand they drift, and the failure is quiet:
    // a field reported as the match with a snippet that doesn't contain the query.
    //
    // Below the floor the two long bodies drop out of the list entirely, so a short query can't
    // reach them through ANY branch (a session admitted by its workspace's name would otherwise still
    // be labelled 'prompt' and hand back a snippet cut from a 7 KB body).
    type Field = {
      field: SessionSearchHit['matchField'];
      /** What the fenced sub-select in `meta` projects for this field — evaluated once per row. */
      proj: Prisma.Sql;
      /** Reads that projection, never the underlying column. Same for `col`. */
      test: Prisma.Sql;
      col: Prisma.Sql;
    };
    /**
     * A text field: stripped once into `x.<field>`, then both matched and snippeted from there.
     * The predicate and the snippet source being one expression is also what keeps them agreeing —
     * strpos() looks for the stripped query, so a snippet cut from the raw column would miss and
     * hand back the head of a 7 KB body instead of the match.
     */
    const textField = (field: Field['field'], col: Prisma.Sql): Field => ({
      field,
      proj: Prisma.sql`${stripMarks(col)} AS ${Prisma.raw(`"${field}"`)}`,
      test: matches(Prisma.raw(`x."${field}"`)),
      col: Prisma.raw(`x."${field}"`),
    });
    const fields: Field[] = [
      // Base62 is decoded in normalizeSearchQuery; comparing the resulting UUID lets the primary
      // key resolve the exact child session without adding a database-side Base62 implementation.
      // Workspaces/logs also abbreviate UUIDs to their first 8–12 hex characters, handled by the
      // second predicate. An abbreviation's match text is the full UUID so a collision is visible.
      {
        field: 'id',
        proj: Prisma.sql`(
            s.id = ${norm?.sessionId ?? null}::uuid
            OR replace(s.id::text, '-', '') LIKE ${norm?.sessionIdPrefix ? `${norm.sessionIdPrefix}%` : null}
          ) AS "id_hit",
          CASE
            WHEN s.id = ${norm?.sessionId ?? null}::uuid THEN ${norm?.raw ?? ''}
            ELSE s.id::text
          END AS "id_text"`,
        test: Prisma.sql`x."id_hit"`,
        col: Prisma.sql`x."id_text"`,
      },
      textField('title', Prisma.sql`s.title`),
      ...(norm?.searchContent
        ? [
            textField('prompt', Prisma.sql`s.prompt`),
            textField('reply', Prisma.sql`s.last_assistant_text`),
          ]
        : []),
      textField('branch', Prisma.sql`s.branch`),
      textField('agent', Prisma.sql`a.name`),
      textField('task', Prisma.sql`t.title`),
    ];
    const matchFieldCase = Prisma.sql`CASE ${Prisma.join(
      fields.map((f) => Prisma.sql`WHEN ${f.test} THEN ${f.field}::text`),
      ' ',
    )} END`;
    const matchTextCase = Prisma.sql`CASE ${Prisma.join(
      fields.map((f) => Prisma.sql`WHEN ${f.test} THEN ${f.col}`),
      ' ',
    )} END`;
    const retest = Prisma.join(fields.map((f) => f.test), ' OR ');
    const projection = Prisma.join(fields.map((f) => f.proj), ',\n          ');

    // The session-side predicate, likewise chosen by the floor. Above it, the long bodies are in
    // play and the predicate is written against the exact expression session_search_trgm indexes.
    // Below it, that same expression would be a trap: the index can't answer a 2-character
    // pattern, so Postgres would build a multi-KB concatenation for all 1.3k rows and ILIKE it
    // (128ms) to return 512 mostly-meaningless hits. Matching the short name columns instead is
    // 4.4ms and returns 51 — see CONTENT_MIN_CHARS.
    const sessionPredicate = norm?.searchContent
      ? matches(
          stripMarks(Prisma.sql`
            coalesce(s.title, '') || ' ' ||
            coalesce(s.prompt, '') || ' ' ||
            coalesce(s.last_assistant_text, '') || ' ' ||
            coalesce(s.branch, '')
          `),
        )
      : Prisma.sql`(
          ${matches(stripMarks(Prisma.sql`s.title`))}
          OR ${matches(stripMarks(Prisma.sql`s.branch`))}
        )`;

    const rows = norm
      ? await this.prisma.$queryRaw<Row[]>(Prisma.sql`
          WITH meta_ids AS (
            -- An Orbit URL's Base62 id was decoded before this query. Keep this as an independent
            -- UNION branch so the exact match is a primary-key lookup and cannot disable the
            -- trigram plan used by the normal text branch below.
            SELECT s.id
            FROM session s
            WHERE ${seen}
              AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
              AND s.id = ${norm.sessionId}::uuid
            UNION
            -- Workspaces and logs commonly shorten a UUID to its first 8–12 hex characters. At this
            -- scale an owner-scoped scan is cheap; if a prefix ever collides, return both rows so
            -- the caller can disambiguate instead of silently choosing the wrong child.
            SELECT s.id
            FROM session s
            WHERE ${seen}
              AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
              AND replace(s.id::text, '-', '') LIKE ${
                norm.sessionIdPrefix ? `${norm.sessionIdPrefix}%` : null
              }
            UNION
            -- A UNION of independently index-usable branches, NOT one OR-chain. Written as
            -- "... OR a.name ILIKE ... OR t.title ILIKE ..." against the joined tables, the
            -- planner cannot use session_search_trgm at all and falls back to scanning every
            -- session row with six ILIKEs over multi-KB text — measured at 279ms versus 132ms
            -- for this shape on the same data, with the common-word case the worst hit.
            SELECT s.id
            FROM session s
            WHERE ${seen}
              AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
              AND ${sessionPredicate}
            UNION
            -- Joined names resolve against their own tiny tables first (~10 workspaces, ~500 tasks),
            -- leaving the session side a cheap uuid comparison. Folding these into the session
            -- index instead would mean reindexing every session whenever a workspace is renamed.
            SELECT s.id FROM session s
            WHERE ${seen}
              AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
              AND s.workspace_id IN (
                -- Names the owner gave: not the Drive-chat workspace's (visible-workspace.ts).
                SELECT id FROM workspace WHERE "system_purpose" IS NULL AND ${matches(stripMarks(Prisma.sql`name`))}
              )
            UNION
            SELECT s.id FROM session s
            WHERE ${seen}
              AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
              AND s.task_id IN (
                SELECT id FROM task WHERE ${matches(stripMarks(Prisma.sql`title`))}
              )
          ),
          meta AS (
            SELECT
              x.session_id,
              ${matchFieldCase} AS match_field,
              ${matchTextCase}  AS match_text
            FROM (
              SELECT
                s.id AS session_id,
                ${projection}
              FROM meta_ids mi
              JOIN session s ON s.id = mi.id
              LEFT JOIN workspace a ON a.id = s.workspace_id
              LEFT JOIN task  t ON t.id = s.task_id
              -- OFFSET 0 here is an optimization fence, not leftover paging: it stops the planner
              -- from flattening this sub-select into the CASEs above, which would re-run every
              -- strip once per branch it appears in — up to fifteen rebuilds of the same multi-KB
              -- body per row. Measured 346ms with the fence against 584ms without, for a word
              -- matching 2k sessions. Deleting it costs that silently.
              OFFSET 0
            ) x
            -- Concatenating the columns with a space invents adjacencies that don't exist: a
            -- query spanning the seam ("foo bar" where the title ends in "foo" and the prompt
            -- opens with "bar") matches the indexed expression while matching no actual field.
            -- Re-testing the columns individually drops those, and guarantees the CASEs above
            -- always find a branch — without it they'd fall through to NULL and produce a hit
            -- with no snippet. Runs only on rows the index already admitted.
            WHERE ${retest}
          ),
          content AS (
            ${contentCte}
          ),
          hit AS (
            SELECT
              COALESCE(m.session_id, c.session_id) AS session_id,
              COALESCE(m.match_field, 'message')   AS match_field,
              COALESCE(m.match_text, c.match_text) AS match_text
            FROM meta m
            FULL OUTER JOIN content c ON c.session_id = m.session_id
          ),
          scored AS (
            SELECT
              s.id, s.title,
              ${sessionTurnStateSql('s')} AS "turnState",
              s.finished_at  AS "finishedAt",
              s.last_turn_outcome AS "lastTurnOutcome",
              s.started_at   AS "startedAt",
              s.import_source_cwd AS "importSourceCwd",
              s.kind         AS "sessionKind",
              a.id   AS "workspaceId",
              a.name AS "workspaceName",
              s.assigned_runner_id AS "runnerId",
              s.task_id AS "taskId",
              t.title   AS "taskTitle",
              s.last_turn_at AS "lastTurnAt",
              COALESCE(s.listed_at, s.created_at) AS "listedAt",
              s.created_at   AS "createdAt",
              COALESCE(s.completed_at, s.archived_at) AS "completedAt",
              COALESCE(s.completed_at, s.archived_at) AS "archivedAt",
              s.deleted_at   AS "deletedAt",
              s.end_reason   AS "endReason",
              h.match_field  AS "matchField",
              -- A ±60-character window around the first literal occurrence. strpos() is literal
              -- while ILIKE is not, which is exactly why the pattern escapes % and _ (see
              -- search-query.ts) — otherwise the two could disagree and strpos would return 0.
              -- greatest()/least() keep the window in range if they ever do disagree anyway.
              --
              -- On a broadened query the phrase is genuinely absent, which is the normal case
              -- rather than a disagreement: the window then follows the longest word, which every
              -- admitted row does contain.
              substr(
                h.match_text,
                greatest(
                  1,
                  coalesce(
                    nullif(strpos(lower(h.match_text), lower(${norm.raw})), 0),
                    strpos(lower(h.match_text), lower(${norm.anchor}))
                  ) - 60
                ),
                length(${norm.raw}) + 120
              ) AS "snippet",
              -- Which field matched, as a WEIGHT rather than a lexicographic bucket. Ordering by
              -- the bucket first gives the field infinite priority over recency, so a title hit
              -- from six months ago outranked a message hit from ten minutes ago; summing instead
              -- lets a recent conversation hit overtake a stale name hit while a fresh title hit
              -- still wins outright.
              --
              -- prompt/reply/message share one weight on purpose. They are not three degrees of
              -- relevance, they are one corpus stored in three places: prompt is the first user
              -- message and last_assistant_text is the last assistant one, both duplicated from
              -- run_event onto the session row. Ranking them apart said "message #1 outranks
              -- message #2", which is a fact about the schema and not about the search — and in
              -- practice let the long final summary of every session crowd out the real hits.
              (CASE h.match_field
                 WHEN 'id'    THEN 1000  -- an exact identity match is never not the answer
                 WHEN 'title' THEN 4     -- a short human-written label: the most match per character
                 WHEN 'prompt'  THEN 2
                 WHEN 'reply'   THEN 2
                 WHEN 'message' THEN 2
                 ELSE 1                  -- branch / agent / task: names of the container, not of this
               END)
              + (CASE
                   WHEN COALESCE(s.listed_at, s.created_at) > now() - interval '1 day'  THEN 3
                   WHEN COALESCE(s.listed_at, s.created_at) > now() - interval '7 days' THEN 2
                   WHEN COALESCE(s.listed_at, s.created_at) > now() - interval '30 days' THEN 1
                   ELSE 0
                 END)
              -- Exactness, the one match-quality signal a substring search can afford. The length
              -- test in front is what keeps it affordable: without it every candidate row lowers a
              -- multi-KB body to compare it against a handful of characters.
              + (CASE
                   WHEN length(h.match_text) = length(${norm.raw})
                        AND lower(h.match_text) = lower(${norm.raw}) THEN 3
                   WHEN h.match_text ILIKE ${norm.prefixPattern} THEN 2
                   ELSE 0
                 END) AS score,
              (h.match_field IN ('prompt', 'reply', 'message')) AS is_conversation
            FROM hit h
            JOIN session s ON s.id = h.session_id
            LEFT JOIN workspace a ON a.id = s.workspace_id
            LEFT JOIN task  t ON t.id = s.task_id
            WHERE TRUE ${inFolder}
          ),
          ranked AS (
            SELECT
              scored.*,
              -- Counted before the quota and the LIMIT, so the palette can admit to what it cut.
              count(*) OVER () AS total,
              count(*) FILTER (WHERE is_conversation) OVER () AS conv_total,
              row_number() OVER (
                PARTITION BY is_conversation
                ORDER BY score DESC, "listedAt" DESC, "createdAt" DESC
              ) AS group_rn
            FROM scored
          )
          SELECT
            id, title, "turnState", "finishedAt", "lastTurnOutcome", "startedAt", "importSourceCwd", "sessionKind",
            "workspaceId", "workspaceName", "runnerId", "taskId", "taskTitle",
            "lastTurnAt", "listedAt", "createdAt", "completedAt", "archivedAt", "deletedAt", "endReason",
            "matchField", "snippet", total::int AS "total"
          FROM ranked
          -- The name tier cannot take the whole page. Weights alone don't prevent that: a common
          -- word matches 31 titles AND 600 messages here, and with every title touched this month
          -- the top 20 is 20 titles — the conversation hits aren't ranked low, they're unreachable,
          -- because the palette has no paging. So conversation keeps up to half the page and the
          -- name tier takes what's left, which is all of it when there is nothing to reserve for.
          WHERE is_conversation
             OR group_rn <= ${take}::int - LEAST(conv_total, ${take}::int / 2)
          ORDER BY score DESC, "listedAt" DESC, "createdAt" DESC
          LIMIT ${take}::int
        `)
      : await this.prisma.$queryRaw<Row[]>(Prisma.sql`
          SELECT
            s.id, s.title,
            ${sessionTurnStateSql('s')} AS "turnState",
            s.finished_at  AS "finishedAt",
            s.last_turn_outcome AS "lastTurnOutcome",
            s.started_at   AS "startedAt",
            s.import_source_cwd AS "importSourceCwd",
            s.kind         AS "sessionKind",
            a.id   AS "workspaceId",
            a.name AS "workspaceName",
            s.assigned_runner_id AS "runnerId",
            s.task_id AS "taskId",
            t.title   AS "taskTitle",
            s.last_turn_at AS "lastTurnAt",
            COALESCE(s.listed_at, s.created_at) AS "listedAt",
            s.created_at   AS "createdAt",
            COALESCE(s.completed_at, s.archived_at) AS "completedAt",
            COALESCE(s.completed_at, s.archived_at) AS "archivedAt",
            s.deleted_at   AS "deletedAt",
            s.end_reason   AS "endReason",
            'recent'::text AS "matchField",
            NULL::text AS "snippet"
          FROM session s
          LEFT JOIN workspace a ON a.id = s.workspace_id
          LEFT JOIN task  t ON t.id = s.task_id
          WHERE ${seen}
            AND s.kind = 'CONVERSATION' AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE')
            AND s.deleted_at IS NULL
            ${inFolder}
          -- Recent is the list's own order (session.listed_at, session-listed-at.ts), not the liveness clock.
          ORDER BY COALESCE(s.listed_at, s.created_at) DESC, s.created_at DESC
          LIMIT ${take}::int
        `);

    // The six session facts and the Background mark's inputs, from the functions every other payload kind reads them
    // through, so a hit draws as the same session's list row does.
    const ids = rows.map((r) => r.id);
    const [phases, background] = await Promise.all([
      readSessionPhaseFields(this.prisma, ids),
      readSessionBackgroundFields(this.prisma, ids),
    ]);
    const hits = rows.map((r) => ({
      ...withoutWordFacts(withSessionState({
        id: r.id,
        title: r.title,
        // Resolved in SQL (sessionTurnStateSql), so no stored word rides beside it.
        turnState: r.turnState,
        finishedAt: r.finishedAt,
        lastTurnOutcome: r.lastTurnOutcome,
        startedAt: r.startedAt,
        importSourceCwd: r.importSourceCwd,
        sessionKind: r.sessionKind,
        agent: r.workspaceId ? { id: r.workspaceId, name: r.workspaceName ?? '' } : null,
        runnerId: r.runnerId,
        taskId: r.taskId,
        taskTitle: r.taskTitle,
        lastTurnAt: r.lastTurnAt,
        listedAt: r.listedAt,
        createdAt: r.createdAt,
        completedAt: r.completedAt,
        archivedAt: r.archivedAt,
        deletedAt: r.deletedAt,
        endReason: r.endReason,
        matchField: r.matchField,
        // Collapse the whitespace a snippet cut out of a markdown reply is full of, so the palette
        // row reads as one line instead of an accordion of blank space. This is also why no match
        // offset is carried: collapsing shifts every position, so clients locate the query inside
        // the finished snippet instead.
        snippet: r.snippet ? r.snippet.replace(/\s+/g, ' ').trim() : null,
      })),
      ...phases.get(r.id),
      ...background.get(r.id),
    }));
    // Recents returns everything it has, so what it returned IS the total; a search carries the
    // pre-quota count out on every row.
    return { hits, total: norm ? (rows[0]?.total ?? 0) : hits.length };
  }

  /**
   * Per-workspace tallies over the Open list. `active` remains the admitted-work/fast-poll signal
   * (queued + dispatched); `running` is deliberately narrower and matches the Session list's blue
   * spinner: a dispatched turn, a self-driven engine turn, or a parked parent with a sub-agent
   * still working. Keeping both prevents queued-only workspaces from falsely looking as though the
   * model is already running. `jobs` and `stalledJobs` are neither: sessions with a background job
   * in flight, which is executing however quiet the job is (common/session-working.ts), split by the
   * one flag beside it — `stalledJobs` when every job has produced nothing for a while
   * (`bgJobsStalled`), `jobs` otherwise. The rail draws `jobs` as its own quieter mark: real work the
   * workspace can be doing with nobody generating in it, and the one thing `running` deliberately
   * does not cover; a stalled job is still counted, as `stalledJobs`, so a surface can say "no output
   * for a while" rather than either hiding the work or vouching for a job that may be hung.
   * `needsYou` (a person owes the session an answer — pending approvals, live background-job or sub-agent
   * cards, or owner decisions other than `START_REQUEST`, matching iOS `NeedsYouLogic.isCounted`) is returned
   * separately, and a session it counts is in none of `running`, `jobs` or `stalledJobs`:
   * the Session list draws that row with the waiting glyph, not the spinner or the breathing
   * terminal, and the expanded sidebar shows its activity dot beside the count — where a turn
   * blocked on you would otherwise light the dot for work that is not moving.
   * `diskHeld` is the queued sessions Keep Free holds (queuedReason `disk_below_floor`, the list's own CASE): the
   * row's amber folder badge, while low disk costs a session its start (board docs/mocks/workspace-disk-low-mark, B).
   * A held session is also in `active`, as every queued one is.
   * `capacityHeld` is the queued sessions a full runner holds (queuedReason `runner_at_capacity`, the same CASE): the
   * row's waiting clock, shown while nothing in the workspace runs (board docs/mocks/queue-on-folder-and-workspace).
   * `queued` is every queued turn in the workspace (any reason, plain Queued included): the same clock when no
   * capacity gate names the wait.
   * `sandboxQueued` is the parked sessions whose sandboxes are all waiting for room (sandboxQueuedSessions): the row
   * that reads "Sandbox waiting for room". A parked session has no queued turn, so it is never also in `queued`; the
   * list header's `N waiting` chip is the two added up, every row drawn with the waiting clock.
   * Sessions with no workspace belong to no row and are skipped.
   */
  async workspaceSessionCounts(reader: WorkReader) {
    const { ownerId } = viewerFrom(reader);
    const open = {
      ...seenWhere(reader, 'session'),
      completedAt: null,
      archivedAt: null,
      deletedAt: null,
      workspaceId: { not: null },
      // LS6: a landing in flight is not a conversation waiting on anybody, and its AWAITING_INPUT
      // means only that its subject is open. It counts in no workspace tally.
      sessionKind: SESSION_KIND_CONVERSATION,
      // Agent-First Landing §10.2: internal POLICY_GATE and LANDING_VERIFIER sessions count in no flat tally.
      openedBy: { notIn: [...LANDING_INTERNAL_OPENED_BY] as string[] },
      // Nor does a scheduled task's run, which is in no list (docs/scheduled-tasks-design.md §7.4).
      runSource: { notIn: [SessionRunSource.SCHEDULE, SessionRunSource.SCHEDULE_CHANGE] as SessionRunSource[] },
      // Nor a wiki chat, which is in no session list either (listShape).
      wikiChatSpaceId: null,
    } as const;
    const [active, queued, tallies, diskHeld, capacityHeld, sandboxQueued] = await Promise.all([
      this.prisma.session.groupBy({
        by: ['workspaceId'],
        where: { ...open, ...turnStateFilter(['QUEUED', 'IN_FLIGHT']) },
        _count: { _all: true },
      }),
      this.prisma.session.groupBy({
        by: ['workspaceId'],
        where: { ...open, ...turnStateFilter(['QUEUED']) },
        _count: { _all: true },
      }),
      this.sessionTallies(reader, open),
      this.diskHeldWorkspaces(open),
      this.capacityHeldSessions(open),
      this.sandboxQueuedParkedSessions(open),
    ]);
    const counts = new Map<
      string,
      {
        workspaceId: string; active: number; running: number; jobs: number; stalledJobs: number; needsYou: number;
        diskHeld: number; capacityHeld: number; queued: number; sandboxQueued: number;
      }
    >();
    const row = (workspaceId: string) => {
      const existing = counts.get(workspaceId);
      if (existing) return existing;
      const fresh = {
        workspaceId, active: 0, running: 0, jobs: 0, stalledJobs: 0, needsYou: 0, diskHeld: 0, capacityHeld: 0, queued: 0, sandboxQueued: 0,
      };
      counts.set(workspaceId, fresh);
      return fresh;
    };
    for (const session of active) {
      if (session.workspaceId) row(session.workspaceId).active = session._count._all;
    }
    for (const session of queued) {
      if (session.workspaceId) row(session.workspaceId).queued = session._count._all;
    }
    for (const workspaceId of tallies.needsYou.values()) row(workspaceId).needsYou += 1;
    for (const session of tallies.running) row(session.workspaceId).running += 1;
    for (const session of tallies.jobs) {
      if (session.stalled) row(session.workspaceId).stalledJobs += 1;
      else row(session.workspaceId).jobs += 1;
    }
    for (const { workspaceId } of diskHeld) row(workspaceId).diskHeld += 1;
    for (const { workspaceId } of capacityHeld) row(workspaceId).capacityHeld += 1;
    for (const { workspaceId } of sandboxQueued) row(workspaceId).sandboxQueued += 1;
    return [...counts.values()];
  }

  /**
   * One row per parked session `open` selects whose sandboxes are all waiting for room, with its workspace: the rows
   * the list draws as "Sandbox waiting for room" (sandboxQueuedSessions, read beside an IDLE phase only). The
   * candidates are the parked sessions with a queued sandbox, a handful at most.
   */
  private async sandboxQueuedParkedSessions(open: Prisma.SessionWhereInput): Promise<Array<{ id: string; workspaceId: string }>> {
    const candidates = await this.prisma.session.findMany({
      where: { ...open, ...turnStateFilter([null]), runningManagedSandboxes: { some: { state: 'QUEUED' } } },
      select: { id: true, workspaceId: true },
    });
    if (candidates.length === 0) return [];
    const queued = await sandboxQueuedSessions(this.prisma, candidates.map((c) => c.id));
    return candidates.flatMap((c) => (c.workspaceId && queued.has(c.id) ? [{ id: c.id, workspaceId: c.workspaceId }] : []));
  }

  /**
   * One row per session `open` selects that a full runner holds, with its workspace: the queued ones whose reason, by
   * the list's own CASE (queuedReasonSql), is runner_at_capacity. A run or batch limit is the project's to show, not
   * the machine's, so those are left out. Queued sessions are a handful, so this stays a lookup.
   */
  private async capacityHeldSessions(open: Prisma.SessionWhereInput): Promise<Array<{ id: string; workspaceId: string }>> {
    const candidates = await this.prisma.session.findMany({
      where: { ...open, ...turnStateFilter(['QUEUED']), cancelRequestedAt: null },
      select: { id: true },
    });
    if (candidates.length === 0) return [];
    const ids = candidates.map((c) => c.id);
    return this.prisma.$queryRaw<Array<{ id: string; workspaceId: string }>>(Prisma.sql`
      SELECT s.id::text AS id, s.workspace_id::text AS "workspaceId"
        FROM "session" s
        LEFT JOIN runner r ON r.id = s.assigned_runner_id
       WHERE s.id = ANY(${ids}::uuid[])
         AND ${queuedReasonSql()} = 'runner_at_capacity'`);
  }

  /**
   * One row per session `open` selects that Keep Free holds, with its workspace. Only a queued session that has never
   * run can be held (common/runner-disk-gate.ts), so those are the candidates, a handful at most; the list's own CASE
   * (queuedReasonSql) then says which of them it names disk_below_floor, so a gate ranked above it (an offline runner,
   * a clone) leaves the row unbadged exactly where the list says something else.
   */
  private async diskHeldWorkspaces(open: Prisma.SessionWhereInput): Promise<Array<{ workspaceId: string }>> {
    const candidates = await this.prisma.session.findMany({
      where: { ...open, ...turnStateFilter(['QUEUED']), startedAt: null, cancelRequestedAt: null },
      select: { id: true },
    });
    if (candidates.length === 0) return [];
    const ids = candidates.map((c) => c.id);
    return this.prisma.$queryRaw<Array<{ workspaceId: string }>>(Prisma.sql`
      SELECT s.workspace_id::text AS "workspaceId"
        FROM "session" s
        LEFT JOIN runner r ON r.id = s.assigned_runner_id
       WHERE s.id = ANY(${ids}::uuid[])
         AND ${queuedReasonSql()} = ${RUNNER_DISK_BELOW_FLOOR}`);
  }

  /**
   * Which of the sessions `open` selects `workspaceSessionCounts` counts, and as what: `needsYou` (by id,
   * with its workspace), `running`, and `jobs` (with whether every job has gone quiet). A session counted
   * as needing you is in neither of the others. `GET /sessions/listing` groups the same sets by folder, so
   * a folder row, the sidebar's workspace row and the row glyphs cannot say two things.
   */
  private async sessionTallies(
    reader: WorkReader,
    open: Prisma.SessionWhereInput,
    /** The owner decisions of the sessions the caller tallies at least, when it already read them. */
    signals?: readonly OwnerDecisionSignal[],
  ) {
    const [running, jobs, blocked, jobCards] = await Promise.all([
      // Rows rather than a `groupBy`, so a session that needs you can be taken back out by id.
      // These are the sessions in flight right now — a handful even for a busy account.
      this.prisma.session.findMany({
        // Executing, background jobs aside (they are the third tally): common/session-working.ts.
        where: { ...open, ...SESSION_EXECUTING_EXCEPT_BG_JOB_WHERE },
        select: { id: true, workspaceId: true },
      }),
      // The third tally, and the only one that is neither "the model is generating" nor "somebody
      // is being asked": sessions with a background JOB in flight (Session.runningBgJobs — a
      // `bg_run` that will end, never a `service` left up). The workspace rail draws it as a
      // quieter mark than the working dot, because it answers the question the rail was silent
      // about: a workspace can be doing real work with nobody generating in it.
      //
      // Every job counts as executing; whether its session's jobs have all gone quiet
      // (bgJobsStalled) only decides which of `jobs` and `stalledJobs` it lands in. That verdict is a
      // fact about `now`, so it can't be a WHERE clause and it isn't a stored answer — hence rows,
      // not a groupBy. The candidate set is the sessions with any job in flight at all, which is a
      // handful even for a busy account, and the rule applied here is the same one the session
      // payload and the task carrier read.
      this.prisma.session.findMany({
        where: { ...open, ...SESSION_RUNNING_BG_JOB_WHERE },
        select: { id: true, workspaceId: true, runningBgJobs: true, runningBgJobActivity: true },
      }),
      // Only the blocked rows come back (a handful at most), so this stays a lookup, not a scan
      // of the whole list. This one counts prompts a human has to answer, which a self-driven
      // turn raises just as well — and those sit at AWAITING_INPUT for the whole turn.
      this.prisma.session.findMany({
        where: { ...open, ...GENERATING_SESSION_FILTER, approvals: { some: { status: 'PENDING' } } },
        select: { id: true, taskId: true, workspaceId: true, approvals: { where: { status: 'PENDING' }, select: { id: true, toolName: true } } },
      }),
      // The second kind of card a person still has to answer, and the one the query above cannot
      // see: a card that names the runner-hosted job reading it (approval.background_job_id,
      // migration 0291) is a question while that process is up, whatever the conversation is
      // doing — and a job may file one while no turn is in flight at all, which is the ordinary
      // shape of a watch that decides an hour later. Candidate set: the sessions with any shell
      // up, because only those can hold one, which keeps this a lookup too; the membership test
      // inside is the same fact `abandoned-approvals.ts` collects on, read by the same predicate.
      this.prisma.session.findMany({
        where: { ...open, runningBgShells: { isEmpty: false } },
        select: {
          id: true,
          workspaceId: true,
          runningBgShells: true,
          approvals: {
            where: { status: 'PENDING', backgroundJobId: { not: null } },
            select: { id: true, toolName: true, backgroundJobId: true },
          },
        },
      }),
    ]);
    // The other half of "needs you": decisions only the account owner can take, waiting on the
    // conversation they are asked on. Not an `Approval` row and deliberately never one — see
    // `owner-decision-signal.ts` for why the door refuses to use that table and why COUNTING one is
    // a different question. It is not behind `GENERATING_SESSION_FILTER` either: an unanswered
    // decision outlives the turn that delivered its card, which is exactly the state in which the
    // badge was dark while somebody was waiting.
    //
    // A project ready to start is not one of them here. Its row still says "Ready to start", but
    // nothing is blocked on the start and the owner makes it when they choose, so it lights no
    // tally — the clients' bar leaves the same row out (`SessionGrouping.countsOnlyAStart`), and the
    // APNs badge never counted it.
    const decisions = (signals ?? await readOwnerDecisionSignals(this.prisma, reader))
      .filter((signal) => signal.kind !== 'START_REQUEST');
    const awaitingDecision =
      decisions.length === 0
        ? []
        : await this.prisma.session.findMany({
            where: { ...open, id: { in: decisions.map((signal) => signal.sessionId) } },
            select: { id: true, workspaceId: true },
          });
    // One conversation is one row of this tally however many things are waiting on it: the number
    // is "sessions that need you", and a coordinator blocked on a tool call while a proposal is
    // also unanswered is still one place to go.
    const needsYou = new Map<string, string>();
    const visibleBlocked = [];
    for (const session of blocked) {
      if (!session.taskId || (await visibleQuestions(this.prisma, session.approvals)).length) visibleBlocked.push(session);
    }
    for (const session of [...visibleBlocked, ...awaitingDecision]) {
      if (!session.workspaceId || needsYou.has(session.id)) continue;
      needsYou.set(session.id, session.workspaceId);
    }
    // The job cards from the query above, on the same one-row-per-conversation rule: a session
    // already lit by a blocked turn is not lit twice by the card a job filed beside it.
    for (const session of jobCards) {
      if (!session.workspaceId || needsYou.has(session.id)) continue;
      if (!(await visibleQuestions(this.prisma, session.approvals)).some((a) => readByLiveBackgroundJob(a, session.runningBgShells))) continue;
      needsYou.set(session.id, session.workspaceId);
    }
    // And the cards a running SubAgent asked (docs/subagent-design.md §5.3): its child engine reads them
    // while the parent sits idle, so a background SubAgent waiting on a person lights its row the same way.
    const withSubagents = await this.prisma.session.findMany({
      where: {
        ...open,
        // `open` says it already; said here too, where the session-kind census reads this scan.
        sessionKind: SESSION_KIND_CONVERSATION,
        runningSubagents: { isEmpty: false },
        approvals: { some: { status: 'PENDING', subagentRunId: { not: null } } },
      },
      select: {
        id: true,
        workspaceId: true,
        approvals: { where: { status: 'PENDING', subagentRunId: { not: null } }, select: { id: true, toolName: true, subagentRunId: true } },
      },
    });
    const subagentCards = await visibleQuestions(this.prisma, await runningSubagentCards(
      this.prisma,
      withSubagents.flatMap((w) => (w.approvals ?? []).map((card) => ({ ...card, sessionId: w.id }))),
    ));
    for (const session of withSubagents) {
      if (!session.workspaceId || needsYou.has(session.id)) continue;
      if (!subagentCards.some((card) => card.sessionId === session.id)) continue;
      needsYou.set(session.id, session.workspaceId);
    }
    // The activity tallies, after `needsYou` because a session counted there is counted only there
    // (see the doc above).
    const runningHere: Array<{ id: string; workspaceId: string }> = [];
    for (const session of running) {
      if (!session.workspaceId || needsYou.has(session.id)) continue;
      runningHere.push({ id: session.id, workspaceId: session.workspaceId });
    }
    // One session is one row of these tallies however many jobs it has in flight, as it has always
    // been. A session whose jobs have ALL gone quiet is still executing and is counted, as
    // `stalledJobs`, so the rail's breathing mark stops where nothing is moving without the work
    // disappearing. `undefined` for a job nobody has reported progress on is not quiet — see
    // BgJobActivity.
    const nowMs = Date.now();
    const jobsHere: Array<{ id: string; workspaceId: string; stalled: boolean }> = [];
    for (const session of jobs) {
      if (!session.workspaceId || needsYou.has(session.id)) continue;
      jobsHere.push({ id: session.id, workspaceId: session.workspaceId, stalled: bgJobsStalled(session, nowMs) });
    }
    return { needsYou, running: runningHere, jobs: jobsHere };
  }

  /** The Open list's data version; see open-list-version.ts. Only the flat list reads it, for the
   *  plain read's 304 and `listOpenSince`'s empty delta — a project read is built every time (see
   *  the controller's list handler). */
  async openListVersion(reader: WorkReader): Promise<string> {
    const viewer = viewerFrom(reader);
    return this.versionFor(viewer, await readOpenListVersion(this.prisma, viewer.ownerId, Date.now()));
  }

  /** The account's data version as one member's list has it: two members of a team hold two lists. */
  private versionFor(viewer: WorkViewer, version: string): string {
    return seesAll(viewer) ? version : shortHash([version, viewerKey(viewer)]);
  }

  /**
   * `list`'s answer for the flat Open list, built once for every read that asks for it at the same
   * data version with the same filters: a change hints every device of the account at once
   * (`sessions.list_changed`), and each of them reads. Reads that arrive while the build is in flight
   * await it; for OPEN_LIST_BUILD_KEEP_MS after it finished they are answered from it. A version is
   * read before the list it stands beside is built, so these rows can only be newer than the version
   * every reader of them read, never older: a reader is never handed a list that lags what it asked
   * for. A failed build is forgotten at once. Each reader gets its own copy, because the response
   * interceptors rewrite ids in place, per request.
   */
  private async sharedOpenList<T>(key: string, build: () => Promise<T>): Promise<T> {
    return structuredClone(await this.sharedBuild(key, build));
  }

  /** `sharedOpenList`'s build itself, the one value every reader of it holds: read from, never written to or sent. */
  private async sharedBuild<T>(key: string, build: () => Promise<T>): Promise<T> {
    const now = Date.now();
    for (const [k, entry] of this.openListBuilds) {
      if (now - entry.builtAt >= OPEN_LIST_BUILD_KEEP_MS) this.openListBuilds.delete(k);
    }
    let entry = this.openListBuilds.get(key);
    if (!entry) {
      const fresh = { builtAt: Number.POSITIVE_INFINITY, rows: build() };
      fresh.rows.then(
        () => { fresh.builtAt = Date.now(); },
        () => { if (this.openListBuilds.get(key) === fresh) this.openListBuilds.delete(key); },
      );
      this.openListBuilds.set(key, fresh);
      entry = fresh;
    }
    return (await entry.rows) as T;
  }

  /**
   * `list`'s answer for a list no version shares (Completed, Trash, All, a project's or the
   * Scheduled runs folder's), read at most once at a time for the same owner and filters. A reader
   * that arrives while a read runs is answered by the one that starts after it ends, which every
   * reader arriving meanwhile shares: a read that began before a reader asked could miss a write it
   * made just before asking, one that begins after cannot. So one running read and one waiting read
   * at most, however many reads arrive. Without this a client re-asking for a big Completed list
   * faster than it is built stacked one whole read per request: on 2026-12-13 a Mac re-read a
   * ~14,000-session list ~1,700 times an hour, the reads held the database pool, the process ran out
   * of heap every ~6 minutes, and every interactive transaction on the server failed to start
   * ("Unable to start a transaction in the given time", ~600 an hour). A failed read fails the
   * readers sharing it and is not kept. Each reader gets its own copy, as in `sharedOpenList`.
   */
  private async coalescedList<T>(key: string, read: () => Promise<T>): Promise<T> {
    const current = this.listReads.get(key);
    let entry: { started: boolean; rows: Promise<unknown> };
    if (current && !current.started) {
      entry = current;
    } else {
      const fresh = { started: false, rows: Promise.resolve<unknown>(undefined) };
      const begin = () => { fresh.started = true; return read(); };
      fresh.rows = current ? current.rows.then(begin, begin) : begin();
      const forget = () => { if (this.listReads.get(key) === fresh) this.listReads.delete(key); };
      fresh.rows.then(forget, forget);
      this.listReads.set(key, fresh);
      entry = fresh;
    }
    return structuredClone((await entry.rows) as T);
  }

  /** The query `list` reads for these filters: the view it resolved to, and the row query's parts. */
  private listShape(
    ownerId: string,
    filters: {
      runnerId?: string;
      workspaceId?: string;
      tagId?: string;
      projectId?: string;
      /** Return the project's LANDING sessions too (contract §2.9 LS6). Only the `projectId`
       *  read honours it; every flat list stays conversations. */
      includeLanding?: boolean;
      /** The workspaces a token confined to them may see (`workspaceConfinement`). */
      confinedTo?: readonly string[];
      view?: 'open' | 'completed' | 'all' | 'trash' | 'active' | 'archived' | 'deleted' | 'system';
      limit?: number;
      /** A workspace's Scheduled runs folder: its scheduled runs' sessions alone, which every other read leaves out. */
      scheduled?: boolean;
    },
  ) {
    // Open = neither completed nor deleted; Completed = completed but not deleted;
    // All = Open and Completed together (not deleted); Trash = deleted, regardless of completion state. Legacy view names remain aliases.
    // `system` is a removed scope retained only for installed older clients; explicitly
    // return no rows so it can never fall through and duplicate Open.
    const view =
      filters.view === 'active'
        ? 'open'
        : filters.view === 'archived'
          ? 'completed'
          : filters.view === 'deleted'
            ? 'trash'
            : (filters.view ?? 'open');
    // LS6: a landing container is in no flat list. It is listed only by the project grouping's
    // read — the one that names a project and asks for it — so the page can draw its Landings
    // group without every other list (and every older client) growing a row it cannot place.
    // Trash never takes one: a LANDING row cannot be trashed.
    const includeLanding = filters.includeLanding === true && filters.projectId !== undefined;
    const kindAllowed = includeLanding && view !== 'trash' && view !== 'system'
      ? Prisma.sql`(s.kind = 'CONVERSATION' OR s.kind = 'LANDING')`
      : Prisma.sql`s.kind = 'CONVERSATION' AND s.opened_by NOT IN ('POLICY_GATE', 'LANDING_VERIFIER')`;
    const visibility: Prisma.Sql =
      view === 'trash'
        ? Prisma.sql`s.deleted_at IS NOT NULL AND s.kind = 'CONVERSATION' AND s.opened_by NOT IN ('POLICY_GATE', 'LANDING_VERIFIER')`
        : view === 'system'
          ? Prisma.sql`FALSE`
          : view === 'completed'
            ? Prisma.sql`COALESCE(s.completed_at, s.archived_at) IS NOT NULL AND s.deleted_at IS NULL AND (${kindAllowed})`
            : view === 'all'
              ? Prisma.sql`s.deleted_at IS NULL AND (${kindAllowed})`
              : Prisma.sql`COALESCE(s.completed_at, s.archived_at) IS NULL AND s.deleted_at IS NULL AND (${kindAllowed})`;
    const runnerFilter = filters.runnerId
      ? Prisma.sql`AND s.assigned_runner_id = ${filters.runnerId}::uuid`
      : Prisma.empty;
    // The web console's session column is one workspace's conversation list, so it scopes the
    // query rather than filtering a runner-wide list client-side — otherwise a page of rows
    // could be all *other* workspaces' sessions and read as an empty (or stalled) list.
    const workspaceFilter = filters.workspaceId
      ? Prisma.sql`AND s.workspace_id = ${filters.workspaceId}::uuid`
      : Prisma.empty;
    const confinedFilter = filters.confinedTo
      ? Prisma.sql`AND s.workspace_id = ANY(${[...filters.confinedTo]}::uuid[])`
      : Prisma.empty;
    // Same reasoning for the list's tag filter: narrowing a page client-side can leave too few
    // rows to fill (or scroll) the column while the matches sit in pages nobody asked for.
    const tagFilter = filters.tagId
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM session_tag_link stl
          WHERE stl.session_id = s.id AND stl.tag_id = ${filters.tagId}::uuid
        )`
      : Prisma.empty;
    const projectFilter = filters.projectId
      ? Prisma.sql`AND EXISTS (
          SELECT 1 FROM project p
          WHERE p.id = ${filters.projectId}::uuid AND p.owner_id = ${ownerId}::uuid
        )
        AND ${sessionInProjectSql('s', filters.projectId)}`
      : Prisma.empty;
    // Paging is opt-in: a caller that omits `limit` (the native clients, any older web build)
    // still gets the whole list, so this can only ever shrink a response.
    const pageLimit =
      typeof filters.limit === 'number' && Number.isFinite(filters.limit) && filters.limit > 0
        ? Prisma.sql`LIMIT ${Math.floor(filters.limit)}::int`
        : Prisma.empty;
    // Completed orders by when the session was completed
    // (completed_at, newest first) — not by last activity — and deliberately ignores
    // pinning, which is an Open-list affordance. Every other view floats pinned
    // sessions to the top and orders by `listed_at` (migration 1490, session-listed-at.ts): the
    // clock that moves only when the session changes for its owner, not with every event.
    // The clients sort on the same key, read as created_at where an older server left it NULL.
    // With `limit` that is not cosmetic: a differently ordered page would cut exactly
    // the rows the client then floats to the top.
    const orderBy: Prisma.Sql =
      view === 'completed'
        ? Prisma.sql`COALESCE(s.completed_at, s.archived_at) DESC NULLS LAST, s.created_at DESC`
        : Prisma.sql`(s.pinned_at IS NOT NULL) DESC, COALESCE(s.listed_at, s.created_at) DESC, s.created_at DESC`;
    // An Ask (migration 0850) is in no session list: it is listed under /help → Your questions (help/help-ask.ts).
    return { view, query: {
      scope: Prisma.sql`AND s.help_ask IS NULL ${runnerFilter} ${workspaceFilter} ${confinedFilter} ${tagFilter} ${projectFilter}`,
      // A scheduled task's run is listed only in its workspace's Scheduled runs folder (`scheduled`), never among
      // a workspace's own sessions (docs/scheduled-tasks-design.md §7.4): every other view, folder and project read,
      // and the delta that reads this, leave it out. `listRowsByIds` names its sessions: a link card to a run is by id.
      // A schedule's change conversation (§8.2) is in no list at all: it is reached from its schedule.
      // Nor is a wiki chat (`wiki_chat_space_id`): it is listed beside its space's wiki, and opened from there.
      visibility: view === 'system'
        ? visibility
        : filters.scheduled
          // Not a try that ended before its first turn reached the engine (board scheduled-run-not-started, owner's
          // C1): it did nothing to read, and the run it tried for is reached from the schedule's history and from
          // the card on the session that started it. A try still waiting for a slot is listed.
          ? Prisma.sql`(${visibility}) AND s.run_source = 'SCHEDULE'
              AND NOT (
                s.finished_at IS NOT NULL
                AND s.num_turns = 0
                AND NOT EXISTS (
                  SELECT 1 FROM conversation_turn ct
                   WHERE ct.session_id = s.id
                     -- openingTurnKey(s.id): the run's first turn.
                     AND ct.client_turn_id = 'initial-' || s.id::text
                     AND ct.delivered_at IS NOT NULL
                )
              )`
          : Prisma.sql`(${visibility}) AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE') AND s.wiki_chat_space_id IS NULL`,
      orderBy,
      pageLimit,
    } };
  }

  async list(
    reader: WorkReader,
    filters: {
      runnerId?: string;
      workspaceId?: string;
      tagId?: string;
      projectId?: string;
      /** Return the project's LANDING sessions too (contract §2.9 LS6). Only the `projectId`
       *  read honours it; every flat list stays conversations. */
      includeLanding?: boolean;
      /** The workspaces a token confined to them may see (`workspaceConfinement`). */
      confinedTo?: readonly string[];
      view?: 'open' | 'completed' | 'all' | 'trash' | 'active' | 'archived' | 'deleted' | 'system';
      limit?: number;
      /** A workspace's Scheduled runs folder: its scheduled runs' sessions alone, which every other read leaves out. */
      scheduled?: boolean;
    },
    /** The Open list's data version the caller read for this list (`openListVersion`). Given, a flat
     *  Open read is shared with every other read of the same version and filters (`sharedOpenList`). */
    version?: string,
  ) {
    const viewer = viewerFrom(reader);
    const { view, query } = this.listShape(viewer.ownerId, filters);
    if (version === undefined || view !== 'open' || filters.projectId !== undefined || filters.scheduled) {
      return this.coalescedList(JSON.stringify([
        viewerKey(viewer), view, filters.runnerId ?? null, filters.workspaceId ?? null, filters.tagId ?? null,
        filters.projectId ?? null, filters.includeLanding ?? null, filters.confinedTo ?? null,
        filters.limit ?? null, filters.scheduled ?? null,
      ]), () => this.listRows(viewer, query));
    }
    const limit = typeof filters.limit === 'number' && Number.isFinite(filters.limit) && filters.limit > 0
      ? Math.floor(filters.limit)
      : null;
    return (await this.sharedOpenBuild(viewer, filters, version, limit, query)).rows;
  }

  /**
   * One build of the flat Open list at `version`, shared by every read of it (`sharedOpenList`), the
   * plain read's and a `since=` read's alike. A whole list (no `limit`, which is what every `since=`
   * read asks for) is probed first (`openListProbe`), so the snapshot a `since=` read keeps of it can
   * carry each row's mark; the probe is read before the rows, so a mark can only lag its row.
   */
  private sharedOpenBuild(
    viewer: WorkViewer,
    filters: { runnerId?: string; workspaceId?: string; tagId?: string; confinedTo?: readonly string[] },
    version: string,
    limit: number | null,
    query: { scope: Prisma.Sql; visibility: Prisma.Sql; orderBy: Prisma.Sql; pageLimit: Prisma.Sql },
  ) {
    return this.sharedOpenList(JSON.stringify([
      viewerKey(viewer), version, filters.runnerId ?? null, filters.workspaceId ?? null, filters.tagId ?? null,
      filters.confinedTo ?? null, limit,
    ]), async () => {
      const probe = limit === null ? (await this.openListProbe(viewer, query)).rows : undefined;
      const rows = await this.listRows(viewer, query);
      const marks = new Map<string, string>();
      if (probe) {
        const tokens = new Map(probe.map((row) => [row.id, row.token]));
        for (const row of rows) {
          const token = tokens.get(row.id);
          if (token !== undefined) marks.set(row.id, `${token}/${shortHash(overlayOf(row))}`);
        }
      }
      return { rows, marks };
    });
  }

  /**
   * The Open list as a delta against the list the caller was last sent under `since` (see
   * open-list-delta.ts): only the rows that changed, the ids that left Open — finished, trashed or
   * deleted alike, since all the delta sees is that the row is no longer in the list — and the
   * order when it moved. A cursor this process does not hold is answered `full: true` with the
   * whole list. Every answer carries the cursor for the next read.
   */
  async listOpenSince(
    reader: WorkReader,
    filters: {
      runnerId?: string;
      workspaceId?: string;
      tagId?: string;
      projectId?: string;
      includeLanding?: boolean;
      confinedTo?: readonly string[];
    },
    since: string | undefined,
  ) {
    const viewer = viewerFrom(reader);
    const { ownerId } = viewer;
    // Whose snapshots these are: in a team, each member's.
    const holder = viewerKey(viewer);
    // A cursor is only valid for the list that produced it: the same filters with and without
    // landings are two different lists, and one's cursor must not be read as the other's.
    const scope = JSON.stringify([
      filters.runnerId ?? null, filters.workspaceId ?? null, filters.tagId ?? null, filters.projectId ?? null,
      filters.includeLanding === true, filters.confinedTo ?? null,
    ]);
    // The flat list is answered from its data version first, as its plain read's 304 is: if the
    // cursor's snapshot was built at the version that stands now, the caller already holds the list
    // as it reads now, so it gets an empty delta and nothing is built. The version is read before
    // the build, so the one kept beside the rows can only lag them: a write between the two costs
    // one more build, never an empty delta over a list that moved. Scoped to the cursor's filters,
    // it equals the ETag the plain read sends for them. A project read reads no version and is built
    // every time, as its plain read is: its rows are a few, and the LANDING rows of the
    // landing-aware one are not sources of the version.
    const parts = filters.projectId === undefined
      ? await readOpenListVersionParts(this.prisma, ownerId, Date.now())
      : undefined;
    const version = parts !== undefined
      ? openListEtag(this.versionFor(viewer, parts.version), {
          runnerId: filters.runnerId,
          workspaceId: filters.workspaceId,
          tagId: filters.tagId,
          projectId: filters.projectId,
          includeLanding: filters.includeLanding ? '1' : undefined,
          confinedTo: filters.confinedTo?.join(','),
        })
      : undefined;
    if (since && version !== undefined && this.openListDelta.unchanged(holder, scope, since, version)) {
      countOpenListSince('unchanged');
      return { full: false as const, upserts: [], removedIds: [], cursor: since };
    }
    // Why this read would be the whole list, read before the build: answering records the new cursor, which may
    // be `since` itself. A snapshot held here now but evicted while the rows were built still ends up `full`.
    const miss = since === undefined ? undefined : this.openListDelta.miss(holder, scope, since);
    // A runner's heartbeat restamps every row it hosts every 30 seconds; with a few runners that
    // alone would resend most of the list on most polls. The clients that read this delta draw
    // nothing from the raw timestamp — what it decides (the queue gate, capabilities) are fields of
    // their own and still count — so it is left out of what counts as a change, and a row sent
    // here may carry an older heartbeat than the plain list would.
    const fingerprint = (row: Awaited<ReturnType<SessionsService['listRows']>>[number]) =>
      row.assignedRunner ? { ...row, assignedRunner: { ...row.assignedRunner, lastHeartbeatAt: null } } : row;
    let delta;
    if (parts === undefined) {
      // A project read: built every time, as its plain read is.
      const rows = await this.list(viewer, { ...filters, view: 'open' });
      delta = this.openListDelta.answer(holder, scope, rows, since, fingerprint);
    } else {
      const { query } = this.listShape(ownerId, { ...filters, view: 'open' });
      const base = since ? this.openListDelta.base(holder, scope, since) : undefined;
      // The cursor's snapshot stands, but the account moved: when everything that moved is a source
      // found row by row, and nothing the probe cannot see moved, only the rows whose mark moved are
      // built (`openListFromBase`). Shared like a whole build, by every device on this cursor.
      if (base?.marks && base.marks.steady === parts.steady && openListMovesAreRowLocal(base.marks.epochs, parts.epochs)) {
        delta = await this.sharedOpenList(
          JSON.stringify(['since', holder, version, scope, since]),
          () => this.openListFromBase(viewer, scope, since!, base, query, parts, version, fingerprint),
        );
      } else {
        // A whole build, marked so that the next read can build only what moves: the same build
        // every read of this list at this version shares, the plain one's included.
        const built = await this.sharedOpenBuild(viewer, filters, this.versionFor(viewer, parts.version), null, query);
        // No overlay inputs: a shared build cannot say which deadlines its overlay was read after,
        // so the first read from its cursor reads every row's overlay again.
        delta = this.openListDelta.answer(
          holder, scope, built.rows, since, fingerprint, version,
          { epochs: parts.epochs, steady: parts.steady, overlayInputs: '', rows: built.marks },
        );
      }
    }
    if (since !== undefined) countOpenListSince(delta.full ? miss ?? 'full' : 'delta');
    if (delta.full) return delta;
    // Rows have their `id` rewritten to the public spelling on the way out; bare id lists are not
    // walked by that pass, so they are spelled here to match.
    return {
      ...delta,
      removedIds: delta.removedIds.map(uuidToBase62),
      ...(delta.order ? { order: delta.order.map(uuidToBase62) } : {}),
    };
  }

  /**
   * A `since=` read answered against its cursor's snapshot by building only the rows that moved.
   *
   * The probe reads every row of the list, but only what a row's mark is made of (its own row
   * version and the few values it reads from other tables), and `listOverlay` reads each row's
   * waiting cards and decisions by session id. A row is built when its mark differs from the one
   * the snapshot holds, when it is new to the list, or when it is queued or shows what holds its runner's
   * slots (both count other sessions and runners, which no mark of its own can see). Every other row keeps the hash the
   * snapshot holds: nothing it reads has moved since that snapshot's marks were read, and those were
   * read before its rows were built, so they can only lag the rows, never cover a write they miss.
   * With nothing moved in this list, nothing is built and the answer is an empty delta.
   */
  private async openListFromBase(
    viewer: WorkViewer,
    scope: string,
    since: string,
    base: OpenListBase,
    query: { scope: Prisma.Sql; visibility: Prisma.Sql; orderBy: Prisma.Sql; pageLimit: Prisma.Sql },
    parts: OpenListVersionParts,
    version: string | undefined,
    fingerprint: (row: Awaited<ReturnType<SessionsService['listRows']>>[number]) => unknown,
  ) {
    const { rows: probe, questions } = await this.openListProbe(viewer, query);
    const held = base.marks!;
    const tokenOf = (mark: string | undefined) => mark?.slice(0, mark.indexOf('/'));
    const overlayPartOf = (mark: string | undefined) => mark?.slice(mark.indexOf('/') + 1);
    const moved = new Set(probe
      .filter((row) => row.always || !base.hashes.has(row.id) || tokenOf(held.rows.get(row.id)) !== row.token)
      .map((row) => row.id));
    // A row's overlay is read again when something it reads may have moved: every row's, when any
    // source but a row's own moved, a deadline passed, or a question held with a coordinator moved
    // (`questions`: what decides whether it is held reads that coordinator's row and turn); otherwise
    // only the rows that moved, the rows something was already waiting on, and the coordinators',
    // whose decisions come from project tables. A row nothing waited on gains a card or a decision
    // only through a write of one of those sources, of its own row, or of the session that filed its
    // task: that one's evidence card is drawn on the run's row while it is in Trash
    // (ownerEvidenceCard), which the row's token carries (`filerTrashedAt`). A review turn queued again, or
    // withdrawn, moves the token of the filer's own row (`turns`).
    const overlayInputs = shortHash([parts.deadlinesPassed, questions]);
    const everyOverlay = held.overlayInputs !== overlayInputs || Object.keys({ ...held.epochs, ...parts.epochs })
      .some((source) => held.epochs[source] !== parts.epochs[source] && !OPEN_LIST_ROW_ONLY_SOURCES.has(source));
    const empty = emptyOverlayMark();
    const reread = everyOverlay
      ? probe
      : probe.filter((row) => moved.has(row.id) || row.coordinator || overlayPartOf(held.rows.get(row.id)) !== empty);
    const overlay = reread.length === 0 ? new Map<string, ListOverlay>() : await this.listOverlay(viewer, reread);
    const marks = new Map(probe.map((row) => [
      row.id,
      `${row.token}/${overlay.has(row.id) ? shortHash(overlay.get(row.id)) : overlayPartOf(held.rows.get(row.id))}`,
    ]));
    for (const row of probe) {
      if (!moved.has(row.id) && held.rows.get(row.id) !== marks.get(row.id)) moved.add(row.id);
    }
    const rebuilt = moved.size === 0 ? [] : await this.listRows(viewer, {
      ...query,
      scope: Prisma.sql`${query.scope} AND s.id = ANY(${[...moved]}::uuid[])`,
      pageLimit: Prisma.empty,
    }, overlay);
    // A row that moved and left the list between the probe and its build is gone: it is not listed.
    const built = new Set(rebuilt.map((row) => row.id));
    const left = new Set([...moved].filter((id) => !built.has(id)));
    const order = probe.map((row) => row.id).filter((id) => !left.has(id));
    return this.openListDelta.answerFrom(
      viewerKey(viewer), scope, since, base, order, rebuilt, fingerprint, version,
      { epochs: parts.epochs, steady: parts.steady, overlayInputs, rows: marks },
    );
  }

  /**
   * Every row of a list, read for what a `since=` read decides from without building it: the inputs
   * of `listOverlay`, and a token that moves whenever anything the row query reads for the row moves
   * (see OPEN_LIST_ROW_SOURCES). The token is the row's own version (ctid and xmin, which every write
   * of the row moves, a raw one included), the values it reads from its task, its context task and
   * its root, when the session that filed its evidence task was put in Trash, the turn in flight and how many evidence
   * reviews wait with it, the SubAgent title and how many of its jobs are fresh; and, from
   * a few reads over the account, the project each of its membership candidates names (title and
   * status), its workspace's name, model and effort, whether it waits on a watch, is shared or
   * has a guest, and how many of the tasks it created are running and queued (other sessions' rows
   * carry those, so its own version cannot see them move). A row whose token names something those reads did not return — or that is queued,
   * whose root is a landing, or that shows its runner's slots (`countsRunner`) — is built on every read (`always`).
   */
  private async openListProbe(
    viewer: WorkViewer,
    query: { scope: Prisma.Sql; visibility: Prisma.Sql; orderBy: Prisma.Sql },
  ): Promise<{ rows: OpenListProbeRow[]; questions: string }> {
    const o = Prisma.sql`${viewer.ownerId}::uuid`;
    type Probed = ListOverlayInput & {
      own: string;
      workspaceId: string | null;
      runningBgJobs: string[];
      runningBgJobActivity: Prisma.JsonValue;
      taskTitle: string | null;
      taskProjectId: string | null;
      contextProjectId: string | null;
      filerTrashedAt: Date | null;
      turns: Prisma.JsonValue;
      countsRunner: boolean;
      subagentTitle: string | null;
    };
    const rows = await this.prisma.$queryRaw<Probed[]>(Prisma.sql`${Prisma.raw(PREPARED_STATEMENT)}
      SELECT
        s.id, ${legacySessionStatusSql('s')} AS status,
        -- The turn state's columns, which isSessionGenerating reads (session-turn-state.ts).
        s.finished_at AS "finishedAt", s.turn_state AS "turnState",
        s.engine_turn_active AS "engineTurnActive",
        s.task_id AS "taskId",
        s.running_bg_shells AS "runningBgShells",
        cardinality(s.running_subagents)::int AS "runningSubagentCount",
        s.running_bg_jobs AS "runningBgJobs",
        s.running_bg_job_activity AS "runningBgJobActivity",
        s.workspace_id AS "workspaceId",
        s.ctid::text || ':' || s.xmin::text AS own,
        t.title AS "taskTitle",
        t.project_id AS "taskProjectId",
        ctx.project_id AS "contextProjectId",
        -- Where the evidence card of a task in no project is drawn (ownerEvidenceCard): in the session that filed
        -- it, or in this run while that session is in Trash. Its move there writes nothing of this row's. When, not whether:
        -- restored and trashed again around one read, it would look unmoved beside an overlay read in between.
        CASE WHEN t.project_id IS NULL AND t.completion_criterion = 'EVIDENCE_JUDGMENT' AND t.status IN ('OPEN', 'IN_PROGRESS') THEN (
          SELECT filer.deleted_at FROM session filer WHERE filer.id = t.creator_session_id
        ) END AS "filerTrashedAt",
        CASE WHEN ${sessionTurnStateSql('s')} IN ('IN_FLIGHT', 'QUEUED') THEN (
          -- And the evidence reviews it has not answered: while the newest is queued no card shows (reviewerHolds),
          -- and queueing or withdrawing one behind a running turn need not write this row.
          SELECT json_build_array(max(ct.delivered_at), count(*) FILTER (WHERE starts_with(ct.client_turn_id, ${EVIDENCE_REVIEW_TURN_KEY_PREFIX})))
            FROM conversation_turn ct
           WHERE ct.session_id = s.id AND ct.answered_at IS NULL
        ) END AS "turns",
        -- The row shows runningOverLimit or slotWait (listRows), which count the runner's other sessions.
        ((${sessionTurnStateSql('s')} = 'IN_FLIGHT' AND s.over_capacity_turn_id IS NOT NULL)
          OR s.engine_phase = 'waiting_for_slot') IS TRUE AS "countsRunner",
        CASE WHEN cardinality(s.running_subagents) > 0 THEN NULLIF(btrim(
          ${toolUseInputSql(Prisma.sql`s.id`, Prisma.sql`s.running_subagents[cardinality(s.running_subagents)]`)}->>'description'
        ), '') END AS "subagentTitle"
      FROM session s
      LEFT JOIN task t ON t.id = s.task_id
      LEFT JOIN task ctx ON ctx.id = s.context_task_id
      WHERE ${seenSql(viewer, 'session', 's')}
        ${query.scope}
        AND (${query.visibility})
      ORDER BY ${query.orderBy}
    `);
    const [account] = await this.prisma.$queryRaw<Array<{
      projects: Array<[string, string, string, string | null]> | null;
      wakes: Array<[string, string]> | null;
      workspaces: Array<[string, string, string | null, string | null]> | null;
      watching: string[] | null;
      shared: string[] | null;
      guests: string[] | null;
      sandboxes: Array<[string, boolean, boolean]> | null;
      questions: unknown;
    }>>(Prisma.sql`${Prisma.raw(PREPARED_STATEMENT)}
      SELECT
        (SELECT json_agg(json_build_array(p.id, p.title, p.status, p.coordinator_session_id))
           FROM project p WHERE p.owner_id = ${o}) AS projects,
        (SELECT json_agg(json_build_array(w.session_id, w.project_id))
           FROM project_coordinator_wake w JOIN project p ON p.id = w.project_id
          WHERE p.owner_id = ${o} AND w.status = 'SESSION_OPENED' AND w.session_id IS NOT NULL) AS wakes,
        (SELECT json_agg(json_build_array(a.id, a.name, a.model, a.effort))
           FROM workspace a WHERE a.owner_id = ${o}) AS workspaces,
        (SELECT json_agg(DISTINCT x.observer_session_id)
           FROM watch x
          WHERE x.owner_id = ${o} AND x.state = 'ACTIVE' AND x.action = 'RESUME_SESSION'
            AND x.observer_session_id IS NOT NULL) AS watching,
        (SELECT json_agg(DISTINCT sl.session_id)
           FROM share_link sl
          WHERE sl.owner_id = ${o} AND sl.session_id IS NOT NULL AND sl.revoked_at IS NULL
            AND (sl.expires_at IS NULL OR sl.expires_at > now())) AS shared,
        (SELECT json_agg(DISTINCT sg.session_id)
           FROM session_guest sg WHERE sg.owner_id = ${o} AND sg.removed_at IS NULL) AS guests,
        -- Each session's sandboxes as its row reads them: all of them waiting for room
        -- (sandboxQueuedSessions), and one that has not started yet (SANDBOX_ON_ITS_WAY).
        (SELECT json_agg(json_build_array(b.runs_for_session_id, b.queued, b.coming))
           FROM (SELECT ms.runs_for_session_id, bool_and(ms.state = 'QUEUED') AS queued,
                        bool_or(ms.state::text = ANY(${[...SANDBOX_ON_ITS_WAY_STATES]}::text[])) AS coming
                   FROM managed_sandbox ms
                  WHERE ms.account_id = ${o} AND ms.runs_for_session_id IS NOT NULL
                    AND ms.state = ANY(${SANDBOX_NOT_AT_REST}::managed_sandbox_state[])
                  GROUP BY ms.runs_for_session_id) b) AS sandboxes,
        -- What decides whether a pending question is held with its coordinator (questionHolds): the
        -- request, the recipient's row and the turn it was delivered in. Only an OPEN request can be
        -- held; one leaving OPEN is a session_request write, after which every overlay is read again.
        -- (Every index of session_request is partial on OPEN, which keeps this a scan of the few open.)
        (SELECT json_agg(json_build_array(r.id, r.reply_by, a.status, c.ctid::text || ':' || c.xmin::text,
                                          ct.status, ct.delivered_at) ORDER BY r.id)
           FROM session_request r
           LEFT JOIN approval a ON a.id = r.approval_id
           LEFT JOIN session c ON c.id = r.to_session_id
           LEFT JOIN conversation_turn ct ON ct.id = r.turn_id
          WHERE r.state = 'OPEN' AND r.kind = 'RUN_QUESTION' AND r.owner_id = ${o}) AS questions
    `);
    const projects = new Map((account.projects ?? []).map(([id, title, status]) => [id, [title, status]]));
    const coordinatorOf = new Map((account.projects ?? []).flatMap(([id, , , session]) => session ? [[session, id] as const] : []));
    const wakeOf = new Map((account.wakes ?? []).map(([session, project]) => [session, project]));
    const workspaces = new Map((account.workspaces ?? []).map(([id, name, model, effort]) => [id, [name, model, effort]]));
    const watching = new Set(account.watching ?? []);
    const shared = new Set(account.shared ?? []);
    const guests = new Set(account.guests ?? []);
    const sandboxes = new Map((account.sandboxes ?? []).map(([session, queued, coming]) => [session, [queued, coming]]));
    // What each row's task badge reads: its created tasks carried now, still open, and their tallies. Other sessions'
    // and tasks' rows, which the row's own version cannot see.
    const createdTasks = await readCreatedTasksActive(this.prisma, viewer, rows.map((row) => row.id));
    const standing = await this.standingOf(viewer, rows);
    const nowMs = Date.now();
    return { questions: shortHash(account.questions ?? null), rows: rows.map((row) => {
      let unknown = false;
      const project = (id: string | null | undefined) => {
        if (id == null) return null;
        const found = projects.get(id);
        if (!found) unknown = true;
        return [id, found];
      };
      const workspace = row.workspaceId == null ? null : workspaces.get(row.workspaceId);
      if (row.workspaceId != null && !workspace) unknown = true;
      const token = shortHash([
        row.own, row.taskTitle, row.filerTrashedAt, row.turns, row.subagentTitle,
        freshRunningBgJobs(row.runningBgJobs, row.runningBgJobActivity, nowMs).length,
        workspace,
        // Every project a direct membership candidate of the row can name.
        project(row.taskProjectId), project(row.contextProjectId),
        project(coordinatorOf.get(row.id)), project(wakeOf.get(row.id)),
        watching.has(row.id), shared.has(row.id), guests.has(row.id), sandboxes.get(row.id) ?? null,
        createdTasks.get(row.id) ?? null,
        // A task's or a project's visibility is its sessions' too, and is not in their own rows.
        standing.get(row.id)?.details ?? null,
      ]);
      return {
        id: row.id,
        status: row.status,
        finishedAt: row.finishedAt,
        turnState: row.turnState,
        engineTurnActive: row.engineTurnActive,
        taskId: row.taskId,
        runningBgShells: row.runningBgShells,
        runningSubagentCount: row.runningSubagentCount,
        token,
        always: unknown || row.status === 'PENDING' || row.countsRunner,
        coordinator: coordinatorOf.has(row.id),
      };
    }) };
  }

  /**
   * These sessions' list rows, for a reader that names sessions instead of browsing a view of them
   * (the link cards, `link-previews/`). The same query and the same mapping as `list`, so a row read
   * here cannot say something different from the row the list draws for the same session.
   *
   * Open and Completed alike; a session in Trash is not returned, and neither is one that is not
   * the reader's to see. No order is promised — key the result by `id`.
   */
  async listRowsByIds(reader: WorkReader, ids: readonly string[]) {
    if (ids.length === 0) return [];
    return this.listRows(reader, {
      scope: Prisma.sql`AND s.id = ANY(${[...ids]}::uuid[])`,
      visibility: Prisma.sql`s.deleted_at IS NULL`,
      orderBy: Prisma.sql`s.created_at DESC`,
      pageLimit: Prisma.empty,
    });
  }

  /**
   * Where each of these projects' rows goes in a workspace list, read for all of them at once
   * (`GET /sessions/project-placement`): each project's coordinator, Open or Completed, which decides
   * whether the project is a row in that workspace or its members are rows of their own (owner
   * 2026-11-07); the project's sessions in `view` that are waiting on the owner, in any workspace,
   * which the row's line names; and how many sessions in `view` the project has, its coordinator
   * counted, for the row's tooltip.
   *
   * The workspace list used to ask `GET /sessions?projectId=` for each project it showed, and again in
   * Completed for a coordinator the Open read did not find: some sixty reads for thirty projects on
   * every page load (2026-11-21). This is a fixed number of statements however many projects it names:
   * the projects, their members' overlay inputs, the overlay, and the rows of the coordinators and the
   * waiting members alone. A project's whole member list is still the per-project read's.
   *
   * Only the projects the reader sees are answered; an id that names none is left out of the answer.
   */
  async projectPlacement(
    reader: WorkReader,
    opts: { projectIds: readonly string[]; view: 'open' | 'completed' | 'all'; confinedTo?: readonly string[] },
  ): Promise<ProjectPlacement[]> {
    const requested = [...new Set(opts.projectIds)];
    if (requested.length === 0) return [];
    const { ownerId } = viewerFrom(reader);
    const projects = await this.prisma.$queryRaw<Array<{ id: string; coordinatorSessionId: string | null }>>(Prisma.sql`
      SELECT p.id, p.coordinator_session_id AS "coordinatorSessionId"
        FROM project p
       WHERE ${seenSql(reader, 'project', 'p')} AND p.id = ANY(${requested}::uuid[])
    `);
    if (projects.length === 0) return [];
    const ids = projects.map((project) => project.id);
    // The view's own rules, as the per-project read applies them: its lifecycle, conversations only, no
    // Ask, no scheduled run, and a confined token's workspaces.
    const { query } = this.listShape(ownerId, { view: opts.view, confinedTo: opts.confinedTo });
    const members = await this.prisma.$queryRaw<Array<ListOverlayInput & { projectId: string }>>(Prisma.sql`
      SELECT s.id, ${legacySessionStatusSql('s')} AS status, s.finished_at AS "finishedAt", s.turn_state AS "turnState",
             s.engine_turn_active AS "engineTurnActive",
             s.task_id AS "taskId",
             s.running_bg_shells AS "runningBgShells",
             cardinality(s.running_subagents)::int AS "runningSubagentCount",
             m.membership ->> 'projectId' AS "projectId"
        FROM session s
        CROSS JOIN LATERAL (SELECT ${sessionProjectMembershipSql('s')} AS membership) m
       WHERE ${seenSql(reader, 'session', 's')}
         ${query.scope}
         AND (${query.visibility})
         AND s.id = ANY(ARRAY(${projectsMembershipCandidatesSql(ids)}))
         AND (m.membership ->> 'projectId')::uuid = ANY(${ids}::uuid[])
    `);
    const overlay = members.length === 0 ? new Map<string, ListOverlay>() : await this.listOverlay(reader, members);
    const waiting = members.filter((member) => (overlay.get(member.id)?.pendingApprovals ?? 0) > 0);
    const coordinatorIds = projects.flatMap((project) => project.coordinatorSessionId ? [project.coordinatorSessionId] : []);
    const confined = opts.confinedTo
      ? Prisma.sql`AND s.workspace_id = ANY(${[...opts.confinedTo]}::uuid[])`
      : Prisma.empty;
    const shown = [...new Set([...coordinatorIds, ...waiting.map((member) => member.id)])];
    // A coordinator in either lifecycle, never one in Trash: what the per-project Open and Completed reads
    // found between them.
    const rows = shown.length === 0 ? [] : await this.listRows(reader, {
      scope: Prisma.sql`AND s.help_ask IS NULL ${confined} AND s.id = ANY(${shown}::uuid[])`,
      visibility: Prisma.sql`s.deleted_at IS NULL AND s.kind = 'CONVERSATION'`,
      orderBy: Prisma.sql`s.id`,
      pageLimit: Prisma.empty,
    }, overlay);
    const byId = new Map(rows.map((row) => [row.id, row]));
    const byProject = new Map(projects.map((project) => [project.id, project]));
    return requested.flatMap((projectId) => {
      const project = byProject.get(projectId);
      if (!project) return [];
      const found = project.coordinatorSessionId ? byId.get(project.coordinatorSessionId) : undefined;
      // The coordinator as its own rows say it: one that coordinates another project first is that one's.
      const coordinator = found?.projectMembership?.role === 'COORDINATOR'
        && found.projectMembership.projectId === projectId ? found : null;
      const own = members.filter((member) => member.projectId === projectId);
      return [{
        projectId,
        coordinator,
        waiting: waiting.flatMap((member) => member.projectId === projectId && byId.has(member.id) ? [byId.get(member.id)!] : []),
        sessionCount: new Set([...own.map((member) => member.id), ...(coordinator ? [coordinator.id] : [])]).size,
      }];
    });
  }

  /** A workspace's live folders, the ones its list files sessions in (a confined token's only in its workspaces). */
  private listingFolders(ownerId: string, workspaceId: string, confinedTo?: readonly string[]): Promise<ListingFolder[]> {
    const confined = confinedTo ? Prisma.sql`AND f.workspace_id = ANY(${[...confinedTo]}::uuid[])` : Prisma.empty;
    return this.prisma.$queryRaw<ListingFolder[]>(Prisma.sql`
      SELECT f.id, f.name FROM session_folder f
       WHERE f.owner_id = ${ownerId}::uuid AND f.workspace_id = ${workspaceId}::uuid ${confined}
       ORDER BY f.id`);
  }

  /**
   * What `GET /sessions/listing`'s ETag stands for: the Open list's data version, and which folders the workspace
   * has. A folder is no source of that version (nothing of a list row reads it), yet a new, empty one is a folder
   * row of its own here. `sessionListing` shares its build between the reads of one state.
   */
  async sessionListingState(
    reader: WorkReader,
    workspaceId: string,
    confinedTo?: readonly string[],
  ): Promise<{ version: string; folders: ListingFolder[]; folderMark: string }> {
    const [version, folders] = await Promise.all([
      this.openListVersion(reader),
      this.listingFolders(viewerFrom(reader).ownerId, workspaceId, confinedTo),
    ]);
    return { version, folders, folderMark: shortHash(folders.map((folder) => folder.id)) };
  }

  /**
   * `GET /sessions/listing` (docs/session-list-scale-design.md §3.2): one page of a workspace's list as
   * top-level entries, and on the first page of the workspace's own list its folder rows. The rules are in
   * session-listing.ts, over what `listingScope` reads; full rows are built only for the sessions and
   * coordinators the page shows.
   *
   * Given the `state` the caller read for its ETag, the scope is built once for every read at that state, whichever
   * folder, page or limit it asks for (`sharedBuild`): a change hints every tab of the account at once, and each reads
   * its list and every folder it has open. The tallies are a second such part, built only once a read needs them: a
   * folder's page of a workspace without projects needs none. The key names the folders too, by id and name: neither
   * moves the version, and folder rows are in name order. What a reader is sent is its own: every object of it is made
   * here, per read.
   */
  async sessionListing(
    reader: WorkReader,
    opts: {
      workspaceId: string;
      view: ListingView;
      folderId: string | null;
      limit: number;
      after: Parameters<typeof listingPage>[1];
      confinedTo?: readonly string[];
    },
    state?: { version: string; folders: readonly ListingFolder[] },
  ) {
    const viewer = viewerFrom(reader);
    const { ownerId } = viewer;
    const folders = state?.folders ?? await this.listingFolders(ownerId, opts.workspaceId, opts.confinedTo);
    const part = <T>(name: string, build: () => Promise<T>): Promise<T> => state
      ? this.sharedBuild(JSON.stringify([
        'listing', name, viewerKey(viewer), state.version, opts.workspaceId, opts.view, opts.confinedTo ?? null,
        folders.map((folder) => [folder.id, folder.name]),
      ]), build)
      : build();
    const { signals, decisions, ...scope } = await part('scope', () => this.listingScope(viewer, opts));
    const tallies = () => part('tallies', () => this.listingTallies(viewer, opts, scope.sessions, folders, signals));
    const listing = (activity: ListingActivity | null) => buildSessionListing({
      ...scope, folders, activity, view: opts.view, workspaceId: opts.workspaceId, folderId: opts.folderId,
    });
    // The folder rows read the tallies, and a project entry: whether a member it holds runs, or has a job moving.
    const tallied = (!opts.after && !opts.folderId && folders.length > 0) || scope.sessions.some((session) => session.projectId);
    let built = listing(tallied ? await tallies() : null);
    // A cursor written under the other order (the Completed view's switches on whether anything is held;
    // session-listing.ts) places nothing in this one: the list starts again, and says so with `restarted`,
    // carrying what a first page carries, so a client replaces the pages it holds rather than appending.
    const restarted = !!opts.after && opts.after.order !== built.order;
    const withFolders = !opts.folderId && (!opts.after || restarted);
    if (restarted && withFolders && folders.length > 0 && !tallied) built = listing(await tallies());
    const { page, next } = listingPage(built.entries, restarted ? null : opts.after, opts.limit, built.order);
    const shown = page.flatMap((entry) => entry.kind === 'session' ? [entry.id] : entry.coordinatorId ? [entry.coordinatorId] : []);
    const rowConfined = opts.confinedTo
      ? Prisma.sql`AND s.workspace_id = ANY(${[...opts.confinedTo]}::uuid[])`
      : Prisma.empty;
    const rows = shown.length === 0 ? [] : await this.listRows(reader, {
      scope: Prisma.sql`AND s.help_ask IS NULL ${rowConfined} AND s.id = ANY(${shown}::uuid[])`,
      visibility: Prisma.sql`s.deleted_at IS NULL AND s.kind = 'CONVERSATION'`,
      orderBy: Prisma.sql`s.id`,
      pageLimit: Prisma.empty,
    }, undefined, decisions ?? undefined);
    const byId = new Map(rows.map((row) => [row.id, row]));
    type Row = (typeof rows)[number];
    type Entry =
      | { kind: 'session'; session: Row }
      | { kind: 'project'; projectId: string; placedAt: Date; spokeAt: Date; memberCount: number; running: boolean; jobs: boolean;
          coordinator: Row | null };
    const entries = page.flatMap((entry): Entry[] => {
      if (entry.kind === 'session') {
        // Gone between the read that placed it and the one that built it (trashed, say): not listed.
        const session = byId.get(entry.id);
        return session ? [{ kind: 'session' as const, session }] : [];
      }
      return [{
        kind: 'project' as const,
        projectId: entry.id,
        placedAt: entry.placedAtDate,
        spokeAt: entry.spokeAtDate,
        memberCount: entry.memberCount,
        running: entry.running,
        jobs: entry.jobs,
        coordinator: entry.coordinatorId ? byId.get(entry.coordinatorId) ?? null : null,
      }];
    });
    return { ...(withFolders ? { folders: built.folders } : {}), entries, next, ...(restarted ? { restarted: true } : {}) };
  }

  /**
   * What every read of one workspace view takes, whichever folder or page it asks for: the scope's sessions, narrowly,
   * each with the project its membership names, and those projects' coordinators. In Open it also reads, for every
   * session of the scope, what its list row says that places it in the web's attention sections (`ListingRowFacts`):
   * the row query's status word, turn state and execution columns for its phase (`deriveSessionPhase`), and the
   * approval cards and owner decisions its `pendingApprovals` counts (`listOverlay`'s).
   *
   * The owner decisions are read once, for the scope's sessions and those coordinators, which are every session a page
   * of it can show: they answer the rows' facts, the tallies and the page's rows alike. Never for the whole account: a
   * settled project costs such a read statements of its own, whichever workspace it runs in. Completed reads none here
   * (its rows are in no section): both are null, and its tallies and each page read their own.
   *
   * Shared between reads, so nothing may change what it returns.
   */
  private async listingScope(
    reader: WorkReader,
    opts: { workspaceId: string; view: ListingView; confinedTo?: readonly string[] },
  ) {
    const { ownerId } = viewerFrom(reader);
    const { query } = this.listShape(ownerId, { workspaceId: opts.workspaceId, view: opts.view, confinedTo: opts.confinedTo });
    const scoped = await this.prisma.$queryRaw<ListingScoped[]>(Prisma.sql`
        SELECT s.id, s.folder_id AS "folderId", s.pinned_at AS "pinnedAt", s.listed_at AS "listedAt",
               s.created_at AS "createdAt", s.last_turn_at AS "lastTurnAt",
               s.title, s.updated_at AS "updatedAt",
               COALESCE(s.completed_at, s.archived_at) AS "completedAt",
               (${sessionProjectMembershipSql('s')} ->> 'projectId') AS "projectId",
               -- What the row's attention section reads (Open only): the words and facts readSessionPhaseFields
               -- and listOverlay read.
               ${legacySessionStatusSql('s')} AS status, ${sessionTurnStateSql('s')} AS "turnState",
               s.finished_at AS "finishedAt", s.engine_turn_active AS "engineTurnActive", s.task_id AS "taskId",
               s.running_bg_shells AS "runningBgShells", cardinality(s.running_subagents)::int AS "runningSubagentCount",
               s.running_subagents AS "runningSubagents", s.running_bg_jobs AS "runningBgJobs",
               s.retry_at AS "retryAt", s.last_turn_outcome AS "lastTurnOutcome", s.end_reason AS "endReason"
          FROM session s
         WHERE ${seenSql(reader, 'session', 's')}
           ${query.scope}
           AND (${query.visibility})
         ORDER BY (s.pinned_at IS NOT NULL) DESC, COALESCE(s.listed_at, s.created_at) DESC, s.created_at DESC, s.id`);
    const projectIds = [...new Set(scoped.flatMap((session) => session.projectId ? [session.projectId] : []))];
    const confined = opts.confinedTo
      ? Prisma.sql`AND c.workspace_id = ANY(${[...opts.confinedTo]}::uuid[])`
      : Prisma.empty;
    // Each project's coordinator as `projectPlacement` finds it: in either lifecycle, never in Trash, and
    // only while its own membership still names this project (one that coordinates another first is that one's).
    // The coordinator is read by its id inside a LATERAL, with OFFSET 0 so it stays one probe per project: as a
    // plain LEFT JOIN … ON with the membership in the condition, the planner hashed every session of the owner
    // and computed each one's membership (production, 2026-12-03: 180 ms a list, against 3 ms).
    const found = projectIds.length === 0 ? [] : await this.prisma.$queryRaw<
      Array<{ projectId: string; pausedAt: Date | null; pausedReason: string | null } & Partial<ListingCoordinator>>
    >(Prisma.sql`
        SELECT p.id AS "projectId", p.paused_at AS "pausedAt", p.paused_reason AS "pausedReason",
               c.id, c.workspace_id AS "workspaceId", c.folder_id AS "folderId",
               c.pinned_at AS "pinnedAt", c.created_at AS "createdAt"
          FROM project p
          LEFT JOIN LATERAL (
            SELECT c.id, c.workspace_id, c.folder_id, c.pinned_at, c.created_at
              FROM session c
             WHERE c.id = p.coordinator_session_id
               AND c.deleted_at IS NULL AND c.kind = 'CONVERSATION' AND c.help_ask IS NULL ${confined}
               AND (${sessionProjectMembershipSql('c')} ->> 'projectId')::uuid = p.id
            OFFSET 0
          ) c ON true
         WHERE p.owner_id = ${ownerId}::uuid AND p.id = ANY(${projectIds}::uuid[])`);
    const signals = opts.view === 'completed' ? null : await readOwnerDecisionSignals(this.prisma, reader, {
      sessionIds: [...new Set([...scoped.map((session) => session.id), ...found.flatMap((row) => row.id ? [row.id] : [])])],
    });
    const decisions = signals && ownerDecisionsBySession(signals);
    return {
      sessions: await this.listingRowFacts(opts.view, scoped, decisions ?? new Map()),
      coordinators: new Map(found.map((row) => [row.projectId, row.id ? row as ListingCoordinator : null])),
      pausedCoordinatorEnded: new Set(
        found.filter((row) => row.pausedAt != null && row.pausedReason === 'COORDINATOR_ENDED').map((row) => row.projectId),
      ),
      signals,
      decisions,
    };
  }

  /**
   * What `workspaceSessionCounts` counts the scope's sessions as, for the folder rows and the project entries. Given
   * the scope's owner decisions it reads none itself; Completed gives none. Shared as `listingScope` is.
   */
  private async listingTallies(
    reader: WorkReader,
    opts: { workspaceId: string; view: ListingView },
    sessions: readonly ListingSession[],
    folders: readonly ListingFolder[],
    signals: readonly OwnerDecisionSignal[] | null,
  ): Promise<ListingActivity> {
    const tallyScope: Prisma.SessionWhereInput = {
      ...seenWhere(reader, 'session'),
      workspaceId: opts.workspaceId,
      deletedAt: null,
      ...(opts.view === 'open'
        ? { completedAt: null, archivedAt: null }
        : opts.view === 'completed' ? { NOT: { completedAt: null, archivedAt: null } } : {}),
      sessionKind: SESSION_KIND_CONVERSATION,
      runSource: { notIn: [SessionRunSource.SCHEDULE, SessionRunSource.SCHEDULE_CHANGE] },
      wikiChatSpaceId: null,
    };
    const [counted, capacityHeld, createdTasks] = await Promise.all([
      this.sessionTallies(reader, tallyScope, signals ?? undefined),
      // A folder's waiting clock reads the sessions a full runner holds, by the rule the sidebar's row does.
      this.capacityHeldSessions(tallyScope),
      // The filed sessions running a task they created: a folder row lights for them too.
      readCreatedTasksActive(this.prisma, reader, folders.length === 0 ? []
        : sessions.filter((session) => session.folderId).map((session) => session.id)),
    ]);
    return {
      needsYou: new Set(counted.needsYou.keys()),
      running: new Set(counted.running.map((session) => session.id)),
      // Every session with a background job in flight, quiet or not: a quiet job still executes (common/session-working.ts),
      // and its row spins on `phase` RUNNING. Leaving the quiet ones out lit nothing on a folder while its row spun.
      jobs: new Set(counted.jobs.map((session) => session.id)),
      capacityHeld: new Set(capacityHeld.map((session) => session.id)),
      tasks: new Set([...createdTasks].filter(([, counts]) => counts.running > 0).map(([id]) => id)),
    };
  }

  /** The scope's sessions for `buildSessionListing`, in Open each with what its list row says (`ListingRowFacts`). */
  private async listingRowFacts(
    view: ListingView,
    scoped: readonly ListingScoped[],
    decisions: ReadonlyMap<string, OwnerDecisionsOnSession>,
  ): Promise<ListingSession[]> {
    const place = (s: ListingScoped, row: ListingRowFacts | null): ListingSession => ({
      id: s.id, folderId: s.folderId, pinnedAt: s.pinnedAt, listedAt: s.listedAt, createdAt: s.createdAt,
      lastTurnAt: s.lastTurnAt, completedAt: s.completedAt, projectId: s.projectId,
      title: s.title, updatedAt: s.updatedAt, row,
    });
    if (view === 'completed' || scoped.length === 0) return scoped.map((s) => place(s, null));
    const [cards, sandboxQueued] = await Promise.all([
      this.liveCardCounts(scoped),
      sandboxQueuedSessions(this.prisma, scoped.map((s) => s.id)),
    ]);
    return scoped.map((s) => place(s, {
      // listOverlay's count: the cards held open for a person, plus the owner decisions on the row.
      pendingApprovals: (cards.get(s.id) ?? 0) + (decisions.get(s.id)?.count ?? 0),
      status: s.status,
      retryAt: s.retryAt,
      phase: deriveSessionPhase(s),
      released: s.finishedAt != null,
      lastTurnOutcome: s.lastTurnOutcome,
      endReason: s.endReason,
      sandboxQueued: sandboxQueued.has(s.id),
    }));
  }

  /**
   * The row query and its mapping, shared by `list` and `listRowsByIds`.
   *
   * Every table read here, or by a reader called from here, must also be a source of
   * `readOpenListVersion` (open-list-version.ts): the Open list answers 304 from that version
   * without building this, so a source it misses is a change the clients never see.
   */
  private async listRows(
    reader: WorkReader,
    { scope, visibility, orderBy, pageLimit }: {
      scope: Prisma.Sql;
      visibility: Prisma.Sql;
      orderBy: Prisma.Sql;
      pageLimit: Prisma.Sql;
    },
    /** These rows' `listOverlay`, when the caller already read it. */
    overlay?: ReadonlyMap<string, ListOverlay>,
    /** The owner decisions of these rows at least, when the caller already read them. */
    decisions?: ReadonlyMap<string, OwnerDecisionsOnSession>,
  ) {
    const { ownerId } = viewerFrom(reader);
    // Raw query so the (potentially multi-KB) last-reply preview is truncated in SQL —
    // only ~200 chars per row ever leave the DB. It also omits big unused columns like
    // `prompt`; together this keeps the list payload flat as the session count grows.
    // `select` can't express left()/substring(), hence the hand-written join.
    type Row = {
      id: string;
      status: RunStatus;
      turnState: string | null;
      lastTurnOutcome: string | null;
      importSourceCwd: string | null;
      title: string;
      createdAt: Date;
      lastTurnAt: Date | null;
      listedAt: Date | null;
      ownerLastSentAt: Date | null;
      currentTurnStartedAt: Date | null;
      startedAt: Date | null;
      numTurns: number;
      costUsd: number;
      error: string | null;
      endReason: string | null;
      completedAt: Date | null;
      archivedAt: Date | null;
      deletedAt: Date | null;
      sessionKind: string;
      source: string;
      engine: string | null;
      provider: string;
      providerBuiltin: boolean;
      model: string | null;
      permissionMode: string | null;
      actualPermissionMode: string | null;
      actualPermissionModeAt: Date | null;
      effort: string | null;
      fastMode: boolean;
      /** SCHEDULE marks a scheduled run's session, which only a workspace's Scheduled runs folder lists. */
      runSource: string;
      lastAssistantText: string | null;
      lastToolUse: string | null;
      lastUserText: string | null;
      lastUserFromSessionId: string | null;
      lastUserFromTitle: string | null;
      lastUserFromOrbit: Prisma.JsonValue | null;
      // Which chat door opened it (`sessionChatOrigin`): read, never spread.
      wikiChatSpaceId: string | null;
      openedBy: string;
      scheduleChatAt: Date | null;
      lastUserFromExternalSource: string | null;
      lastUserFromExternalName: string | null;
      // The rolling recap and when it was written (0418): the line the list prefers to the raw
      // last reply. Both null on a session no pass has recapped yet.
      recapText: string | null;
      recapAt: Date | null;
      mergeStatus: string | null;
      sourceState: SourceState;
      sourceRefusalCode: SourceRefusalCode | null;
      sourceRefusalDetail: SessionSourceRefusalDetail | null;
      pinnedAt: Date | null;
      folderId: string | null;
      shared: boolean;
      hasGuests: boolean;
      tags: { id: string; name: string; color: string; isSystem: boolean; position: number }[];
      runningBgCount: number;
      runningBgShells: string[];
      // The live job set with its per-job freshness, shipped raw so the mapper below can count it:
      // which of those jobs still count as work in flight is a fact about `now` (see
      // background-job-activity.ts), so it cannot be a cardinality in the query.
      runningBgJobs: string[];
      runningBgJobActivity: Prisma.JsonValue;
      runningSubagentCount: number;
      runningSubagentTitle: string | null;
      engineTurnActive: boolean;
      activity: SessionActivity | null;
      engineStartedAt: Date | null;
      enginePhase: string | null;
      runClaimedAt: Date | null;
      enginePhaseSince: Date | null;
      workspaceId: string | null;
      workspaceName: string | null;
      workspaceModel: string | null;
      workspaceEffort: string | null;
      runnerId: string | null;
      runnerName: string | null;
      runnerStatus: string | null;
      runnerLastHeartbeatAt: Date | null;
      runnerHeartbeatDraining: boolean | null;
      runnerDrainSelfUpdate: unknown;
      taskId: string | null;
      taskTitle: string | null;
      projectId: string | null;
      projectTitle: string | null;
      projectMembership: SessionProjectMembership | null;
      /** The subject summary of a LANDING row; null on every conversation. */
      landing: SessionLandingSummary | null;
      /** The release column, read by the capabilities and not sent on the row. */
      finishedAt: Date | null;
      cancelRequestedAt: Date | null;
      runtimeSessionId: string | null;
      seedFromRecord: unknown;
      retryAt: Date | null;
      queuedReason: string | null;
      queuedActive: number | null;
      queuedLimit: number | null;
      queuedHeldByJobs: number | bigint | null;
      queuedSubagents: number | bigint | null;
      queuedRunnerOverflow: boolean | null;
      queuedPassPending: boolean | null;
      runnerLabel: string | null;
      overLimitActive: number | bigint | null;
      slotWaitActive: number | bigint | null;
      slotWaitHeld: number | bigint | null;
      slotWaitQueuedSubagents: number | bigint | null;
      slotWaitLimit: number | null;
      overLimitLimit: number | null;
      queuedRunnerSelfUpdate: Prisma.JsonValue;
      queuedRunnerTurns: Array<{ id: string; title: string | null }> | null;
      queuedSince: Date | null;
    };
    // A named prepared statement (PREPARED_STATEMENT): planning this text took ~20 ms on every call on a warm
    // connection (production, 2026-11-19), as much as the read itself for a 50-row page and ~90% of a project's.
    // Its text is fixed per filter combination, every value being a parameter, and PostgreSQL's generic plan was
    // measured there on the open list, a workspace page and a project page: the same rows, no slower, planned in
    // 0.1 ms. Each variant a connection has run holds ~3.4 MB of cached plan for the connection's life.
    const rows = await this.prisma.$queryRaw<Row[]>(Prisma.sql`${Prisma.raw(PREPARED_STATEMENT)}
      SELECT
        s.id, ${legacySessionStatusSql('s')} AS status, s.title,
        -- What drives the session (LS6): a LANDING row is never in the flat list, but a reader that
        -- names sessions by id (link previews) gets the discriminator rather than a card that
        -- claims the platform's container is an ordinary conversation.
        s.kind            AS "sessionKind",
        s.created_at      AS "createdAt",
        s.last_turn_at    AS "lastTurnAt",
        -- The list's order key (migration 1490): moved only when the session changes for its owner. NULL only on a row
        -- an older server inserted mid-deploy, which is read as its creation.
        COALESCE(s.listed_at, s.created_at) AS "listedAt",
        -- When the owner last sent it a message of their own (migration 2101, session-owner-last-sent.ts); NULL when never.
        s.owner_last_sent_at AS "ownerLastSentAt",
        -- When the turn now in flight was handed to the runner. last_turn_at cannot answer this:
        -- it is rewritten on every state move (turn delivered, awaiting input, the reaper's
        -- idle-clock reset), so on a running session it sits seconds behind now and a list of
        -- them all reads "just now". This is the one clock that separates a session eight
        -- seconds into a turn from one wedged for forty minutes. Gated on the states that can be
        -- mid-turn so the subquery is skipped for the settled rows that make up most of a list;
        -- answered_at IS NULL is what makes it the *current* turn.
        -- (No backticks in here: this whole statement is a JS template literal.)
        CASE WHEN ${sessionTurnStateSql('s')} IN ('IN_FLIGHT', 'QUEUED') THEN (
          SELECT max(ct.delivered_at)
            FROM conversation_turn ct
           WHERE ct.session_id = s.id
             AND ct.answered_at IS NULL
        ) END AS "currentTurnStartedAt",
        s.started_at      AS "startedAt",
        s.num_turns       AS "numTurns",
        s.cost_usd        AS "costUsd",
        s.error,
        s.end_reason      AS "endReason",
        s.finished_at     AS "finishedAt",
        -- With them, what the status words are derived from (session-legacy-words.ts).
        s.turn_state      AS "turnState",
        s.last_turn_outcome AS "lastTurnOutcome",
        s.import_source_cwd AS "importSourceCwd",
        s.cancel_requested_at AS "cancelRequestedAt",
        s.runtime_session_id AS "runtimeSessionId",
        s.seed_from_record AS "seedFromRecord",
        -- When the auto-retry will re-send the message that a self-healing failure killed, or
        -- NULL when nothing is armed. On the list because a FAILED row with a retry pending is
        -- not an outcome yet: the clients read this to keep from announcing a failure the
        -- server is about to undo (see AutoRetryService, and SessionDelta on the native side).
        s.retry_at        AS "retryAt",
        COALESCE(s.completed_at, s.archived_at) AS "completedAt",
        COALESCE(s.completed_at, s.archived_at) AS "archivedAt",
        s.deleted_at      AS "deletedAt",
        s.source, s.engine, s.provider, s.model,
        s.provider_builtin AS "providerBuiltin",
        s.permission_mode AS "permissionMode",
        s.actual_permission_mode AS "actualPermissionMode",
        s.actual_permission_mode_at AS "actualPermissionModeAt",
        s.effort,
        s.fast_mode       AS "fastMode",
        s.run_source      AS "runSource",
        -- The chat door that opened it, for the row's origin tag (From Wiki, From Drive, From Scheduled).
        s.wiki_chat_space_id AS "wikiChatSpaceId",
        s.opened_by       AS "openedBy",
        s.schedule_chat_at AS "scheduleChatAt",
        left(s.last_assistant_text, ${SessionsService.PREVIEW_LEN}::int) AS "lastAssistantText",
        s.last_tool_use   AS "lastToolUse",
        left(s.last_user_text, ${SessionsService.PREVIEW_LEN}::int) AS "lastUserText",
        -- Who sent it, when another session did (0485): the row names that session, not "You".
        s.last_user_from_session_id AS "lastUserFromSessionId",
        s.last_user_from_title AS "lastUserFromTitle",
        -- Or that Orbit wrote it (0491), with the notification card its line is written from.
        s.last_user_from_orbit AS "lastUserFromOrbit",
        -- Or who outside Orbit sent it (0502): a Feishu group's member.
        s.last_user_from_external_source AS "lastUserFromExternalSource",
        s.last_user_from_external_name AS "lastUserFromExternalName",
        -- The rolling recap (0418), clipped like the previews above. A session with no recap yet
        -- answers nulls, which is what the row falls back from to lastAssistantText.
        left(s.recap_text, ${SessionsService.PREVIEW_LEN}::int) AS "recapText",
        s.recap_at        AS "recapAt",
        s.merge_status    AS "mergeStatus",
        -- The SOURCE snapshot (migration 0231), for the "this run never started" card: which
        -- baseline this run was to start from, and — when a runner refused it — the code, and the
        -- diagnosis carrying §10.1's fixAction. On the row rather than behind a second request,
        -- because the card is drawn over a list and a refused run is otherwise a row that says
        -- nothing is wrong. UNBOUND + nulls on every Legacy session.
        s.source_state    AS "sourceState",
        s.source_refusal_code   AS "sourceRefusalCode",
        s.source_refusal_detail AS "sourceRefusalDetail",
        s.pinned_at       AS "pinnedAt",
        -- The folder this session is filed in (0348), which the clients group the list by.
        s.folder_id       AS "folderId",
        -- Whether anyone with a link can open this session right now: a share_link (0306) that
        -- was not turned off and has not run past its expiry, on a session that is not in the
        -- trash (which pauses it). The list's globe (docs/share-links-design.md §8). At most one
        -- such row per session, by share_link's partial unique index.
        (s.deleted_at IS NULL AND EXISTS (
          SELECT 1 FROM share_link sl
           WHERE sl.session_id = s.id
             AND sl.revoked_at IS NULL
             AND (sl.expires_at IS NULL OR sl.expires_at > now())
        )) AS "shared",
        -- Whether anyone the owner invited can reply here now (session_guest, 0560): the list's
        -- two-person icon beside the globe (docs/session-guests-design.md §3).
        EXISTS (
          SELECT 1 FROM session_guest sg
           WHERE sg.session_id = s.id AND sg.removed_at IS NULL
        ) AS "hasGuests",
        COALESCE((
          SELECT json_agg(json_build_object(
                   'id', st.id, 'name', st.name, 'color', st.color,
                   'isSystem', st.is_system, 'position', st.position
                 ) ORDER BY st.is_system DESC, st.position ASC, st.created_at ASC)
          FROM session_tag_link stl
          JOIN session_tag st ON st.id = stl.tag_id
          WHERE stl.session_id = s.id
        ), '[]'::json) AS "tags",
        cardinality(s.running_bg_shells)::int AS "runningBgCount",
        -- The ids themselves, read by the mapper and never shipped: whether a card is still being
        -- asked depends on its background_job_id being IN this set (readByLiveBackgroundJob in
        -- sessions/abandoned-approvals.ts), which a cardinality cannot answer. A client that wants
        -- the processes asks the count.
        s.running_bg_shells AS "runningBgShells",
        -- The subset of the above that is work in flight (a job/watch, never a service): executing
        -- however quiet. The mapper derives from these two columns the ones still moving (what the
        -- clients draw as the pulsing terminal glyph) and the stalled flag beside them —
        -- movingBgJobs and bgJobsStalled (common/session-working.ts) — because the threshold
        -- applies to the read.
        s.running_bg_jobs AS "runningBgJobs",
        s.running_bg_job_activity AS "runningBgJobActivity",
        cardinality(s.running_subagents)::int AS "runningSubagentCount",
        -- What the newest of those is doing, as its launch call described it (the Agent tool's and
        -- delegate's \`description\`): the row says "Agent: <this>…" rather than only that one runs.
        -- Launches are appended, so the last id is the newest; an id with no described call is null
        -- and the row keeps "Running Agent…". One indexed lookup (the launch's tool_use event, through
        -- run_event_tool_use_session_call_idx), on the few rows with one in flight.
        CASE WHEN cardinality(s.running_subagents) > 0 THEN NULLIF(btrim(
          ${toolUseInputSql(Prisma.sql`s.id`, Prisma.sql`s.running_subagents[cardinality(s.running_subagents)]`)}->>'description'
        ), '') END AS "runningSubagentTitle",
        s.engine_turn_active AS "engineTurnActive",
        -- What it is doing beyond its status (sessionActivitySql): the one answer to whether a parked
        -- session is still working, so no client has to rebuild it from the columns around it.
        (${Prisma.raw(sessionActivitySql('s'))}) AS "activity",
        s.engine_started_at AS "engineStartedAt",
        s.engine_phase AS "enginePhase",
        s.run_claimed_at AS "runClaimedAt",
        s.engine_phase_since AS "enginePhaseSince",
        a.id    AS "workspaceId",
        a.name  AS "workspaceName",
        a.model AS "workspaceModel",
        a.effort AS "workspaceEffort",
        s.assigned_runner_id AS "runnerId",
        r.name  AS "runnerName",
        r.status AS "runnerStatus",
        -- When it was last present: a beat from either record of it, or heard over the link (runners/runner-presence.ts).
        ${runnerPresenceSql('r')} AS "runnerLastHeartbeatAt",
        -- What its last beat said of a drain: a runner gone silent after draining for a stop reads "Runner stopped"
        -- (realtime/unreachable-conversation.ts runnerAwayOf). The update report only beside a drain.
        r.heartbeat_draining AS "runnerHeartbeatDraining",
        CASE WHEN r.heartbeat_draining THEN r.self_update END AS "runnerDrainSelfUpdate",
        s.task_id AS "taskId",
        t.title   AS "taskTitle",
        cp.id     AS "projectId",
        cp.title  AS "projectTitle",
        ${sessionProjectMembershipSql('s')} AS "projectMembership",
        -- What a LANDING row says about its subject (contract §2.9 LS6): the kind of landing work
        -- and where it stands, so the project sessions page can keep an in-flight one out of the
        -- ordinary rows, list an awaiting one, and fold a settled one into "Earlier · n landed".
        -- AWAITING_DECISION is an OPEN integration item about this segment or a BLOCKED candidate.
        -- An item counts only while it is still OWED (openItemOwed — the one definition every
        -- reader asks, where a closed edge or a candidate that left the live states is not owed)
        -- and only inside the segment's project, so an item about the same task filed under
        -- another project cannot mark this row. The segment's candidates are not only the first
        -- one l.promotion_id names: every later candidate of the round joins through a job whose
        -- landing_id is this row (openPromotionRound). Only a LANDING row runs the subquery;
        -- every conversation answers NULL without reading anything.
        CASE WHEN s.kind = 'LANDING' THEN (
          SELECT jsonb_build_object(
            'subject', l.subject,
            'state', CASE
              WHEN l.settled_at IS NOT NULL THEN 'SETTLED'
              WHEN EXISTS (
                SELECT 1 FROM project_open_item oi
                 WHERE oi.state = 'OPEN'
                   AND oi.project_id = l.project_id
                   AND oi.kind IN (${Prisma.join(INTEGRATION_ITEM_KINDS)})
                   AND ${openItemOwed('oi')}
                   AND ${openItemVisible('oi')}
                   AND NOT ${openItemInWorkSessionHands('oi')}
                   AND NOT ${openItemBeingRedone('oi')}
                   AND (oi.task_id = l.task_id
                        OR oi.promotion_id = l.promotion_id
                        OR EXISTS (
                          SELECT 1 FROM project_integration_job j
                           WHERE j.id = oi.integration_job_id AND j.landing_id = l.id))
              ) OR EXISTS (
                SELECT 1 FROM project_promotion pr
                 WHERE pr.state = 'BLOCKED'
                   AND (pr.id = l.promotion_id
                        OR pr.id IN (
                          SELECT j.promotion_id FROM project_integration_job j
                           WHERE j.landing_id = l.id AND j.promotion_id IS NOT NULL))
              ) THEN 'AWAITING_DECISION'
              -- Revision 42 (§12.7): a failure of this segment in its task's own work session's hands is being fixed
              -- there; no coordinator has it yet, and no decision is awaited.
              WHEN EXISTS (
                SELECT 1 FROM project_open_item oi
                 WHERE oi.state = 'OPEN'
                   AND oi.project_id = l.project_id
                   AND oi.kind IN (${Prisma.join(INTEGRATION_ITEM_KINDS)})
                   AND ${openItemOwed('oi')}
                   AND (${openItemInWorkSessionHands('oi')} OR ${openItemBeingRedone('oi')})
                   AND (oi.task_id = l.task_id
                        OR EXISTS (
                          SELECT 1 FROM project_integration_job j
                           WHERE j.id = oi.integration_job_id AND j.landing_id = l.id))
              ) THEN 'FIXING'
              ELSE 'IN_FLIGHT'
            END,
            'settledAs', l.settled_as,
            'settledAt', l.settled_at
          )
          FROM project_landing l
          WHERE l.session_id = s.id
        ) END AS "landing",
        q.reason  AS "queuedReason",
        q.active  AS "queuedActive",
        q."limit" AS "queuedLimit",
        q.held    AS "queuedHeldByJobs",
        q."queuedSubagents" AS "queuedSubagents",
        -- Run now (docs/mocks/queued-run-now): what the runner's capability says about starting this queued message
        -- over the limit (runNowOf), and the name its sentences use.
        q."runnerOverflow" AS "queuedRunnerOverflow",
        q."passPending"  AS "queuedPassPending",
        COALESCE(NULLIF(btrim(r.display_name), ''), r.name) AS "runnerLabel",
        -- A turn running over the limit (an overflow claim keeps the pass; an ordinary claim clears it): the
        -- runner's count against its limit, for "over limit · 17/16". Only such a row pays for the counts.
        CASE WHEN ${sessionTurnStateSql('s')} = 'IN_FLIGHT' AND s.over_capacity_turn_id IS NOT NULL THEN
          ${runnerActiveTurns(Prisma.sql`s.assigned_runner_id`)}
            + ${runnerBackgroundHeldSessions(Prisma.sql`s.assigned_runner_id`)}
            + ${runnerSubagentSlots(Prisma.sql`s.assigned_runner_id`)}
        END AS "overLimitActive",
        CASE WHEN ${sessionTurnStateSql('s')} = 'IN_FLIGHT' AND s.over_capacity_turn_id IS NOT NULL THEN r.max_concurrent END AS "overLimitLimit",
        -- A claimed turn the runner has no slot for yet (enginePhase waiting_for_slot): what holds the runner's slots
        -- other than this session, the count the runner admits it against, and the part of it background jobs hold,
        -- for "Runner full (4/4), 3 held by background jobs". Only such a row pays.
        CASE WHEN s.engine_phase = 'waiting_for_slot' THEN
          ${runnerActiveTurns(Prisma.sql`s.assigned_runner_id`, Prisma.sql`s.id`)}
            + ${runnerBackgroundHeldSessions(Prisma.sql`s.assigned_runner_id`, Prisma.sql`s.id`)}
            + ${runnerSubagentSlots(Prisma.sql`s.assigned_runner_id`)}
        END AS "slotWaitActive",
        CASE WHEN s.engine_phase = 'waiting_for_slot' THEN
          ${runnerBackgroundHeldSessions(Prisma.sql`s.assigned_runner_id`, Prisma.sql`s.id`)}
        END AS "slotWaitHeld",
        CASE WHEN s.engine_phase = 'waiting_for_slot' THEN
          ${runnerQueuedSubagents(Prisma.sql`s.assigned_runner_id`)}
        END AS "slotWaitQueuedSubagents",
        CASE WHEN s.engine_phase = 'waiting_for_slot' THEN r.max_concurrent END AS "slotWaitLimit",
        -- What the runner_updating explanation names (docs/runner-update-drain-design.md §3): the
        -- release it is updating to, the owner's turns it waits for, and the clock "Waiting 38 min"
        -- counts from. Read only for a row that gate holds; every other row pays nothing for it.
        CASE WHEN q.reason = 'runner_updating' THEN r.self_update END AS "queuedRunnerSelfUpdate",
        CASE WHEN q.reason = 'runner_updating' THEN COALESCE((
          SELECT json_agg(json_build_object('id', busy.id, 'title', busy.title)
                          ORDER BY busy.last_turn_at, busy.id)
            FROM "session" busy
           WHERE busy.assigned_runner_id = s.assigned_runner_id
             AND busy.finished_at IS NULL AND ${sessionTurnStateSql('busy')} = 'IN_FLIGHT'
             -- Named only to their owner; the count in queuedActive still covers every turn.
             AND busy.owner_id = s.owner_id
             AND busy.deleted_at IS NULL
        ), '[]'::json) END AS "queuedRunnerTurns",
        -- The runner names the drain's start once it reports one; until then the session's own
        -- wait is the nearest clock: last_turn_at moved when it went PENDING.
        CASE WHEN q.reason = 'runner_updating'
          THEN COALESCE(s.last_turn_at, s.created_at) END AS "queuedSince"
      FROM session s
      LEFT JOIN workspace a  ON a.id = s.workspace_id
      LEFT JOIN runner r ON r.id = s.assigned_runner_id
      LEFT JOIN task t   ON t.id = s.task_id
      -- A coordinator badge is relation metadata, not a user tag. The pointer is unique, so this
      -- adds at most one row and lets the list render it without a per-session detail request.
      LEFT JOIN project cp ON cp.coordinator_session_id = s.id
      -- Which gate is holding a queued session, and against what numbers. "Waiting for a free
      -- slot" was true of every PENDING row and explained none of them: the runner could be
      -- idle while the session's own run was full, and nothing said so. Every count and
      -- ceiling here is the SAME fragment the claim decides with (session-tree-sql.ts) — a
      -- second copy would drift, and confidently naming the wrong gate is worse than naming
      -- none. Only PENDING rows carry an answer; for the rest the lateral yields NULLs.
      LEFT JOIN LATERAL (${queuedGateLateral()}) q ON true
      WHERE ${seenSql(reader, 'session', 's')}
        ${scope}
        AND (${visibility})
      ORDER BY ${orderBy}
      ${pageLimit}
    `);
    // The engine each row runs on — its recorded one, else what the old rules derive (§6.1).
    const engines = await sessionEnginesOf(this.prisma, rows.map((r) => ({ ...r, ownerId })));
    // Re-nest workspace/assignedRunner to keep the same response shape as the typed query.
    const sessions = rows.map((r) =>
      withSessionCapabilities({
        id: r.id,
        status: r.status,
        turnState: r.turnState,
        lastTurnOutcome: r.lastTurnOutcome,
        importSourceCwd: r.importSourceCwd,
        title: r.title,
        createdAt: r.createdAt,
        lastTurnAt: r.lastTurnAt,
        // Where the row sits: the clients sort by this, never by lastTurnAt, which moves with every event.
        listedAt: r.listedAt,
        // The share sheet's order: the owner's own last message, not activity (session-owner-last-sent.ts).
        ownerLastSentAt: r.ownerLastSentAt,
        currentTurnStartedAt: r.currentTurnStartedAt,
        startedAt: r.startedAt,
        numTurns: r.numTurns,
        costUsd: r.costUsd,
        error: r.error,
        endReason: r.endReason,
        finishedAt: r.finishedAt,
        cancelRequestedAt: r.cancelRequestedAt,
        runtimeSessionId: r.runtimeSessionId,
        seedFromRecord: r.seedFromRecord,
        retryAt: r.retryAt,
        completedAt: r.completedAt,
        archivedAt: r.archivedAt,
        deletedAt: r.deletedAt,
        sessionKind: r.sessionKind,
        source: r.source,
        engine: engines.get(r.id) ?? null,
        provider: r.provider,
        providerBuiltin: r.providerBuiltin,
        model: r.model,
        permissionMode: r.permissionMode,
        // What the engine runs in, beside the intent (actual-permission-mode.ts); null until a claim since 1805.
        actualPermissionMode: r.actualPermissionMode,
        actualPermissionModeAt: r.actualPermissionModeAt,
        effort: r.effort,
        fastMode: r.fastMode,
        runSource: r.runSource,
        // Which chat door opened it, for the row's origin tag (@orbit/shared SESSION_ORIGIN_TAGS); null for the rest.
        chatOrigin: sessionChatOrigin(r),
        lastAssistantText: r.lastAssistantText,
        lastToolUse: r.lastToolUse,
        lastUserText: r.lastUserText,
        // `{ sessionId, title }` of the session that sent lastUserText, null for the owner's own.
        lastUserFrom: lastUserFromOf(r),
        // `{ coordinatorDelivery }` when Orbit wrote it, null for anybody else's.
        lastUserFromOrbit: lastUserFromOrbitOf(r),
        // `{ source: 'FEISHU', name }` when somebody outside Orbit sent it (0502), null otherwise.
        lastUserFromExternal: lastUserFromExternalOf(r),
        recapText: r.recapText,
        recapAt: r.recapAt,
        mergeStatus: r.mergeStatus,
        // The SOURCE snapshot, passed through as the columns hold it: a row that resolves nothing
        // is `UNBOUND` with nulls, which is the shape a card tests before it draws anything.
        sourceState: r.sourceState,
        sourceRefusalCode: r.sourceRefusalCode ?? null,
        sourceRefusalDetail: r.sourceRefusalDetail ?? null,
        pinnedAt: r.pinnedAt,
        folderId: r.folderId,
        shared: r.shared === true,
        hasGuests: r.hasGuests === true,
        tags: r.tags,
        runningBgCount: r.runningBgCount,
        // The moving jobs, which the glyph breathes for; a session whose jobs have all gone quiet is
        // still executing (`activity` says BACKGROUND_JOB) and says so with the flag beside it.
        runningBgJobCount: movingBgJobs(r).length,
        runningBgJobsStalled: bgJobsStalled(r),
        runningSubagentCount: r.runningSubagentCount,
        runningSubagentTitle: r.runningSubagentTitle,
        engineTurnActive: r.engineTurnActive,
        activity: r.activity,
        engineStartedAt: r.engineStartedAt,
        // What the list row needs to tell a three-second cold start from an engine that has been
        // compacting for four minutes; both are RUNNING with a null engineStartedAt.
        enginePhase: r.enginePhase,
        // The clocks the waiting notices count from; lastTurnAt moves with activity.
        runClaimedAt: r.runClaimedAt,
        enginePhaseSince: r.enginePhaseSince,
        workspace: r.workspaceId
          ? { id: r.workspaceId, name: r.workspaceName, model: r.workspaceModel, effort: r.workspaceEffort }
          : null,
        assignedRunnerId: r.runnerId,
        assignedRunner: r.runnerId
          ? {
              id: r.runnerId,
              name: r.runnerName,
              status: r.runnerStatus ?? 'OFFLINE',
              lastHeartbeatAt: r.runnerLastHeartbeatAt,
            }
          : null,
        taskId: r.taskId,
        taskTitle: r.taskTitle,
        projectId: r.projectId,
        projectTitle: r.projectTitle,
        projectMembership: r.projectMembership,
        // Present only on a LANDING row: a client folding a summary into a row it holds reads an
        // absent key as "nothing to clear", and no conversation ever had one.
        ...(r.landing ? { landing: r.landing } : {}),
        // Null unless the row is queued behind a cap — "waiting its turn" is not a gate.
        queuedReason: r.queuedReason,
        queuedActive: r.queuedActive == null ? null : Number(r.queuedActive),
        queuedLimit: r.queuedLimit == null ? null : Number(r.queuedLimit),
        // Of queuedActive, the slots background jobs hold; beside runner_at_capacity only.
        queuedHeldByJobs: r.queuedHeldByJobs == null ? null : Number(r.queuedHeldByJobs),
        // SubAgents waiting ahead in FIFO on the full runner; beside runner_at_capacity only.
        ...(r.queuedSubagents != null && Number(r.queuedSubagents) > 0 ? { queuedSubagents: Number(r.queuedSubagents) } : {}),
        // Only beside queuedReason 'runner_updating'; null on every other row.
        queuedRunnerUpdate: queuedRunnerUpdateOf(r),
        // Run now (docs/mocks/queued-run-now) beside a slot gate.
        ...queuedRunNowOf(r),
        // Beside enginePhase waiting_for_slot only: what holds the runner's slots, the part background jobs hold, the limit.
        slotWait: r.slotWaitActive == null || r.slotWaitHeld == null || r.slotWaitLimit == null
          ? null
          : {
            active: Number(r.slotWaitActive),
            heldByJobs: Number(r.slotWaitHeld),
            limit: r.slotWaitLimit,
            ...(r.slotWaitQueuedSubagents != null && Number(r.slotWaitQueuedSubagents) > 0
              ? { queuedSubagents: Number(r.slotWaitQueuedSubagents) }
              : {}),
          },
        // A turn its owner started over the runner's limit, while it runs: "over limit · 17/16".
        runningOverLimit: r.overLimitActive == null || r.overLimitLimit == null
          ? null
          : { active: Number(r.overLimitActive), limit: r.overLimitLimit, runnerName: r.runnerLabel },
      }, Date.now(), r.landing),
    );
    // What each row says about who is waiting on whom (`listOverlay`): given by a caller that already
    // read it for these rows (`listOpenSince`), read here otherwise.
    const given = overlay ?? new Map<string, ListOverlay>();
    const missing = rows.filter((r) => !given.has(r.id));
    const read = missing.length === 0 ? new Map<string, ListOverlay>() : await this.listOverlay(reader, missing, decisions);
    const overlays = new Map(rows.map((r) => [r.id, given.get(r.id) ?? read.get(r.id)!]));
    // phase, released, lastTurnOutcome, waitingOn (sessions/session-phase.ts), over the approvals the overlay counted.
    const phases = await readSessionPhaseFields(
      this.prisma,
      rows.map((r) => r.id),
      new Map(rows.map((r) => [r.id, overlays.get(r.id)!.pendingApprovals])),
    );
    // What each row's runner last said of a drain, for runnerAway below; the row itself does not carry it.
    const drains = new Map(rows.map((r) => [r.id, { heartbeatDraining: r.runnerHeartbeatDraining, selfUpdate: r.runnerDrainSelfUpdate }]));
    // The tasks each row's session created that are running or queued now: the count beside its title.
    const createdTasks = await readCreatedTasksActive(this.prisma, reader, rows.map((r) => r.id));
    // The sessions whose sandboxes are all waiting for room: "Sandbox waiting for room" on a parked row.
    const sandboxQueued = await sandboxQueuedSessions(this.prisma, rows.map((r) => r.id));
    // In a team, who sees each and who is in charge. The door writes the same on every answer, which is after a
    // `since=` read has compared its rows: read here too, so that sharing one is a change of its row.
    const standing = await this.standingOf(viewerFrom(reader), rows);
    // The release column was read for the capabilities and the status words; the row does not carry it, nor the two
    // other columns read for the words alone (`lastTurnOutcome` comes with the phase fields), nor the seed-from-record
    // flag, read for the capabilities alone.
    return sessions.map(({
      finishedAt: _released, lastTurnOutcome: _outcome, importSourceCwd: _import, seedFromRecord: _seed, ...s
    }) => {
      // "Runner unreachable": something executes for the session and its runner is offline by presence
      // (runners/runner-presence.ts). A plain conversation is kept through that silence rather than reaped
      // (realtime/unreachable-conversation.ts), so this is what it reads until its runner is back. `runnerAway` says
      // why: STOPPED after a clean stop, UNREACHABLE otherwise (runnerAwayOf); `runnerUnreachable` stays true for
      // both, as older clients read it.
      const away = phases.get(s.id)?.phase === 'RUNNING' && s.assignedRunner != null
        ? runnerAwayOf({ ...s.assignedRunner, ...drains.get(s.id) })
        : null;
      return {
        ...s, ...overlays.get(s.id)!, ...phases.get(s.id), createdTasksActive: createdTasks.get(s.id) ?? null,
        sandboxQueued: sandboxQueued.has(s.id),
        runnerUnreachable: away !== null,
        runnerAway: away,
        ...standing.get(s.id)?.details,
      };
    });
  }

  private async standingOf(viewer: WorkViewer, rows: readonly { id: string }[]) {
    return seesAll(viewer) ? new Map<string, WorkSeen>() : workAmong(this.prisma, viewer, rows.map((row) => row.id), true);
  }

  /**
   * The approval cards each of these rows is holding open for a person, by session (`listOverlay`'s
   * `pendingApprovals` before the owner decisions are added): see the comments inside.
   */
  private async liveCardCounts(inputs: readonly ListOverlayInput[]): Promise<Map<string, number>> {
    // A turn blocked on a permission prompt keeps the session generating, so the list can't tell
    // "running" from "waiting for approval" without this count. A conversation can be holding a
    // card in two ways, and it has to be one of them to have one: its turn is live — a generating
    // session, including a self-driven turn, which stays at AWAITING_INPUT while it runs and whose
    // prompt is no less blocking for it — or a runner-hosted job is still reading the card it
    // named (migration 0291), which a PARKED conversation holds just as well. That second class is
    // the one a generating-only count was blind to, and the one this list has to show if a job's
    // card is to be answerable at all; the rail's `needsYou` counts the same pair.
    //
    // Rows rather than a `groupBy`, because the second class is not a predicate the query can
    // carry: the question is whether a card's `background_job_id` is IN its session's
    // `running_bg_shells`. The candidate set is the sessions that are generating plus the ones with
    // a shell up — a handful even on a busy account — so this stays a lookup. The turn half counts
    // every PENDING card of a generating session except a job's, which only its live job holds open,
    // and the door re-reads the facts.
    const generating = new Set(inputs.filter(isSessionGenerating).map((s) => s.id));
    // The shell ids are read here and deliberately not shipped to the client.
    const shells = new Map(
      inputs.filter((r) => r.runningBgShells.length > 0).map((r) => [r.id, r.runningBgShells]),
    );
    const candidates = [...new Set([...generating, ...shells.keys()])];
    const asked = candidates.length === 0
      ? []
      : await this.prisma.approval.findMany({
          where: { sessionId: { in: candidates }, status: 'PENDING' },
          select: { id: true, toolName: true, sessionId: true, backgroundJobId: true },
        });
    // The third class: the cards of a SubAgent still running, which its child engine reads whatever the
    // parent's turn is doing (docs/subagent-design.md §5.3). Its candidates are the sessions not generating
    // with a SubAgent in flight (`runningSubagentCount`), a handful at most.
    const withSubagents = inputs.filter((r) => !generating.has(r.id) && r.runningSubagentCount > 0).map((r) => r.id);
    const subagentCards = withSubagents.length === 0
      ? []
      : await liveSubagentCards(this.prisma, { sessionId: { in: withSubagents } });
    const readBySubagent = new Set(subagentCards.map((card) => card.id));
    const cards = [
      ...asked,
      ...subagentCards
        .filter((card) => !asked.some((a) => a.id === card.id))
        .map((card) => ({ ...card, backgroundJobId: null })),
    ];
    const byId = new Map<string, number>();
    for (const card of await visibleQuestions(this.prisma, cards)) {
      // A job's card is read by its job, not the turn: it counts while the job is up, as the card
      // listing (`stillBeingAsked`) shows it, whether or not the session is generating.
      const readByJob = readByLiveBackgroundJob(card, shells.get(card.sessionId) ?? []);
      if (card.backgroundJobId !== null ? !readByJob : !generating.has(card.sessionId) && !readBySubagent.has(card.id)) {
        continue;
      }
      byId.set(card.sessionId, (byId.get(card.sessionId) ?? 0) + 1);
    }
    return byId;
  }

  /**
   * The part of each list row that is not read from the row query: the approval cards and owner
   * decisions waiting on it, the confirmation under review, and who it waits on for a reply. Every
   * one of them is read by session id, so `listOpenSince` reads them for a whole list while building
   * only the rows that moved, and compares them row by row.
   */
  private async listOverlay(
    reader: WorkReader,
    inputs: ListOverlayInput[],
    known?: ReadonlyMap<string, OwnerDecisionsOnSession>,
  ): Promise<Map<string, ListOverlay>> {
    const { ownerId } = viewerFrom(reader);
    const byId = await this.liveCardCounts(inputs);
    const heldQuestions = await questionsWithCoordinator(this.prisma, inputs.filter(s => s.taskId).map(s => s.id));
    // Plus the owner decisions each row is the surface for. A blocked tool call and an unanswered
    // criteria decision are one question to the reader of this list — "is somebody waiting on me
    // here" — so they are one number, and the row's own `projectId` is where the second kind leads.
    // The count is a signal and grants nothing; the decision door re-reads every fact it needs.
    // A row whose only question is an owner confirmation also says which, so it can read "Waiting
    // for your confirmation" rather than "Waiting for approval" (`sessionWaitingKind`).
    const decisions = known ?? await readOwnerDecisionsBySession(this.prisma, reader, {
      sessionIds: inputs.map((s) => s.id),
    });
    // Who is waiting on whose reply (session-request.ts, contract §6): on each row, the sessions it
    // asked and still waits on, and the sessions waiting on it.
    const requests = await readOpenRequestPeers(this.prisma, ownerId, inputs.map((s) => s.id));
    // The confirmation still with its reviewer, which the row says instead of counting it
    // (docs/owner-confirmation-review-contract.md §5 N3).
    const underReview = await readConfirmationsUnderReview(this.prisma, ownerId, {
      sessionIds: inputs.map((s) => s.id),
    });
    // The return type holds this to ListOverlay's fields: a mark taken from a built row (`overlayOf`) and one
    // taken from here hash alike only while both name the same ones.
    return new Map(inputs.map((s): [string, ListOverlay] => {
      const approvals = byId.get(s.id) ?? 0;
      const waiting = decisions.get(s.id);
      const peers = requests.get(s.id);
      return [s.id, {
        questionWithCoordinator: heldQuestions.get(s.id) ?? null,
        pendingApprovals: approvals + (waiting?.count ?? 0),
        waitingKind: sessionWaitingKind(approvals, waiting),
        // Always sent, as null when there is none: a client folding a summary into a row it holds
        // reads null as "clear it".
        confirmationUnderReview: underReview.get(s.id) ?? null,
        // Which of the four owner items are waiting here, for the banner that has to name one and
        // open its card rather than only say that a number is not zero (§7.6 V13).
        ownerItems: ownerItemsForRow(waiting),
        // The open owner requests this session asked and the task moves waiting on it, which the
        // row's `OWNER_REQUEST` / `MOVE_REQUEST` words name; sent as [] to clear.
        ownerRequests: ownerRequestsForRow(waiting),
        taskMoves: taskMovesForRow(waiting),
        awaitingReplyFrom: peers?.awaitingReplyFrom ?? [],
        owesReplyTo: peers?.owesReplyTo ?? [],
      }];
    }));
  }

  /**
   * One page of a landing session's check output (`GET /sessions/:id/landing/log`, contract §2.9
   * LS2): what a check printed while the landing ran, kept as a bounded head and tail per check.
   *
   * The user gate is the session's owner, and another account's session is the same 404 as a
   * session that does not exist — the page is only ever addressed through a session the reader
   * owns. A session that is not a landing session has no landing subject and is answered the same
   * way. Which attempt is read is the selectors': a `jobId` from the landing view's generations, or
   * the newest attempt when the request names none; `claim`, `round` and `check` narrow within it,
   * and `cursor` continues a page.
   */
  async landingLog(
    ownerId: string,
    id: string,
    selectors: IntegrationLogSelectors,
  ): Promise<ProjectIntegrationLogPage<Date>> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('session not found');
    return readLandingIntegrationLog(this.prisma, { ownerId, sessionId: id, selectors });
  }

  /** `personId`: who reads it. */
  async get(ownerId: string, id: string, personId = ownerId) {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      include: {
        // How the actual mode came to be, newest first (permissionModeChangesOfDetail turns it oldest first).
        permissionModeChanges: PERMISSION_MODE_CHANGES_INCLUDE,
        workspace: true,
        assignedRunner: {
          select: {
            id: true, name: true, displayName: true, version: true, engines: true, status: true, ...RUNNER_BEATS, capabilities: true,
            // What its engines are served with (servedRunner), and served without.
            accountNames: true, accountPauses: true, defaultRemoved: true, ...RUNNER_LOGINS,
          },
        },
        tagLinks: {
          include: {
            tag: { select: { id: true, name: true, color: true, isSystem: true, position: true } },
          },
        },
        // The project this session coordinates, if it is one. The link only exists in this
        // direction — a Session has no project column — so a client that opened the conversation
        // from a project page has no other way to find its way back. At most one row (the unique
        // index behind Project.coordinatorSessionId), reached through that index.
        coordinatorForProject: {
          select: {
            id: true,
            title: true,
            codebases: {
              where: LIVE_BINDING_WHERE,
              select: { integrationRef: true },
              take: 1,
            },
          },
        },
        task: {
          select: {
            codeless: true,
            // Row PF's facts, for SR18's line (`forkSource` below).
            forkSessionId: true,
            forkSha: true,
            forkIncludesUncommitted: true,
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
        // The public link, which lives in `share_link` since 0306: the one that has not ended and
        // has not run past its expiry — at most one, by that table's partial unique index. It is
        // still answered as `shareToken`/`sharedAt`, the names shipped clients read.
        shareLinks: {
          where: { revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }] },
          select: { token: true, createdAt: true },
        },
        // A merge recovery can hand work to a dedicated repair conversation. Keep only the newest
        // repair child on the parent detail so the status card can follow it without loading the
        // owner's whole session list. The source marker is server-owned by startMergeRepair.
        children: {
          where: { ownerId, source: 'merge-repair', deletedAt: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            ...LEGACY_STATUS_SELECT,
            id: true,
            title: true,
            completedAt: true,
            archivedAt: true,
            deletedAt: true,
            error: true,
            createdAt: true,
            lastTurnAt: true,
            lastAssistantText: true,
          },
        },
      },
    });
    if (!session) {
      // LS1: before the first claim inserts the row, the link still reaches its subject.
      const landing = await readLandingView(this.prisma, ownerId, id, personId);
      if (landing) return SessionsService.landingOnlyDetail(id, landing);
      throw new NotFoundException('session not found');
    }
    // A Claude row with turns but no runtime session id has no conversation to resume (it predates
    // the column, or its id was minted by a different runtime), so the capabilities payload would
    // say MISSING_CONTEXT and the UI would block resume.
    //
    // PROJECTED, NOT WRITTEN. This used to repair the row here, on a GET — so merely OPENING a
    // historical session's page rewrote `runtime_session_id` and reset `numTurns`, which are the
    // record of what that run did. On a retired task that is worse than untidy: the resume it was
    // preparing for is refused (§13.6 SU6), so the only lasting effect of looking at the page was
    // to edit the history being looked at. A read has no business writing.
    //
    // The repair itself still happens — inside the revive transaction, on the locked row, after the
    // task fence has approved it. Here it is only what the capabilities derivation is told, so the
    // UI offers the button that will, if pressed, do the write.
    const projected = session.provider === 'claude'
        && session.numTurns > 0 && !session.runtimeSessionId
      ? { ...session, runtimeSessionId: SessionsService.RESUMABLE_PROJECTION, numTurns: 0 }
      : session;
    // The ChatGPT account a login-pool session runs on, as the masked view every response names one by
    // (providers/codex-login.ts): the composer of such a session names THE account it is on, not the
    // pool's next one — which, with its oldest account spent, would be nobody. The raw column
    // (migration 0324) is stripped below; this is all a response says of it.
    const poolCodexLogin = await sessionPoolCodexLogin(
      this.prisma,
      ownerId,
      projected.provider,
      projected.poolCodexAccountId,
    );
    // Flatten the join to a picker-ordered `tags` array (system first), matching the list payload.
    // The coordinated project is flattened the same way and for the same reason `taskTitle` is:
    // a name beside its id, so a client can label the link without a second request. Both keys are
    // always present — null on the ordinary session that coordinates nothing — and `projectId` is
    // rendered base62 by PublicIdInterceptor like every other address in the payload.
    const {
      tagLinks,
      coordinatorForProject,
      task,
      shareLinks,
      children,
      // The retired columns (0306): never written since, so what they hold is at best stale.
      shareToken: _retiredShareToken,
      sharedAt: _retiredSharedAt,
      titleManagedByProject: _titleManagedByProject,
      titleBeforeProjectManagement: _titleBeforeProjectManagement,
      // Internal, as in `create`: the row says it as `lastUserFromOrbit`, the queue as `authoredByOrbit`.
      promptByOrbit: _promptByOrbit,
      // Read by the claim's order (personWaitingSql), not by clients.
      openingSenderClient: _openingSenderClient,
      // Read, never spread: answered as `chatOrigin` below.
      openedBy,
      // Read, never spread: it is the input to the count below, and a client that wants to know
      // which jobs are moving asks the count, not the per-job instants behind it.
      runningBgJobActivity,
      // OpenAI's own id of the ChatGPT account a login-pool session runs on (migration 0324): no response
      // names an account but by its email and masked form (providers/codex-login.ts).
      poolCodexAccountId: _poolCodexAccountId,
      // The runner-clock stamp that orders a beat's executing sets against event batches (runner-executing-sets.ts).
      executingEventAt: _executingEventAt,
      // Read, never spread: answered as one `lastUserFrom`, the shape the list row and the summary carry.
      lastUserFromSessionId,
      lastUserFromTitle,
      // Read, never spread, as the list row reads it (`lastUserFromOrbitOf`).
      lastUserFromOrbit,
      lastUserFromExternalSource,
      lastUserFromExternalName,
      // Read, never spread: answered as one `settings` object, the shape PATCH /settings returns.
      env: _sessionEnv,
      envChangedAt: _envChangedAt,
      envAppliedAt: _envAppliedAt,
      notifyTurnFinished: _notifyTurnFinished,
      notifyNeedsYou: _notifyNeedsYou,
      notificationsMuted: _notificationsMuted,
      // Read, never spread: answered oldest first as `permissionModeChanges` and `permissionModeChangesHasMore`, below.
      permissionModeChanges,
      ...rest
    } = projected;
    const tags = tagLinks
      .map((l) => l.tag)
      .sort((a, b) => Number(b.isSystem) - Number(a.isSystem) || a.position - b.position);
    // The project line is display metadata for the existing worktree bar. A coordinator reads
    // its own project's line; a code task reads the line of the project it executes. Codeless
    // tasks intentionally stay out of this path, because they have no code diff target.
    const integrationRef = coordinatorForProject?.codebases[0]?.integrationRef
      ?? (task && !task.codeless ? task.project?.codebases[0]?.integrationRef : null);
    // A code task's default merge destination is its project's integration line. An explicit
    // session target still wins, while coordinators keep the workspace target they operate on.
    const taskIntegrationRef = task && !task.codeless ? task.project?.codebases[0]?.integrationRef : null;
    const mergeTarget = rest.branch
      ? mergeTargetOf(rest, session.workspace?.defaultMergeTarget, taskIntegrationRef)
      : null;
    // The Route Decision this task run was planned with (model routing §7.5). Only a task's run
    // can have one, so no other session pays for the read.
    const route = session.taskId
      ? (await readTaskRouteSummaries(this.prisma, ownerId, [session.id])).get(session.id) ?? null
      : null;
    // §2.9 LS1: a CONVERSATION may be the source work session of landing work, and the detail is
    // where a client draws its "Landing · checking ›" / "On project/<id> ✓ ›" label. One probe of
    // `project_integration_job_session_created_idx` for the newest generation, then the subject it
    // names. A LANDING row has no derived label about itself, and no other kind exists.
    const sourceLanding = session.sessionKind === 'LANDING'
      ? null
      : await readSourceLanding(this.prisma, session.id);
    // §2.9 LS6: a LANDING row's detail carries the subject's view — its attempt, phase, checks,
    // liveness, blocking reason, todos and generations. Rendered from `project_landing` so the row
    // being there or not never changes the answer.
    const landing = session.sessionKind === SESSION_KIND_LANDING
      ? await readLandingView(this.prisma, ownerId, session.id, personId)
      : undefined;
    // As clients have always read it: `lastHeartbeatAt` is its last beat, from either record of it.
    const assignedRunner = session.assignedRunner
      && servedRunner(withRunnerPresence(loginsFor(session.assignedRunner, session)), personId === session.requestedById);
    // The engine it runs on: its recorded one, else what the old rules derive, null when nobody can
    // tell (docs/provider-engine-contract.md §6.1).
    const engine = await sessionEngine(this.prisma, session);
    // Settings → Info: tokens in one aggregate (only Claude ever wrote running totals), and cost and
    // turns from the row as booked — `numTurns` from the row itself, not the resume projection above.
    const usage: SessionUsage = {
      ...(await sessionTokenTotals(this.prisma, session.id, engine === 'claude')),
      costUsd: session.costUsd,
      numTurns: session.numTurns,
    };
    // Not stored per session: what the assigned runner last reported for this engine.
    const engineVersion = (engine
      && sanitizeRunnerEngines(session.assignedRunner?.engines)?.find((e) => e.engine === engine)?.version) || null;
    // A merge that waits for a held branch, or the hold one pressed now would wait for (sessions/queued-merge.ts).
    const viewer = { ownerId, people: [personId] };
    const queuedMerge = await queuedMergeDto(this.prisma, viewer, session);
    const detail = withSessionCapabilities({
      ...withoutQueuedMergeColumns(rest),
      // Neither field where no repository is switched on, unless a merge queued before that still waits.
      ...(landingHoldsInUse() || queuedMerge ? {
        queuedMerge,
        mergeHold: rest.branch && !queuedMerge ? await mergeHoldDto(this.prisma, viewer, session, mergeTarget) : null,
      } : {}),
      // Which chat door opened it, for the header's origin tag (@orbit/shared SESSION_ORIGIN_TAGS: From Wiki, From
      // Drive, From Scheduled, Feishu, DingTalk); null for every other session. `openedBy` itself stays internal.
      chatOrigin: sessionChatOrigin({ wikiChatSpaceId: rest.wikiChatSpaceId, openedBy, scheduleChatAt: rest.scheduleChatAt }),
      // `chatPlace` and `answersTo`: the group or person of a chat-app session, for the badge and the composer's line.
      ...(await sessionChatPlaces(this.prisma, ownerId, { id: session.id, openedBy })),
      engine,
      // Whether a failure card may offer to continue it on another engine (resume's `switchEngine`).
      canSwitchEngine: !session.deletedAt && maySwitchEngine(session, !!coordinatorForProject, session.assignedRunner),
      // What its Trash note says when a file is keeping it there past the 30 days.
      trashHold: session.deletedAt ? await trashHoldOf(this.prisma, session.id) : null,
      workspace: session.workspace ? {
        ...session.workspace,
        antigravityKeyAvailableByRunner: assignedRunner ? {
          [assignedRunner.id]: hasGeminiEnvKey(session.workspace.env) || antigravityState(assignedRunner).envKeyAvailable,
        } : {},
      } : null,
      assignedRunner: assignedRunner ? {
        ...assignedRunner,
        antigravity: antigravityState(assignedRunner),
      } : null,
      route,
      poolCodexLogin,
      mergeTarget,
      // SR18's sentence when the task this session runs was forked from a session (design §2.3).
      forkSource: await forkSourceLine(this.prisma, task),
      // When its turn last ended or it finished, and what it last said — what a repair waiting for the
      // owner asked — clipped to the session list's preview length, in code points as `left()` counts.
      mergeRepairSession: children[0] ? mergeRepairOf(withSessionState({
        ...children[0],
        lastAssistantText: children[0].lastAssistantText == null ? null
          : [...children[0].lastAssistantText].slice(0, SessionsService.PREVIEW_LEN).join(''),
      })) : null,
      mergeRecoverySupported: session.assignedRunner?.capabilities.includes(SESSION_MERGE_RECOVERY_V1) ?? false,
      tags,
      // Both shapes of the same fact, because the two faces of the API have always differed here:
      // the row's `runningBgJobs`/`runningBgShells` arrays ride along in the spread above, and a
      // client that only needs to draw the glyph should not have to count them itself. The list
      // endpoint answers with the count and never the ids, so this is the one spelling both read.
      //
      // Counted, not `runningBgJobs.length`: the jobs still moving, which is what the glyph breathes
      // for. A job that has produced nothing for longer than the threshold is still executing — the
      // session's `activity` and its task's run say so — and `runningBgJobsStalled` is the flag beside
      // it when every job has gone quiet (common/session-working.ts, the same rule the task's
      // `runStalled` and the rail's `stalledJobs` read).
      runningBgJobCount: movingBgJobs({ runningBgJobs: session.runningBgJobs, runningBgJobActivity }).length,
      runningBgJobsStalled: bgJobsStalled({ runningBgJobs: session.runningBgJobs, runningBgJobActivity }),
      projectId: coordinatorForProject?.id ?? null,
      projectTitle: coordinatorForProject?.title ?? null,
      projectIntegrationRef: integrationRef ? branchName(integrationRef) : null,
      projectMembership: await readSessionProjectMembership(this.prisma, session.id),
      // Who sent lastUserText, when another session did — the list row's and the summary's key.
      lastUserFrom: lastUserFromOf({ lastUserFromSessionId, lastUserFromTitle }),
      // Or that Orbit wrote it, with the notification card its line is written from.
      lastUserFromOrbit: lastUserFromOrbitOf({ lastUserFromOrbit }),
      lastUserFromExternal: lastUserFromExternalOf({ lastUserFromExternalSource, lastUserFromExternalName }),
      sourceLanding,
      // docs/design/protected-branch-landing.md §4.6, §8: the pull request this session's Merge waits on or landed
      // through, for the merge row. Null for a merge that pushed directly, and for every session that never merged.
      mergePullRequest: session.mergePullRequestId
        ? await this.prisma.githubPullRequest.findFirst({
          where: { id: session.mergePullRequestId, ownerId }, select: PULL_REQUEST_VIEW_SELECT,
        }).then((row) => (row ? pullRequestViewOf(row) : null))
        : null,
      // A coordinator's handoff (projects/coordinator-handoff.ts): `coordinatorHandoff` on the outgoing
      // one, `coordinatorHandoffReceived` on its successor, null on every other session.
      ...(await readSessionCoordinatorHandoffs(this.prisma, session.id)),
      ...(landing ? { landing } : {}),
      shareToken: shareLinks?.[0]?.token ?? null,
      sharedAt: shareLinks?.[0]?.createdAt ?? null,
      settings: sessionSettingsOf(session, session.workspace?.env, SessionsService.engineLive(session)),
      usage,
      engineVersion,
      // `permissionMode` (the intent) and `actualPermissionMode`/`actualPermissionModeAt` (what the engine runs
      // in) ride along in the spread; here, how the actual mode came to be (actual-permission-mode.ts).
      ...permissionModeChangesOfDetail(permissionModeChanges),
    }, Date.now(), landing);
    const phaseFields = await readOneSessionPhaseFields(this.prisma, session.id);
    // Whether its runner is away and why, as the list row says it (listRowsByIds): only while something executes.
    const runnerAway = phaseFields?.phase === 'RUNNING' && session.assignedRunner
      ? runnerAwayOf({
        ...session.assignedRunner,
        ...await this.prisma.runner.findUnique({
          where: { id: session.assignedRunner.id }, select: { heartbeatDraining: true, selfUpdate: true },
        }),
      })
      : null;
    return {
      ...detail,
      // phase, released, lastTurnOutcome, waitingOn (sessions/session-phase.ts), as every payload kind carries them.
      // Added after the words: withSessionState takes the stored `phase` off the row, which this read replaces.
      ...phaseFields,
      runnerUnreachable: runnerAway !== null,
      runnerAway,
      // The Background mark's inputs, activity and runningBgCount, as the list row reads them.
      ...(await readOneSessionBackgroundFields(this.prisma, session.id)),
    };
  }

  /**
   * The detail a LANDING link answers with before its session row exists (LS1): the subject's view
   * under the same keys a session detail carries, so a client that opened the link draws the page
   * instead of a 404. `status` is the container lifecycle the row would have — AWAITING_INPUT
   * while the subject is open, SUCCEEDED / CANCELLED once it settled.
   */
  private static landingOnlyDetail(id: string, landing: SessionLandingView<Date>): any {
    // The status the container's writer would write (projects/landing-session.ts): one rule, not a copy of it.
    const status = landingContainerStatus(landing);
    return {
      id,
      title: null,
      prompt: null,
      status,
      completedAt: landing.settledAt,
      archivedAt: landing.settledAt,
      deletedAt: null,
      sessionKind: SESSION_KIND_LANDING,
      workspace: null,
      assignedRunner: null,
      tags: [],
      createdAt: landing.openedAt,
      landing,
    };
  }

  /**
   * Hand a merge recovery to its repair conversation. The parent link is written by the server so
   * the original session can show the child's live/terminal state after navigation or a reload.
   *
   * Continue repair, Reply in repair session and Prepare PR candidate all reach the repair the
   * parent's detail shows (`mergeRepairSession`: its newest child not in Trash), so a repair keeps
   * the context of its earlier rounds (S2 of project 34hIv3wbdtsxpc5RzDlOk):
   *   - PENDING or RUNNING: answered as it is, with no message;
   *   - waiting for input, or ended in a way that can be resumed: handed where the recovery stands
   *     now (mergeRecoveryContinuePrompt) — see continueMergeRepair;
   *   - FAILED, refused that message, or none at all: a new repair session, opened as it always was.
   * The answer is the repair session in the shape it always had.
   */
  async startMergeRepair(ownerId: string, id: string, preparePR = false) {
    const parent = await this.prisma.session.findFirst({
      where: { id, ownerId, deletedAt: null },
      select: {
        id: true,
        workspaceId: true,
        assignedRunnerId: true,
        engine: true,
        provider: true,
        providerBuiltin: true,
        ownerId: true,
        mergeRecovery: true,
        sessionKind: true,
        ...WORK_PEOPLE,
      },
    });
    if (!parent) throw new NotFoundException('session not found');
    // A merge repair is a child conversation an engine runs; a LANDING parent has no engine door to
    // repair (§2.9 LS6).
    assertEngineSessionRow(parent);
    const recovery = readMergeRecovery(parent.mergeRecovery);
    if (!recovery || !parent.workspaceId) {
      throw new ConflictException('no merge recovery is available for this session');
    }

    const latest = await this.prisma.session.findFirst({
      where: { ownerId, parentSessionId: parent.id, source: 'merge-repair', deletedAt: null },
      orderBy: { createdAt: 'desc' },
    });
    const latestTurn = latest ? turnStateOf(latest) : null;
    if (latest && (latestTurn === 'QUEUED' || latestTurn === 'IN_FLIGHT')) {
      return withSessionState(withoutQueuedMergeColumns(latest));
    }
    // A repair that was not released by a failure (common/session-release.ts).
    if (latest && !releaseWasFailure(latest)) {
      const continued = await this.continueMergeRepair(ownerId, latest, mergeRecoveryContinuePrompt(recovery, preparePR));
      if (continued) return withSessionState(withoutQueuedMergeColumns(continued));
    }

    const created = await this.create(
      ownerId,
      {
        workspaceId: parent.workspaceId,
        assignedRunnerId: parent.assignedRunnerId ?? undefined,
        // On the engine and the credential the session it repairs ran on.
        engine: (await sessionEngine(this.prisma, parent)) ?? undefined,
        provider: parent.provider ?? undefined,
        prompt: mergeRecoveryPrompt(recovery, preparePR),
      },
      // It works in the repair worktree the runner made for the recovery (recovery.repairWorktree), so a
      // worktree and branch of its own would only be left behind empty, reading as abandoned work.
      { source: 'merge-repair', parentSessionId: parent.id, requestedById: personOf(parent), noWorktree: true },
    );
    return created;
  }

  /**
   * Send `repair` the next step of its recovery through the doors the owner's own message takes:
   * createTurn for a session waiting for input, resume for one that ended, each with every refusal it
   * has. Answers the repair session as that leaves it, or null when it refused the message — a new
   * repair session then takes its place.
   *
   * Another tap's message makes this one send none. Under the session's lock, a message that has got it
   * moving since it was read is joined instead of followed (`coalesce`); a refused resume is read again
   * once the request holding the row has finished, and a revive that request committed is this
   * tap's answer too.
   */
  private async continueMergeRepair(ownerId: string, repair: Session, content: string): Promise<Session | null> {
    const message = { clientTurnId: randomUUID(), content, kind: 'message' as const };
    try {
      if (isReleased(repair)) {
        await this.resume(ownerId, repair.id, message);
      } else {
        await this.createTurn(ownerId, repair.id, { ...message, intent: 'NEXT_TURN' }, {
          coalesce: async (tx, session) =>
            // Held with no turn queued or in flight: nothing to join.
            isHeld(session) && !['QUEUED', 'IN_FLIGHT'].includes(turnStateOf(session) ?? '')
              ? null
              : tx.conversationTurn.findFirst({ where: { sessionId: session.id }, orderBy: { seq: 'desc' } }),
        });
      }
    } catch (error) {
      // A refusal is a 4xx answer; anything else is not the session's to decide, and is thrown on.
      if (!(error instanceof HttpException) || error.getStatus() >= 500) throw error;
      // FOR SHARE waits for a revive still holding the row, so what it committed is read below.
      await this.prisma.$queryRaw`SELECT 1 FROM "session" WHERE id = ${repair.id}::uuid FOR SHARE`;
      const now = await this.prisma.session.findFirst({ where: { id: repair.id, ownerId, deletedAt: null } });
      const turn = now ? turnStateOf(now) : null;
      return turn === 'QUEUED' || turn === 'IN_FLIGHT' ? now : null;
    }
    return this.prisma.session.findUniqueOrThrow({ where: { id: repair.id } });
  }

  /**
   * Stop the pending auto-retry on this session. The user is saying they will decide when
   * (or whether) to send this message again — the transcript card keeps its manual Retry.
   * Idempotent: a retry that already fired, or was never armed, is a no-op.
   */
  async cancelAutoRetry(ownerId: string, id: string): Promise<{ ok: true }> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { id: true, sessionKind: true },
    });
    if (!session) throw new NotFoundException('session not found');
    assertEngineSessionRow(session);
    await this.prisma.session.update({
      where: { id },
      // The claim too (migration 0354): the retry is over, so the session is not on its way to the
      // turn a claim promised — a reader must see a retry given up, not one in flight.
      data: { retryAt: null, retryClaimedAt: null },
    });
    return { ok: true };
  }

  /**
   * Arm it again — the other half of the card's switch.
   *
   * The instant comes from the caller because disarming cleared the only copy the server kept,
   * and re-deriving it here would mean a second implementation of the ingestion path's
   * `retryPlanFor` to drift against. That is safe rather than lax: the same owner can already
   * re-send this message *right now* with the card's Retry button, so an instant they choose can
   * only ever make the re-send happen later than one they can already trigger by hand. The cap
   * is there so a bad clock or a typo can't park a session a year out.
   *
   * Gated on the session still being parked the way the sweeper requires (auto-retry.service):
   * arming one that has since been resumed would drop a re-send into a live conversation.
   */
  async armAutoRetry(ownerId: string, id: string, retryAt: string): Promise<{ retryAt: Date }> {
    await this.assertEngineSession(ownerId, id);
    const at = new Date(retryAt);
    const now = Date.now();
    if (Number.isNaN(at.getTime()) || at.getTime() <= now)
      throw new BadRequestException('retryAt must be a future instant');
    if (at.getTime() - now > MAX_ARM_AHEAD_MS)
      throw new BadRequestException('retryAt is too far out');
    // §13.6 SU6, before the write. Arming a retry on a task whose work has been replaced promises a
    // run that can never happen: the sweep would select it, find the task retired, and disarm it —
    // so the only lasting effect of the click is a countdown in the UI that expires into nothing.
    // Refused here, `retry_at`, `retry_attempts` and `updated_at` are all untouched. A supersession
    // that lands AFTER this is the sweep's to handle, and it does: one disarm, no attempt spent.
    // ONE transaction, project -> task -> session, so the refusal and the write are the same act.
    //
    // A read-then-write here is not enough, and §13.1 AG6 is the case that shows why: a FAILED work
    // Session is not live, so nothing in 0132's activation fence stops its task becoming an
    // aggregate parent — the pre-check can pass and the arm can land against a task that is a
    // roll-up node by the time it commits, promising a retry the sweep will only ever refuse.
    // Taking the task `FOR UPDATE` is what makes the two orders decide the same thing, and it is
    // the mode the shape guard conflicts with.
    // Retried whole. It takes rank 40 then rank 50 then writes the Session row, and everything it
    // decides — the target's task, that task's project, the role the refusal was judged against —
    // is re-read inside the closure, so a re-run judges the state the winning transaction left.
    const armed = await withTransactionRetry(this.prisma, async (tx) => {
      const [target] = await tx.$queryRaw<Array<{
        taskId: string | null; startsTaskWork: boolean; projectId: string | null;
      }>>(Prisma.sql`
        SELECT s."task_id" AS "taskId", s."starts_task_work" AS "startsTaskWork",
               t."project_id" AS "projectId"
          FROM "session" s LEFT JOIN "task" t ON t."id" = s."task_id"
         WHERE s."id" = ${id}::uuid AND s."owner_id" = ${ownerId}::uuid
      `);
      // Another account's session, or none: not found, as disarming answers it — not "not waiting
      // on a retry", which describes a session the caller has.
      if (!target) throw new NotFoundException('session not found');
      if (target.taskId) {
        if (target.projectId) {
          await tx.$queryRaw(Prisma.sql`
            SELECT 1 FROM "project" p WHERE p."id" = ${target.projectId}::uuid FOR NO KEY UPDATE
          `);
        }
        const [locked] = await tx.$queryRaw<Array<{ projectId: string | null }>>(Prisma.sql`
          SELECT t."project_id" AS "projectId" FROM "task" t WHERE t."id" = ${target.taskId}::uuid
           FOR UPDATE
        `);
        // The project taken above came from an unlocked read. Re-confirm it now that the task is
        // held: a task re-filed in between would leave this holding the OLD project while every
        // trigger behind the write reaches for the new one.
        if ((locked?.projectId ?? null) !== (target.projectId ?? null)) {
          throw new ConflictException(
            'this task changed project while the request was being prepared — nothing was '
            + 'changed; retry',
          );
        }
        // Re-read under the lock, in its own statement: the facts are read from a snapshot taken
        // after the row was granted, not from the one the lock request itself used.
        // §13.1 AG6 applies only to a retry of the task's WORK — arming a retry on a conversation
        // about a roll-up node is a normal thing to do and stays available.
        const refusal = await this.taskWorkRefusalFor(
          tx, target.taskId, false, target.startsTaskWork,
        );
        if (refusal) {
          throw new ConflictException(`this retry cannot be armed: ${refusal}`);
        }
      }
      return tx.session.updateMany({
        where: {
          id,
          ownerId,
          deletedAt: null,
          completedAt: null,
          // The role the refusal above was decided against, so a demotion or promotion landing
          // inside this transaction cannot leave the two disagreeing.
          startsTaskWork: target.startsTaskWork,
          taskId: target.taskId,
          OR: [
            // Parked (plan §2.1: A), no end asked.
            { ...turnStateFilter([null]), cancelRequestedAt: null },
            // Released by a failure (common/session-release.ts).
            releaseWasFailureFilter(),
          ],
        },
        // Armed for a LATER instant, so any claim the sweep had in flight is over: the session waits
        // on this retry, not on a turn (migration 0354).
        data: { retryAt: at, retryClaimedAt: null },
      });
    }, loggedRetry(this.logger, 'sessions.armAutoRetry'));
    if (!armed.count) throw new BadRequestException('session is not waiting on a retry');
    return { retryAt: at };
  }

  /**
   * The sanitized, read-only transcript of a session a public link opens. NO ownerId — the link
   * was resolved from its token (ShareLinksService.resolve), which is the capability, and this is
   * handed the session that link names. Returns only what a viewer needs to render the
   * conversation (title, workspace name, status, the event stream); never ownership, billing,
   * runner internals, or worktree/merge state. A trashed (deletedAt) session stops resolving.
   *
   * `events` is the transcript's TAIL page — the newest `limit` (default 200) — with `hasMore`,
   * not the whole history: a coordinator's transcript is megabytes, and the anonymous door was
   * handing all of it to whoever asked. Older events page in over getSharedEventPage, and newer
   * ones over getSharedEventsAfter.
   */
  async getSharedTranscript(sessionId: string, opts: { guestId?: string; limit?: number; maxPayload?: number } = {}) {
    const { head, context } = await this.sharedHeadWithContext(sessionId);
    // A share is another historical transcript reader, so it observes the same replay contract as
    // the authenticated page/SSE paths. In particular, do not expose live-only rows accidentally
    // persisted by an older API during a rolling deployment (or spend a public response on their
    // repeated foreground-shell snapshots). The page query is the owner's own (eventPage).
    const { events, hasMore } = await this.eventPage(sessionId, opts);
    const before = hasMore && events.length > 0 ? events[0]!.seq : null;
    const markers = await projectViewerTimelineMarkers(this.prisma, context, {
      events,
      before,
      after: null,
      nextEventTs: null,
    });
    return repliesForReader(this.prisma, sessionId, opts.guestId, undefined, { ...head, events, markers, hasMore });
  }

  /**
   * What a shared session has added since `after`, a seq its public page already holds, and how it
   * stands now: the root's header fields with the events just newer than that seq, oldest first,
   * sanitized timeline markers for the window, and `after` the cursor to the rest, null once they
   * reach the newest. A page following a live session asks this every few seconds, so one read
   * both grows its tail and redraws its state.
   *
   * The header is read first. A run that ends between the two reads is then still running in this
   * answer, and the page asks once more; read the other way round, the answer could say the run is
   * over while its last events are not in it.
   */
  async getSharedEventsAfter(
    sessionId: string,
    opts: { guestId?: string; after: number; limit?: number; maxPayload?: number },
  ) {
    const { head, context } = await this.sharedHeadWithContext(sessionId);
    const newer = await this.eventPageAfterWithNext(sessionId, opts);
    let markers: Awaited<ReturnType<typeof projectViewerTimelineMarkers>> = [];
    if (this.prisma.runEvent?.findMany) {
      const priorRows = await this.prisma.runEvent.findMany({
        where: {
          sessionId,
          seq: { lte: Math.trunc(opts.after) },
          type: { notIn: [...NON_REPLAYABLE_EVENT_TYPES] },
        },
        orderBy: { seq: 'desc' },
        take: 20,
        select: { seq: true, type: true, payload: true, createdAt: true },
      });
      const priorRow = priorRows.find((row) => !isNoiseSystemEvent(row)) ?? null;
      if (newer.events.length > 0) {
        const before = priorRow ? newer.events[0]!.seq : null;
        markers = await projectViewerTimelineMarkers(this.prisma, context, {
          events: newer.events,
          before,
          after: newer.after,
          nextEventTs: newer.nextEventTs,
        });
      } else if (priorRow && newer.after === null) {
        markers = await projectViewerTimelineMarkers(this.prisma, context, {
          events: [{ seq: priorRow.seq, type: priorRow.type, payload: priorRow.payload, ts: priorRow.createdAt }],
          before: priorRow.seq,
          after: null,
          nextEventTs: null,
        });
      } else if (!priorRow) {
        markers = await projectViewerTimelineMarkers(this.prisma, context, {
          events: [],
          before: null,
          after: newer.after,
          nextEventTs: newer.nextEventTs,
        });
      }
    }
    return repliesForReader(this.prisma, sessionId, opts.guestId, undefined, { ...head, events: newer.events, markers, after: newer.after });
  }

  /**
   * The user and assistant events of a shared transcript, the newest `take` of them, oldest first: the turns a
   * guest reads (getSharedTranscript's projection), behind the same replay fence (`replayableEventSql`), with
   * nothing else of the session. What a guest's ✦ Optimize may read (session-guests, project 3504qZwKVUy7ccEQYo3HR).
   */
  async getSharedTurnEvents(sessionId: string, take: number): Promise<{ seq: number; type: string; payload: unknown }[]> {
    const rows = await this.prisma.$queryRaw<{ seq: number; type: string; payload: unknown }[]>`
      SELECT seq, type, payload
      FROM run_event
      WHERE session_id = ${sessionId}::uuid
        AND type IN (${RunEventType.USER}, ${RunEventType.ASSISTANT})
        AND ${replayableEventSql}
      ORDER BY seq DESC
      LIMIT ${Math.max(1, Math.trunc(take))}
    `;
    return rows.reverse();
  }

  /** A shared session's header — what its public page says of it above the transcript — and nothing
   *  else about it (see getSharedTranscript). A trashed session is the link's 404. */
  async sharedHead(sessionId: string) {
    return (await this.sharedHeadWithContext(sessionId)).head;
  }

  private async sharedHeadWithContext(sessionId: string) {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, deletedAt: null },
      select: {
        ...LEGACY_STATUS_SELECT,
        ...TIMELINE_SESSION_SELECT,
        title: true,
        completedAt: true,
        archivedAt: true,
        deletedAt: true,
        workspace: { select: { name: true } },
      },
    });
    if (!session) throw linkNotFound();
    // Shared readers may know that the owner must answer, but never what the card asks.
    // Keep this in the shared header so public and guest roots and live polling agree.
    const cards = await this.prisma.approval.findMany({
      where: { sessionId, status: 'PENDING' },
      select: { id: true, toolName: true },
    });
    const waitingOnOwner = cards.length > 0 && (await visibleQuestions(this.prisma, cards)).length > 0;
    const stateful = withSessionState(session, (await readLandingSettlements(this.prisma, [session])).get(session.id));
    // A parked session can still be working (a self-driven turn, a sub-agent, a job, a wait that
    // wakes it): without this the page read its AWAITING_INPUT as idle and said "Awaiting reply".
    // And the jobs still running beside it: the Background mark's two inputs, as the list row reads them.
    const background = await readOneSessionBackgroundFields(this.prisma, session.id);
    const phase = await readOneSessionPhaseFields(this.prisma, session.id);
    return {
      head: {
        waitingOnOwner,
        title: session.title,
        workspaceName: session.workspace?.name ?? null,
        status: stateful.status,
        activity: background?.activity ?? null,
        runningBgCount: background?.runningBgCount ?? 0,
        runStatus: stateful.runStatus,
        sessionState: stateful.sessionState,
        runState: stateful.runState,
        lifecycleState: stateful.lifecycleState,
        filingState: stateful.filingState,
        ...phase,
        // The class and code only: the provider's own words can name the owner's account, as the error can.
        ...(phase?.failureReason ? { failureReason: { ...phase.failureReason, said: null } } : {}),
        createdAt: session.createdAt,
      },
      context: toTimelineSessionContext(session.ownerId ?? '', session),
    };
  }

  /** A guest's header (the guest door's reads and its stream's `head` frames): the shared header, and the messages
   *  still waiting to be delivered (guestQueuedMessages). A public link's header has no queue. */
  async guestHead(sessionId: string) {
    const head = await this.sharedHead(sessionId);
    return { ...head, queued: await this.guestQueuedMessages(sessionId) };
  }

  /**
   * The messages a guest is shown waiting to be delivered (@orbit/shared GuestQueuedMessage): the owner's active queue
   * (listQueuedTurns 'active', which lists an unclaimed session's opening too) narrowed to words somebody sent, each
   * with who sent it. Left out: Orbit's own turns and another session's message (cards), a `!` command and a steer,
   * a message held for its translation, one whose delivery failed or is unconfirmed — the owner's to settle — and any
   * guest's message, which no other guest reads before it is delivered (the guest reads their own at /turns).
   */
  async guestQueuedMessages(sessionId: string): Promise<GuestQueuedMessage[]> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, deletedAt: null },
      select: { ownerId: true, ...RELEASE_FAILURE_SELECT },
    });
    if (!session) throw linkNotFound();
    // Failed sessions keep their un-echoed carrying turn in `listQueuedTurns('active')` so the
    // owner can still read what they sent above RunNeverStartedCard; it is not waiting to be
    // delivered, so a guest view must not label it Queued.
    if (releaseWasFailure(session)) return [];
    const turns = (await this.listQueuedTurns(session.ownerId, sessionId, 'active')).filter(
      (t) => t.kind === 'message' && !t.delivery && !t.authoredByOrbit && !t.sessionMessage && !t.sessionReplies
        && (!t.translation || t.translation.state === 'DONE' || t.translation.state === 'SENT_AS_WRITTEN'),
    );
    if (turns.length === 0) return [];
    const rows = await this.prisma.conversationTurn.findMany({
      where: { sessionId, id: { in: turns.map((t) => t.turnId) } },
      select: { id: true, externalSenderSource: true, externalSenderName: true },
    });
    const senders = new Map(rows.map((r) => [r.id, externalSenderOf(r)]));
    return turns.filter((t) => senders.get(t.turnId)?.source !== 'ORBIT_GUEST').map((t) => {
      const from = senders.get(t.turnId);
      return {
        turnId: t.turnId,
        content: t.content,
        createdAt: t.createdAt,
        attachments: t.attachments,
        ...(from ? { externalSender: from } : {}),
        ...(t.translation ? { translation: { state: t.translation.state, from: t.translation.from, original: t.translation.original } } : {}),
      };
    });
  }

  /** getEventPage for a share link's session: an older page of the shared transcript
   *  (`before`/`limit`), or its tail when `before` is absent, with sanitized viewer timeline
   *  markers for the page's time slice. Same query, cap and truncation as the owner's page. */
  async getSharedEventPage(
    sessionId: string,
    opts: { guestId?: string; before?: number; limit?: number; maxPayload?: number },
  ) {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, deletedAt: null },
      select: TIMELINE_SESSION_SELECT,
    });
    if (!session) throw linkNotFound();
    const { events, hasMore } = await this.eventPage(sessionId, opts);
    const before = hasMore && events.length > 0 ? events[0]!.seq : null;
    let nextEventTs: Date | null = null;
    let after: number | null = null;
    if (typeof opts.before === 'number' && Number.isFinite(opts.before)) {
      const boundSeq = events.length > 0 ? events[events.length - 1]!.seq : Math.trunc(opts.before) - 1;
      const [nextRow] = await this.prisma.$queryRaw<{ seq: number; createdAt: Date }[]>`
        SELECT seq, created_at AS "createdAt"
        FROM run_event
        WHERE session_id = ${sessionId}::uuid
          AND seq > ${boundSeq}
          AND ${replayableEventSql}
        ORDER BY seq ASC
        LIMIT 1
      `;
      if (nextRow) {
        nextEventTs = nextRow.createdAt;
        after = events.length > 0 ? events[events.length - 1]!.seq : null;
      }
    }
    const markers = await projectViewerTimelineMarkers(
      this.prisma,
      toTimelineSessionContext(session.ownerId ?? '', session),
      { events, before, after, nextEventTs },
    );
    return repliesForReader(this.prisma, sessionId, opts.guestId, undefined, { events, markers, hasMore });
  }

  /**
   * getEventFull for a share link: one event's untrimmed payload, for a card that came back
   * `truncated`. Behind the same replay fence as the shared pages, so a seq the transcript does
   * not show (a progress ping, a live-only row) is not reachable by asking for it directly.
   */
  async getSharedEventFull(
    sessionId: string,
    seq: number,
    guestId?: string,
  ): Promise<{ seq: number; type: string; payload: unknown; turnId: string | null; ts: Date }> {
    const [row] = await this.prisma.$queryRaw<
      { seq: number; type: string; payload: unknown; turnId: string | null; createdAt: Date }[]
    >`
      SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
      FROM run_event
      WHERE session_id = ${sessionId}::uuid
        AND seq = ${seq}
        AND ${replayableEventSql}
    `;
    if (!row) throw new NotFoundException('event not found');
    const event = { seq: row.seq, type: row.type, payload: row.payload, turnId: row.turnId ?? null, ts: row.createdAt };
    return (await repliesForReader(this.prisma, sessionId, guestId, undefined, { events: [event] })).events[0];
  }

  /**
   * A page of a session's persisted events for tail-first lazy loading. `tail` returns the
   * newest N events (initial paint); `before`+`limit` return the N events immediately older
   * than a seq (scroll-up). Both share one newest-first query that takes one extra row to
   * report `hasMore`, then returns the page in chronological (seq asc) order.
   *
   * Two things shrink what a page costs on a slow link. The `system` progress pings no client
   * renders and any live-only events a legacy API accidentally persisted are filtered out in the
   * query (`replayableEventSql`): new pings are no longer stored, and rows stored before that do
   * not ride a historical wire. Filtering
   * in SQL rather than after it means `take` counts events the reader can actually use. And
   * `maxPayload` (opt-in, see truncate-payload) clips bulky tool call/result bodies to a preview
   * and marks those events `truncated`, so the client downloads what the folded transcript shows
   * and refetches the rest per card from getEventFull.
   */
  /** A page of the session's mode changes older than the detail's (GET /sessions/:id/permission-mode-changes). */
  async getPermissionModeChangePage(
    userId: string,
    id: string,
    opts: { before?: number; limit?: number },
  ): Promise<SessionPermissionModeChangePage> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('session not found');
    return readPermissionModeChangePage(this.prisma, id, opts);
  }

  async getEventPage(
    userId: string,
    id: string,
    opts: { tail?: number; before?: number; limit?: number; maxPayload?: number },
  ): Promise<TranscriptPage> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: TIMELINE_SESSION_SELECT,
    });
    if (!session) throw new NotFoundException('session not found');
    const { events, hasMore } = await this.eventPage(id, opts);
    const before = hasMore && events.length > 0 ? events[0]!.seq : null;
    let nextEventTs: Date | null = null;
    let after: number | null = null;
    if (typeof opts.before === 'number' && Number.isFinite(opts.before)) {
      const boundSeq = events.length > 0 ? events[events.length - 1]!.seq : Math.trunc(opts.before) - 1;
      const [nextRow] = await this.prisma.$queryRaw<{ seq: number; createdAt: Date }[]>`
        SELECT seq, created_at AS "createdAt"
        FROM run_event
        WHERE session_id = ${id}::uuid
          AND seq > ${boundSeq}
          AND ${replayableEventSql}
        ORDER BY seq ASC
        LIMIT 1
      `;
      if (nextRow) {
        nextEventTs = nextRow.createdAt;
        after = events.length > 0 ? events[events.length - 1]!.seq : null;
      }
    }
    const markers = await projectSessionTimelineMarkers(
      this.prisma,
      toTimelineSessionContext(userId, session),
      { events, before, after, nextEventTs },
    );
    return {
      events,
      markers,
      hasMore,
      before,
      after,
    };
  }

  /** getEventPage's query, for a session the caller has already resolved — by owner there, by
   *  share link in getSharedTranscript / getSharedEventPage. */
  private async eventPage(
    id: string,
    opts: { tail?: number; before?: number; limit?: number; maxPayload?: number },
  ): Promise<{
    events: {
      seq: number;
      type: string;
      payload: unknown;
      turnId: string | null;
      ts: Date;
      truncated?: true;
    }[];
    hasMore: boolean;
  }> {
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? opts.tail ?? 200), 1), 500);
    const before =
      typeof opts.before === 'number' && Number.isFinite(opts.before)
        ? Prisma.sql`AND seq < ${Math.trunc(opts.before)}`
        : Prisma.empty;
    // Raw because replayableEventSql includes a jsonb key-subtraction Prisma's filter language
    // cannot spell, and because the filter must run before the page LIMIT.
    // Index Scan Backward on (session_id, seq) still drives it — the filter just skips pings on
    // the way, and the scan stops as soon as `take + 1` renderable rows are in hand.
    const rows = await this.prisma.$queryRaw<
      { seq: number; type: string; payload: unknown; turnId: string | null; createdAt: Date }[]
    >`
      SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
      FROM run_event
      WHERE session_id = ${id}::uuid
        ${before}
        AND ${replayableEventSql}
      ORDER BY seq DESC
      LIMIT ${take + 1}
    `; // one extra row: its presence means older events remain
    const hasMore = rows.length > take;
    const page = (hasMore ? rows.slice(0, take) : rows).reverse(); // back to seq asc
    return {
      hasMore,
      events: page.map((e) => toPageEvent(e, opts.maxPayload)),
    };
  }

  /**
   * The page of a session's transcript around ONE target — a conversation turn, a run event, a
   * tool call, a server-projected timeline marker (`<kind>:<refId>`), or an ISO 8601 timestamp.
   * `limit` events centred on the target, the anchor saying where it resolved to, server-projected
   * `markers` for the page's time slice, and a cursor each way: `before` and `after`.
   *
   * Everything that is not the caller's record/marker in the caller's session is the same 404:
   * another owner's session, a record or marker of another session (and so of another owner), a
   * record the transcript shows nothing of, or a pre-handoff historical marker.
   */
  async getEventPageAround(
    userId: string,
    id: string,
    opts: { around: string; limit?: number; maxPayload?: number },
  ): Promise<TranscriptPage & { anchor: TranscriptAnchor }> {
    const target = parseAroundTarget(opts.around);
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: TIMELINE_SESSION_SELECT,
    });
    if (!session) throw new NotFoundException('session not found');
    const context = toTimelineSessionContext(userId, session);
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 200), 1), 500);

    if (target.kind === 'marker' || target.kind === 'timestamp') {
      let targetTs: Date;
      let exactSeq: number | undefined;
      let resolvedMarkerId: string | null = null;
      if (target.kind === 'marker') {
        const marker = await resolveTimelineMarkerTarget(this.prisma, context, target.markerId);
        if (!marker) throw new NotFoundException('marker not found in this session');
        targetTs = marker.at;
        exactSeq = marker.exactSeq;
        resolvedMarkerId = marker.id;
      } else {
        targetTs = target.at;
      }

      const anchorSeq = exactSeq ?? (await this.prisma.$queryRaw<{ seq: number }[]>`
        SELECT seq
        FROM run_event
        WHERE session_id = ${id}::uuid
          AND created_at <= (${targetTs}::timestamptz AT TIME ZONE 'UTC')
          AND ${replayableEventSql}
        ORDER BY seq DESC
        LIMIT 1
      `)[0]?.seq ?? null;

      let events: ReturnType<typeof toPageEvent>[];
      let before: number | null;
      let after: number | null;
      let nextEventTs: Date | null;

      if (anchorSeq !== null) {
        const [older, newer] = await Promise.all([
          this.prisma.$queryRaw<PageRow[]>`
            SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
            FROM run_event
            WHERE session_id = ${id}::uuid
              AND seq < ${anchorSeq}
              AND ${replayableEventSql}
            ORDER BY seq DESC
            LIMIT ${take + 1}
          `,
          this.prisma.$queryRaw<PageRow[]>`
            SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
            FROM run_event
            WHERE session_id = ${id}::uuid
              AND seq >= ${anchorSeq}
              AND ${replayableEventSql}
            ORDER BY seq ASC
            LIMIT ${take + 1}
          `,
        ]);
        const sliced = pageAround(older, newer, take);
        events = sliced.events.map((e) => toPageEvent(e, opts.maxPayload));
        before = sliced.before;
        after = sliced.after;
        nextEventTs = sliced.nextAfter?.createdAt ?? null;
      } else {
        // Target sits before the very first event (or session has no events yet): open page 1 (`before: null`).
        const rows = await this.prisma.$queryRaw<PageRow[]>`
          SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
          FROM run_event
          WHERE session_id = ${id}::uuid
            AND ${replayableEventSql}
          ORDER BY seq ASC
          LIMIT ${take + 1}
        `;
        const hasNewer = rows.length > take;
        const kept = hasNewer ? rows.slice(0, take) : rows;
        events = kept.map((e) => toPageEvent(e, opts.maxPayload));
        before = null;
        after = hasNewer && kept.length > 0 ? kept[kept.length - 1]!.seq : null;
        nextEventTs = hasNewer ? (rows[take]?.createdAt ?? null) : null;
      }

      const window = { events, before, after, nextEventTs };
      const markers = await projectSessionTimelineMarkers(this.prisma, context, window);
      const placedMarker = resolvedMarkerId ? markers.find((m) => m.id === resolvedMarkerId) : undefined;
      const afterSeq = placedMarker?.afterSeq ?? placeMarkerInWindow(targetTs, window, exactSeq) ?? (before === null ? 'head' : anchorSeq ?? 'head');
      const atIso = targetTs.toISOString();
      return {
        anchor: {
          kind: target.kind,
          id: resolvedMarkerId ?? atIso,
          seq: typeof afterSeq === 'number' ? afterSeq : null,
          afterSeq,
          at: atIso,
        },
        events,
        markers,
        hasMore: before !== null,
        before,
        after,
      };
    }

    const record = target.kind === 'uuid'
      ? { id: target.id, toolUseId: null }
      : { id: null, toolUseId: target.toolUseId };
    const [found] = await this.prisma.$queryRaw<{ kind: TranscriptRecordKind; seq: number | null }[]>(
      transcriptAnchorSql(id, record),
    );
    if (!found || found.seq === null) throw new NotFoundException('record not found in this session');
    // Each side read one row past the whole page, so pageAround can hand one side's unused room to
    // the other and still tell whether rows remain beyond what it kept.
    const [older, newer] = await Promise.all([
      this.prisma.$queryRaw<PageRow[]>`
        SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
        FROM run_event
        WHERE session_id = ${id}::uuid
          AND seq < ${found.seq}
          AND ${replayableEventSql}
        ORDER BY seq DESC
        LIMIT ${take + 1}
      `,
      this.prisma.$queryRaw<PageRow[]>`
        SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
        FROM run_event
        WHERE session_id = ${id}::uuid
          AND seq >= ${found.seq}
          AND ${replayableEventSql}
        ORDER BY seq ASC
        LIMIT ${take + 1}
      `,
    ]);
    const page = pageAround(older, newer, take);
    const events = page.events.map((e) => toPageEvent(e, opts.maxPayload));
    const markers = await projectSessionTimelineMarkers(this.prisma, context, {
      events,
      before: page.before,
      after: page.after,
      nextEventTs: page.nextAfter?.createdAt ?? null,
    });
    return {
      anchor: { kind: found.kind, id: found.kind === 'tool_call' ? record.toolUseId! : record.id!, seq: found.seq },
      events,
      markers,
      hasMore: page.before !== null,
      before: page.before,
      after: page.after,
    };
  }

  /**
   * The page just NEWER than a seq — the `after` cursor of a page read from the middle, paging back
   * down towards the tail. The mirror of `before=`: `limit` events with seq above `after`, oldest
   * first, and the cursor for the page after that, null once the page reaches the newest event.
   */
  async getEventPageAfter(
    userId: string,
    id: string,
    opts: { after: number; limit?: number; maxPayload?: number },
  ): Promise<TranscriptPage> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: TIMELINE_SESSION_SELECT,
    });
    if (!session) throw new NotFoundException('session not found');
    const after = Math.trunc(opts.after);
    const [newer, older] = await Promise.all([
      this.eventPageAfterWithNext(id, opts),
      this.prisma.$queryRaw<{ found: boolean }[]>`
        SELECT EXISTS (
          SELECT 1 FROM run_event
          WHERE session_id = ${id}::uuid
            AND seq <= ${after}
            AND ${replayableEventSql}
        ) AS "found"
      `,
    ]);
    const hasOlder = older[0]?.found === true;
    const before = hasOlder ? (newer.events[0]?.seq ?? after + 1) : null;
    const markers = await projectSessionTimelineMarkers(
      this.prisma,
      toTimelineSessionContext(userId, session),
      { events: newer.events, before, after: newer.after, nextEventTs: newer.nextEventTs },
    );
    return {
      events: newer.events,
      markers,
      hasMore: hasOlder,
      before,
      after: newer.after,
    };
  }

  /** getEventPageAfter's newer half, for a session the caller has already resolved — by owner there,
   *  by share link in getSharedEventsAfter: `limit` events with seq above `after`, oldest first, and
   *  the cursor to the page after them, null once they reach the newest event. */
  private async eventPageAfter(
    id: string,
    opts: { after: number; limit?: number; maxPayload?: number },
  ): Promise<Pick<TranscriptPage, 'events' | 'after'>> {
    const { events, after } = await this.eventPageAfterWithNext(id, opts);
    return { events, after };
  }

  private async eventPageAfterWithNext(
    id: string,
    opts: { after: number; limit?: number; maxPayload?: number },
  ): Promise<Pick<TranscriptPage, 'events' | 'after'> & { nextEventTs: Date | null }> {
    const take = Math.min(Math.max(Math.trunc(opts.limit ?? 200), 1), 500);
    const rows = await this.prisma.$queryRaw<PageRow[]>`
      SELECT seq, type, payload, turn_id AS "turnId", created_at AS "createdAt"
      FROM run_event
      WHERE session_id = ${id}::uuid
        AND seq > ${Math.trunc(opts.after)}
        AND ${replayableEventSql}
      ORDER BY seq ASC
      LIMIT ${take + 1}
    `;
    const hasNewer = rows.length > take;
    const events = hasNewer ? rows.slice(0, take) : rows;
    return {
      events: events.map((e) => toPageEvent(e, opts.maxPayload)),
      after: hasNewer ? events[events.length - 1].seq : null,
      nextEventTs: hasNewer ? (rows[take]?.createdAt ?? null) : null,
    };
  }

  /**
   * Find inside ONE session, over its whole history rather than the tail the client happens to
   * have loaded — the transcript is tail-first, so "where did I see that" is usually older than
   * the loaded window, and half of it (folded tool bodies, payloads the page trimmed to a
   * preview) isn't in the client's DOM at all even when it is loaded.
   *
   * A plain scan, deliberately: bounded to one session, the partial index that skips noise
   * events leaves only renderable rows — p99 789 — so the ILIKE usually runs over a few hundred
   * payloads. That's also why CONTENT_MIN_CHARS doesn't apply: the global palette's floor exists
   * because a sub-trigram pattern makes pg_trgm recheck every indexed row in the *deployment*,
   * which a single session's few hundred rows can't reproduce.
   *
   * Matching is the same two-step the palette uses (see `broaden`): the phrase, and — only when
   * the session doesn't contain it — every word of it, so half-remembering a line still finds it.
   * The scan is what costs, so the second step is a second query; `eventRows` says why.
   */
  async searchEvents(
    userId: string,
    id: string,
    q: string | undefined,
    limit?: number,
  ): Promise<EventSearchResponse> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: TIMELINE_SESSION_SELECT,
    });
    if (!session) throw new NotFoundException('session not found');
    // Both sides lose `*` and backticks (see the column below), so the query is stripped with the
    // same brush before it's escaped — otherwise searching for something the user copied out of a
    // rendered reply, marks and all, would match nothing.
    const norm = normalizeSearchQuery(stripEmphasis(q ?? ''));
    if (!norm) return { q: '', total: 0, hits: [] };
    const take = Math.min(Math.max(Math.trunc(limit ?? 100), 1), 200);
    const context = toTimelineSessionContext(userId, session);
    let matched = norm;
    let [rows, allMarkers] = await Promise.all([
      this.eventRows(id, norm, take),
      collectSearchableTimelineMarkers(this.prisma, context),
    ]);
    let matchedMarkers = matchTimelineMarkers(allMarkers, norm);
    if (rows.length === 0 && matchedMarkers.length === 0) {
      const wide = broaden(norm);
      if (wide) {
        matched = wide;
        rows = await this.eventRows(id, wide, take);
        matchedMarkers = matchTimelineMarkers(allMarkers, wide);
      }
    }
    // A short page is its own total — the LIMIT didn't cut anything, so there is nothing to count.
    // Only a full page needs asking, and then only up to a ceiling (see `eventTotal`).
    const eventCounted = rows.length < take ? { total: rows.length } : await this.eventTotal(id, matched);

    const eventHits: EventSearchHit[] = rows.map((r) => ({
      seq: r.seq,
      type: r.type,
      toolName: r.toolName ?? null,
      ts: r.ts,
      // Collapsed for the same reason the palette collapses: a window cut out of a markdown
      // body or a JSON blob is full of newlines and would render as an accordion.
      snippet: (r.snippet ?? '').replace(/\s+/g, ' ').trim(),
    }));

    const markerCandidates = [...matchedMarkers]
      .sort((a, b) => b.marker.at.getTime() - a.marker.at.getTime() || b.marker.id.localeCompare(a.marker.id))
      .slice(0, take);

    let markerHits: EventSearchHit[] = [];
    if (markerCandidates.length > 0) {
      const needAnchor = markerCandidates.filter((item) => item.marker.exactSeq === undefined);
      const anchorByIdx = new Map<number, number>();
      if (needAnchor.length > 0) {
        const timestamps = needAnchor.map((item) => item.marker.at.toISOString());
        const anchored = await this.prisma.$queryRaw<Array<{ idx: number; seq: number | null }>>`
          SELECT t.idx::int AS "idx", e.seq AS "seq"
          FROM unnest(${timestamps}::timestamptz[]) WITH ORDINALITY AS t(at_ts, idx)
          LEFT JOIN LATERAL (
            SELECT re.seq
            FROM run_event re
            WHERE re.session_id = ${id}::uuid
              AND re.created_at <= (t.at_ts AT TIME ZONE 'UTC')
              AND ${replayableEventSql}
            ORDER BY re.seq DESC
            LIMIT 1
          ) e ON true
        `;
        for (const row of anchored) {
          anchorByIdx.set(row.idx - 1, row.seq ?? 0);
        }
      }
      let anchorCursor = 0;
      markerHits = markerCandidates.map((item) => {
        const seq = item.marker.exactSeq !== undefined
          ? item.marker.exactSeq
          : (anchorByIdx.get(anchorCursor++) ?? 0);
        return {
          seq,
          type: 'marker',
          toolName: null,
          ts: item.marker.at,
          snippet: item.snippet,
          around: item.marker.id,
          markerId: item.marker.id,
          markerKind: item.marker.kind,
        };
      });
    }

    const hits = markerHits.length === 0
      ? eventHits
      : [...eventHits, ...markerHits]
          .sort((a, b) => {
            const ta = a.ts instanceof Date ? a.ts.getTime() : Date.parse(String(a.ts));
            const tb = b.ts instanceof Date ? b.ts.getTime() : Date.parse(String(b.ts));
            if (Number.isFinite(ta) && Number.isFinite(tb) && ta !== tb) return tb - ta;
            if (a.seq !== b.seq) return b.seq - a.seq;
            return (b.markerId ?? '').localeCompare(a.markerId ?? '');
          })
          .slice(0, take);

    return {
      q: norm.raw,
      total: eventCounted.total + matchedMarkers.length,
      ...(eventCounted.totalCapped ? { totalCapped: true } : {}),
      hits,
    };
  }

  /**
   * One pass of in-session find, for whichever form of the query it is handed.
   *
   * Deliberately one scan per form rather than one scan answering both. Evaluating the phrase
   * inside a widened scan looks cheaper — one round trip instead of two — but it makes the
   * *common* case pay the widened price: the words of a query match far more of a session than
   * the phrase does, and everything they admit has to be carried through the sort and the window
   * count. On this deployment's largest session (111k renderable events) that was 13.1s against
   * the 2.0s the phrase alone costs. Asking the cheap question first, and the expensive one only
   * when it came back empty, is the same shape the palette uses and for the same reason.
   */
  private async eventRows(
    id: string,
    norm: NormalizedSearchQuery,
    take: number,
  ): Promise<{ seq: number; type: string; toolName: string | null; ts: Date; snippet: string | null }[]> {
    return this.prisma.$queryRaw<
      { seq: number; type: string; toolName: string | null; ts: Date; snippet: string | null }[]
    >(Prisma.sql`
      WITH ${eventBodySql(id)}
      SELECT
        seq,
        type,
        created_at AS "ts",
        payload->>'name' AS "toolName",
        -- Same ±60 window as the ⌘K palette, and for the same reason: a match can sit deep
        -- inside a multi-KB body, so the cut has to happen in SQL. strpos is literal while
        -- ILIKE is not, which is why the pattern escapes % and _ (see search-query.ts).
        --
        -- The whole phrase first, so a row that has it verbatim shows it; strpos returns 0 when
        -- it doesn't — which is the normal case on a broadened pass — and the window falls back
        -- to the anchor, which the WHERE guarantees is in there somewhere.
        substr(
          text,
          greatest(
            1,
            coalesce(
              nullif(strpos(lower(text), lower(${norm.raw})), 0),
              strpos(lower(text), lower(${norm.anchor}))
            ) - 60
          ),
          length(${norm.raw}) + 120
        ) AS "snippet"
      FROM body
      -- No window count here on purpose. A count(*) OVER () has to see every match before it can
      -- emit the first row, which forbids the backward index scan from stopping at LIMIT: on the
      -- 111k-event session that was 9038ms against 162ms for the same query without it. The total
      -- is asked for separately, and only when the page came back full.
      WHERE ${eventMatchSql(norm)}
      ORDER BY seq DESC
      LIMIT ${take}::int
    `);
  }

  /**
   * How many events match, counted only as far as it is worth counting.
   *
   * The exact figure costs a full scan of the session — nothing about "how many" can stop early —
   * and its only consumer is a label reading "100 of 240". Past a point that label doesn't get
   * more useful, so the count stops at EVENT_TOTAL_CAP and says it stopped; the client renders
   * "1000+". Below the cap the answer is exact, which is every ordinary session.
   */
  private async eventTotal(
    id: string,
    norm: NormalizedSearchQuery,
  ): Promise<{ total: number; totalCapped?: true }> {
    const [row] = await this.prisma.$queryRaw<{ n: number }[]>(Prisma.sql`
      WITH ${eventBodySql(id)}
      SELECT count(*)::int AS n
      FROM (
        -- The LIMIT is what makes this cheap on the sessions that need it: a query matching most
        -- of a huge session stops after the ceiling instead of counting all of it.
        SELECT 1 FROM body WHERE ${eventMatchSql(norm)} LIMIT ${EVENT_TOTAL_CAP + 1}
      ) capped
    `);
    const n = row?.n ?? 0;
    return n > EVENT_TOTAL_CAP ? { total: EVENT_TOTAL_CAP, totalCapped: true } : { total: n };
  }

  /**
   * One event's untrimmed payload, fetched when the user expands a card whose page/stream copy
   * came back `truncated`. Keyed by seq (unique per session) rather than row id, since that's
   * the only identity a client holds.
   */
  async getEventFull(
    userId: string,
    id: string,
    seq: number,
  ): Promise<{ seq: number; type: string; payload: unknown; turnId: string | null; ts: Date }> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('session not found');
    const row = await this.prisma.runEvent.findFirst({
      where: { sessionId: id, seq },
      select: { seq: true, type: true, payload: true, turnId: true, createdAt: true },
    });
    if (!row) throw new NotFoundException('event not found');
    return {
      seq: row.seq,
      type: row.type,
      payload: row.payload,
      turnId: row.turnId ?? null,
      ts: row.createdAt,
    };
  }

  /**
   * The authoritative, complete list of background shells the session ever launched — every
   * Bash(run_in_background), and the workspace's own background sub-agents and workflows (an async
   * Agent call, a Workflow call) — with output recovered from the workspace's persisted Read polls of the
   * `.output` file. Derived server-side over ALL of the session's persisted events (not just the
   * client's loaded tail window), so the "Background processes" tray shows the same complete list
   * on every client regardless of how much transcript is loaded. Reuses the exact derivation the
   * web client overlays live (@orbit/shared deriveBackgroundShells), so the two never drift.
   */
  /** A session's SubAgent runs, oldest first (`GET /sessions/:id/subagents`). */
  async listSubagentRuns(userId: string, id: string): Promise<SubagentRunView[]> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: { assignedRunnerId: true, assignedRunner: { select: { modelCatalog: true } } },
    });
    if (!session) throw new NotFoundException('session not found');
    const rows = await this.prisma.subagentRun.findMany({
      where: { sessionId: id },
      orderBy: { createdAt: 'asc' },
      include: { workspace: { select: { name: true } } },
    });
    if (rows.length === 0) return [];
    // The owner's keys and the shared rows anyone may pick: only their model names are read.
    const providers = await this.prisma.modelProvider.findMany({
      where: { OR: [{ ownerId: userId }, { ownerId: null }] },
      select: { runtime: true, presetSlug: true, followsPreset: true, models: true, defaultModel: true },
    });
    const catalog = session.assignedRunner?.modelCatalog as RunnerModelCatalog | null | undefined;
    const labels = modelLabels(providers.map((row) => withPreset(row)), catalog);

    // Derive FIFO slotWait for any RUNNING rows from the runner(s) hosting them.
    const running = rows.filter((row) => row.status === 'RUNNING');
    const runnerIds = [...new Set(
      running.map((row) => row.targetRunnerId ?? session.assignedRunnerId).filter((rid): rid is string => Boolean(rid)),
    )];
    const slotWaits = new Map<string, SubagentSlotWait>();
    if (runnerIds.length > 0) {
      const now = Date.now();
      const runners = await this.prisma.runner.findMany({
        where: { id: { in: runnerIds } },
        select: {
          id: true,
          name: true,
          displayName: true,
          status: true,
          maxConcurrent: true,
          lastHeartbeatAt: true,
          presence: {
            select: {
              lastBeatAt: true,
              lastHeardAt: true,
              backgroundJobSessionIds: true,
              subagentSlots: true,
              queuedSubagentRunIds: true,
            },
          },
        },
      });
      const activeCounts = await runningSessionCounts(this.prisma, runners, now);
      const runnerById = new Map(runners.map((r) => [r.id, r]));
      // Fallback FIFO order for unclaimed remote runs on runners that have not reported queuedSubagentRunIds yet.
      const unclaimedRemoteRunnerIds = [...new Set(
        running
          .filter((row) => row.targetRunnerId && !row.claimedAt)
          .map((row) => row.targetRunnerId!),
      )];
      const unclaimedByRunner = new Map<string, string[]>();
      if (unclaimedRemoteRunnerIds.length > 0) {
        const unclaimed = await this.prisma.subagentRun.findMany({
          where: {
            targetRunnerId: { in: unclaimedRemoteRunnerIds },
            status: 'RUNNING',
            claimedAt: null,
            stopRequestedAt: null,
          },
          orderBy: { createdAt: 'asc' },
          select: { id: true, targetRunnerId: true },
        });
        for (const u of unclaimed) {
          if (!u.targetRunnerId) continue;
          const list = unclaimedByRunner.get(u.targetRunnerId) ?? [];
          list.push(u.id);
          unclaimedByRunner.set(u.targetRunnerId, list);
        }
      }
      for (const row of running) {
        const hostRunnerId = row.targetRunnerId ?? session.assignedRunnerId;
        if (!hostRunnerId) continue;
        const runner = runnerById.get(hostRunnerId);
        if (!runner || !runnerIsOnline(runner, now)) continue;
        const queuedIds = runner.presence?.queuedSubagentRunIds ?? [];
        const runnerLabel = (runner.displayName?.trim() || runner.name || row.workspace?.name || null);
        const active = activeCounts.get(runner.id) ?? 0;
        const limit = runner.maxConcurrent;
        const idx = queuedIds.indexOf(row.id);
        if (idx >= 0) {
          slotWaits.set(row.id, {
            runnerName: row.workspace?.name ?? runnerLabel,
            active: Math.max(active, limit),
            limit,
            position: idx + 1,
            queuedTotal: queuedIds.length,
            since: row.createdAt.toISOString(),
          });
        } else if (row.targetRunnerId && !row.claimedAt && active >= limit) {
          const fallbackList = unclaimedByRunner.get(row.targetRunnerId) ?? [];
          const fallbackIdx = fallbackList.indexOf(row.id);
          slotWaits.set(row.id, {
            runnerName: row.workspace?.name ?? runnerLabel,
            active,
            limit,
            position: fallbackIdx >= 0 ? fallbackIdx + 1 : null,
            queuedTotal: Math.max(fallbackList.length, 1),
            since: row.createdAt.toISOString(),
          });
        }
      }
    }
    // A remote run names its machine when its workspace has several: the workspace alone no longer says where it ran.
    const remoteWorkspaces = [...new Set(rows.flatMap(row => row.targetRunnerId && row.workspaceId ? [row.workspaceId] : []))];
    const machineCounts = remoteWorkspaces.length ? await this.prisma.workspaceMachine.groupBy({
      by: ['workspaceId'],
      where: { ownerId: userId, workspaceId: { in: remoteWorkspaces }, deletedAt: null },
      _count: { _all: true },
    }) : [];
    const severalMachines = new Set(machineCounts.filter(c => c._count._all > 1).map(c => c.workspaceId));
    const namesMachine = (row: (typeof rows)[number]) => !!row.workspaceId && severalMachines.has(row.workspaceId);
    const syncTargets = [...new Set(rows.flatMap(row => row.targetRunnerId && (row.syncBaseSha || namesMachine(row)) ? [row.targetRunnerId] : []))];
    const targets = syncTargets.length ? await this.prisma.runner.findMany({
      where: { ...runnersIn(userId), id: { in: syncTargets } },
      select: { id: true, name: true, displayName: true },
    }) : [];
    const targetNames = new Map(targets.map(r => [r.id, r.displayName?.trim() || r.name]));
    return rows.map(row => subagentRunView({
      ...row,
      targetMachineName: row.targetRunnerId ? targetNames.get(row.targetRunnerId) : undefined,
      machineName: row.targetRunnerId && namesMachine(row) ? targetNames.get(row.targetRunnerId) : undefined,
    }, labels, slotWaits.get(row.id) ?? null));
  }

  /**
   * The owner's stop of one running or queued SubAgent run (POST /sessions/:id/subagents/:runId/stop).
   * An unclaimed remote run ends STOPPED immediately; a claimed remote run or local run is stamped
   * `stopRequestedAt` and the hosting runner is woken to stop it (via heartbeat `stopSubagentRunIds`).
   */
  async stopSubagentRun(ownerId: string, id: string, runId: string): Promise<SubagentRunUpdateResponse> {
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      const session = await tx.session.findFirst({
        where: { id, ownerId },
        select: { id: true, sessionKind: true, assignedRunnerId: true },
      });
      if (!session) throw new NotFoundException('session not found');
      // Stopping a SubAgent is an engine door (§2.9 LS6): landing containers run no SubAgents.
      assertEngineSessionRow(session);
      await tx.$queryRaw`SELECT 1 FROM "session" WHERE "id" = ${id}::uuid FOR UPDATE`;
      const run = await tx.subagentRun.findFirst({ where: { id: runId, sessionId: id } });
      if (!run) throw new NotFoundException('SubAgent run not found');
      if (run.status !== 'RUNNING') {
        return { answer: { runId, status: run.status as SubagentRunStatus, applied: false }, ended: false, wakeRunner: null };
      }
      if (run.targetRunnerId && !run.claimedAt) {
        const attempts = attemptsOf(run.attempts);
        const last = attempts.at(-1);
        if (last?.outcome === 'RUNNING') Object.assign(last, { outcome: 'STOPPED', endedAt: new Date().toISOString() });
        const now = new Date();
        await tx.subagentRun.update({
          where: { id: run.id },
          data: {
            status: 'STOPPED',
            resultSummary: STOPPED_BEFORE_CLAIM_RESULT,
            endedAt: now,
            stopRequestedAt: now,
            attempts: attempts as unknown as Prisma.InputJsonValue,
          },
        });
        await reapApprovalsOfEndedSubagents(tx, id, run.id);
        return {
          answer: { runId, status: 'STOPPED' as SubagentRunStatus, applied: true },
          ended: true,
          wakeRunner: run.targetRunnerId,
        };
      }
      const alreadyRequested = Boolean(run.stopRequestedAt);
      if (!alreadyRequested) {
        await tx.subagentRun.update({ where: { id: run.id }, data: { stopRequestedAt: new Date() } });
      }
      return {
        answer: { runId, status: 'RUNNING' as SubagentRunStatus, applied: !alreadyRequested },
        ended: false,
        wakeRunner: run.targetRunnerId ?? session.assignedRunnerId,
      };
    }, loggedRetry(this.logger, 'sessions.stopSubagentRun'));
    if (outcome.ended) {
      await fileSubagentWake(this.prisma, this, runId).catch((error) =>
        this.logger.warn(`the wake for stopped SubAgent run ${runId} was not filed yet: ${(error as Error).message}`),
      );
    }
    if (outcome.wakeRunner) this.realtime.markRunnerChanged(outcome.wakeRunner);
    this.realtime.publishQueuedTurnsChanged(id);
    return outcome.answer;
  }

  /**
   * A session's Orbit workflows, oldest first (`GET /sessions/:id/workflows`): what its SubAgent runs that are
   * workflow calls belong to. A running one's counts and spend are its calls' so far (workflowRunView).
   */
  async listWorkflowRuns(userId: string, id: string): Promise<WorkflowRunView[]> {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId: userId }, select: { id: true } });
    if (!session) throw new NotFoundException('session not found');
    const rows = await this.prisma.subagentWorkflowRun.findMany({
      where: { sessionId: id },
      orderBy: { createdAt: 'asc' },
      select: WORKFLOW_RUN_VIEW_SELECT,
    });
    const running = rows.filter((row) => row.status === 'RUNNING').map((row) => row.id);
    const calls = running.length === 0 ? [] : await this.prisma.subagentRun.findMany({
      where: { sessionId: id, workflowRunId: { in: running } },
      select: { workflowRunId: true, status: true, costUsd: true },
    });
    return rows.map((row) => workflowRunView(row, calls.filter((call) => call.workflowRunId === row.id)));
  }

  async getBackgroundShells(userId: string, id: string): Promise<BgShell[]> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId: userId },
      select: { id: true, finishedAt: true, assignedRunner: { select: { capabilities: true } } },
    });
    if (!session) throw new NotFoundException('session not found');
    return this.deriveSessionBackground(session);
  }

  /**
   * The background list of a session already read, each running `job` marked `stoppable` when the session's runner
   * carries out the owner's stop (BG_OWNER_STOP_V1), so a client can hide the control where it would be refused.
   */
  private async deriveSessionBackground(session: {
    id: string; finishedAt: Date | null; assignedRunner: { capabilities: string[] } | null;
  }): Promise<BgShell[]> {
    const rows = await this.selectBackgroundEvents(session.id);
    // A background shell with no terminal signal is still "running" only while the session is live;
    // once it's settled the shell can't still be running, so it reads as "unknown" (see
    // classifyShellStatus). Mirrors the web tray's liveness (WorkspaceView `TERMINAL`).
    const sessionLive = isHeld(session);
    const shells = deriveBackgroundShells(
      rows.map((e) => ({
        seq: e.seq,
        type: e.type,
        payload: e.payload,
        ts: e.createdAt.toISOString(),
      })),
      { sessionLive },
    );
    const runnerStops = session.assignedRunner?.capabilities.includes(BG_OWNER_STOP_V1) === true;
    for (const shell of shells) {
      if (shell.kind === 'job') shell.stoppable = runnerStops && shell.status === 'running';
    }
    return shells;
  }

  /**
   * The owner's stop of one running bg_run job (POST /sessions/:id/background/jobs/:jobId/stop). The stop is kept on
   * the session (bgJobStopRequests) and every full heartbeat answer to its runner lists it while the job runs
   * (stopBackgroundJobs, runner-api/background-job-stops.ts); the runner kills the job as bg_kill does, under the
   * reason BG_JOB_STOPPED_BY_OWNER, and the job's terminal report, its row here and its wake carry that reason.
   *
   * 404 for another owner's session and for a job id the session never ran; 409 BACKGROUND_JOB_ENDED for a job that
   * has ended any other way, and 409 RUNNER_CANNOT_STOP_JOB when the session's runner predates the stop (it would
   * drop the listing unread). A repeat is idempotent: `stopping` while the job runs, `killed` once it ended stopped.
   */
  async stopBackgroundJob(ownerId: string, id: string, jobId: string): Promise<BackgroundJobStopResponse> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: {
        id: true, finishedAt: true, sessionKind: true, assignedRunnerId: true,
        assignedRunner: { select: { capabilities: true } },
      },
    });
    if (!session) throw new NotFoundException('session not found');
    // Stopping a job is an engine door (§2.9 LS6): the platform's landing container runs no bg_run job.
    assertEngineSessionRow(session);
    const job = (await this.deriveSessionBackground(session)).find((shell) => shell.kind === 'job' && shell.shellId === jobId);
    if (!job) {
      throw new NotFoundException({ code: 'BACKGROUND_JOB_NOT_FOUND', message: `This session has no background job ${jobId}.` });
    }
    if (job.status !== 'running') {
      if (job.status === 'killed' && job.reason === BG_JOB_STOPPED_BY_OWNER) return { jobId, status: 'killed' };
      throw new ConflictException({
        code: 'BACKGROUND_JOB_ENDED',
        message: `Background job ${jobId} has already ended (${job.status}); there is nothing to stop.`,
        jobStatus: job.status,
      });
    }
    if (!job.stoppable || !session.assignedRunnerId) {
      throw new ConflictException({
        code: 'RUNNER_CANNOT_STOP_JOB',
        message: `The runner hosting this session is too old to stop a background job from the app: it does not declare ${BG_OWNER_STOP_V1}. Update the runner, or ask the agent to stop the job with bg_kill.`,
      });
    }
    // Added once, and pruned of jobs that are no longer running, so the list stays as short as what is in flight.
    await this.prisma.$executeRaw`
      UPDATE "session"
         SET "bg_job_stop_requests" = ARRAY(
               SELECT r FROM unnest("bg_job_stop_requests") AS r WHERE r = ANY("running_bg_jobs") AND r <> ${jobId}
             ) || ARRAY[${jobId}]::text[]
       WHERE "id" = ${session.id}::uuid
    `;
    this.realtime.notifyRunnerWake(session.assignedRunnerId);
    return { jobId, status: 'stopping' };
  }

  /**
   * The newest lines of one bg_run job's output (GET /sessions/:id/background/jobs/:jobId/tail), read just now by the
   * runner hosting the session from the job's output file and carried back over the runner link: a NATS request on
   * the runner's subject that the link gateway relays as a BackgroundJobTailRequest (RunnerHints.backgroundJobTail).
   * At most `lines` (≤ BG_JOB_TAIL_MAX_LINES) lines and BG_JOB_TAIL_MAX_BYTES, without colour codes (boundTailLines).
   *
   * 404 for another owner's session and for a job id the session never ran. Then, before the runner is asked:
   * 409 RUNNER_CANNOT_READ_JOB_OUTPUT when its runner does not declare BG_OUTPUT_TAIL_V1, 503 RUNNER_OFFLINE when it
   * is not online, 503 RUNNER_LINK_UNAVAILABLE when this server has no link to ask over. From the asking: 503
   * RUNNER_OFFLINE when no gateway holds a connection of it, 504 RUNNER_DID_NOT_ANSWER when no answer came in time, and
   * 404 BACKGROUND_JOB_OUTPUT_GONE when the runner no longer hosts the job (its session ended there): the client then
   * shows the end of the output the job's wake carried.
   */
  async readBackgroundJobTail(ownerId: string, id: string, jobId: string, lines: number): Promise<BackgroundJobTailResponse> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: {
        id: true, finishedAt: true, assignedRunnerId: true,
        assignedRunner: { select: { capabilities: true, status: true, ...RUNNER_BEATS } },
      },
    });
    if (!session) throw new NotFoundException('session not found');
    const job = (await this.deriveSessionBackground(session)).find((shell) => shell.kind === 'job' && shell.shellId === jobId);
    if (!job) {
      throw new NotFoundException({ code: 'BACKGROUND_JOB_NOT_FOUND', message: `This session has no background job ${jobId}.` });
    }
    const gone = () => new NotFoundException({
      code: 'BACKGROUND_JOB_OUTPUT_GONE',
      message: `The runner no longer holds the output of background job ${jobId}; the end of it is in the job's wake.`,
    });
    const offline = () => new ServiceUnavailableException({
      code: 'RUNNER_OFFLINE',
      message: `The runner hosting this session is offline, so the output of background job ${jobId} cannot be read now.`,
    });
    const runner = session.assignedRunner;
    if (!session.assignedRunnerId || !runner) throw gone();
    if (!runner.capabilities.includes(BG_OUTPUT_TAIL_V1)) {
      throw new ConflictException({
        code: 'RUNNER_CANNOT_READ_JOB_OUTPUT',
        message: `The runner hosting this session is too old to show a background job's output in the app: it does not declare ${BG_OUTPUT_TAIL_V1}. Update the runner; the end of the output arrives with the job's wake.`,
      });
    }
    if (!runnerIsOnline(runner)) throw offline();
    const answer = await this.runnerHints?.backgroundJobTail(session.assignedRunnerId, session.id, jobId, lines, BG_JOB_TAIL_MAX_BYTES);
    if (answer === undefined || answer === 'unavailable') {
      throw new ServiceUnavailableException({
        code: 'RUNNER_LINK_UNAVAILABLE',
        message: 'This server cannot reach runners over the runner link right now, so a background job\'s output cannot be read.',
      });
    }
    if (answer === null || answer.outcome === 'TIMEOUT') {
      throw new GatewayTimeoutException({
        code: 'RUNNER_DID_NOT_ANSWER',
        message: `The runner hosting this session did not answer in time with the output of background job ${jobId}.`,
      });
    }
    if (answer.outcome === 'NO_CONNECTION') throw offline();
    if (answer.outcome === 'UNSUPPORTED') {
      throw new ConflictException({
        code: 'RUNNER_CANNOT_READ_JOB_OUTPUT',
        message: `The runner hosting this session is connected without ${BG_OUTPUT_TAIL_V1}, so it cannot show a background job's output in the app. Update the runner.`,
      });
    }
    if (answer.outcome !== 'OK') throw gone();
    const bounded = boundTailLines(answer.text, lines, BG_JOB_TAIL_MAX_BYTES, answer.lineCounts);
    return {
      jobId,
      status: answer.status,
      exitCode: answer.exitCode,
      lines: bounded.lines,
      ...(bounded.lineCounts ? { lineCounts: bounded.lineCounts } : {}),
      truncated: answer.truncated || bounded.cut,
      outputBytes: answer.outputBytes,
      readAt: new Date().toISOString(),
    };
  }

  /**
   * The SQL complement of @orbit/shared's `selectBackgroundDerivationEvents` — the events the
   * background derivation can actually read, chosen in the database so the rest never leaves it.
   *
   * Filtering by event *type* alone (what this used to do) was nowhere near enough: `tool_use` and
   * `tool_result` ARE the bulk of a session. Measured here, a busy session hauled 2249 rows / 3.7MB
   * of untruncated tool bodies across for a derivation that reads a handful of them and, 93% of the
   * time, returns nothing at all; the largest session in this deployment would have moved 112k rows
   * / 127MB. Narrowed to the two `tool_use` shapes the derivation inspects, that session reads 105
   * rows / 36kB. Keep this literally in step with the shared function — background.spec.ts proves
   * the narrowing is lossless by deriving over the wide and narrow sets and comparing.
   *
   * Two passes, because whether a `tool_result` matters depends on which `tool_use` it answers.
   * The second only runs for a session that actually launched a shell (6.5% of them here), and is
   * skipped entirely otherwise.
   */
  private async selectBackgroundEvents(
    id: string,
  ): Promise<{ seq: number; type: string; payload: unknown; createdAt: Date }[]> {
    type Row = { seq: number; type: string; payload: unknown; createdAt: Date };
    const calls = await this.prisma.$queryRaw<Row[]>`
      SELECT seq, type, payload, created_at AS "createdAt"
      FROM run_event
      WHERE session_id = ${id}::uuid
        AND (
          type IN (${RunEventType.BACKGROUND_TASK}, ${RunEventType.BACKGROUND_OUTPUT})
          OR (
            type = ${RunEventType.TOOL_USE}
            AND (
              (payload->>'name' = 'Bash' AND payload->'input'->>'run_in_background' = 'true')
              OR (payload->>'name' = 'Read' AND payload->'input'->>'file_path' LIKE '%.output')
              OR (payload->>'name' IN ('Agent', 'Task', 'Workflow') AND NOT (payload ? 'parentToolUseId'))
            )
          )
        )
      ORDER BY seq ASC
    `;
    const toolUseIds = [
      ...new Set(
        calls
          .filter((r) => r.type === RunEventType.TOOL_USE)
          .map((r) => (r.payload as { id?: unknown } | null)?.id)
          .filter((v): v is string | number => v != null)
          .map(String),
      ),
    ];
    if (toolUseIds.length === 0) return calls;
    const results = await this.prisma.$queryRaw<Row[]>`
      SELECT seq, type, payload, created_at AS "createdAt"
      FROM run_event
      WHERE session_id = ${id}::uuid
        AND type = ${RunEventType.TOOL_RESULT}
        AND payload->>'toolUseId' IN (${Prisma.join(toolUseIds)})
      ORDER BY seq ASC
    `;
    return [...calls, ...results].sort((a, b) => a.seq - b.seq);
  }

  async getWorktreeFileForOwner(
    ownerId: string,
    id: string,
    filePath: string | undefined,
    readerId: string = ownerId,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: {
        id: true, changedFiles: true,
        assignedRunner: { select: { id: true, status: true, ...RUNNER_BEATS } },
      },
    });
    if (!session) throw new NotFoundException('Session not found.');
    if (!isWorktreeArtifactPath(filePath) || !Array.isArray(session.changedFiles)
      || !session.changedFiles.some((file) => file && typeof file === 'object' && !Array.isArray(file)
        && file.path === filePath && typeof file.status === 'string' && file.status !== 'D')) {
      throw new NotFoundException('File is no longer available.');
    }
    if (!session.assignedRunner || !runnerIsOnline(session.assignedRunner)) {
      throw new HttpException('The runner is offline. Try again when it is online.', HttpStatus.SERVICE_UNAVAILABLE);
    }
    return this.readWorktreeArtifact(ownerId, id, filePath, session.assignedRunner.id, readerId);
  }

  /** The bytes of one file in the session's checkout, read by its runner. The caller has already
   *  decided the path is one this session may read and that the runner is online; this only asks
   *  and waits for the answer. */
  private async readWorktreeArtifact(
    ownerId: string,
    id: string,
    filePath: string,
    runnerId: string,
    readerId: string,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    await this.assertRunnerReadsFor(ownerId, id, readerId);
    // A new request always reads fresh bytes, including two files with the same basename.
    const content = { source: 'worktree' as const, path: filePath };
    const turn = await this.insertTurn(id, {
      kind: 'artifact', content: JSON.stringify(content), clientTurnId: `worktree-file-${randomUUID()}`,
    });
    // The runner's heartbeat hands the request over. Have it beat now rather than at its next 30s
    // tick, as a Merge or a Commit does: whoever opened the file is watching it load. Over the runner
    // link the same wake marks the runner changed and hints it.
    this.realtime.notifyRunnerWake(runnerId);
    const deadline = Date.now() + 40_000;
    while (true) {
      const result = await this.prisma.conversationTurn.findFirst({
        where: { id: turn.id, sessionId: id, kind: 'artifact' },
        select: {
          status: true, content: true,
          attachments: {
            where: { ownerId, sessionId: id }, take: 1,
            select: { id: true },
          },
        },
      });
      if (!result) throw new NotFoundException('File is no longer available.');
      if (result.status === 'ANSWERED') {
        const receipt = readWorktreeArtifactRequest(result.content)?.result;
        const attachment = result.attachments[0];
        if (receipt?.status === 'uploaded' && attachment) {
          const uploaded = await this.files.read({ id: attachment.id });
          // Preview bytes are transient; do not retain a new attachment for every file opening. The
          // bytes stay in the file store, where the same content opened again is the same file.
          await this.prisma.attachment.deleteMany({
            where: { id: attachment.id, turnId: turn.id, ownerId, sessionId: id },
          });
          await flagDriveUsage(this.prisma, [ownerId]);
          if (!uploaded) throw new NotFoundException('File is no longer available.');
          return {
            data: uploaded.data, mimeType: uploaded.mimeType,
            disposition: attachmentDisposition(path.posix.basename(filePath)),
          };
        }
        if (receipt?.status === 'missing') throw new NotFoundException('File is no longer available.');
        if (receipt?.status === 'error' && receipt.errorCode === 'too_large') {
          throw new HttpException('This file is too large to preview or download.', HttpStatus.PAYLOAD_TOO_LARGE);
        }
        throw new HttpException('The runner could not read this file. Please try again.', HttpStatus.BAD_GATEWAY);
      }
      if (Date.now() >= deadline) {
        // A late callback cannot restart the request. If a result won this race, read it.
        const expired = await this.prisma.conversationTurn.updateMany({
          where: { id: turn.id, sessionId: id, kind: 'artifact', status: 'PENDING' },
          data: {
            status: 'ANSWERED', answeredAt: new Date(),
            content: JSON.stringify({ ...content, result: { status: 'timeout' } }),
          },
        });
        if (expired.count === 0) continue;
        throw new HttpException('The file request timed out. Please try again.', HttpStatus.GATEWAY_TIMEOUT);
      }
      // The runner's answer wakes this at once; the second is the fallback for a wake that is lost, or
      // that came between the read above and the wait.
      await this.realtime.waitForNotice(worktreeFileAnswerKey(turn.id), 1_000);
    }
  }

  /** A file is read off the session's machine for whoever opens it, so by the rule of what that machine takes. */
  private async assertRunnerReadsFor(ownerId: string, id: string, readerId: string): Promise<void> {
    if (readerId === ownerId) return;
    await this.assertRunnerTakes(this.prisma, await this.prisma.session.findUniqueOrThrow({
      where: { id }, select: { ownerId: true, assignedRunnerId: true, requestedById: true, responsibleId: true },
    }), readerId);
  }

  async getLegacyArtifactForOwner(
    ownerId: string,
    id: string,
    rawPath: string | undefined,
    readerId: string = ownerId,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    // A reply can name a file the way an agent works with one — relative to the checkout it is in
    // (`docs/mocks/x.png`). The runner rewrites such a link to an attachment when its upload lands,
    // but a reply that lost that upload still holds the path in the transcript; this is what reads
    // it back. The legacy branch below only knows absolute paths into the two `.orbit` directories.
    if (isWorktreeArtifactPath(rawPath)) {
      return this.getWorktreeArtifactForTranscript(ownerId, id, rawPath, readerId);
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('session not found');
    return this.getLegacyArtifact(ownerId, session.id, rawPath, readerId);
  }

  /** A relative path from a transcript, read out of the session's checkout by its runner. Unlike
   *  the changed-file preview, it does not require the file to still be listed as changed: a reply
   *  outlives the run, and the checkout outlives its list. The path must be one the transcript
   *  actually names, as the legacy door requires, so this cannot be used to walk the checkout. */
  private async getWorktreeArtifactForTranscript(
    ownerId: string,
    id: string,
    filePath: string,
    readerId: string,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { id: true, assignedRunner: { select: { id: true, status: true, ...RUNNER_BEATS } } },
    });
    if (!session) throw new NotFoundException('session not found');
    if (!(await runEventPayloadMentions(this.prisma, id, filePath))) {
      throw new NotFoundException('artifact not found');
    }
    if (!session.assignedRunner || !runnerIsOnline(session.assignedRunner)) {
      throw new HttpException('The runner is offline. Try again when it is online.', HttpStatus.SERVICE_UNAVAILABLE);
    }
    return this.readWorktreeArtifact(ownerId, id, filePath, session.assignedRunner.id, readerId);
  }

  /**
   * The share link's artifact door serves only what is already stored. Everything else
   * getLegacyArtifact does is the owner's: asking the runner (a turn in the owner's session and a
   * request held up to 40s) and proving the path was mentioned (the whole run_event history read
   * into memory) — neither is something an anonymous visitor should be able to start.
   */
  async getLegacyArtifactForShared(
    sessionId: string,
    rawPath: string | undefined,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    const resolved = await this.resolveLegacyArtifactPath(sessionId, rawPath);
    const attached = await this.getLegacyArtifactAttachment(sessionId, path.basename(resolved.file));
    if (!attached) throw new NotFoundException('artifact not found');
    return attached;
  }

  private async getLegacyArtifact(
    ownerId: string,
    sessionId: string,
    rawPath: string | undefined,
    readerId: string,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    const resolved = await this.resolveLegacyArtifactPath(sessionId, rawPath);
    const mentioned = await runEventPayloadMentions(this.prisma, sessionId, resolved.original);
    if (!mentioned) throw new NotFoundException('artifact not found');

    const filename = path.basename(resolved.file);
    const attached = await this.getLegacyArtifactAttachment(sessionId, filename);
    if (attached) return attached;

    const request = async () => {
      await this.assertRunnerReadsFor(ownerId, sessionId, readerId);
      return this.requestAndWaitForLegacyArtifact(sessionId, resolved.file, filename);
    };
    const localFile = await this.resolveExistingLocalArtifactFile(resolved.root, resolved.file);
    if (!localFile) return request();

    let st: Awaited<ReturnType<typeof fs.stat>>;
    try {
      st = await fs.stat(localFile);
    } catch {
      return request();
    }
    if (!st.isFile() || st.size <= 0 || st.size > MAX_UPLOAD_BYTES) {
      return request();
    }
    const data = await fs.readFile(localFile);
    const local = {
      data,
      mimeType: legacyArtifactMime(localFile),
      disposition: attachmentDisposition(filename),
    };
    await this.persistLegacyArtifactAttachment(sessionId, filename, local.mimeType, data).catch(() => undefined);
    return local;
  }

  private async requestAndWaitForLegacyArtifact(
    sessionId: string,
    artifactPath: string,
    filename: string,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string }> {
    await this.enqueueLegacyArtifactRequest(sessionId, artifactPath);
    const deadline = Date.now() + 40_000;
    while (Date.now() < deadline) {
      const attached = await this.getLegacyArtifactAttachment(sessionId, filename);
      if (attached) return attached;
      await sleep(1_000);
    }
    throw new NotFoundException('artifact not found');
  }

  private async enqueueLegacyArtifactRequest(sessionId: string, artifactPath: string): Promise<void> {
    const key = createHash('sha256').update(artifactPath).digest('hex').slice(0, 32);
    const turn = await this.insertTurn(sessionId, {
      kind: 'artifact',
      content: artifactPath,
      clientTurnId: `artifact-${key}`,
    });
    if (turn.status !== 'PENDING') {
      await this.prisma.conversationTurn.update({
        where: { id: turn.id },
        data: { status: 'PENDING', answeredAt: null, deliveredAt: null, leaseDeadlineAt: null },
      });
    }
    this.realtime.markSessionRunnerChanged(sessionId);
  }

  private async resolveLegacyArtifactPath(
    sessionId: string,
    rawPath: string | undefined,
  ): Promise<{ original: string; file: string; root: string }> {
    const resolved = resolveLegacyArtifactPath(sessionId, rawPath);
    if (!resolved) throw new NotFoundException('artifact not found');
    return resolved;
  }

  private async resolveExistingLocalArtifactFile(root: string, file: string): Promise<string | null> {
    let realRoot: string;
    let realFile: string;
    try {
      realRoot = await fs.realpath(root);
      realFile = await fs.realpath(file);
    } catch {
      return null;
    }
    if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
      throw new NotFoundException('artifact not found');
    }
    return realFile;
  }

  private async getLegacyArtifactAttachment(
    sessionId: string,
    filename: string,
  ): Promise<{ data: Buffer; mimeType: string; disposition: string } | null> {
    const row = await this.prisma.attachment.findFirst({
      where: { sessionId, fileName: filename, turnId: null },
      orderBy: { createdAt: 'desc' },
      select: { id: true, fileName: true },
    });
    const stored = row && (await this.files.read({ id: row.id }));
    if (!row || !stored) return null;
    return {
      data: stored.data,
      mimeType: stored.mimeType,
      disposition: attachmentDisposition(row.fileName ?? filename),
    };
  }

  private async persistLegacyArtifactAttachment(
    sessionId: string,
    filename: string,
    mimeType: string,
    data: Buffer,
  ): Promise<void> {
    const session = await this.prisma.session.findUnique({ where: { id: sessionId }, select: { ownerId: true } });
    if (!session) return;
    const sha256 = await this.files.storeBytes(data);
    await this.prisma.attachment.create({
      data: {
        ownerId: session.ownerId,
        sessionId,
        mimeType,
        sizeBytes: data.length,
        fileName: filename,
        sha256,
      },
    });
    await flagDriveUsage(this.prisma, [session.ownerId]);
  }

  /**
   * The session's per-file unified diffs (FilePatch[]), kept in a side table so the patch
   * text never rides the session detail/list payload — fetched only when the user opens a
   * file's diff in the worktree status bar. The runner upserts it each turn (live) and at
   * completion (committed). Returns an empty list for a session with no recorded diff.
   */
  async getDiff(ownerId: string, id: string): Promise<{ patches: FilePatch[] }> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('session not found');
    const row = await this.prisma.sessionDiff.findUnique({
      where: { sessionId: id },
      select: { patches: true },
    });
    return { patches: (row?.patches as unknown as FilePatch[]) ?? [] };
  }

  /**
   * Ask the live runner to recompute this session's worktree diff right now. The stored
   * patches only refresh at turn boundaries, but the file list refreshes on every heartbeat,
   * so a file changed since the last turn end can show in the list with no diff ("No diff to
   * preview"). Enqueueing a 'diff' control turn makes the runner's inbox poller recompute and
   * push the diff back within a second or two (see RunnerApiController.diffResult).
   *
   * Only a live session has a running inbox poller; for anything else the stored snapshot is
   * already as fresh as it gets, so this is a no-op. At most one refresh is queued at a time
   * (dedup on a PENDING 'diff' turn) so repeated drawer opens / polls don't pile up turns.
   */
  async requestDiffRefresh(ownerId: string, id: string): Promise<void> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { id: true, ...TURN_STATE_SELECT, sessionKind: true },
    });
    if (!session) throw new NotFoundException('session not found');
    // It queues a diff turn for the runner: an engine door like any other (§2.9 LS6).
    assertEngineSessionRow(session);
    if (!isHeldPastClaim(session)) return;
    const pending = await this.prisma.conversationTurn.findFirst({
      where: { sessionId: id, kind: 'diff', status: 'PENDING' },
      select: { id: true },
    });
    if (!pending) {
      await this.insertTurn(id, { kind: 'diff', clientTurnId: randomUUID() });
    }
    this.realtime.notifyInbox(id);
  }

  /**
   * Regenerate this session's recap now — POST /sessions/:id/recap, the one pass a person asks
   * for. `force` is the whole difference from the settle hooks: the two-minute window does not
   * apply, so the answer is about the session as it stands rather than the last time a turn
   * ended. Everything else still does — the kill switch, the minimum event count, and a
   * deployment with no key to spend answer `written: false` with the reason, which is what the
   * caller shows instead of a recap. The pass goes through the same bounded queue, and the caller
   * waits for it: this door is a request somebody is looking at, not a settle path.
   */
  async refreshRecap(ownerId: string, id: string): Promise<RecapOutcome> {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId }, select: { id: true, sessionKind: true } });
    if (!session) throw new NotFoundException('session not found');
    // A landing writes no run_event, so every one of recap.ts's four gates would refuse it anyway;
    // the door says so as the structural refusal rather than as "too little to recap" (§2.9 LS6).
    assertEngineSessionRow(session);
    return enqueueRecap({
      db: this.prisma,
      sessionId: id,
      force: true,
      onWritten: () => this.realtime.publishSessionUpdated(id),
    });
  }

  // The session list shows the last reply as a single ellipsised line, so it only
  // needs a short prefix of the (potentially multi-KB) denormalized preview text.
  private static readonly PREVIEW_LEN = 200;

  // Held by a runner past its claim (common/session-release.ts).
  static readonly LIVE: RunStatus[] = HELD_SESSION_STATUSES.filter((status) => status !== RunStatus.PENDING);

  private static resumeBlocked(
    reason: SessionResumeBlockedReason,
    sessionId: string,
    runnerId?: string | null,
  ): HttpException {
    return resumeBlockedRefusal(reason, sessionId, runnerId);
  }

  /**
   * The engine-path guard, for a door that has only the caller's id and no row in hand (§2.9 LS6).
   *
   * A missing or foreign session is left to the door's own 404/403: this answers only a row the
   * caller may see, so it cannot become an existence oracle.
   */
  private async assertEngineSession(ownerId: string, id: string): Promise<void> {
    // A unit double that does not model the session table cannot answer this; production's
    // PrismaService always does.
    const delegate = (this.prisma as unknown as {
      session?: { findFirst?: (args: unknown) => Promise<{ sessionKind?: string | null } | null> };
    }).session;
    if (typeof delegate?.findFirst !== 'function') return;
    const row = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { sessionKind: true },
    });
    if (row) assertEngineSessionRow(row);
  }

  /** Whether an engine runs for the session now: the test getLive refuses with "the session has ended". */
  private static engineLive(session: { turnState: string | null; finishedAt: Date | null; cancelRequestedAt: Date | null }): boolean {
    return isHeldPastClaim(session) && !session.cancelRequestedAt;
  }

  /** Load an owner's session and assert it's still live (not ended/cancelled). */
  private async getLive(ownerId: string, id: string) {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    if (!isHeldPastClaim(session) || session.cancelRequestedAt) {
      throw new ConflictException('the session has ended');
    }
    return session;
  }

  /**
   * Like {@link getLive}, but also accepts a still-PENDING session — one queued and
   * waiting for a runner slot, with no claude process yet. A user message can be lined
   * up onto it (it's delivered once the runner claims the session); only an ended or
   * cancel-requested session rejects. Used by createTurn / cancelQueuedTurn so the
   * composer works while the session waits for a slot.
   */
  private async getSendable(ownerId: string, id: string) {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    // A LANDING row is never sendable: the composer, End and the queued-turn doors all reach this
    // one loader, and none of them may drive the platform's container (§2.9 LS6).
    assertEngineSessionRow(session);
    if (session.deletedAt) {
      throw SessionNotSendable.trashed(session.id);
    }
    if (isReleased(session) || session.cancelRequestedAt) {
      throw SessionNotSendable.ended(session.id);
    }
    return session;
  }

  /**
   * A new or revived session's opening message under Settings › Translation: laid down as the seed
   * turn (the same fixed key the claim seeds under, so buildSession sees it and seeds nothing), HELD,
   * in the transaction that wrote the session. The claim does not hand out a PENDING session whose only
   * work is held (queue.service trySessionClaim); releaseHeldTurn wakes it.
   */
  private async insertHeldOpeningLocked(
    tx: Prisma.TransactionClient,
    session: { id: string; prompt: string } & Parameters<typeof openingSenderOf>[0],
    from: TranslationLanguage,
  ): Promise<ConversationTurn> {
    return this.insertTurnLocked(tx, session.id, {
      kind: 'message',
      content: session.prompt,
      clientTurnId: SessionsService.initialTurnClientId(session.id),
      ...openingSenderOf(session),
      ...heldTurnColumns(session.prompt, from),
    });
  }

  /** A new session's opening message whose translation its door already has (`create`'s `translated`): the same seed turn, ready for the claim. */
  private async insertTranslatedOpeningLocked(
    tx: Prisma.TransactionClient,
    session: { id: string; prompt: string },
    translated: { content: string; from: TranslationLanguage },
  ): Promise<ConversationTurn> {
    return this.insertTurnLocked(tx, session.id, {
      kind: 'message',
      content: translated.content,
      clientTurnId: SessionsService.initialTurnClientId(session.id),
      displayPrompt: session.prompt,
      translationState: 'DONE',
      translationLang: translated.from,
    });
  }

  /** `create`'s INSERT with its held or translated opening, in one transaction, so no claim ever sees the session without it. */
  private async createWithOpening<S extends { id: string; prompt: string } & Parameters<typeof openingSenderOf>[0]>(
    insertSession: (tx: Prisma.TransactionClient) => PromiseLike<S>,
    insertOpening: (tx: Prisma.TransactionClient, created: S) => Promise<ConversationTurn>,
  ): Promise<S> {
    return withTransactionRetry(this.prisma, async (tx) => {
      const created = await insertSession(tx);
      await insertOpening(tx, created);
      return created;
    }, loggedRetry(this.logger, 'sessions.createWithOpening'));
  }

  /** The session's compose-page uploads, joined to its held opening as the claim's seed would join them. */
  private async linkHeldOpeningAttachments(client: PrismaService | Prisma.TransactionClient, sessionId: string): Promise<void> {
    const opening = await client.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId, clientTurnId: SessionsService.initialTurnClientId(sessionId) } },
      select: { id: true },
    });
    if (!opening) return;
    await client.attachment.updateMany({ where: { sessionId, turnId: null }, data: { turnId: opening.id } });
  }

  /**
   * Seed the session's first turn from its prompt, idempotently. A fresh PENDING session
   * isn't seeded until the runner claims it (queue.service.buildSession), so to queue a
   * follow-up onto one we must lay down the prompt as turn 1 first — otherwise the
   * follow-up would take seq 1 and the claim would skip seeding (turnCount > 0), dropping
   * the prompt. Uses the SAME fixed clientTurnId the claim uses, so whichever path runs
   * first wins and the other no-ops (insertTurn is idempotent on clientTurnId). Check that fixed
   * id rather than an arbitrary turn count: a control turn must never masquerade as the prompt.
   *
   * An imported session has no prompt to lay down — `prompt` is empty by construction, because
   * its conversation arrived from a transcript rather than from a first message (see
   * importSession). Seeding it would put an empty "user message" at the head of a conversation
   * that already has one, and the message that triggered it would be answered a turn late.
   * `importedAt` says so durably; `importSourceCwd` cannot, having been cleared by the import
   * itself, and numTurns is now honestly 0 for these rows.
   *
   * A wiki chat has no prompt to lay down either: its opening turn was filed with the session, under
   * the owner's UUID (`writeChat`), and a seed beside it would hand the engine the same words twice.
   */
  private async ensurePromptSeeded(
    tx: Prisma.TransactionClient,
    session: { id: string; prompt: string; importedAt: Date | null; wikiChatSpaceId: string | null; openedBy: string }
      & Parameters<typeof openingSenderOf>[0],
    excludedAttachmentIds: readonly string[] = [],
    externalSender?: ExternalTurnSender,
  ) {
    if (session.importedAt || chatFiledItsOpening(session)) return;
    const existing = await tx.conversationTurn.findUnique({
      where: {
        sessionId_clientTurnId: {
          sessionId: session.id,
          clientTurnId: SessionsService.initialTurnClientId(session.id),
        },
      },
      select: { id: true },
    });
    if (existing) {
      // A claim that came between the session's INSERT and this seed laid the opening turn down knowing no sender.
      // Still undelivered, it is given its sender now; once handed out, the engine has read it as it was.
      if (externalSender) {
        await tx.conversationTurn.updateMany({
          where: { id: existing.id, status: 'PENDING', externalSenderSource: null },
          data: externalSenderColumns(externalSender),
        });
      }
      return;
    }
    const turn = await this.insertTurnLocked(tx, session.id, {
      kind: 'message',
      content: session.prompt,
      clientTurnId: SessionsService.initialTurnClientId(session.id),
      ...openingSenderOf(session),
      ...externalSenderColumns(externalSender),
    });
    // Link any compose-page uploads (scoped to the session, still turn-less) to the seed
    // turn, exactly as the claim would, so they ride along with the prompt.
    await tx.attachment.updateMany({
      where: {
        sessionId: session.id,
        turnId: null,
        ...(excludedAttachmentIds.length > 0 ? { id: { notIn: [...excludedAttachmentIds] } } : {}),
      },
      data: { turnId: turn.id },
    });
  }

  /**
   * `ensurePromptSeeded` in a transaction of its own, for the one opening the claim will not seed:
   * a session `create` opened with attachments alone. The uploads are linked in the same
   * transaction as the turn, so no runner can take the turn without them.
   */
  private async seedOpeningTurn(
    session: Parameters<SessionsService['ensurePromptSeeded']>[1],
    externalSender?: ExternalTurnSender,
  ) {
    await withTransactionRetry(this.prisma, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${session.id}::uuid FOR UPDATE`;
      await this.ensurePromptSeeded(tx, session, [], externalSender);
    }, loggedRetry(this.logger, 'sessions.seedOpeningTurn'));
  }

  /**
   * A wiki chat's opening turn: the message `writeChat` filed with the session, its first. It is the
   * chat's prompt as the seeded `initial-` turn is any other session's, so it is listed and withdrawn no
   * more than that one is.
   */
  private static isChatOpeningTurn(session: { wikiChatSpaceId: string | null; openedBy: string }, turn: { seq: number }): boolean {
    return chatFiledItsOpening(session) && turn.seq === 1;
  }

  /** Whether `turn` is the session's opening prompt, either seeded (`initial-`) or filed with the session (`writeChat`). */
  private static isOpeningTurn(
    session: { id: string; wikiChatSpaceId: string | null; openedBy: string },
    turn: { clientTurnId: string | null; seq: number },
  ): boolean {
    return turn.clientTurnId === SessionsService.initialTurnClientId(session.id)
      || SessionsService.isChatOpeningTurn(session, turn);
  }

  /** The fixed clientTurnId of the seeded first turn (the prompt) — see ensurePromptSeeded
   *  / queue.service.buildSession. It's a real PENDING message turn but isn't a withdrawable
   *  queued follow-up, so the queued-turn list/cancel paths exclude it. */
  static initialTurnClientId(sessionId: string): string {
    return openingTurnKey(sessionId);
  }

  /** Allocate a turn while the caller holds the Session row lock. */
  /**
   * Is the ENGINE running a turn right now — the only thing there is to steer?
   *
   * Messages only. A `!cmd` shell turn holds the same slot but runs on the runner, with the
   * engine sitting idle beside it: a message sent during one has no turn to join, so it
   * queues behind the shell turn exactly as it always has.
   *
   * Only a live lease counts. An IN_FLIGHT row whose lease has expired belongs to an engine
   * that stopped answering: the inbox will re-deliver it to whoever takes over, and treating
   * it as running would file a message as a steer for a turn nobody is executing.
   *
   * Called under the Session row lock that createTurn already holds, which is the same lock
   * dequeueTurn takes — so a turn cannot finish between this answer and the insert.
   */
  private async liveEngineTurn(
    tx: Prisma.TransactionClient,
    sessionId: string,
    exactTurnId?: string,
  ): Promise<{ id: string; seq: number; askerId?: string | null } | null> {
    const rows = await tx.$queryRaw<Array<{ id: string; seq: number; askerId?: string | null }>>(Prisma.sql`
      SELECT id, seq, ${askerSql(sessionId)} AS "askerId" FROM "conversation_turn"
       WHERE "session_id" = ${sessionId}::uuid
         AND kind = 'message'
         AND status = 'IN_FLIGHT'
         AND "lease_deadline_at" > clock_timestamp()
             + (${CURRENT_WORK_LEASE_SAFETY_MS} * interval '1 millisecond')
         ${exactTurnId ? Prisma.sql`AND id = ${exactTurnId}::uuid` : Prisma.empty}
       ORDER BY seq ASC
       LIMIT 1
    `);
    return rows[0] ?? null;
  }

  /** Whether a message or `!` command waits for the next turn: one the running turn has not taken. */
  private async nextTurnWaiting(tx: Prisma.TransactionClient, sessionId: string): Promise<boolean> {
    const waiting = await tx.conversationTurn.count({
      where: { sessionId, kind: { in: ['message', 'shell'] }, status: 'PENDING' },
    });
    return waiting > 0;
  }

  /**
   * Tell the sender where its turn actually landed, from the same row-locked queue snapshot that
   * decides and inserts it. A PENDING message/shell is only waiting when another executable turn
   * has a lower seq; the first executable is accepted even though enqueue changes the Session to
   * PENDING while it waits for a runner slot. Once a retried turn has started or finished it is no
   * longer queued, and a steer always keeps its distinct placement however its delivery progressed.
   */
  private async turnPlacement(
    tx: Prisma.TransactionClient,
    sessionId: string,
    turn: { kind: string; status: string; seq?: number },
  ): Promise<TurnPlacement> {
    if (turn.kind === 'steer') return 'steer';
    if (turn.status !== 'PENDING') return 'accepted';
    const earlierExecutable = await tx.conversationTurn.count({
      where: {
        sessionId,
        kind: { in: ['message', 'shell'] },
        status: { in: ['PENDING', 'IN_FLIGHT'] },
        ...(turn.seq === undefined ? {} : { seq: { lt: turn.seq } }),
      },
    });
    return earlierExecutable > 0 ? 'queued' : 'accepted';
  }

  /**
   * Whether a message sent to this session right now can be written into the turn already
   * running — which takes BOTH an engine that can be handed one and a runner that can hand
   * it over.
   *
   * Filing a steer for a runtime whose session loop has no case for it delivered a turn
   * nobody consumes: it is leased, so it leaves the queued list, and it is never re-leased,
   * so it never reappears — the message would simply be gone. Filing one for a runner too
   * old to deliver it is not silent, but it is a regression all the same: that runner
   * refuses every steer it is handed, so a mid-turn message that quietly queued today would
   * start failing in front of the user instead (docs/codex-turn-steer-contract.md §6.1).
   * Both answers must be yes, and either one being unknown means no.
   *
   * The runtime is the session's own engine (sessionEngine, the column dispatch reads), so a
   * configured (BYOK) session is judged by the CLI that runs it rather than by its slug — and an
   * edit, a disabling or a deletion of its key cannot change the answer.
   *
   * The runner is judged by what it declared on its own last heartbeat. That snapshot can
   * only be stale in one direction that matters — a machine downgraded since it last spoke —
   * and the inbox re-asks the poller itself before handing anything over. A stale legacy steer
   * keeps its compatibility requeue; explicit CURRENT_WORK is withheld and terminalized as a
   * visible non-delivery when its exact target ends.
   */
  private async runtimeTakesSteer(
    tx: Prisma.TransactionClient,
    session: SessionEngineFacts & { assignedRunnerId: string | null },
  ) {
    // A session with no runner assigned has nothing running to steer either — engineTurnInFlight
    // is asked first — so an absent runner only ever reads as "declared nothing", which withholds
    // every gated runtime and leaves claude exactly where it already was.
    const runner = session.assignedRunnerId
      ? await tx.runner.findUnique({
          where: { id: session.assignedRunnerId },
          select: { capabilities: true },
        })
      : null;
    return supportsTargetBoundCurrentWorkSteer(
      (await sessionEngine(tx, session)) ?? '',
      runner?.capabilities,
    );
  }

  /**
   * A member's own runner takes no message of another member's until it is open to the team, and none of the team's once it
   * was taken back (runners/added-runner.ts). Whoever sends one is told so, rather than left waiting for a start that does
   * not come. A turn nobody sent is Orbit's own: that one waits in the queue, which says why.
   */
  private async assertRunnerTakesFrom(
    tx: Prisma.TransactionClient,
    session: Pick<Session, 'ownerId' | 'assignedRunnerId' | 'requestedById' | 'responsibleId'>,
    sender: { sentById?: string; senderSessionId?: string } | undefined,
  ): Promise<void> {
    if (!session.assignedRunnerId || session.requestedById === session.ownerId) return;
    const person = sender?.sentById ?? await askerInSession(tx, sender?.senderSessionId);
    if (person) await this.assertRunnerTakes(tx, session, person);
  }

  /** The same for what `person` asks the session's machine to do: merge its branch, commit its checkout, read a file of it. */
  private async assertRunnerTakes(
    db: Prisma.TransactionClient | PrismaService,
    session: Pick<Session, 'ownerId' | 'assignedRunnerId' | 'requestedById' | 'responsibleId'>,
    person: string | null,
  ): Promise<void> {
    if (!session.assignedRunnerId || session.requestedById === session.ownerId) return;
    const refusal = await runnerRefusal(
      db, session.assignedRunnerId, session.ownerId, person === onlyPersonOf(session) ? person : null,
    );
    if (refusal) throw refusal;
  }

  /**
   * The engine turn a server-routed send is written into (createTurn's `steerIfLive`), or null for
   * one that waits behind it. Explicit CURRENT_WORK's questions in its order — a live engine turn, a
   * runtime and runner that take an exact-target steer, and that turn's lease asked again on the
   * database clock once the capability reads are done — answered with a route instead of a refusal.
   */
  private async steerTargetIfLive(
    tx: Prisma.TransactionClient,
    sessionId: string,
    session: SessionEngineFacts & { assignedRunnerId: string | null },
    sentById?: string | null,
  ): Promise<{ id: string } | null> {
    const live = await this.liveEngineTurn(tx, sessionId);
    if (!live || !takesMessageBy(live, sentById) || !(await this.runtimeTakesSteer(tx, session))) return null;
    return this.liveEngineTurn(tx, sessionId, live.id);
  }

  /** The pre-routing-protocol decision used only when an installed client omits `intent`.
   * It deliberately retains Claude's legacy always-steer behaviour and Codex's existing
   * capability gate; routing-v1 is required only for explicit, exact-target CURRENT_WORK. */
  private async runtimeTakesLegacySteer(
    tx: Prisma.TransactionClient,
    session: SessionEngineFacts & { assignedRunnerId: string | null },
  ): Promise<boolean> {
    const runner = session.assignedRunnerId
      ? await tx.runner.findUnique({
          where: { id: session.assignedRunnerId },
          select: { capabilities: true },
        })
      : null;
    return supportsMidTurnSteer((await sessionEngine(tx, session)) ?? '', runner?.capabilities);
  }

  private async insertTurnLocked(
    tx: Prisma.TransactionClient,
    sessionId: string,
    data: {
      kind: string;
      content?: string;
      clientTurnId: string;
      requestFingerprint?: string;
      sendIntent?: SessionTurnIntent;
      targetTurnId?: string;
      senderSessionId?: string;
      /** The member who sent it (migration 2360). */
      sentById?: string;
      /** Who outside Orbit sent it (migration 0502), as `externalSenderColumns` writes it. */
      externalSenderSource?: string;
      externalSenderId?: string;
      externalSenderName?: string | null;
      /** Which client sent it (migration 0595), as `senderClientColumns` writes it. */
      senderClient?: string;
      senderClientDetail?: string | null;
      /** A person sent it (migration 1490): its arrival moves the session's `listedAt`, as every turn's end on the owner does. */
      byPerson?: boolean;
      /** A wiki chat's page and selection (migration 0476), which delivery reads. */
      wikiContext?: Prisma.InputJsonValue;
      /** A Drive chat's folder and selection (migration 1680), which delivery reads. */
      driveContext?: Prisma.InputJsonValue;
      /** A held message under Settings › Translation (heldTurnColumns, migration 0532). */
      status?: string;
      displayPrompt?: string;
      translationState?: string;
      translationLang?: string;
    },
  ) {
    const existing = await tx.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId, clientTurnId: data.clientTurnId } },
    });
    if (existing) return existing;
    const last = await tx.conversationTurn.findFirst({
      where: { sessionId },
      orderBy: { seq: 'desc' },
      select: { seq: true },
    });
    return tx.conversationTurn.create({
      data: {
        // The opening's id is fixed by the session (`openingTurnId`), as the claim writes it.
        ...(data.clientTurnId === openingTurnKey(sessionId) ? { id: openingTurnId(sessionId) } : {}),
        sessionId, seq: (last?.seq ?? 0) + 1, status: 'PENDING', ...data,
      },
    });
  }

  /**
   * Allocate the next per-session delivery seq under a row lock. Every producer uses
   * this path, so concurrent user/control turns cannot race on the unique (session,seq).
   */
  private async insertTurn(
    sessionId: string,
    data: {
      kind: string;
      content?: string;
      clientTurnId: string;
      requestFingerprint?: string;
      sendIntent?: SessionTurnIntent;
      targetTurnId?: string;
      sentById?: string;
    },
  ) {
    // Retried whole. The seq is allocated from a row read under the Session's own lock inside the
    // closure, so a re-run allocates from the sequence the winner left rather than reusing a number
    // a discarded snapshot suggested.
    return withTransactionRetry(this.prisma, async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
      if (rows.length === 0) throw new NotFoundException('session not found');
      return this.insertTurnLocked(tx, sessionId, data);
    }, loggedRetry(this.logger, 'sessions.insertTurn'));
  }

  /**
   * Verify the given attachment ids are the caller's and scoped to this session, and return the
   * de-duped ids to link to the turn. Throws on any unknown/foreign id so a bad reference is
   * rejected BEFORE a turn is queued (no orphan text turn, no silent drop of an image the user
   * meant to send). Call before inserting the turn; link after.
   *
   * An id already on a turn is a file this session sent before, named again — a retry re-sending
   * the message it went out with (the clients' Retry carries that message's own ids). It is copied,
   * and the copy is what gets linked: an attachment belongs to exactly one turn and is deleted with
   * it, so moving it would take the picture out of the bubble it was sent in, and a withdrawn retry
   * would take it with it — `AutoRetryService.copyAttachments` copies for the same reason. Refusing
   * it instead failed every Retry of a message that had a file, and the words came back into the
   * composer without it. The copy's id is `resentAttachmentId`, so a replay of this send finds it.
   */
  private async assertLinkableAttachments(
    ownerId: string,
    sessionId: string,
    clientTurnId: string,
    attachmentIds: string[] | undefined,
    tx: Prisma.TransactionClient,
  ): Promise<string[]> {
    const ids = [...new Set(attachmentIds ?? [])];
    if (ids.length === 0) return [];
    // No expired file: a copy holds the bytes it names, and those are on their way out, or gone.
    const found = await tx.attachment.findMany({
      where: { id: { in: ids }, ownerId, sessionId, expiredAt: null },
      select: { id: true, turnId: true },
    });
    const foundById = new Map(found.map((a) => [a.id, a]));
    const missingIds = ids.filter((id) => !foundById.has(id));

    // Agent-First Landing §8.1 (W7 verifier evidence handoff): a `landing-fix:v1:` turn may attach
    // owner-scoped `LANDING_VERIFIER` evidence files (screenshots/reports uploaded in the verifier's
    // own session). Copy each into `sessionId` under deterministic `resentAttachmentId` so the author
    // session can read them (`readableInSession`) while keeping the verifier's receipts immutable and
    // G6 replay byte-for-byte identical.
    const verifierSourceIds = new Set<string>();
    if (missingIds.length > 0 && clientTurnId.startsWith(LANDING_FIX_TURN_KEY_PREFIX)) {
      const verifierAttachments = await tx.attachment.findMany({
        where: {
          id: { in: missingIds },
          ownerId,
          expiredAt: null,
          OR: [
            { session: { openedBy: 'LANDING_VERIFIER' } },
            { sessionId: null, taskId: null },
          ],
        },
        select: { id: true },
      });
      for (const a of verifierAttachments) verifierSourceIds.add(a.id);
    }

    if (found.length + verifierSourceIds.size !== ids.length) {
      throw new BadRequestException('one or more attachments are unknown or not yours');
    }
    const sameSessionCopyOf = new Map(
      found
        .filter((a) => a.turnId != null)
        .map((a) => [a.id, resentAttachmentId(sessionId, clientTurnId, a.id)] as const),
    );
    const verifierCopyOf = new Map(
      [...verifierSourceIds].map((sourceId) => [sourceId, resentAttachmentId(sessionId, clientTurnId, sourceId)] as const),
    );
    if (sameSessionCopyOf.size === 0 && verifierCopyOf.size === 0) return ids;
    // In the database, so the bytes are not carried through this process under the session lock. The
    // copy names the same stored bytes (sha256) as the row it copies, or carries `data` for a row from
    // before Drive.
    if (sameSessionCopyOf.size > 0) {
      await tx.$executeRaw`
        INSERT INTO "attachment" (id, owner_id, session_id, mime_type, size_bytes, width, height, file_name, sha256, data)
        SELECT c.copy_id, a.owner_id, a.session_id, a.mime_type, a.size_bytes, a.width, a.height, a.file_name, a.sha256, a.data
          FROM unnest(ARRAY[${Prisma.join([...sameSessionCopyOf.keys()])}]::uuid[],
                      ARRAY[${Prisma.join([...sameSessionCopyOf.values()])}]::uuid[]) AS c(source_id, copy_id)
          JOIN "attachment" a ON a.id = c.source_id`;
    }
    if (verifierCopyOf.size > 0) {
      await tx.$executeRaw`
        INSERT INTO "attachment" (id, owner_id, session_id, mime_type, size_bytes, width, height, file_name, label, sha256, data)
        SELECT c.copy_id, a.owner_id, ${sessionId}::uuid, a.mime_type, a.size_bytes, a.width, a.height, a.file_name, a.label, a.sha256, a.data
          FROM unnest(ARRAY[${Prisma.join([...verifierCopyOf.keys()])}]::uuid[],
                      ARRAY[${Prisma.join([...verifierCopyOf.values()])}]::uuid[]) AS c(source_id, copy_id)
          JOIN "attachment" a ON a.id = c.source_id
        ON CONFLICT (id) DO NOTHING`;
    }
    return ids.map((id) => sameSessionCopyOf.get(id) ?? verifierCopyOf.get(id) ?? id);
  }

  /**
   * Verify the given attachment ids are the caller's and still unscoped (no session, no turn and
   * no task) — i.e. fresh uploads made on the compose page before any session existed. Returns
   * the de-duped ids. Throws on any unknown/foreign/already-scoped id so a bad reference is
   * rejected BEFORE the session is created. Used by create() for the seeded first turn.
   *
   * `taskId: null` is part of "unscoped" and not a redundancy: a task's INPUT template also has no
   * session and no turn, so without it a caller naming one would pass this check and be refused by
   * migration 0241's CHECK instead — a 500 with a constraint name in it, for a request whose real
   * answer is "that file belongs to a task". The template must never be consumable this way: it is
   * copied per dispatch precisely so that no one run can take it away from the task.
   */
  private async assertScopableAttachments(
    ownerId: string,
    attachmentIds: string[] | undefined,
  ): Promise<string[]> {
    const ids = [...new Set(attachmentIds ?? [])];
    if (ids.length === 0) return [];
    const found = await this.prisma.attachment.findMany({
      where: { id: { in: ids }, ownerId, sessionId: null, turnId: null, taskId: null },
      select: { id: true },
    });
    if (found.length !== ids.length) {
      throw new BadRequestException('one or more attachments are unknown, not yours, or already used');
    }
    return ids;
  }

  /** Stamp pre-validated attachments with the turn they belong to, so the inbox can
   *  deliver them. `turnId: null` in the filter keeps a concurrent link from double-using one. */
  private async linkAttachments(
    turnId: string,
    attachmentIds: string[],
    tx: Prisma.TransactionClient | PrismaService = this.prisma,
  ): Promise<void> {
    if (attachmentIds.length === 0) return;
    await tx.attachment.updateMany({
      where: { id: { in: attachmentIds }, turnId: null },
      data: { turnId },
    });
  }

  /** Enqueue a user message for a live or still-queued (PENDING) session. */
  /**
   * On Automatic, the account an idle session's next message should not reach: one its runner's own
   * snapshot already reports spent (accountBeforeDispatch). The session moves to one with room and a
   * reload is queued ahead of the message — re-spawning the engine there with the conversation carried
   * across, as picking the account in the menu does (switchAccount) — instead of the message failing on
   * the limit first and being sent again after that failure's move. The columns to write, for the
   * caller's one Session write; null when nothing moves.
   *
   * Only an idle session (AWAITING_INPUT): a turn in flight finishes or fails where it is, and a
   * failure there makes the move itself.
   *
   * A session on a Default its owner removed from Orbit moves too, to the account Automatic picks among
   * those that remain, and is unpinned there: whether or not it was pinned, and whether or not its
   * runner carries the conversation — nothing runs on that Default any more. (A turn in flight finishes
   * where it is, and the inbox hands its resident engine nothing more there: dequeueTurn.)
   */
  private async accountMoveBeforeTurn(
    tx: Prisma.TransactionClient,
    session: Session,
  ): Promise<Prisma.SessionUncheckedUpdateInput | null> {
    if (!isParked(session) || !session.assignedRunnerId) return null;
    const engine: AccountEngine | null = isAccountEngine(session.provider) ? session.provider : null;
    if (!engine || !isBuiltinProvider(session.provider, session.providerBuiltin)) return null;
    const row = await tx.runner.findUnique({
      where: { id: session.assignedRunnerId },
      select: {
        engines: true, accountNames: true, accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true, runtimeDefaultModels: true, modelCatalog: true, ...RUNNER_LOGINS,
      },
    });
    const runner = row && loginsFor(row, session);
    if (!runner || (!runnerCarriesAccounts(runner, engine) && !defaultRemovedOn(engine, runner))) return null;
    const workspace = session.workspaceId
      ? await tx.workspace.findUnique({
          where: { id: session.workspaceId },
          select: {
            env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
          },
        })
      : null;
    const now = new Date();
    const move = await countedAccountBeforeDispatch(
      tx,
      session.assignedRunnerId,
      engine,
      { account: session[ACCOUNT_CHOICE[engine]], pinned: session[ACCOUNT_PINNED[engine]] },
      workspace,
      // An account that account health takes out is left as a paused one is (§7.6).
      await withAccountHealth(this.prisma, session.ownerId, session.assignedRunnerId, runner, now, session.id),
      now,
      runModelOn(engine, session.model, runner),
    );
    if (!move || (!move.defaultRemoved && !runnerCarriesAccounts(runner, engine))) return null;
    await this.insertTurnLocked(tx, session.id, {
      kind: 'reload',
      content: JSON.stringify({ provider: engine }),
      clientTurnId: randomUUID(),
      senderClient: 'orbit',
    });
    return {
      [ACCOUNT_CHOICE[engine]]: move.to,
      ...(move.defaultRemoved ? { [ACCOUNT_PINNED[engine]]: false } : {}),
      // Said on the `resumed` that reload earns, unless another line is already owed.
      ...(session.poolSwitchNotice ? {} : { poolSwitchNotice: accountSwitchNotice(engine, move, runner) }),
    };
  }

  async createTurn(
    ownerId: string,
    id: string,
    dto: SessionTurnDto,
    opts?: {
      clearSettledWorktreeState?: boolean;
      /** §13.6 SU6: this turn carries the task's prompt, so the row is doing the task's work. */
      startsTaskWork?: boolean;
      /**
       * The run request this turn is being delivered FOR — see `create`'s own `fence`.
       *
       * A LIVE paused run is handed the task's prompt through here rather than through the revive
       * path below, so a fence that guarded only the revive would leave the door most task resumes
       * actually take unfenced: a delivery whose lease was taken over would still commit the turn.
       */
      fence?: TaskRunEffectFence;
      /** Orchestration's attempt charge. Invoked exactly once for a NEW, placeable turn, inside
       * this transaction after idempotency/target checks and before the turn is written. */
      participateSendTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
      /**
       * The session this turn is a message FROM (`conversation_turn.sender_session_id`,
       * session-message.ts). Set by the two session-to-session doors — `session_send` and
       * `project_send` — from the session their orchestration credential proved, and by nothing
       * else: it is an option of this call and never a field of `dto`, so no request body can name a
       * sender. Written on a NEW turn only; a replay returns the turn as it was written.
       */
      senderSessionId?: string;
      /**
       * Who outside Orbit sent this turn (`conversation_turn.external_sender_*`, migration 0502): a member of a
       * connected Feishu group, from the event Feishu delivered (feishu-group.service.ts, docs/feishu-bot-design.md
       * §8.2). Like `senderSessionId`, an option of this call and never a field of `dto`. Written on a NEW turn only.
       */
      externalSender?: ExternalTurnSender;
      /**
       * The start of the message a Feishu reply was made to (feishu/feishu-quoted-message.ts), which delivery tells the
       * agent after the words. An option of this call and never a field of `dto`. Written on a NEW turn only.
       */
      quotedMessage?: string;
      /**
       * Which client sent this turn (`conversation_turn.sender_client*`, migration 0595, turn-sender-client.ts),
       * as the door derived it from its credential and the app's headers. Like `senderSessionId`, an option of
       * this call and never a field of `dto`. Written on a NEW turn only.
       */
      senderClient?: TurnSenderClient;
      /** Full logical resume payload hash. Present only when resume delegates to this live path. */
      requestFingerprint?: string;
      /**
       * A NEXT_TURN message the server may write into the turn already running instead: filed as a
       * CURRENT_WORK steer aimed at the live engine turn when there is one and this runtime and its
       * runner can take an exact-target steer — the same two questions explicit CURRENT_WORK asks,
       * answered under the same Session lock in the same transaction — and as the NEXT_TURN message
       * it was otherwise. A route, never a refusal: nothing here answers 409 for a turn that cannot
       * steer. An option of this call and never a field of `dto`, so no request body can ask for it;
       * its callers are the platform's own deliveries: a background job's exit (runner-api
       * `backgroundWake`) and a session request's outcome handed back to its asker
       * (`SessionRequestService.handOff`).
       */
      steerIfLive?: boolean;
      /**
       * A turn that joins one already queued rather than adding another. Called for a NEW operation
       * only, under the Session lock and after the lifecycle refusals: a turn it returns is this
       * request's receipt, and nothing more is written or woken; null lets the turn be written as
       * usual. Whatever it wrote rolls back with a refusal it throws. `route` is where the turn would
       * be written — a `steer` names the running turn it joins — decided before this is called, so a
       * turn joined is one on the same route.
       */
      coalesce?: (
        tx: Prisma.TransactionClient,
        session: Session,
        route: { kind: 'message' | 'shell' | 'steer'; targetTurnId?: string },
      ) => Promise<ConversationTurn | null>;
      /**
       * What rides on the turn just written, written beside it: called once for a NEW turn, in this
       * transaction and under the Session lock, after the row exists — the session-to-session doors'
       * request (`session_request`, session-request.ts), which names the turn that carries it. A
       * replay of a committed key never reaches it, and a refusal it throws takes the turn with it.
       */
      onTurnWritten?: (tx: Prisma.TransactionClient, turn: ConversationTurn) => Promise<void>;
      /**
       * The owner's own door (POST /sessions/:id/turns and its siblings): when the owner has Settings ›
       * Translation on and the server holds the DeepSeek key, the message is written HELD and translated
       * before anything delivers it (turn-translation.ts). An option of this call and never a field of
       * `dto`; every platform delivery and every session-to-session door leaves it unset.
       */
      translate?: boolean;
      /**
       * The owner's words this turn carries were translated already, by a door that refuses them whole when
       * translation fails (reply-translation.ts ownerWordsForAgent): `dto.content` is the message as the owner's
       * words make it — what the transcript shows and what a replay of the key compares — and `content` the same
       * message in the agent language, which is what the engine receives. Written as a translated turn that was
       * never held (display_prompt, translation_state DONE, translation_lang `from`). An option of this call and
       * never a field of `dto`.
       */
      translated?: { content: string; from: TranslationLanguage };
      /**
       * A person sent this turn — the owner at one of their own doors, a guest, a Feishu sender — so the session moves
       * to the top of the session list (`session.listed_at`, migration 1490). An option of this call and never a field
       * of `dto`; every platform delivery (wake-ups, notifications, task briefs, re-sends) and every session-to-session
       * door leaves it unset, which is what keeps a session busy with those where its owner left it.
       */
      listed?: boolean;
      /**
       * The member who sent this turn (`conversation_turn.sent_by_id`, docs/team-design.md §5.1): the request's own person
       * at every door a person speaks at. An option of this call and never a field of `dto`. Written on a NEW turn only.
       */
      sentById?: string;
    },
  ) {
    assertPromptSize(dto.content, 'message');
    if (opts?.translated) assertPromptSize(opts.translated.content, 'message');
    if (dto.intent !== undefined && dto.intent !== 'CURRENT_WORK' && dto.intent !== 'NEXT_TURN') {
      throw new BadRequestException('intent must be CURRENT_WORK or NEXT_TURN');
    }
    // Undefined is not an alias for NEXT_TURN: it is the installed N-1 auto-routing protocol.
    // Keep the distinction all the way to `send_intent` so mixed-version retries and dequeue can
    // preserve the behaviour that accepted the row.
    const intent = dto.intent;
    // A wiki chat's page and selection (contract `chat.turns`): shape-checked before anything is read,
    // and taken only by a chat, which is decided under the lock below.
    const wikiContext = readWikiChatContext(dto.wikiContext);
    // A Drive chat's folder and selection: shape-checked here, taken only by a Drive chat (decided under the lock).
    const driveContext = readDriveChatContext(dto.driveContext);
    // Settings › Translation: the language this message is translated from, or null when it goes as
    // written. Words only — a `!cmd` and a `/command` are commands, and attachments alone carry no words.
    const optimizedTranslation = readOptimizedTranslation(dto.optimizedTranslation);
    const translateFrom = opts?.translate && dto.skipTranslation !== true && dto.kind !== 'shell' && dto.content?.trim()
      && !isSlashCommand(dto.content)
      ? (await workTranslation(this.prisma, ownerId, { sessionId: id }, opts.sentById))?.langs.owner ?? null
      : null;
    // Retried whole. This is where a user turn serializes against the runner's claim and against
    // turnComplete, and every one of those decisions is taken from the Session row read under the
    // lock inside the closure. A victim wrote no turn, so a re-run enqueues once — and the delivery
    // notice to the runner is outside the loop, after commit.
    let turnRunnerId: string | null = null;
    const queued = await withTransactionRetry(this.prisma, async (tx) => {
      // THE RIGHT TO WRITE THIS TURN, first and held to commit. A delivery whose lease was taken
      // over while it was getting here must not enqueue the prompt anyway — the receipt would
      // refuse its answer afterwards, which reports the contradiction rather than preventing it.
      // Taken before the session row because it fences the REQUEST rather than the conversation.
      if (opts?.fence) await this.assertFenceHeld(tx, opts.fence);
      // Linearize against claim and turnComplete. If completion wins, it first releases
      // RUNNING->AWAITING_INPUT and this enqueue changes it to PENDING. If enqueue wins,
      // completion sees this turn and retains RUNNING. Neither ordering can lose a wakeup.
      // BLOCKING, deliberately. This is the point where an ordinary turn serializes against the
      // runner's claim and against `turnComplete`, and the waiting is the mechanism: whichever
      // arrives second sees the other's committed state, which is what makes a message delivered
      // exactly once rather than lost. NOWAIT here would turn a normal, short lock hold into a 409
      // and drop the user's turn.
      //
      // It is also not the acquisition that could deadlock: this transaction holds nothing else
      // yet. The revive path is the one that arrives here already holding a project and a task, and
      // that one takes the session NOWAIT for exactly that reason.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findUniqueOrThrow({ where: { id } });
      // No engine turn can be queued onto the platform's landing container (§2.9 LS6).
      assertEngineSessionRow(session);
      if (wikiContext && !session.wikiChatSpaceId) throw wikiContextOutsideChat();
      if (driveContext && session.openedBy !== 'DRIVE_CHAT') throw driveContextOutsideChat();
      // A page chat's view; any other session ignores it.
      const scheduleContext = session.scheduleChatAt ? readSchedulePageChatContext(dto.context) : null;
      turnRunnerId = session.assignedRunnerId;
      // A committed operation owns its key even after its Session later ends or moves to Trash.
      // Check the durable receipt while holding the Session lock before any lifecycle, attachment
      // or budget decision. Hard purge remains a 404 because there is no owner-scoped Session row
      // (and its cascading receipts no longer exist).
      const existing = await tx.conversationTurn.findUnique({
        where: { sessionId_clientTurnId: { sessionId: id, clientTurnId: dto.clientTurnId } },
        include: { attachments: { select: { id: true } } },
      });
      if (existing) {
        // A server-routed send may have been filed either way, and a missed steer is a NEXT_TURN
        // message by now: its retry replays whichever the row is.
        const routedSteer = opts?.steerIfLive === true
          && intent === 'NEXT_TURN'
          && dto.kind !== 'shell'
          && existing.sendIntent === 'CURRENT_WORK';
        // A translated message was held, so its route was taken when it was released (releaseHeldTurn):
        // it may be either kind now, and its `content` is the translation — the owner sent its original.
        const translated = existing.translationState != null;
        if (
          !translated && (
            (intent === 'CURRENT_WORK' && existing.sendIntent !== 'CURRENT_WORK')
            || (intent === 'NEXT_TURN'
              && existing.sendIntent != null
              && existing.sendIntent !== 'NEXT_TURN'
              && !routedSteer)
            || (intent === undefined && existing.sendIntent === 'CURRENT_WORK'))
        ) {
          throw new ConflictException(`clientTurnId was already used with ${existing.sendIntent ?? 'legacy intent'}`);
        }
        const expectedKinds = intent === 'CURRENT_WORK' || routedSteer
          ? ['steer']
          : dto.kind === 'shell'
            ? ['shell']
            : intent === 'NEXT_TURN'
              ? ['message']
              : ['message', 'steer'];
        const storedAttachments = (existing.attachments ?? [])
          .map((attachment) => attachment.id)
          .sort();
        const expectedAttachments = expectedTurnAttachments(
          id,
          dto.clientTurnId,
          dto.attachmentIds,
          storedAttachments,
        );
        if (
          !(translated ? ['message', 'steer'] : expectedKinds).includes(existing.kind)
          || (existing.displayPrompt ?? existing.content) !== dto.content
          || expectedAttachments.length !== storedAttachments.length
          || expectedAttachments.some((attachmentId, index) => attachmentId !== storedAttachments[index])
          // A turn resume wrote, repeated here because the session it revived is live now.
          || (existing.requestFingerprint != null
            && existing.requestFingerprint !== (opts?.requestFingerprint ?? resumeRequestFingerprint(dto)))
          || !sameWikiChatContext(existing.wikiContext, wikiContext)
          || !sameDriveChatContext(existing.driveContext, driveContext)
          || !sameSchedulePageChatContext(existing.scheduleContext, scheduleContext)
        ) {
          throw new ConflictException(
            'clientTurnId was already used with a different turn payload',
          );
        }
        return {
          turn: existing,
          placement: existing.status === HELD_TURN_STATUS ? 'queued' as const : await this.turnPlacement(tx, id, existing),
          wakeQueue: false,
          wakeInbox: false,
          idempotent: true,
        };
      }
      // Only a genuinely new logical operation is subject to the Session's current lifecycle. A
      // response-lost retry must replay its committed receipt, not become a new refusal because
      // the turn completed or the user filed the Session in the meantime.
      if (session.deletedAt) {
        throw SessionNotSendable.trashed(session.id);
      }
      if (isReleased(session) || session.cancelRequestedAt) {
        throw SessionNotSendable.ended(session.id);
      }
      await this.assertRunnerTakesFrom(tx, session, opts);
      // Settings › Translation: written HELD, routed and woken only once translated (releaseHeldTurn).
      if (translateFrom && dto.content) {
        return {
          turn: await this.insertHeldTurnLocked(
            tx, ownerId, session, dto, translateFrom, intent, wikiContext, driveContext, scheduleContext, opts?.clearSettledWorktreeState === true,
            opts?.listed === true, opts?.sentById, opts?.externalSender, opts?.onTurnWritten,
          ),
          placement: 'queued' as const,
          wakeQueue: false,
          wakeInbox: false,
          idempotent: false,
        };
      }
      // A server-routed send is placed before anything may join it: whether it goes into the running
      // turn or waits behind it decides which queued turn it can join, and a placement changed after
      // joining could only be undone in a second transaction — the fallback this lock exists to avoid.
      const steerTarget = opts?.steerIfLive && intent === 'NEXT_TURN' && dto.kind !== 'shell'
        ? await this.steerTargetIfLive(tx, id, session, opts.sentById)
        : null;
      const joined = await opts?.coalesce?.(
        tx,
        session,
        steerTarget
          ? { kind: 'steer', targetTurnId: steerTarget.id }
          : { kind: dto.kind === 'shell' ? 'shell' : 'message' },
      );
      if (joined) {
        return {
          turn: joined,
          placement: await this.turnPlacement(tx, id, joined),
          wakeQueue: false,
          wakeInbox: false,
          // No new turn, but not the replay above either: the hook wrote something onto the turn it
          // joined — a second job's wake, a wakeup that came due — and `listQueuedTurns` now shows
          // that turn saying it. `idempotent` is read for exactly one decision, whether to tell
          // focused clients the queue moved, and this is a queue that moved.
          idempotent: false,
        };
      }
      // §13.6 SU6: a turn that carries the TASK's prompt is the task's work, whatever this row was
      // opened for. Written only for a new operation, in the same transaction as the turn.
      if (opts?.startsTaskWork) {
        await tx.session.update({ where: { id }, data: { startsTaskWork: true } });
      }
      // Heartbeat delivery is the server-side linearization point for manual git
      // mutations. A modern UUID-bearing unclaimed request (or a stale/orphaned one)
      // may be superseded by this turn — the merge/commit clears below drop it. A
      // claimed operation is instead still mutating the checkout, so the turn cannot
      // overtake it: it enqueues as PENDING and the claim fence (trySessionClaim)
      // keeps it out of a runner slot until the merge/commit result flips the status
      // off 'pending', at which point the worktree is free and the turn runs. This is
      // what lets a user send while "Merging…"/"Committing…" instead of being bounced.
      // A merge on a runner that merges beside a turn is neither dropped nor waited for.
      const mergeFences = session.mergeStatus === 'pending' && await this.mergeFencesTurnOn(tx, session.assignedRunnerId);
      const mergeExecuting = mergeFences && pendingWorktreeOperationMayBeExecuting(
        session.mergeStatus,
        session.mergeOperationId,
        session.mergeOperationOwner,
        session.mergeRequestedAt,
      );
      const commitExecuting = pendingWorktreeOperationMayBeExecuting(
        session.commitStatus,
        session.commitOperationId,
        session.commitOperationOwner,
        session.commitRequestedAt,
      );
      // Check attachments only after the idempotency lookup: on a retry of a successful
      // request they are already linked to this same turn and must not make the retry fail.
      // For a genuinely new request validation still precedes the turn insert.
      const attachmentIds = await this.assertLinkableAttachments(
        ownerId,
        id,
        dto.clientTurnId,
        dto.attachmentIds,
        tx,
      );
      // A claim can race the lazy first-turn seed. While holding the same Session lock as
      // queue.buildSession, ensure an unestablished runtime cannot lose its opening prompt.
      if (session.numTurns === 0) await this.ensurePromptSeeded(tx, session, attachmentIds);

      let kind: 'message' | 'shell' | 'steer';
      let targetTurnId: string | undefined;
      if (intent === 'CURRENT_WORK') {
        if (dto.kind === 'shell') {
          throw currentWorkUnavailable(
            'SHELL_UNSUPPORTED',
            'CURRENT_WORK is only available for a message; shell commands must use NEXT_TURN',
          );
        }
        const liveTarget = await this.liveEngineTurn(tx, id);
        if (!liveTarget) {
          // liveEngineTurn already made the acceptance decision with PostgreSQL's clock and the
          // safety margin. This read only distinguishes its structured refusal reason; do not
          // reintroduce an application-clock lease decision here.
          const unusableLeaseTarget = await tx.conversationTurn.count({
            where: {
              sessionId: id,
              kind: 'message',
              status: 'IN_FLIGHT',
            },
          });
          throw currentWorkUnavailable(
            unusableLeaseTarget > 0 ? 'TARGET_LEASE_EXPIRED' : 'NO_CURRENT_WORK',
            unusableLeaseTarget > 0
              ? 'the current turn lease expired before this message could enter it'
              : 'there is no live message turn to receive CURRENT_WORK',
          );
        }
        // A turn somebody has already stopped is on its way out, and a message sent now is the next
        // instruction rather than part of the work being stopped. Steered into that turn it would be
        // written off with it (`stopOvertookTarget`); refused as there being no current work, it is
        // sent again for the next turn and runs once the stopped one is over.
        if (await stopOvertookTarget(tx, id, liveTarget.seq)) {
          throw currentWorkUnavailable(
            'NO_CURRENT_WORK',
            'the current turn is being stopped, so there is no live message turn to receive CURRENT_WORK',
          );
        }
        if (!takesMessageBy(liveTarget, opts?.sentById)) throw currentWorkUnavailable('ANOTHER_MEMBERS_TURN', ANOTHER_MEMBERS_TURN);
        if (!(await this.runtimeTakesSteer(tx, session))) {
          throw currentWorkUnavailable(
            'STEER_UNSUPPORTED',
            'this runtime or runner does not support acknowledged CURRENT_WORK delivery',
          );
        }
        // Capability resolution may make network-free DB reads, but wall time still moves. Recheck
        // the exact lease against the database clock immediately before charging/inserting.
        if (!(await this.liveEngineTurn(tx, id, liveTarget.id))) {
          throw currentWorkUnavailable(
            'TARGET_LEASE_EXPIRED',
            'the current turn lease expired before this message could enter it',
          );
        }
        await opts?.participateSendTransaction?.(tx);
        // The atomic orchestration charge above may itself wait on a task-attempt row. Its write
        // is part of this transaction, so reject after one last database-clock check and roll the
        // charge back if the target stopped being usable while that lock was acquired.
        if (!(await this.liveEngineTurn(tx, id, liveTarget.id))) {
          throw currentWorkUnavailable(
            'TARGET_LEASE_EXPIRED',
            'the current turn lease expired before this message could enter it',
          );
        }
        kind = 'steer';
        targetTurnId = liveTarget.id;
      } else if (steerTarget) {
        // Placed above, under this lock and before the turn could join anything.
        kind = 'steer';
        targetTurnId = steerTarget.id;
        await opts?.participateSendTransaction?.(tx);
      } else {
        if (intent === 'NEXT_TURN') {
          kind = dto.kind === 'shell' ? 'shell' : 'message';
        } else {
          // This is the exact N-1 rule. It remains inside the Session serialization boundary, but
          // intentionally has no target address or routing-v1 receipt: old clients sent one
          // unqualified message and the old server chose steer vs queue from the live turn.
          // While a message already waits for the next turn, a new one joins it there: steering it
          // into the running turn would jump the queue (owner decision of 2026-11-14, which the
          // web composer kept on its own until clients stopped choosing). Behind a turn that is
          // starting, it is taken into that turn once it runs (joinStartingTurn).
          const live = dto.kind === 'shell' ? null : await this.liveEngineTurn(tx, id);
          kind = dto.kind === 'shell'
            ? 'shell'
            : live && takesMessageBy(live, opts?.sentById)
                && !(await this.nextTurnWaiting(tx, id))
                && (await this.runtimeTakesLegacySteer(tx, session))
              ? 'steer'
              : 'message';
        }
        // The orchestration verb is budgeted whichever way its message lands. Charged on exactly
        // one of the two paths, after the placement decision and before the row, so a refusal
        // rolls the charge back with the turn it was for.
        await opts?.participateSendTransaction?.(tx);
      }
      // On Automatic, an idle session whose account its runner's own snapshot already reports spent
      // moves to one with room before this message reaches it, a reload going ahead of it
      // (accountMoveBeforeTurn). Its columns ride on the one Session write below (lock-order I3).
      const accountMove = kind === 'message' ? await this.accountMoveBeforeTurn(tx, session) : null;
      // This is the authoritative queue placement: it is read before this row exists and while
      // the Session lock prevents dequeue/complete from changing its predecessors underneath it.
      // A steer takes precedence because it joins the running turn instead of waiting behind it.
      const placement = await this.turnPlacement(tx, id, { kind, status: 'PENDING' });
      const turn = await this.insertTurnLocked(tx, id, {
        // Whitelist: this endpoint cannot manufacture control turns.
        kind,
        ...(opts?.listed ? { byPerson: true } : {}),
        content: opts?.translated && dto.content ? opts.translated.content : dto.content,
        ...(opts?.translated && dto.content
          ? { displayPrompt: dto.content, translationState: 'DONE', translationLang: opts.translated.from }
          : {}),
        clientTurnId: dto.clientTurnId,
        ...(opts?.requestFingerprint ? { requestFingerprint: opts.requestFingerprint } : {}),
        // A server-routed steer is the CURRENT_WORK shape the row constraints accept for one.
        ...(steerTarget ? { sendIntent: 'CURRENT_WORK' } : intent ? { sendIntent: intent } : {}),
        ...(targetTurnId ? { targetTurnId } : {}),
        ...(opts?.senderSessionId ? { senderSessionId: opts.senderSessionId } : {}),
        ...(opts?.sentById ? { sentById: opts.sentById } : {}),
        ...externalSenderColumns(opts?.externalSender),
        ...senderClientColumns(opts?.senderClient),
        ...(opts?.quotedMessage ? { quotedMessage: opts.quotedMessage } : {}),
        ...(wikiContext ? { wikiContext: wikiContext as unknown as Prisma.InputJsonValue } : {}),
        ...(driveContext ? { driveContext: driveContext as unknown as Prisma.InputJsonValue } : {}),
        ...(scheduleContext ? { scheduleContext: scheduleContext as unknown as Prisma.InputJsonValue } : {}),
      });
      await this.linkAttachments(turn.id, attachmentIds, tx);
      await opts?.onTurnWritten?.(tx, turn);
      // Who the row names beside that message when another session sent it: the session its card
      // will name (session-message.ts). A plain read of the sender's row, never a lock on it — the
      // one a foreign key would take is what 0349 and 0485 avoid.
      const sentBy = dto.content && opts?.senderSessionId
        ? await readSessionMessageFrom(tx, ownerId, opts.senderSessionId)
        : null;
      // Or that Orbit wrote it — a coordinator's notification, a watch's wake, the owner's answer
      // handed on — with the notification's card, which the hook above has already bound to this turn
      // (orbit-message.ts). Read only for a key in the platform's own namespace.
      const sentByOrbit = dto.content
        ? await readOrbitMessageFrom(tx, id, turn, opts?.senderSessionId ?? null)
        : null;
      // statusAfterTurnEnqueued on the turn state: parked or abandoned now waits for a claim (plan §2.2 #20).
      const nextTurn = turnStateAfterTurnEnqueued(turnStateOf(session));
      await tx.session.update({
        where: { id },
        data: {
          turnState: nextTurn,
          lastTurnAt: new Date(),
          // A person's message moves the row; anything else that queues a turn leaves it where it is.
          ...(opts?.listed ? { listedAt: new Date() } : {}),
          // The owner's own message is what the share sheet orders by (session-owner-last-sent.ts).
          ...ownerSentColumns(turn, { listed: opts?.listed, externalSender: opts?.externalSender, senderSessionId: opts?.senderSessionId }),
          // The message the list previews while it waits to be answered. Written here, at
          // enqueue, rather than when the runner reports the user turn: between the two lies the
          // whole wait — for a runner slot, and for a message queued behind a running turn the
          // rest of that turn — and throughout it the row previewed the PREVIOUS reply, which is
          // the one thing that reads as "already answered". The runner's own `user` event rewrites
          // the same value; only a reply clears it (ANSWERS_USER_TURN). An attachment-only send
          // carries no text to preview and so leaves the column as it found it. Its sender goes
          // with it (`lastUserFrom`, `lastUserFromOrbit`, `lastUserFromExternal`), all null for the owner's own words.
          ...(dto.content
            ? pendingMessageColumns(dto.content, sentBy, sentByOrbit, externalSenderOf(externalSenderColumns(opts?.externalSender)))
            : {}),
          // A message on this session disarms any auto-retry waiting on it — whether it
          // came from the user (they took over; sending their own message again behind
          // their back would be a second, unasked-for turn) or from the sweeper itself
          // (the retry has now fired). Both routes into a new turn pass through here.
          // A claim the sweep left behind ends with them (migration 0354): this IS the turn it
          // promised, so the session stops reading as on its way to one.
          retryAt: null,
          retryClaimedAt: null,
          // A run held for its lost runner goes on with this turn: losing the runner is no failure of it any more, as a
          // revive clears it (sessions/lost-runner-run.ts).
          ...(isHeldForLostRunner(session) ? { error: null, ...CLEARED_RUN_FAILURE } : {}),
          ...(accountMove ?? {}),
          // One that waited for a held branch is not dropped by a message: the turn starts once it is in, or back in the line.
          ...(session.mergeStatus === 'pending' && mergeFences && !mergeExecuting && !session.mergeWaitedHoldId
            ? {
                mergeStatus: null,
                mergeOperationId: null,
                mergeOperationOwner: null,
                mergeError: null,
              }
            : {}),
          ...(session.commitStatus === 'pending' && !commitExecuting
            ? {
                commitStatus: null,
                commitOperationId: null,
                commitOperationOwner: null,
                commitError: null,
                commitResultMessage: null,
              }
            : {}),
          // "Resolve in session" uses the live-session resume route. Clear its
          // settled receipt in this same row-locked update, never from the stale
          // fast-read snapshot: a newly queued/claimed epoch must win instead.
          ...(opts?.clearSettledWorktreeState ? settledWorktreeStateCleared(session) : {}),
        },
      });
      return {
        turn,
        placement,
        wakeQueue: nextTurn === 'QUEUED',
        wakeInbox: nextTurn === 'IN_FLIGHT',
        idempotent: false,
      };
    }, loggedRetry(this.logger, 'sessions.createTurn', {
      // This transaction deliberately waits for the Session row: dequeue and turnComplete use
      // that lock as the routing linearization point. Prisma's 5s interactive-transaction default
      // is shorter than a legitimate contender can hold it, so make the deadline explicit.
      transaction: { maxWait: 10_000, timeout: 30_000 },
    }));
    // A file sent again is a new row (assertLinkableAttachments): the account's stored usage may not count it yet.
    if (dto.attachmentIds?.length) await flagDriveUsage(this.prisma, [ownerId]);
    if (queued.wakeQueue) this.queue.notifySessionQueued(turnRunnerId);
    if (queued.wakeInbox) this.realtime.notifyInbox(id);
    // A held message starts being translated now that the turn exists for everyone to see.
    if (!queued.idempotent && queued.turn.status === HELD_TURN_STATUS) {
      this.startTurnTranslation(ownerId, id, queued.turn.id, optimizedTranslation);
    }
    // A message, a scheduled wakeup, a watch or a task's prompt that left the session waiting for its
    // runner wakes a sleeping managed runner. A turn joining a running one needs no wake.
    if (queued.wakeQueue) await this.wakeManagedRunner(turnRunnerId, 'turn');
    // No transcript event exists until the runner leases this turn. Tell every focused client to
    // refresh the durable queue now, so a message queued on web appears on iOS (and vice versa).
    if (!queued.idempotent) this.realtime.publishQueuedTurnsChanged(id);
    // `kind` is the server's own decision (message / shell / steer), and the only way the
    // caller learns which one it got: a steer joins the turn that is already running, while a
    // message queues behind it. Every entry point sends the same request, so this is what lets
    // web and the native clients tell "waiting its turn" from "going into this one" — and stop
    // offering to withdraw something that is already on its way.
    return {
      turnId: queued.turn.id,
      seq: queued.turn.seq,
      kind: queued.turn.kind,
      placement: queued.placement,
      ...('targetTurnId' in queued.turn && queued.turn.targetTurnId
        ? { targetTurnId: queued.turn.targetTurnId }
        : {}),
      // Settings › Translation (@orbit/shared TurnTranslation): TRANSLATING on the send that held it.
      ...(turnTranslationOf(queued.turn) ? { translation: turnTranslationOf(queued.turn) } : {}),
    };
  }

  /**
   * Settings › Translation: write the owner's message HELD (turn-translation.ts). The attachments are
   * checked and linked and the row previews the message as createTurn does, but nothing is routed or
   * woken — the session stays as it is until releaseHeldTurn. Its route is taken at release: an explicit
   * NEXT_TURN stays one (`send_intent`), and anything else — CURRENT_WORK or an N-1 client's
   * unqualified send — is written into the engine turn running then, when there is one that can take it,
   * and waits as the next message otherwise. A message translated for seconds may find the turn it was
   * aimed at over; it is never refused for that.
   */
  private async insertHeldTurnLocked(
    tx: Prisma.TransactionClient,
    ownerId: string,
    session: Session,
    dto: SessionTurnDto,
    from: TranslationLanguage,
    intent: SessionTurnIntent | undefined,
    wikiContext: WikiChatContext | null,
    driveContext: DriveChatContext | null,
    scheduleContext: SchedulePageChatContext | null,
    clearSettledWorktreeState: boolean,
    listed: boolean,
    sentById?: string,
    // A guest's message is held like the owner's, and stays the guest's (session-guests.service.ts).
    externalSender?: ExternalTurnSender,
    onTurnWritten?: (tx: Prisma.TransactionClient, turn: ConversationTurn) => Promise<void>,
  ): Promise<ConversationTurn> {
    const content = dto.content!;
    const attachmentIds = await this.assertLinkableAttachments(ownerId, session.id, dto.clientTurnId, dto.attachmentIds, tx);
    if (session.numTurns === 0) await this.ensurePromptSeeded(tx, session, attachmentIds);
    const turn = await this.insertTurnLocked(tx, session.id, {
      kind: 'message',
      content,
      clientTurnId: dto.clientTurnId,
      ...(listed ? { byPerson: true } : {}),
      ...(sentById ? { sentById } : {}),
      ...(intent === 'NEXT_TURN' ? { sendIntent: 'NEXT_TURN' as const } : {}),
      ...(wikiContext ? { wikiContext: wikiContext as unknown as Prisma.InputJsonValue } : {}),
      ...(driveContext ? { driveContext: driveContext as unknown as Prisma.InputJsonValue } : {}),
      ...(scheduleContext ? { scheduleContext: scheduleContext as unknown as Prisma.InputJsonValue } : {}),
      ...heldTurnColumns(content, from),
      ...externalSenderColumns(externalSender),
    });
    await this.linkAttachments(turn.id, attachmentIds, tx);
    await onTurnWritten?.(tx, turn);
    await tx.session.update({
      where: { id: session.id },
      data: {
        lastTurnAt: new Date(),
        ...(listed ? { listedAt: new Date() } : {}),
        // The owner's own message is what the share sheet orders by (session-owner-last-sent.ts); a guest's is not.
        ...ownerSentColumns(turn, { listed, externalSender }),
        // The sender's own words, as they wrote them, and the guest who wrote them.
        ...pendingMessageColumns(content, null, null, externalSenderOf(externalSenderColumns(externalSender))),
        // The owner took over, as in createTurn.
        retryAt: null,
        retryClaimedAt: null,
        // "Resolve in session" with translation on arrives here rather than at createTurn's update: its
        // settled merge or commit result is cleared all the same, under this same row lock. Otherwise the
        // failure outlives the rebase it asked for, and the bar draws it over a branch that has moved on.
        ...(clearSettledWorktreeState ? settledWorktreeStateCleared(session) : {}),
      },
    });
    return turn;
  }

  /** Translations this process has started and not finished: what a spec waits for. */
  private readonly translationsInFlight = new Set<Promise<void>>();

  /** Resolves once every translation this process has started so far has settled. For specs. */
  async translationsSettled(): Promise<void> {
    while (this.translationsInFlight.size > 0) await Promise.all([...this.translationsInFlight]);
  }

  /** Translate a held message in the background, after the request that held it has answered. `prepared` is
   *  the prompt optimizer's agent-language text the send carried (readOptimizedTranslation): the message is
   *  released with it, and the translator is not called. A Retry later translates as usual. */
  private startTurnTranslation(ownerId: string, sessionId: string, turnId: string, prepared?: string | null): void {
    const run: Promise<void> = turnTranslationQueue
      .run(() => this.translateHeldTurn(ownerId, sessionId, turnId, prepared ?? null))
      .catch((error: unknown) => {
        this.logger.warn(`translating turn ${turnId} of session ${sessionId} failed: ${(error as Error)?.message ?? error}`);
      })
      .finally(() => this.translationsInFlight.delete(run));
    this.translationsInFlight.add(run);
  }

  /**
   * One translation of a held message: released in the account's agent language on success; FAILED on anything else — the
   * translator's refusal, a mangled reply, the 20 s timeout — and so not delivered (decision 1A). Every
   * change is announced on the session's stream (QUEUED_TURNS_CHANGED), which is what turns the chip.
   */
  private async translateHeldTurn(ownerId: string, sessionId: string, turnId: string, prepared: string | null = null): Promise<void> {
    const turn = await this.prisma.conversationTurn.findFirst({
      where: { id: turnId, sessionId, status: HELD_TURN_STATUS, translationState: 'TRANSLATING' },
      select: { displayPrompt: true, translationLang: true, sentById: true },
    });
    if (!turn) return;
    const original = turnTranslationOf({ ...turn, translationState: 'TRANSLATING' });
    let translated: string | null = null;
    let failure: unknown = new Error('the held message could not be read');
    if (original && prepared !== null) {
      translated = prepared;
    } else if (original) {
      try {
        // A held turn records only the source language. A guest's turn belongs to the session's person.
        const person = turn.sentById ?? (await answerersOf(this.prisma, ownerId, [{ sessionId }]))[0];
        if (!person) throw new Error('The session has no translation settings.');
        const agent = await accountAgentLanguage(this.prisma, person);
        translated = await translate(original.original, original.from, agent);
      } catch (error) {
        failure = error;
      }
    }
    if (translated !== null) {
      // Success wins over a FAILED written meanwhile (a Retry raced, or another replica gave up on it).
      await this.releaseHeldTurn(sessionId, turnId, translated, 'DONE', ['TRANSLATING', 'FAILED']);
      return;
    }
    // FAILED with why (TranslationFailureReason, and the HTTP status beside HTTP): what the turn list and Retry answer.
    const failed = await this.prisma.conversationTurn.updateMany({
      where: { id: turnId, sessionId, status: HELD_TURN_STATUS, translationState: 'TRANSLATING' },
      data: failedTurnColumns(failure),
    });
    logOwnerTranslationFailure(failure, { door: 'held-turn', sessionId, turnId });
    if (failed.count > 0) {
      this.realtime.publishQueuedTurnsChanged(sessionId);
      this.scheduleHeldMessagePush(sessionId, turnId);
    }
  }

  /** How long a held message stays FAILED before its owner is pushed (frame 4B of translation-failure-policy.html). */
  static readonly HELD_MESSAGE_PUSH_DELAY_MS = 60_000;

  /** turnId → its pending held-message check, one per turn: a Retry that fails again replaces the earlier one. */
  private readonly heldMessagePushes = new Map<string, ReturnType<typeof setTimeout>>();

  /**
   * One check, HELD_MESSAGE_PUSH_DELAY_MS after a held message's translation failed: RealtimeService.heldMessageUnseen
   * pushes the owner unless they are viewing the session, and PushService.notifyHeldMessage only while the turn is
   * still HELD and FAILED — so a Retry, Send as written, withdrawal or translation before then sends nothing.
   * The check lives in this process's memory: a restart (or a deploy) inside the 60 s loses it, and that message
   * is not pushed; the message itself stays held with Retry and Send as written, so only the reminder is lost.
   */
  private scheduleHeldMessagePush(sessionId: string, turnId: string): void {
    clearTimeout(this.heldMessagePushes.get(turnId));
    const timer = setTimeout(() => {
      this.heldMessagePushes.delete(turnId);
      void Promise.resolve().then(() => this.realtime.heldMessageUnseen(sessionId, turnId)).catch((error: unknown) => {
        this.logger.warn(`held message push for turn ${turnId} failed: ${(error as Error)?.message ?? error}`);
      });
    }, SessionsService.HELD_MESSAGE_PUSH_DELAY_MS);
    timer.unref?.();
    this.heldMessagePushes.set(turnId, timer);
  }

  /**
   * Deliver a held message: `content` becomes what the engine receives, status PENDING, routed as
   * insertHeldTurnLocked says, and the session moved and woken exactly as createTurn moves and wakes it
   * for a new message. Under the Session lock, like every enqueue. Null when the turn is no longer held
   * in one of `from` (released, withdrawn, retried elsewhere); `ended` when the session can take no
   * message any more, in which case the turn stays held.
   */
  private async releaseHeldTurn(
    sessionId: string,
    turnId: string,
    content: string,
    state: 'DONE' | 'SENT_AS_WRITTEN',
    from: ReadonlyArray<'TRANSLATING' | 'FAILED'>,
  ): Promise<{ turn: ConversationTurn } | { ended: true } | null> {
    let runnerId: string | null = null;
    let nextTurn: TurnState | null = null;
    // The owner of an app's opening released here, not yet run: it starts over a full runner's limit, as it would have
    // at create had it not waited for its translation (startNewSessionOverLimit).
    let overLimitFor: string | null = null;
    const released = await withTransactionRetry(this.prisma, async (tx) => {
      overLimitFor = null;
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session" WHERE id = ${sessionId}::uuid FOR UPDATE`;
      if (locked.length === 0) return null;
      const session = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
      const turn = await tx.conversationTurn.findFirst({
        where: { id: turnId, sessionId, status: HELD_TURN_STATUS, translationState: { in: [...from] } },
      });
      if (!turn) return null;
      if (session.deletedAt || isReleased(session) || session.cancelRequestedAt) {
        return { ended: true as const };
      }
      const isOpening = SessionsService.isOpeningTurn(session, turn);
      const steerTarget = turn.sendIntent == null && !isOpening
        ? await this.steerTargetIfLive(tx, sessionId, session, turn.sentById)
        : null;
      const updated = await tx.conversationTurn.update({
        where: { id: turn.id },
        data: {
          content,
          status: 'PENDING',
          translationState: state,
          ...CLEARED_FAILURE_COLUMNS,
          ...(steerTarget ? { kind: 'steer', sendIntent: 'CURRENT_WORK', targetTurnId: steerTarget.id } : {}),
        },
      });
      runnerId = session.assignedRunnerId;
      if (isOpening && session.startedAt == null
        && session.taskId == null && isAppClient(session.openingSenderClient)) {
        overLimitFor = session.ownerId;
      }
      // statusAfterTurnEnqueued on the turn state (plan §2.2 #21): parked or abandoned now waits for a claim.
      const turnBefore = turnStateOf(session);
      nextTurn = turnStateAfterTurnEnqueued(turnBefore);
      if (nextTurn !== turnBefore) {
        await tx.session.update({
          where: { id: sessionId }, data: { turnState: nextTurn, lastTurnAt: new Date() },
        });
      }
      return { turn: updated };
    }, loggedRetry(this.logger, 'sessions.releaseHeldTurn', { transaction: { maxWait: 10_000, timeout: 30_000 } }));
    if (!released || 'ended' in released) return released;
    if (overLimitFor && nextTurn === 'QUEUED') await this.startNewSessionOverLimit(overLimitFor, sessionId);
    if (nextTurn === 'QUEUED') {
      this.queue.notifySessionQueued(runnerId);
      await this.wakeManagedRunner(runnerId, 'turn');
    }
    if (nextTurn === 'IN_FLIGHT') this.realtime.notifyInbox(sessionId);
    this.realtime.publishQueuedTurnsChanged(sessionId);
    return released;
  }

  /** The owner's held message, or 404. */
  private async ownHeldTurn(ownerId: string, sessionId: string, turnId: string) {
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId }, select: { id: true, sessionKind: true } });
    if (!session) throw new NotFoundException('session not found');
    // A landing has no messages, held or otherwise: an engine door (§2.9 LS6).
    assertEngineSessionRow(session);
    const turn = await this.prisma.conversationTurn.findFirst({
      where: { id: turnId, sessionId },
      select: {
        id: true, status: true, displayPrompt: true, translationState: true, translationLang: true,
        translationFailureReason: true, translationHttpStatus: true,
      },
    });
    if (!turn) throw new NotFoundException('message not found');
    return turn;
  }

  private static notHeld(): ConflictException {
    return new ConflictException({ code: 'TRANSLATION_NOT_HELD', message: 'This message is not waiting on a translation.' });
  }

  /**
   * Retry (POST /sessions/:id/turns/:turnId/translation/retry): translate a held message again. FAILED
   * goes back to TRANSLATING; one still TRANSLATING — whose translation this process may have lost to a
   * restart — is asked again, and whichever answer comes first releases it.
   */
  async retryTurnTranslation(ownerId: string, sessionId: string, turnId: string): Promise<TranslationActionResponse> {
    await this.ownHeldTurn(ownerId, sessionId, turnId);
    const retried = await this.prisma.conversationTurn.updateMany({
      where: { id: turnId, sessionId, status: HELD_TURN_STATUS, translationState: { in: ['FAILED', 'TRANSLATING'] } },
      data: { translationState: 'TRANSLATING', ...CLEARED_FAILURE_COLUMNS },
    });
    if (retried.count === 0) throw SessionsService.notHeld();
    this.realtime.publishQueuedTurnsChanged(sessionId);
    this.startTurnTranslation(ownerId, sessionId, turnId);
    const turn = await this.ownHeldTurn(ownerId, sessionId, turnId);
    return { turnId, translation: turnTranslationOf(turn)! };
  }

  /**
   * Retry a reply's translation (POST /sessions/:id/events/:seq/translation/retry, reply-translation.ts): an
   * `assistant` text block or prompt suggestion translated again into the owner's language. Answers at once;
   * the result comes as a TRANSLATION on the session's stream, and is written into the event's payload.
   */
  async retryReplyTranslation(ownerId: string, sessionId: string, seq: number): Promise<ReplyTranslationRetryResponse> {
    const session = await this.prisma.session.findFirst({ where: { id: sessionId, ownerId }, select: { id: true, ownerId: true, sessionKind: true, requestedById: true } });
    if (!session) throw new NotFoundException('session not found');
    // A landing has no replies to translate: an engine door (§2.9 LS6).
    assertEngineSessionRow(session);
    const event = await this.prisma.runEvent.findUnique({
      where: { sessionId_seq: { sessionId, seq } },
      select: { type: true, payload: true, turnId: true },
    });
    if (!event || translatableText(event.type, event.payload) === null) {
      throw new NotFoundException('no reply to translate at this seq');
    }
    const langs = (await replyLanguages(this.prisma, session, sessionId, event.turnId))?.langs;
    if (!langs) {
      throw new ConflictException({ code: 'TRANSLATION_OFF', message: 'Translation is off for this account.' });
    }
    retranslateEvent(this.translationDeps(), sessionId, seq, langs);
    return { of: seq, lang: langs.owner };
  }

  /** What reply-translation.ts writes with and publishes on. */
  private translationDeps(): TranslationDeps {
    return {
      db: this.prisma as unknown as TranslationDeps['db'],
      publish: (id, event) => this.realtime.publish(id, event),
      approvalEvent: (approval) => approvalRequestEvent(approval, new Date().toISOString()),
    };
  }

  /**
   * Send as written (POST /sessions/:id/turns/:turnId/translation/send-as-written): deliver a held
   * message as the owner wrote it, untranslated (SENT_AS_WRITTEN).
   */
  async sendTurnAsWritten(ownerId: string, sessionId: string, turnId: string): Promise<TranslationActionResponse> {
    const held = await this.ownHeldTurn(ownerId, sessionId, turnId);
    if (held.status !== HELD_TURN_STATUS || held.displayPrompt == null) throw SessionsService.notHeld();
    const released = await this.releaseHeldTurn(sessionId, turnId, held.displayPrompt, 'SENT_AS_WRITTEN', ['FAILED', 'TRANSLATING']);
    if (!released) throw SessionsService.notHeld();
    if ('ended' in released) throw new SessionNotSendable('the session has ended');
    return { turnId, translation: turnTranslationOf(released.turn)! };
  }

  /**
   * Abort the in-flight turn of a live session (the process stays alive), optionally
   * queuing what to do instead in the same transaction.
   *
   * Interrupt-and-send is one operation rather than two requests because interrupting
   * DROPS the follow-ups queued behind the running turn — stopping means stop, and a
   * queued message firing straight afterwards is the opposite of what was asked. A client
   * that interrupted and then sent would therefore be racing its own delete, and whether
   * the redirection survived would come down to which request the server saw first. Filed
   * here, after the delete and under the same row lock, the follow-up cannot be its own
   * casualty.
   *
   * The follow-up is filed as an ordinary `message`, deliberately not a steer: a steer is
   * written INTO the turn that is running, which is exactly what someone who just pressed
   * stop is not asking for. As a message it waits on the inbox gate (no executable turn in
   * flight) until the interrupted turn's result lands, so the new frame reaches the engine
   * only after the turn it replaces is actually over — and if the interrupt does not take,
   * it waits for that turn to finish on its own rather than being folded into it. Accepting
   * the request is not a claim that the engine stopped: only the engine's own answer settles
   * that, and the runner reports it as an `interrupt` transcript event.
   */
  async interrupt(
    ownerId: string,
    id: string,
    dto?: SessionInterruptDto,
    opts?: {
      /** Atomic orchestration budget participant. It runs only after a new follow-up's durable
       * idempotency receipt and payload have been checked, inside the Session transaction. */
      participateFollowUpTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
      /**
       * The session the follow-up is a message FROM — see `createTurn`'s own. Set by
       * `session_interrupt`'s door from the session its orchestration credential proved, and by
       * nothing else; written on the follow-up turn and never on the interrupt, which says nothing.
       */
      senderSessionId?: string;
      /** The owner's own door: the follow-up is held and translated, as `createTurn`'s `translate`. */
      translate?: boolean;
      /** A person sent the follow-up — see `createTurn`'s own. A stop with no follow-up moves nothing. */
      listed?: boolean;
      /** The member who did (docs/team-design.md §5.1) — see `createTurn`'s own. */
      sentById?: string;
    },
  ) {
    // Stopping a turn — or stopping one and replacing it — is an engine door (§2.9 LS6).
    await this.assertEngineSession(ownerId, id);
    const content = dto?.content ?? '';
    const followUp = content.trim().length > 0 || (dto?.attachmentIds?.length ?? 0) > 0;
    // Settings › Translation: the follow-up's words are held until translated; the interrupt is not.
    const heldFrom = opts?.translate && content.trim() && !isSlashCommand(content) ? (await workTranslation(this.prisma, ownerId, { sessionId: id }, opts.sentById))?.langs.owner ?? null : null;
    // The runner's copy of the request, and the only thing it reads off an interrupt turn: the
    // follow-up the server filed separately, and the flag that says this interrupt also ends the
    // session's background work. Shaped like `setconfig`'s payload — a JSON object in `content`,
    // which for an interrupt is otherwise nothing a model ever reads.
    const stopBackgroundWork = dto?.stopBackgroundWork === true;
    if (followUp) {
      assertPromptSize(content, 'message');
      if (!dto?.clientTurnId) {
        throw new BadRequestException('clientTurnId is required when interrupting with a follow-up');
      }
    }
    // Mint once per logical call, outside the retried transaction. Follow-ups derive both durable
    // rows from the caller's stable key; a plain interrupt still gets one stable key if the
    // transaction itself is replayed after a serialization failure.
    const interruptClientTurnId = followUp
      ? SessionsService.interruptClientId(dto!.clientTurnId!)
      : randomUUID();
    const interruptPayload = followUp || stopBackgroundWork
      ? JSON.stringify({
          ...(followUp
            ? { content, attachmentIds: [...new Set(dto?.attachmentIds ?? [])].sort() }
            : {}),
          ...(stopBackgroundWork ? { stopBackgroundWork: true } : {}),
        })
      : undefined;
    // Retried whole: the interrupt is decided from the Session row re-read under its lock.
    let interruptRunnerId: string | null = null;
    const queued = await withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findUniqueOrThrow({ where: { id } });
      interruptRunnerId = session.assignedRunnerId;
      // Keyed on the interrupt rather than on the message, because only the interrupt is
      // certainly still there: a later interrupt may have dropped the follow-up, and a
      // retry must not then re-file it. A control turn is never deleted, so its presence
      // is the durable record that this request already ran.
      if (followUp) {
        const already = await tx.conversationTurn.findUnique({
          where: {
            sessionId_clientTurnId: { sessionId: id, clientTurnId: interruptClientTurnId },
          },
          select: { id: true, content: true },
        });
        if (already) {
          if (already.content !== interruptPayload) {
            throw new ConflictException(
              'clientTurnId was already used with a different interrupt follow-up payload',
            );
          }
          // A retry: everything below already happened. Re-running it would delete the
          // follow-up this request queued and file a second interrupt behind it.
          const turn = await tx.conversationTurn.findUnique({
            where: { sessionId_clientTurnId: { sessionId: id, clientTurnId: dto!.clientTurnId! } },
            select: { id: true, seq: true },
          });
          return { turn, wakeQueue: false, wakeInbox: false, idempotent: true };
        }
      }
      // A runner draining for an update hands this session no new message or shell (runner-update-drain-design.md
      // §7.1), so a slot it holds with nothing in flight starts nothing before the update, and a session queued behind
      // the update has already run (§7.3). Stop on either is honoured, never refused (§7.4): its queue goes below, and
      // it is idle.
      const runnerDraining = session.assignedRunnerId != null
        && (await tx.runner.findUnique({ where: { id: session.assignedRunnerId }, select: { heartbeatDraining: true } }))
          ?.heartbeatDraining === true;
      const queuedBehindUpdate = runnerDraining && turnStateOf(session) === 'QUEUED' && session.numTurns > 0
        && isHeld(session);
      let idleAfterStop = queuedBehindUpdate;
      // A committed follow-up is returned above even if the Session later ended or was filed in
      // Trash. Only a new operation is judged against the lifecycle it is trying to mutate.
      if ((!isHeldPastClaim(session) && !queuedBehindUpdate) || session.cancelRequestedAt) {
        // A plain 409, not SessionNotSendable: the callers that re-home a message on that class
        // never reach the interrupt, and this keeps it that way.
        throw sessionRefusal('SESSION_ENDED', 'the session has ended', {
          resources: [{ type: 'SESSION', id }],
          extra: { sessionId: id },
        });
      }
      // The same bar createTurn holds a message to. Stopping a trashed session's work is
      // still allowed — it is running, and stopping is the whole point — but nothing new
      // may be queued onto it behind that.
      if (followUp && session.deletedAt) {
        throw resumeBlockedRefusal('TRASHED', id);
      }
      // Checked before anything is dropped, so a request that cannot be honoured leaves
      // the queue exactly as it found it.
      const attachmentIds = followUp
        ? await this.assertLinkableAttachments(
          ownerId,
          id,
          dto!.clientTurnId!,
          dto?.attachmentIds,
          tx,
        )
        : [];
      if (followUp) await opts?.participateFollowUpTransaction?.(tx);
      // Explicit CURRENT_WORK is durable authored input, not a disposable queue row. Settle it
      // with a visible failed-delivery receipt before removing ordinary queued work.
      const terminalized = await terminalizePendingCurrentWorkSteers(tx, id, {
        code: CURRENT_WORK_INTERRUPTED,
        reason: CURRENT_WORK_INTERRUPTED_REASON,
      });
      const protectedTargetIds = terminalized.targetTurnIds;
      // Every follow-up still queued goes below, retired in place or deleted, a Watch wake among them:
      // its delivery stops reading DELIVERED first, and nothing queues the wake again
      // (watches/watch-wake-drain.ts).
      await deadLetterQueuedWatchWakes(tx, id, { code: 'OBSERVER_TURN_INTERRUPTED' });
      // A `bg-wake:` turn is deleted by that same statement, and what it was to deliver is kept beside
      // it rather than in it: the delete alone would leave a job's wakes under the key its next wake
      // reuses, and a due wakeup settled onto a turn that is gone. Both are settled with the turns
      // here — every one of them, because an interrupt drops the whole queue and not one named turn
      // (runner-api/wake-turn-withdraw.ts). A refusal below rolls this back too.
      await settleUnrunWakeTurns(tx, id, { interrupted: true });
      // The composer's Stop ends the session's background work, and a wakeup loop is background work: it
      // ends here, OWNER_STOP, with the tick it has waiting (docs/long-running-loop-contract.md §1). A plain
      // interrupt leaves the loop running — it only took the loop's tick already queued, just above — and
      // the next tick comes due as it would have.
      if (stopBackgroundWork) await endWakeupLoop(tx, id, 'OWNER_STOP');
      // An exception item queued behind the interrupted turn is taken back unrun. The conversation
      // lives on, so the item stays the coordinator's and is delivered again when its next turn ends.
      await returnQueuedTurns(tx, id, { code: 'TURN_INTERRUPTED' });
      // A request another session queued here was never read: it is UNDELIVERED, and its asker is
      // told. Outcomes queued back to THIS session as an asker are held for its next turn — stopping
      // means stopping, not running on to read a reply (sessions/session-request.ts).
      await settleUnrunSessionRequests(tx, id, { code: 'TURN_INTERRUPTED' });
      if (protectedTargetIds.length > 0) {
        // Target FKs intentionally prevent individual deletion. Retire an undelivered seed in
        // place so its attachments and clientTurnId receipt remain auditable.
        await tx.conversationTurn.updateMany({
          where: { sessionId: id, id: { in: protectedTargetIds }, status: 'PENDING' },
          data: { status: 'ANSWERED', answeredAt: new Date() },
        });
      }
      // Drop queued-but-undelivered follow-ups: interrupting means "stop", so they
      // should not fire after the current turn is aborted. Queued `!cmd` shell turns go
      // too — they sit in the same "waiting behind the running turn" queue (as the
      // executable count below already assumes), and leaving them behind ran a command
      // the user had just told to stop. A queued steer goes for the same reason and one
      // more: it would be written into the very turn being stopped.
      // Their files stay on the session: Stop folds the words and files back into the composer.
      await deleteTurnsKeepingAttachments(tx, {
        sessionId: id,
        kind: { in: ['message', 'shell', 'steer'] },
        status: 'PENDING',
        ...(protectedTargetIds.length > 0 ? { id: { notIn: protectedTargetIds } } : {}),
      });
      if (turnStateOf(session) === 'IN_FLIGHT') {
        const executable = await tx.conversationTurn.count({
          where: {
            sessionId: id,
            kind: { in: ['message', 'shell'] },
            status: { in: ['PENDING', 'IN_FLIGHT'] },
          },
        });
        if (executable === 0 && runnerDraining) {
          // Nothing runs and nothing will before the update: the runner gives back the slot it holds when it reads
          // this interrupt (return-slot), and finds the session idle.
          idleAfterStop = true;
        } else if (executable === 0) {
          // turnComplete already handed the slot to a queued follow-up, but that next
          // turn has not been leased. Dropping it would strand the runner-local permit;
          // roll back and let the caller retry once the next turn actually starts.
          throw nextTurnStartingRefusal(id);
        }
      }
      await this.insertTurnLocked(tx, id, {
        kind: 'interrupt',
        clientTurnId: interruptClientTurnId,
        ...(interruptPayload ? { content: interruptPayload } : {}),
      });
      if (!followUp) {
        // Parked (plan §2.2).
        if (idleAfterStop) {
          await tx.session.update({ where: { id }, data: { turnState: null } });
        }
        return { turn: null, wakeQueue: false, wakeInbox: true, idempotent: false, idled: idleAfterStop };
      }
      // A claim can race the lazy first-turn seed, exactly as in createTurn: under this
      // same lock, make sure an unestablished runtime cannot lose its opening prompt.
      if (session.numTurns === 0) await this.ensurePromptSeeded(tx, session);
      const turn = await this.insertTurnLocked(tx, id, {
        kind: 'message',
        content,
        clientTurnId: dto!.clientTurnId!,
        ...(opts?.listed ? { byPerson: true } : {}),
        ...(opts?.senderSessionId ? { senderSessionId: opts.senderSessionId } : {}),
        ...(opts?.sentById ? { sentById: opts.sentById } : {}),
        ...(heldFrom ? heldTurnColumns(content, heldFrom) : {}),
      });
      await this.linkAttachments(turn.id, attachmentIds, tx);
      // Its sender, read as createTurn reads one.
      const sentBy = content && opts?.senderSessionId
        ? await readSessionMessageFrom(tx, ownerId, opts.senderSessionId)
        : null;
      const sentByOrbit = content
        ? await readOrbitMessageFrom(tx, id, turn, opts?.senderSessionId ?? null)
        : null;
      // A held follow-up moves nothing until it is released (releaseHeldTurn).
      // Stopped idle on a draining runner (below the drain check): parked, so the follow-up queues from there.
      const turnBefore = idleAfterStop ? null : turnStateOf(session);
      const nextTurn = heldFrom ? turnBefore : turnStateAfterTurnEnqueued(turnBefore);
      await tx.session.update({
        where: { id },
        data: {
          // The unchanged value included, so the triggers on turn_state fire as they did (plan §2.2 #22).
          turnState: nextTurn,
          lastTurnAt: new Date(),
          ...(opts?.listed ? { listedAt: new Date() } : {}),
          ...ownerSentColumns(turn, { listed: opts?.listed, senderSessionId: opts?.senderSessionId }),
          // The redirected message is what the session is waiting on now — previewed from here
          // exactly as in createTurn, with who sent it.
          ...(content ? pendingMessageColumns(content, sentBy, sentByOrbit) : {}),
          // The person took over: an auto-retry waiting on this session must not fire a
          // second, unasked-for turn behind the one they just redirected to. A claim the sweep had
          // in flight ends for the same reason (migration 0354) — this turn is not its.
          retryAt: null,
          retryClaimedAt: null,
        },
      });
      return {
        turn,
        wakeQueue: nextTurn === 'QUEUED',
        wakeInbox: true,
        idempotent: false,
        idled: idleAfterStop,
      };
    }, loggedRetry(this.logger, 'sessions.interrupt'));
    // As createTurn: a file sent again with the follow-up is a new row.
    if (dto?.attachmentIds?.length) await flagDriveUsage(this.prisma, [ownerId]);
    // The inbox is woken unconditionally: the interrupt turn is what it is waiting for, and
    // it is deliverable the moment this commits, whatever the follow-up's status implies.
    if (queued.wakeQueue) this.queue.notifySessionQueued(interruptRunnerId);
    if (queued.wakeInbox) this.realtime.notifyInbox(id);
    if (!queued.idempotent) this.realtime.publishQueuedTurnsChanged(id);
    if ('idled' in queued && queued.idled) this.realtime.publishSessionUpdated(id);
    if (!queued.idempotent && heldFrom && queued.turn) this.startTurnTranslation(ownerId, id, queued.turn.id);
    return queued.turn
      ? { ok: true as const, turnId: queued.turn.id, seq: queued.turn.seq }
      : { ok: true as const };
  }

  /**
   * Stop what the sessions `ids` are doing, as the composer's Stop does, and what would wake them for more: a turn running, a turn
   * queued, background work, an armed retry. None loses its conversation: each goes on with the next message it is sent. Those
   * that do nothing, are in Trash, or are not the account's are left alone. False when one could not be stopped.
   */
  async stopWork(ownerId: string, ids: string[]): Promise<boolean> {
    if (ids.length === 0) return true;
    const busy = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s."id" FROM "session" AS s
      WHERE s."id" = ANY(${ids}::uuid[]) AND s."owner_id" = ${ownerId}::uuid AND s."deleted_at" IS NULL
        AND (s."retry_at" IS NOT NULL OR s."retry_claimed_at" IS NOT NULL OR (${Prisma.raw(sessionActivitySql('s'))}) IS NOT NULL)`;
    let stopped = true;
    for (const { id } of busy) stopped = (await this.stopOneSession(ownerId, id)) && stopped;
    return stopped;
  }

  private async stopOneSession(ownerId: string, id: string): Promise<boolean> {
    for (let attempt = 1; ; attempt++) {
      try {
        await this.cancelAutoRetry(ownerId, id);
        const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
        if (!session || isReleased(session) || session.cancelRequestedAt) return true;
        // No runner holds a queued one, so there is nothing to interrupt.
        if (turnStateOf(session) === 'QUEUED') await this.cancel(ownerId, id);
        else await this.interrupt(ownerId, id, { stopBackgroundWork: true });
        return true;
      } catch (error) {
        // Claimed, queued or handed its next turn in between: read again, and stopped as what it is then.
        if (!(error instanceof HttpException)) throw error;
        if (attempt === STOP_TRIES) {
          this.logger.warn(`session ${id} could not be stopped: ${error.message}`);
          return false;
        }
        await new Promise((resolve) => setTimeout(resolve, STOP_RETRY_MS));
      }
    }
  }

  /** The clientTurnId the interrupt half of an interrupt-and-send is filed under, derived
   *  from the follow-up's so one key makes the whole operation idempotent. */
  private static interruptClientId(clientTurnId: string): string {
    return `interrupt-${clientTurnId}`;
  }

  /** The session's user turns that do not have a transcript event yet, oldest first. `active` is
   *  an explicit web-client opt-in: it includes the accepted executable across dequeue → first
   *  event as well as queued successors. In that view, once a listed turn's durable `user` event
   *  exists it is omitted again, even if a tail-paged client has not loaded that older event:
   *  otherwise a long IN_FLIGHT turn reopens with its opening message synthesized at the end of
   *  the transcript.
   *  The default preserves the installed native contract by returning only rows it can truthfully
   *  render as queued/on-the-way without understanding
   *  placement — PENDING queued successors and steers, never the accepted head or IN_FLIGHT rows.
   *  `!cmd` shell turns queue and cross that handoff like messages do, so they're classified too.
   *
   *  Both projections carry the same cards for the rows they return (`TurnCards`, turn-cards.ts — an
   *  exception item's delivery among them, §4.4 X-D2), because both ends draw the queued tail: the
   *  native one reads THIS projection, and a delivery whose card only came with the `active` view
   *  would be prose on a phone and a card in a browser for as long as it waits.
   *
   *  A still-PENDING `steer` is listed for the same reason and NOT for the same purpose: it
   *  is not waiting its turn, it is on its way into the one already running, and the runner
   *  usually takes it within a poll. But until it does, a reload has nothing else to render it
   *  from — the transcript event only exists once the runner leases it — and a message that
   *  vanishes on refresh is the one outcome mid-turn sending must not produce. Callers tell the
   *  two apart by `kind`: a steer must not be offered a withdraw, because cancelQueuedTurn
   *  refuses it (a message the engine may already be reading is not withdrawable).
   *
   *  Classification comes from one ordered snapshot containing PENDING and IN_FLIGHT rows. The
   *  initial prompt is not returned, but remains in that snapshot because it can be the head that
   *  makes every later message/shell truly queued. In the active view, IN_FLIGHT rows are returned:
   *  they bridge the dequeue → first-user-event window and, as the executable head, remain
   *  accepted/non-cancellable. Splitting the head probe from the returned-row query would let a
   *  lease/complete between the two make one response contradict itself. */
  /** Fields read for each turn row in `listQueuedTurns` and its failed-turn fallback. */
  private static readonly listedTurnSelect = {
    id: true,
    seq: true,
    clientTurnId: true,
    kind: true,
    targetTurnId: true,
    deliveryStatus: true,
    deliveryFailureCode: true,
    deliveryFailureReason: true,
    status: true,
    outcome: true,
    error: true,
    deliveredAt: true,
    content: true,
    createdAt: true,
    senderSessionId: true,
    externalSenderSource: true,
    externalSenderName: true,
    quotedMessage: true,
    displayPrompt: true,
    translationState: true,
    translationLang: true,
    translationFailureReason: true,
    translationHttpStatus: true,
    attachments: { select: { id: true, mimeType: true, fileName: true } },
  } as const satisfies Prisma.ConversationTurnSelect;

  listQueuedTurns(ownerId: string, id: string, view: 'active'): Promise<ListedActiveTurn[]>;
  listQueuedTurns(ownerId: string, id: string, view?: undefined): Promise<ListedQueuedTurn[]>;
  async listQueuedTurns(
    ownerId: string,
    id: string,
    view?: 'active',
  ): Promise<ListedQueuedTurn[] | ListedActiveTurn[]> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      // What the cards are read against (turn-cards.ts): whose rows they may name, and the task a
      // run's brief was built from. And whether it is a wiki chat, whose opening turn is its prompt.
      // And whether the platform wrote that prompt (0493), which makes the opening Orbit's.
      // And, for the active view, whether its opening is still only the prompt on the row (below).
      select: {
        id: true, ownerId: true, taskId: true, runSource: true, wikiChatSpaceId: true, openedBy: true, promptByOrbit: true,
        ...RELEASE_FAILURE_SELECT, numTurns: true, importedAt: true, prompt: true, createdAt: true,
      },
    });
    if (!session) throw new NotFoundException('session not found');
    const listedTurns = await this.prisma.conversationTurn.findMany({
      // One snapshot, including rows that are needed only to identify the executable head.
      where: {
        sessionId: id,
        kind: { in: ['message', 'shell', 'steer'] },
        OR: [
          // HELD: the owner's message being translated, or whose translation failed (turn-translation.ts).
          { status: { in: ['PENDING', 'IN_FLIGHT', HELD_TURN_STATUS] } },
          ...(view === 'active'
            ? [
                { sendIntent: 'CURRENT_WORK', deliveryStatus: { in: ['FAILED', 'UNCONFIRMED'] } },
                // A turn that bounced while the runner was unreachable (realtime/unreachable-conversation.ts): shown to
                // its sender as not delivered until they discard it, as a failed CURRENT_WORK steer is.
                BOUNCED_TURN_WHERE,
              ]
            : []),
        ],
      },
      orderBy: { seq: 'asc' },
      // Carry each queued turn's image refs so the composer can still render them after a
      // reload (the local object-URL previews are gone by then) — e.g. an image-only turn.
      select: SessionsService.listedTurnSelect,
    });
    const isOpeningTurn = (turn: { clientTurnId: string | null; seq: number }) =>
      SessionsService.isOpeningTurn(session, turn);
    const turns = view === 'active'
      ? [
          ...(await this.unseededOpening(session, listedTurns)),
          ...(await this.failedUnechoedTurn(session, listedTurns)),
          ...listedTurns,
        ]
      : listedTurns;
    // A held message is not executable until it is released, so it is never the head.
    // Nor is a bounced one, which no runner will ever take.
    const headExecutableId = turns.find((t) => (t.kind === 'message' || t.kind === 'shell') && t.status !== HELD_TURN_STATUS
      && !isBouncedTurn(t))?.id;
    const wakeContent = await this.queuedWakeContent(id, turns);
    const classified = turns
      // A background job's wake turn carries nobody's words (runner-api/background-job-wake.ts) and
      // is not a message anyone queued — but it IS a row waiting to be delivered, and a client that
      // cannot see it cannot say the session is about to be woken. So it is listed with the block it
      // will be delivered with (queuedWakeContent), and left out exactly where it has nothing to
      // show: no wakes filed on it, or already leased, where the transcript is what shows it.
      //
      // A turn handing back the outcomes of this session's requests is the same kind of row
      // (sessions/session-request.ts): listed with the blocks it will be delivered with.
      //
      // The opening prompt is no queued follow-up anyone can withdraw, so the queue's own view leaves
      // it out. The active view lists it: until the runner's echo of it lands it is the session's
      // first message, and a client opening a session no runner has taken yet draws it from here.
      // A held opening is listed in both views: until it is translated the queue is the only place its chip is.
      .filter((turn) => turn.status === HELD_TURN_STATUS || ((!isOpeningTurn(turn)
          || (view === 'active' && turn.kind === 'message'))
        && (!isPlatformContentTurn(turn.clientTurnId) || wakeContent.has(turn.id))))
      .map((turn) => ({
        turn,
        content: wakeContent.get(turn.id) ?? turn.content ?? '',
        // A wake is never the `accepted` head, whichever seq it sits at: `accepted` says the runner
        // has this one, so web represents it as the person's own message bridged into the
        // transcript (queuedTurnFromActiveSnapshot) and the queue-only view drops it. Neither is
        // true of a wake. `headExecutableId` above still counts it, so its genuinely queued
        // successor is not promoted into the place it vacates.
        placement: (turn.kind === 'steer'
          ? 'steer'
          : isPlatformContentTurn(turn.clientTurnId) || turn.status === HELD_TURN_STATUS
            ? 'queued'
            : turn.id === headExecutableId
              ? 'accepted'
              : 'queued') as TurnPlacement,
      }));
    if (view !== 'active') {
      const queued = classified
        .filter(({ turn, placement }) => (turn.status === 'PENDING' || turn.status === HELD_TURN_STATUS) && placement !== 'accepted');
      // The cards, for the same reason the active view carries them and by the same read: the
      // narrow projection is what the installed native client draws its queue from, and a delivery
      // it cannot see the card on is 30 lines of prose in the reader's own bubble until the runner
      // takes the turn — the reading this row's whole shape exists to avoid (web parity: the
      // queue tail, `WorkspaceView`). Read after the filter, so an accepted head the native client
      // will not see costs no card read.
      const cards = await readTurnCards(this.prisma, session, queued.map(({ turn }) => turn));
      return queued.map(({ turn, content }) => {
        return {
          turnId: turn.id,
          kind: turn.kind,
          content,
          attachments: turn.attachments.map((attachment) => ({
            id: attachment.id,
            mimeType: attachment.mimeType,
            ...(attachment.fileName ? { name: attachment.fileName } : {}),
          })),
          ...cards.get(turn.id),
          ...(isOrbitAuthoredTurnOf(session, turn.clientTurnId) ? { authoredByOrbit: true as const } : {}),
          ...(turnTranslationOf(turn) ? { translation: turnTranslationOf(turn) } : {}),
        };
      });
    }
    // `run_event` is append-only, so probing after the active-turn snapshot is monotone in the safe
    // direction: an event that committed meanwhile suppresses a fallback that is no longer needed;
    // one that commits after this query is the live event that replaces the short-lived fallback.
    // Do this only after placement is computed over ALL active turns. Filtering the announced head
    // first would promote its genuinely queued successor to `accepted`.
    const announcedTargetIds = turns.map((turn) => turn.id);
    const transcriptReceipts = announcedTargetIds.length === 0
      ? []
      : await this.prisma.runEvent.findMany({
          where: {
            sessionId: id,
            OR: [
              { type: RunEventType.USER, turnId: { in: announcedTargetIds } },
              {
                type: RunEventType.USER_DELIVERY,
                payload: { path: ['delivery'], equals: 'failed' },
              },
            ],
          },
          select: { type: true, turnId: true, payload: true },
        });
    const announcedTurnIds = new Set(
      transcriptReceipts.flatMap((event) =>
        event.type === RunEventType.USER && event.turnId ? [event.turnId] : []),
    );
    const failedDeliveryTurnIds = new Set(
      transcriptReceipts.flatMap((event) => {
        if (event.type !== RunEventType.USER_DELIVERY) return [];
        const payload = event.payload as { delivery?: unknown; turnId?: unknown } | null;
        if (payload?.delivery !== 'failed') return [];
        const turnId = typeof payload.turnId === 'string' ? payload.turnId : event.turnId;
        return turnId && announcedTargetIds.includes(turnId) ? [turnId] : [];
      }),
    );
    const activeRows = classified
      // A USER(enqueued/written) is only optimistic progress. Once the durable receipt says
      // FAILED it must remain visible and override that transcript state; no synthetic failed
      // run_event is written by the server, so suppressing it here would strand the UI forever.
      // Conversely, a runner-authored USER_DELIVERY(failed) already renders the terminal result;
      // returning the row as well would paint the same Not delivered bubble twice after reload.
      .filter(({ turn }) => {
        if (isBouncedTurn(turn)) return true;
        if (turn.deliveryStatus === 'FAILED') return !failedDeliveryTurnIds.has(turn.id);
        if (turn.deliveryStatus === 'UNCONFIRMED') return true;
        return !announcedTurnIds.has(turn.id);
      });
    // The cards these turns are drawn as, for the rows this snapshot actually returns.
    const cards = await readTurnCards(this.prisma, session, activeRows.map(({ turn }) => turn));
    const activeTurns: ListedActiveTurn[] = activeRows
      .map(({ turn, placement, content }) => {
        return {
          turnId: turn.id,
          kind: turn.kind,
          placement,
          ...(turn.targetTurnId ? { targetTurnId: turn.targetTurnId } : {}),
          ...(turn.deliveryStatus === 'FAILED' || turn.deliveryStatus === 'UNCONFIRMED'
            ? {
                delivery: (turn.deliveryStatus === 'FAILED' ? 'failed' : 'unconfirmed') as
                  'failed' | 'unconfirmed',
                ...(turn.deliveryFailureCode ? { deliveryCode: turn.deliveryFailureCode } : {}),
                ...(turn.deliveryFailureReason
                  ? { deliveryReason: turn.deliveryFailureReason }
                  : {}),
              }
            : {}),
          ...(isBouncedTurn(turn)
            ? { delivery: 'failed' as const, deliveryCode: RUNNER_UNREACHABLE_BOUNCE_CODE, deliveryReason: turn.error! }
            : {}),
          ...cards.get(turn.id),
          ...(isOrbitAuthoredTurnOf(session, turn.clientTurnId) ? { authoredByOrbit: true as const } : {}),
          ...(turnTranslationOf(turn) ? { translation: turnTranslationOf(turn) } : {}),
          ...(isOpeningTurn(turn) ? { opening: true as const } : {}),
          content,
          createdAt: turn.createdAt.toISOString(),
          attachments: turn.attachments.map((attachment) => ({
            id: attachment.id,
            mimeType: attachment.mimeType,
            ...(attachment.fileName ? { name: attachment.fileName } : {}),
          })),
        };
      });
    // ES sort is stable: equal timestamps preserve the turn query's seq order. Breaking a tie by
    // unrelated UUID would reorder the executable head behind its queued successor in a recovered
    // snapshot.
    return [...activeTurns].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  /**
   * The opening of a session no runner has claimed yet, as the turn the claim will lay down
   * (QueueService.buildSession): its prompt, under the opening's key and the id that turn will have
   * (`openingTurnId`), with the uploads the session holds for it. Until the claim, the opening is only
   * the prompt on the row, so without this a session nobody has taken opens with no message at all;
   * listed under the id its echo will carry, the client's placeholder is the row the echo takes over.
   *
   * Only where the claim will seed one: not an imported transcript, an empty prompt or a wiki chat, and
   * only before the session has run a turn. Nothing once the turn exists, whatever its state: the
   * listing then has the real row, or the transcript has it.
   */
  private async unseededOpening(
    session: {
      id: string; numTurns: number; importedAt: Date | null; prompt: string;
      wikiChatSpaceId: string | null; openedBy: string; createdAt: Date;
    } & TurnStateFacts,
    listed: ReadonlyArray<{ clientTurnId: string | null }>,
  ) {
    const key = SessionsService.initialTurnClientId(session.id);
    if (
      !['QUEUED', 'IN_FLIGHT'].includes(turnStateOf(session) ?? '')
      || session.numTurns !== 0 || session.importedAt || !session.prompt || chatFiledItsOpening(session)
      || listed.some((turn) => turn.clientTurnId === key)
    ) {
      return [];
    }
    const seeded = await this.prisma.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId: session.id, clientTurnId: key } },
      select: { id: true },
    });
    if (seeded) return [];
    return [await this.syntheticOpeningTurn(session, key)];
  }

  private async syntheticOpeningTurn(
    session: { id: string; prompt: string; createdAt: Date },
    key: string,
  ) {
    const attachments = await this.prisma.attachment.findMany({
      where: { sessionId: session.id, turnId: null },
      orderBy: { createdAt: 'asc' },
      select: { id: true, mimeType: true, fileName: true },
    });
    return {
      id: openingTurnId(session.id),
      seq: 0,
      clientTurnId: key,
      kind: 'message',
      targetTurnId: null,
      deliveryStatus: null,
      deliveryFailureCode: null,
      deliveryFailureReason: null,
      status: 'PENDING' as const,
      outcome: null,
      error: null,
      deliveredAt: null,
      content: session.prompt,
      createdAt: session.createdAt,
      senderSessionId: null,
      externalSenderSource: null,
      externalSenderName: null,
      quotedMessage: null,
      displayPrompt: null,
      translationState: null,
      translationLang: null,
      translationFailureReason: null,
      translationHttpStatus: null,
      attachments,
    };
  }

  /**
   * The carrying turn of a session stopped on a failure, when the runner never echoed a `user`
   * event for it (e.g. runtime failed to initialize, runner went offline, or source refused before
   * any engine started). Without this, the session opens with only the failure banner and no trace
   * of the message the user sent.
   *
   * Reads the latest work turn with a recorded outcome so an earlier un-echoed failure is never
   * resurrected past a later succeeded or echoed turn (or a failed `!` shell turn). Falls back to
   * the seeded opening turn (or the unseeded `session.prompt` + turn-less uploads) only on a
   * 0-turn failed session with no outcome-bearing turn row. Caller's `announcedTurnIds` check
   * filters out any turn that already has a durable `user` event.
   */
  private async failedUnechoedTurn(
    session: {
      id: string; numTurns: number; importedAt: Date | null; prompt: string;
      wikiChatSpaceId: string | null; openedBy: string; createdAt: Date;
    } & ReleaseFailureFacts,
    listed: ReadonlyArray<{ id: string; clientTurnId: string | null }>,
  ) {
    if (!releaseWasFailure(session) || session.importedAt) return [];
    const select = SessionsService.listedTurnSelect;
    const latestOutcome = await this.prisma.conversationTurn.findFirst({
      where: {
        sessionId: session.id,
        kind: { in: ['message', 'shell'] },
        outcome: { not: null },
        NOT: BOUNCED_TURN_WHERE,
      },
      orderBy: { seq: 'desc' },
      select,
    });
    if (latestOutcome) {
      if (latestOutcome.outcome !== 'FAILED' || latestOutcome.kind !== 'message') return [];
      if (listed.some((row) => row.id === latestOutcome.id)) return [];
      return [latestOutcome];
    }
    if (session.numTurns !== 0) return [];
    const key = SessionsService.initialTurnClientId(session.id);
    const turn = chatFiledItsOpening(session)
      ? await this.prisma.conversationTurn.findFirst({
          where: { sessionId: session.id, seq: 1, kind: 'message' },
          select,
        })
      : await this.prisma.conversationTurn.findUnique({
          where: { sessionId_clientTurnId: { sessionId: session.id, clientTurnId: key } },
          select,
        });
    if (turn) {
      if (turn.kind !== 'message' || listed.some((row) => row.id === turn.id)) return [];
      return [turn];
    }
    if (!session.prompt || chatFiledItsOpening(session) || listed.some((row) => row.clientTurnId === key)) {
      return [];
    }
    return [await this.syntheticOpeningTurn(session, key)];
  }

  /** What each of the session's still-queued wake turns has to say, by turn id.
   *
   *  A wake turn's own `content` is empty and stays empty: what it says lives beside it, in the
   *  rows the claim transaction reads to build the block it hands the runner — a job's wakes
   *  (background-job-wake.ts) and the wakeups that came due (scheduled-wakeup.ts). That is what
   *  keeps a turn nobody typed out of `last_user_text`, out of auto-retry's re-send and out of
   *  every other read of the person's words; none of them reads this list.
   *
   *  Both sets of rows are written in the same transaction that files the turn, so they can be
   *  read while it is still queued — and they are read HERE by the very functions delivery calls,
   *  not by a second rendering of them. The card a client draws while the wake waits is therefore
   *  the block that will be delivered, with no copy of it to drift.
   *
   *  Only while the turn is PENDING: once a runner has leased it the block has been delivered and
   *  the transcript is what shows it. A turn with nothing to say is absent from the map and left
   *  out of the list — that empty row is what listing every wake turn would otherwise produce. */
  private async queuedWakeContent(
    sessionId: string,
    turns: ReadonlyArray<{ id: string; clientTurnId: string | null; status: string; kind: string }>,
  ): Promise<Map<string, string>> {
    const wakeContent = new Map<string, string>();
    for (const turn of turns) {
      if (!turn.clientTurnId || turn.status !== 'PENDING') continue;
      if (isRunNotifyTurn(turn.clientTurnId)) {
        const block = await runNotifyContent(this.prisma, sessionId, turn.clientTurnId);
        if (block) wakeContent.set(turn.id, block);
        continue;
      }
      if (isSessionReplyTurn(turn.clientTurnId)) {
        // In the turn's own kind too: a reply steer's blocks say which turn they join.
        const replies = await queuedRepliesContent(this.prisma, sessionId, turn.clientTurnId, turn.kind);
        if (replies) wakeContent.set(turn.id, replies);
        continue;
      }
      if (isConfirmationReviewContentTurn(turn.clientTurnId)) {
        const block = await queuedConfirmationReviewContent(this.prisma, turn.clientTurnId);
        if (block) wakeContent.set(turn.id, block);
        continue;
      }
      if (!isBackgroundWakeTurn(turn.clientTurnId)) continue;
      const { clientTurnId } = turn;
      // In the turn's own kind, as the claim writes it: a steer's block says which turn it joins.
      const jobs = await appendBackgroundWakeContext(this.prisma, sessionId, clientTurnId, '', turn.kind);
      const block = await appendScheduledWakeupContext(this.prisma, sessionId, clientTurnId, jobs);
      if (block) wakeContent.set(turn.id, block);
    }
    return wakeContent;
  }

  /** Withdraw a queued user message or `!cmd` shell turn. Only a still-PENDING one can be
   *  cancelled; once the runner has leased it (IN_FLIGHT) it's already feeding claude / already
   *  running, and will appear in the transcript, so cancelling is rejected.
   *
   *  Also the door for discarding a CURRENT_WORK message whose delivery settled undelivered:
   *  the engine never received it, so it is still the sender's to take back.
   *
   *  And for withdrawing a steer the reader typed, while nothing has read it. One still PENDING is
   *  Orbit's alone and goes like a queued message. One the runner holds is the engine's to give
   *  back: a `withdraw` turn asks it through the runner (steer-withdraw.ts), and this waits for what
   *  the engine answered — the steer is gone only if it said so. */
  async cancelQueuedTurn(ownerId: string, id: string, turnId: string) {
    await this.getSendable(ownerId, id);
    // Retried whole. A cancel is a compare-and-set against a turn still queued; an attempt the
    // server discarded cancelled nothing, so a re-run either still finds it queued or reports the
    // same 'already gone' the first attempt would have.
    const withdrawal = await withTransactionRetry(this.prisma, async (tx): Promise<{ withdrawTurnId: string } | null> => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findUniqueOrThrow({ where: { id } });
      if (isReleased(session) || session.cancelRequestedAt) {
        throw new ConflictException('the session has ended');
      }
      // A Watch wake is withdrawn like any queued message, and then no runner will take it: its delivery
      // stops reading DELIVERED first (watches/watch-wake-drain.ts). A withdrawal refused below rolls
      // that back with it.
      await deadLetterQueuedWatchWakes(tx, id, { code: 'WAKE_WITHDRAWN', turnId });
      // A `bg-wake:` turn is withdrawn the same way, and carries the same kind of payload beside it:
      // the job wakes and the due wakeup settled onto it, which the delete alone would leave pointing
      // at a turn that is gone (runner-api/wake-turn-withdraw.ts). Refusals below roll this back too.
      await settleUnrunWakeTurns(tx, id, { turnId });
      // Same for an exception item's turn withdrawn from the queue: taken back unrun, still owed.
      await returnQueuedTurns(tx, id, { code: 'TURN_WITHDRAWN', turnId });
      // And a request another session asked of this one, withdrawn unread: UNDELIVERED. A reply turn
      // withdrawn here leaves its outcomes held for this session's next turn (session-request.ts).
      await settleUnrunSessionRequests(tx, id, { code: 'TURN_WITHDRAWN', turnId });
      // The seeded prompt turn isn't a withdrawable follow-up — never let it be cancelled. Its files stay
      // on the session: they go back to the composer with the words (withdrawn-turn-attachments.ts).
      const res = {
        count: await deleteTurnsKeepingAttachments(tx, {
          id: turnId,
          sessionId: id,
          kind: { in: ['message', 'shell'] },
          status: 'PENDING',
          clientTurnId: { not: SessionsService.initialTurnClientId(id) },
          // A wiki chat's opening turn is its prompt, as the seeded one is any other session's.
          ...(chatFiledItsOpening(session) ? { seq: { gt: 1 } } : {}),
        }),
      };
      if (res.count === 0) {
        // A held message (Settings › Translation) is nobody's yet: withdrawn like a pending steer, with no
        // queue-slot bookkeeping, since it holds none. Never a held opening, which is the session's prompt.
        const held = await tx.conversationTurn.findFirst({
          where: { id: turnId, sessionId: id, status: HELD_TURN_STATUS },
          select: { status: true, clientTurnId: true, seq: true },
        });
        if (held?.status === HELD_TURN_STATUS && !SessionsService.isOpeningTurn(session, held)) {
          await deleteTurnsKeepingAttachments(tx, { id: turnId, sessionId: id, status: HELD_TURN_STATUS });
          return null;
        }
        // A steer whose delivery already settled undelivered is the exception to that refusal.
        // It is not on its way anywhere: the boundary that failed it is durable, no engine read
        // it, and the row exists only to say so. Left un-withdrawable it is a bubble with no
        // exit, which is how "Not delivered" ends up sitting under a conversation that moved on
        // days ago. Discarding one changes no executable count, so the queue-slot bookkeeping
        // below deliberately does not run.
        const discarded = await deleteTurnsKeepingAttachments(tx, {
          id: turnId,
          sessionId: id,
          kind: 'steer',
          sendIntent: 'CURRENT_WORK',
          deliveryStatus: { in: ['FAILED', 'UNCONFIRMED'] },
        });
        if (discarded > 0) return null;
        // So is a message that bounced while the runner was unreachable (realtime/unreachable-conversation.ts): no
        // runner will take it, and the row is there only to say it was not delivered.
        const bounced = await deleteTurnsKeepingAttachments(tx, { id: turnId, sessionId: id, ...BOUNCED_TURN_WHERE });
        if (bounced > 0) return null;
        const steer = await tx.conversationTurn.findFirst({
          where: { id: turnId, sessionId: id, kind: 'steer' },
          select: { status: true, deliveryStatus: true, clientTurnId: true, senderSessionId: true },
        });
        if (!steer) throw new ConflictException('message already started or not found');
        // Only words the reader typed. Another session's message is that session's to take back,
        // and a turn Orbit wrote itself (a wake, a delivery) has its own door, if it has one.
        if (steer.senderSessionId || isOrbitAuthoredTurn(steer.clientTurnId)) {
          throw new ConflictException({
            code: STEER_WITHDRAW_ERRORS.NOT_WITHDRAWABLE,
            message: 'Only a message you typed can be withdrawn.',
          });
        }
        // Not handed to anything yet: nothing but Orbit holds it, so it goes the way a queued
        // message does. A steer occupies no executable slot, so none of the queue bookkeeping
        // below applies to it.
        if (steer.status === 'PENDING') {
          await deleteTurnsKeepingAttachments(tx, { id: turnId, sessionId: id, kind: 'steer', status: 'PENDING' });
          return null;
        }
        const engine = (await sessionEngine(tx, session)) ?? '';
        const engineName = engine === AgentProvider.CODEX ? 'Codex' : engine === AgentProvider.CLAUDE ? 'Claude' : 'The engine';
        if (steer.status !== 'IN_FLIGHT' || steer.deliveryStatus === 'ACKNOWLEDGED') {
          throw new ConflictException({
            code: STEER_WITHDRAW_ERRORS.ALREADY_READ,
            message: `${engineName} has already read this message, so it can no longer be withdrawn.`,
          });
        }
        // On its way into the running turn: only the engine can say whether it has read it yet,
        // and only a runner that declared the way to ask can be asked.
        const runner = session.assignedRunnerId
          ? await tx.runner.findUnique({ where: { id: session.assignedRunnerId }, select: { capabilities: true } })
          : null;
        if (!supportsSteerWithdraw(engine, runner?.capabilities)) {
          throw new ConflictException({
            code: STEER_WITHDRAW_ERRORS.NOT_WITHDRAWABLE,
            message: `${engineName} already has this message and can't give it back.`,
          });
        }
        const filed = await this.insertTurnLocked(tx, id, {
          kind: 'withdraw',
          content: steerWithdrawContent(turnId),
          clientTurnId: `withdraw:${turnId}:${randomUUID()}`,
        });
        return { withdrawTurnId: filed.id };
      }

      // Sending to AWAITING_INPUT changes the Session to PENDING. If that last queued
      // message is withdrawn before claim, restore the idle state instead of letting an
      // empty claim consume a slot forever.
      const executable = await tx.conversationTurn.count({
        where: {
          sessionId: id,
          kind: { in: ['message', 'shell'] },
          status: { in: ['PENDING', 'IN_FLIGHT'] },
        },
      });
      const turn = turnStateOf(session);
      if (executable === 0 && turn === 'IN_FLIGHT') {
        // Claim has already reserved a runner-local permit but the runner has not leased
        // this turn yet. Deleting the last executable turn would leave that handoff with
        // no /turn-complete capable of releasing its local permit. Roll the delete back;
        // from the user's perspective the message has crossed the "started" boundary.
        throw new ConflictException('message already started or not found');
      }
      if (executable === 0 && turn === 'QUEUED') {
        await tx.session.update({
          where: { id },
          // Parked again (plan §2.2 #23).
          data: { turnState: null, lastTurnAt: new Date() },
        });
      }
      return null;
    }, loggedRetry(this.logger, 'sessions.cancelQueuedTurn'));
    this.realtime.notifyInbox(id);
    this.realtime.publishQueuedTurnsChanged(id);
    if (withdrawal) {
      const answer = await this.awaitSteerWithdrawal(id, withdrawal.withdrawTurnId);
      // The steer went only now, and the row's preview with it: the lists read the row again.
      this.realtime.publishQueuedTurnsChanged(id);
      return answer;
    }
    return { ok: true };
  }

  /** Tell the runner and the session's readers that its queue changed: what a withdrawal outside cancelQueuedTurn
   *  (a session guest's turns going with their invitation, session-guests.service.ts) announces after its commit. */
  announceQueuedTurnsChanged(id: string) {
    this.realtime.notifyInbox(id);
    this.realtime.publishQueuedTurnsChanged(id);
  }

  /**
   * Wait for the runner to say what came of a `withdraw` turn, and answer the person with it. The
   * steer is gone only when the engine said it dropped it; everything else is a refusal naming why.
   */
  private async awaitSteerWithdrawal(sessionId: string, withdrawTurnId: string) {
    const deadline = Date.now() + this.steerWithdrawWaitMs;
    for (;;) {
      const row = await this.prisma.conversationTurn.findFirst({
        where: { id: withdrawTurnId, sessionId },
        select: { content: true },
      });
      const answer = readSteerWithdrawRequest(row?.content);
      if (answer?.outcome) return steerWithdrawAnswer(answer);
      if (Date.now() >= deadline) break;
      await new Promise((resolve) => setTimeout(resolve, STEER_WITHDRAW_POLL_MS));
    }
    // Nobody answered. A request still undelivered is taken back, so no runner can act on it after
    // this has said the message stayed (the inbox stops offering it after its window regardless).
    await this.prisma.conversationTurn.deleteMany({
      where: { id: withdrawTurnId, sessionId, kind: 'withdraw', status: 'PENDING' },
    });
    throw new ServiceUnavailableException({
      code: STEER_WITHDRAW_ERRORS.NO_ANSWER,
      message: "The runner didn't answer in time, so the message was not withdrawn.",
    });
  }

  /**
   * Send a message queued for the next turn into the turn running now: the tray's Steer.
   *
   * The row becomes the CURRENT_WORK steer it would have been had it been sent that way — the same
   * row, seq, words and attachments, aimed at the live engine turn. It is asked createTurn's
   * CURRENT_WORK questions, in that order and under the same Session lock: an engine turn on a live
   * lease, nobody stopping it, a runtime and runner that take an exact-target steer, and that lease
   * asked again on the database clock. So a steer made here is one createTurn would have filed, and
   * the inbox hands it over the same way: at once, ahead of the messages still queued, which wait
   * for the turn's result while a steer waits for nothing.
   *
   * Only a message the reader typed, still PENDING behind the running turn: a `!cmd` has no turn
   * to join, a turn Orbit wrote or another session sent is not the reader's to redirect, and one a
   * runner already took has started. A refusal leaves the message queued and carries createTurn's
   * CURRENT_WORK_UNAVAILABLE reasons, so a client reads both doors alike. A second press — or a
   * retry whose answer was lost — finds the steer the first one made and answers with it.
   */
  async steerQueuedTurn(ownerId: string, id: string, turnId: string) {
    // Retried whole: a compare-and-set against a row still queued. An attempt the server discarded
    // changed nothing, so a re-run finds the message still queued, or the steer the winner made.
    const steer = await withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findUniqueOrThrow({ where: { id } });
      assertEngineSessionRow(session);
      if (session.deletedAt) {
        throw SessionNotSendable.trashed(session.id);
      }
      if (isReleased(session) || session.cancelRequestedAt) {
        throw SessionNotSendable.ended(session.id);
      }
      const turn = await tx.conversationTurn.findFirst({
        where: { id: turnId, sessionId: id },
        select: {
          id: true,
          seq: true,
          kind: true,
          status: true,
          sendIntent: true,
          targetTurnId: true,
          clientTurnId: true,
          senderSessionId: true,
          sentById: true,
        },
      });
      if (turn?.kind === 'steer' && turn.sendIntent === 'CURRENT_WORK') return turn;
      if (
        !turn
        || turn.kind !== 'message'
        || turn.status !== 'PENDING'
        || SessionsService.isOpeningTurn(session, turn)
      ) {
        throw new ConflictException('message already started or not found');
      }
      if (turn.senderSessionId || isOrbitAuthoredTurn(turn.clientTurnId)) {
        throw new ConflictException('Only a message you typed can be sent into the current turn.');
      }
      const live = await this.liveEngineTurn(tx, id);
      if (!live) {
        throw currentWorkUnavailable('NO_CURRENT_WORK', 'there is no live message turn to receive CURRENT_WORK');
      }
      if (await stopOvertookTarget(tx, id, live.seq)) {
        throw currentWorkUnavailable(
          'NO_CURRENT_WORK',
          'the current turn is being stopped, so there is no live message turn to receive CURRENT_WORK',
        );
      }
      if (!takesMessageBy(live, turn.sentById)) throw currentWorkUnavailable('ANOTHER_MEMBERS_TURN', ANOTHER_MEMBERS_TURN);
      if (!(await this.runtimeTakesSteer(tx, session))) {
        throw currentWorkUnavailable(
          'STEER_UNSUPPORTED',
          'this runtime or runner does not support acknowledged CURRENT_WORK delivery',
        );
      }
      if (!(await this.liveEngineTurn(tx, id, live.id))) {
        throw currentWorkUnavailable(
          'TARGET_LEASE_EXPIRED',
          'the current turn lease expired before this message could enter it',
        );
      }
      // All three columns in one statement: the row constraint accepts a CURRENT_WORK row only as a
      // steer naming its target, and a NEXT_TURN one only without a target.
      const moved = await tx.conversationTurn.updateMany({
        where: { id: turnId, sessionId: id, kind: 'message', status: 'PENDING' },
        data: { kind: 'steer', sendIntent: 'CURRENT_WORK', targetTurnId: live.id },
      });
      if (moved.count === 0) throw new ConflictException('message already started or not found');
      return { ...turn, kind: 'steer', sendIntent: 'CURRENT_WORK', targetTurnId: live.id };
    }, loggedRetry(this.logger, 'sessions.steerQueuedTurn'));
    this.realtime.notifyInbox(id);
    this.realtime.publishQueuedTurnsChanged(id);
    return {
      turnId: steer.id,
      seq: steer.seq,
      kind: steer.kind,
      placement: 'steer' as const,
      ...(steer.targetTurnId ? { targetTurnId: steer.targetTurnId } : {}),
    };
  }

  /** End a live session (closes the runner's claude process). */
  async end(ownerId: string, id: string) {
    const session = await this.getSendable(ownerId, id);
    await this.endOpen(ownerId, id, SessionEndReason.ENDED);
    return { ok: true };
  }

  /**
   * Queue a "merge this session's worktree branch into main" for the runner that ran it.
   * Worktree-isolated sessions only, whose `branch` holds committed work (auto-committed at
   * /complete for a finished session, or via {@link commitWorktree} for a live one) and whose
   * `assignedRunnerId` still points at the machine whose local repo holds it. The runner is
   * woken to pick the request up at once (else on its next heartbeat, ≤30s), merges its branch's
   * committed state into main (the live checkout, if any, is a separate worktree and is
   * undisturbed), and reports the outcome back into `mergeStatus`/`mergeError`/`mergedAt`.
   * Idempotent while a merge is already pending; re-requesting a merged/conflicted session
   * re-queues it.
   *
   * `targetBranch` is the branch to merge INTO, picked from the status bar's dropdown; it's
   * stored on `mergeTarget` and relayed to the runner. Omitted/empty → the default (the runner
   * auto-detects main, else master). A target equal to the session's own branch is rejected.
   *
   * An explicit target picked in the owner's own Merge menu is also remembered on the session's
   * workspace (`defaultMergeTarget`), so switching the target sticks across all of that
   * workspace's sessions — the next merge button defaults to it. Cleared back to the auto-detect
   * default is not offered here (picking main from the dropdown re-records main). Only that door
   * passes `rememberTarget`. A merge the platform or an agent asks for names the branch ONE piece
   * of work goes to, and every project shares the workspace, so remembering it would send every
   * other session's next merge into that project's branch (`docs/project-integration-line-contract.md` L7).
   *
   * `waitSeconds` makes this call synchronous. The merge is queued exactly as it always is; the
   * request is then held until the runner has reported an outcome, and that outcome comes back
   * INLINE — see {@link awaitMergeConclusion}. Omitted, nothing here changes at all: the answer is
   * `{ ok: true }`, which is what the Merge button asks for and what every existing caller reads.
   */
  async mergeToMain(
    ownerId: string,
    id: string,
    targetBranch?: string,
    waitSeconds?: number,
    options: {
      rememberTarget?: boolean;
      recoveryAction?: MergeRecoveryAction;
      previewId?: string;
      /** Who pressed (§10.6 O-R3): the owner's credential, or a session. Recorded with the operation. */
      requestedBy?: MergeRequester;
      /** The person who pressed: the landing is theirs to decide, so in a team the one the session answers to. */
      requestedById?: string;
      /** The session it is asked from, when an agent asks. */
      requestedBySessionId?: string;
      /** The commit this merge was first queued with, for one that is run again: see queueMerge. */
      pinnedSourceSha?: string;
      /** The session asked to merge ITSELF, which it can only do from inside one of its own turns: a
       *  turn that is running is waited out (`mergeAfterTurnAt`) rather than refused, see queueMerge. */
      selfRequest?: boolean;
    } = {},
  ) {
    await this.assertEngineSession(ownerId, id);
    if (options.requestedById) await assertInCharge(this.prisma, ownerId, options.requestedById, { sessionId: id });
    if (options.recoveryAction && !['preview', 'apply', 'sync-local', 'confirm-landed'].includes(options.recoveryAction)) {
      throw new BadRequestException('invalid merge recovery action');
    }
    const wait = SessionsService.mergeWaitSeconds(waitSeconds);
    const target = targetBranch?.trim() || null;
    // The operation this call is about, for a caller that asked to wait on it. Assigned inside the
    // closure because `withTransactionRetry` may run it again, and each run re-derives it.
    let operationId: string | null = null;
    // The runner a merge this call queued is waiting on, re-derived by each run like the id above.
    let queuedOn: string | null = null;
    // Retried whole. The worktree-operation claim is taken under the Session row lock inside the
    // closure, so a re-run competes for it from the state that exists. The runner is only told
    // about the operation after this returns.
    const workspaceId = await withTransactionRetry(this.prisma, async (tx) => {
      const queued = await this.queueMerge(tx, ownerId, id, target, options);
      operationId = queued.operationId;
      queuedOn = queued.queuedOn;
      return queued.outcome;
    }, loggedRetry(this.logger, 'sessions.mergeToMain'));
    // Have that runner heartbeat now instead of at its next 30s tick: whoever pressed Merge is
    // watching a spinner. Only a nudge; a lost wake leaves the merge to that tick.
    if (queuedOn) this.realtime.notifyRunnerWake(queuedOn);
    if (workspaceId && typeof workspaceId === 'object' && 'behindHold' in workspaceId) {
      this.realtime.publishSessionUpdated(id);
      const answer = await this.queuedBehindHoldAnswer(ownerId, id, options);
      if (answer) return answer;
    }
    if (workspaceId && typeof workspaceId === 'object' && 'afterTurn' in workspaceId) {
      // Nothing is queued yet, so there is nothing to wait for either: the turn this request came from
      // is the one being waited out, and holding its tool call open would hold that turn open with it.
      this.realtime.publishSessionUpdated(id);
      const nextStep = 'this session is running a turn, so the merge is queued when that turn ends; read its outcome '
        + 'then with merge_receipts';
      if (wait !== null) {
        return {
          outcome: 'AFTER_TURN' as const,
          operationId: null,
          mergeStatus: null,
          receipt: null,
          receiptAbsentReason: 'MERGE_AFTER_TURN' as const,
          nextStep,
        };
      }
      return { ok: true as const, mergeAfterTurn: true as const, nextStep };
    }
    if (workspaceId && typeof workspaceId === 'object' && 'alreadyLanded' in workspaceId) {
      // Nothing was queued and nothing will be executed: the receipt that already says this landed
      // IS the answer. Handing it back rather than re-running the merge is the whole of CP4's
      // "重复投递的同一回执只生效一次" at the request end of the wire.
      const landed = workspaceId.alreadyLanded!;
      const receipt = await this.prisma.sessionMergeReceipt.findFirst({
        where: { id: landed.receiptId, ownerId },
      });
      const row = receipt ? mergeReceiptRow(receipt as unknown as MergeReceiptRow) : null;
      // A waiting caller gets ONE shape whatever happened, and this is a conclusion: there is
      // nothing to wait for because the receipt in hand already says the work is in the target.
      if (wait !== null) {
        return {
          outcome: 'SETTLED' as const,
          operationId: null,
          mergeStatus: 'merged' as const,
          receipt: row,
          receiptAbsentReason: row ? null : ('NO_RECEIPT_RECORDED' as const),
          nextStep: null,
        };
      }
      return {
        ok: true as const,
        alreadyMerged: true as const,
        sourceSha: landed.sourceSha,
        targetSha: landed.targetSha,
        receipt: row,
      };
    }
    // Remember a target the owner picked in their Merge menu on the workspace, so every session of it
    // defaults there. No other merge writes it back — see `rememberTarget` above.
    if (options.rememberTarget && target && typeof workspaceId === 'string') {
      await this.prisma.workspace.update({
        where: { id: workspaceId },
        data: { defaultMergeTarget: target },
      });
    }
    if (wait !== null) return this.awaitMergeConclusion(ownerId, id, operationId, wait, options);
    // The Merge button's answer stays `{ ok: true }` byte for byte: it watches the realtime stream.
    if (options.requestedBy !== 'AGENT') return { ok: true };
    // An agent reads `ok: true` as "merged" (see awaitMergeConclusion), so its door is told outright:
    // queued, PENDING, under this operation, no receipt yet — and `next` names the read that will
    // show the outcome (session-recovery.ts mergePendingNext).
    return {
      ok: true as const,
      outcome: 'PENDING' as const,
      sessionId: id,
      operationId,
      mergeStatus: 'pending' as const,
      receipt: null,
      receiptAbsentReason: 'MERGE_STILL_RUNNING' as const,
      next: mergePendingNext(id),
    };
  }

  /**
   * The half of {@link mergeToMain} that runs inside its transaction: the Session row lock, every
   * refusal, the `[K6]` §7 gate and the one write that queues the operation. Shared with
   * {@link checkAfterRepairTurn}, so the check the server queues after a repair session's turn takes
   * the very path the owner's Check again takes. `also` rides in that same write, which keeps the row
   * written once (common/lock-order.ts, I3). Answers what the transaction answers — null when a merge
   * is already pending, the gate when the work already landed, else the session's workspace — with
   * the operation it is about and the runner to wake.
   */
  private async queueMerge(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    target: string | null,
    options: {
      recoveryAction?: MergeRecoveryAction; previewId?: string; requestedBy?: MergeRequester; requestedById?: string | null;
      requestedBySessionId?: string | null;
      selfRequest?: boolean;
      /** It waited for a held branch and goes now (dispatchQueuedMerge). */
      itsTurn?: boolean;
      /** The commit to merge rather than the branch's tip (sessions/pinned-merge.ts). Not for a recovery action. */
      pinnedSourceSha?: string | null;
    },
    also: Pick<Prisma.SessionUncheckedUpdateInput, 'mergeRepairTurnEndedAt'> = {},
  ) {
    // Queueing, heartbeat claim, new-turn enqueue, Adopt, and terminal Resume
    // all linearize on this row. An old click therefore cannot create a fresh
    // operation after the session has already entered a new turn epoch.
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "session"
      WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
      FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundException('session not found');
    const session = await tx.session.findUniqueOrThrow({ where: { id } });
    if (session.isolationStatus !== 'worktree' || !session.branch) {
      throw new BadRequestException('session has no worktree branch to merge');
    }
    if (!session.assignedRunnerId) {
      throw new ConflictException('no runner is associated with this session');
    }
    if (target && target === session.branch) {
      throw new BadRequestException("can't merge a branch into itself");
    }
    if (session.mergeStatus === 'pending') {
      // Done answers the recovery as it stands, and the operation in flight is about to replace it.
      if (options.recoveryAction === 'confirm-landed') {
        throw new ConflictException('wait for the merge or check in flight to finish');
      }
      // Idempotent, and that is what a waiting caller waits on: the operation already in flight
      // IS this call's operation. Minting a second one here would merge the same branch twice
      // because somebody asked twice.
      return { outcome: null, operationId: session.mergeOperationId, queuedOn: null };
    }

    if (session.commitStatus === 'pending') {
      throw new ConflictException('wait for the pending worktree commit to finish');
    }
    const landsOnTarget = !options.recoveryAction || options.recoveryAction === 'apply';
    const recoveryTarget = options.recoveryAction ? readMergeRecovery(session.mergeRecovery)?.targetBranch ?? null : null;
    let behind: LandingHold | null = null;
    if (landsOnTarget && !options.itsTurn) {
      const branch = target ?? recoveryTarget ?? session.mergeDefaultTarget;
      if (session.mergeHeldAt) {
        SessionsService.assertSameQueuedMerge(session, branch, options.previewId ?? null);
        return { outcome: { behindHold: true as const }, operationId: null, queuedOn: null };
      }
      behind = await this.holdMergeWaitsFor(tx, session, branch);
    }
    // A merge that waits for its turn in line needs nothing of the turn running now.
    if (!behind && SessionsService.mergeWaitsForTurn(session) && await this.mergeFencesTurnOn(tx, session.assignedRunnerId)) {
      // A session merging itself asks from inside its own turn, so "wait for the turn" can never be
      // answered by asking again. The request is kept instead, and mergeAfterOwnTurn queues it when the
      // turn ends. Anyone else can wait for the turn and ask then.
      if (options.selfRequest && !options.recoveryAction) {
        await tx.session.update({
          where: { id },
          data: { mergeAfterTurnAt: new Date(), mergeAfterTurnTarget: target },
        });
        return { outcome: { afterTurn: true as const }, operationId: null, queuedOn: null };
      }
      throw new ConflictException('wait for the current turn to finish before merging');
    }
    const recovery = readMergeRecovery(session.mergeRecovery);
    if (options.recoveryAction) {
      // Done asks nothing of the runner: the server records it alone.
      if (options.recoveryAction !== 'confirm-landed') {
        const runner = await tx.runner.findUnique({
          where: { id: session.assignedRunnerId }, select: { capabilities: true },
        });
        if (!runner?.capabilities.includes(SESSION_MERGE_RECOVERY_V1)) {
          throw new ConflictException('upgrade this runner to check and repair target branches');
        }
      }
      if (options.recoveryAction !== 'preview') {
        if (!recovery || !options.previewId || recovery.previewId !== options.previewId ||
            (target && recovery.targetBranch !== target)) {
          throw new ConflictException('the recovery preview is no longer current; check again');
        }
        const retry = session.mergeRecoveryAction === 'apply' &&
          ['PUSH_FAILED', 'REMOTE_NOT_VERIFIED'].includes(recovery.code);
        if (options.recoveryAction === 'apply' && !mergeRecoveryReady(recovery) && !retry) {
          throw new ConflictException('review a ready candidate before applying it');
        }
        if (options.recoveryAction === 'sync-local' && recovery.code !== 'LOCAL_SYNC_PENDING') {
          throw new ConflictException('no landed candidate is waiting for local sync');
        }
        if (options.recoveryAction === 'confirm-landed' && !mergeRecoveryConfirmable(recovery)) {
          throw new ConflictException(
            `the last check did not find this session already on origin/${recovery.targetBranch}; there is nothing to confirm`);
        }
      }
    }
    // `[K6]` §7, the dispatch gate: everything that can be decided before a repository is
    // touched. Two questions, and the ORDER is the point.
    //
    // "Is it already there" comes first, because a source the target already contains needs no
    // checkpoint, no evidence and no scope comparison — there is nothing to merge, so every
    // refusal below would be answering a question nobody is asking. That order is exactly what
    // was missing when a session whose branch and `main` pointed at the SAME commit was asked to
    // merge again: the one guard in the path compared the two branch NAMES, which differed, and
    // twenty-two commits were replayed from a base recorded days earlier onto a target that
    // already contained every one of them.
    //
    // The refusals are `[K1]`'s frozen §7 codes and are terminal: no queue, no backoff, no
    // operation. What this deliberately does NOT judge is the branch tip and the evidence digest
    // — the API server has no repository, and a gate that guessed there would be refusing on a
    // value it invented. Those two are decided by the runner against `requiredSourceSha`, and by
    // the receipt writer when a caller claims a landing and names the commit it landed.
    const effectiveTargetBranch = target ?? recoveryTarget ?? '';
    const gate = await mergeDispatchGate(tx, {
      ownerId,
      sessionId: id,
      taskId: session.taskId,
      targetBranch: target ?? session.mergeTarget ?? '',
      effectiveTargetBranch,
      requestedBy: options.requestedBy,
    });
    if (gate.decision === 'ALREADY_LANDED' && !options.recoveryAction) {
      return { outcome: { alreadyLanded: gate }, operationId: null, queuedOn: null };
    }
    if (gate.decision === 'MERGE_REFUSED_LANDING_POLICY') {
      throw new ConflictException({ code: gate.decision, message: gate.detail });
    }
    if (gate.decision !== 'ALLOWED' && gate.decision !== 'ALREADY_LANDED' && options.recoveryAction !== 'sync-local') {
      throw new ConflictException(`${gate.decision}: ${gate.detail}`);
    }
    // A pinned merge names its commit here, so §7's tip question is answered now rather than by the runner.
    const pinnedSha = options.recoveryAction ? null : options.pinnedSourceSha ?? null;
    if (pinnedSha && gate.decision === 'ALLOWED' && gate.checkpointId && gate.sourceSha !== pinnedSha) {
      throw new ConflictException(
        `BRANCH_TIP_MISMATCH: this merge is for ${pinnedSha.slice(0, 12)} but the verified checkpoint is ${gate.sourceSha?.slice(0, 12)}`);
    }
    if (options.recoveryAction === 'confirm-landed') {
      return {
        outcome: { alreadyLanded: await this.confirmLanded(tx, session, recovery!, options.requestedById) },
        operationId: null, queuedOn: null,
      };
    }

    await this.assertRunnerTakes(tx, session, onlyPersonOf(session));
    if (behind) {
      const now = new Date();
      // A verified checkpoint's commit is the one this task may land, so it is the one queued.
      const verified = gate.decision === 'ALLOWED' && gate.checkpointId ? gate.sourceSha : null;
      const fixed = options.recoveryAction ? recovery?.sourceSha : pinnedSha ?? verified;
      await tx.session.update({
        where: { id },
        data: {
          ...QUEUED_MERGE_CLEARED,
          mergeHeldAt: now,
          mergeHeldHoldId: behind.id,
          mergeHeldTarget: target ?? recoveryTarget,
          mergeHeldSha: fixed ?? session.branchSha,
          mergeHeldShaAskedAt: fixed ? null : now,
          mergeHeldBy: options.requestedBy ?? null,
          mergeHeldById: options.requestedById ?? null,
          mergeHeldBySessionId: options.requestedBySessionId ?? null,
          mergeHeldRunnerId: session.assignedRunnerId,
          mergeHeldPreviewId: options.recoveryAction ? options.previewId ?? null : null,
          mergeAfterTurnAt: null,
          mergeAfterTurnTarget: null,
          ...also,
        },
      });
      await recordMergeWaitsInTx(tx, behind.id, { id, queuedAt: now, requestedBy: options.requestedBy ?? null });
      return { outcome: { behindHold: true as const }, operationId: null, queuedOn: null };
    }
    const operationId = randomUUID();
    await tx.session.update({
      where: { id },
      data: {
        mergeStatus: 'pending',
        mergeTarget: target ?? recoveryTarget,
        mergeRecoveryAction: options.recoveryAction ?? null,
        // A merge being queued answers one a session asked for after its turn as well.
        ...(!options.recoveryAction ? { mergeRecovery: Prisma.DbNull, mergeAfterTurnAt: null, mergeAfterTurnTarget: null } : {}),
        mergeRequestedAt: new Date(),
        // §10.6 O-R3: who pressed, for the receipt the result writes. Null for an operation the server
        // queued itself (a check after a repair turn), which lands nothing.
        mergeRequestedBy: options.requestedBy ?? null,
        mergeRequestedById: options.requestedById ?? null,
        mergeRequestedBySessionId: options.requestedBySessionId ?? null,
        ...(options.itsTurn
          ? {
            ...QUEUED_MERGE_CLEARED, mergeWaitedHoldId: session.mergeHeldHoldId, mergeWaitedSince: session.mergeHeldAt,
            // Kept while it is out: whoever asked was told that it was passed over, and is told that once.
            mergeHeldSkippedAt: session.mergeHeldSkippedAt, mergeHeldSkippedReason: session.mergeHeldSkippedReason,
          }
          : landsOnTarget ? { mergeWaitedHoldId: null, mergeWaitedSince: null, mergeHeldSkippedAt: null, mergeHeldSkippedReason: null } : {}),
        mergeOperationId: operationId,
        // Always written, so a merge that names no commit never inherits an earlier one's.
        mergePinnedSha: pinnedSha,
        // `[K6]` §7: which checkpoint THIS operation was authorised for, persisted with the
        // operation id it is part of. When the result comes back the server checks the reported
        // commit against this rather than against anything the runner sent — a gate that only
        // holds when the client cooperates is not a gate. Null for unmanaged work, which is
        // almost every merge, and which is then unaffected by all of this.
        mergeCheckpointId: options.recoveryAction === 'apply' || options.recoveryAction === 'sync-local' || gate.decision !== 'ALLOWED' ? session.mergeCheckpointId : gate.checkpointId,
        mergeOperationOwner: null,
        mergeError: null,
        ...(!['preview', 'sync-local'].includes(options.recoveryAction ?? '') ? {
          mergedAt: null,
          mergedSourceSha: null,
          branchMerged: null,
        } : {}),
        ...also,
      },
    });
    return { outcome: session.workspaceId, operationId, queuedOn: session.assignedRunnerId };
  }

  // ── A merge that waits for a held branch (sessions/queued-merge.ts) ─────────────────────────────

  /** Told that a merge left the line, or that the one whose turn it is has settled (projects/landing-hold-line.service.ts). */
  private mergeLine?: () => void;
  setMergeLine(advance: () => void): void {
    this.mergeLine = advance;
  }

  /** A runner has reported how a merge ended, so another one may have its turn now. */
  mergeSettled(): void {
    if (landingHoldsInUse()) this.mergeLine?.();
  }

  /** The hold a merge of this session into `branch` waits for (projects/landing-hold-check.ts), its row locked. */
  private async holdMergeWaitsFor(
    tx: Prisma.TransactionClient, session: Pick<Session, 'id' | 'ownerId' | 'workspaceId'>, branch: string | null,
  ): Promise<LandingHold | null> {
    if (!landingHoldsInUse() || !session.workspaceId) return null;
    const workspace = await tx.workspace.findUnique({ where: { id: session.workspaceId }, select: { repoUrl: true } });
    return mustWaitFor(tx, {
      ownerId: session.ownerId, repoUrl: workspace?.repoUrl, branch, kind: 'SESSION_MERGE', id: session.id,
    }, { lock: true });
  }

  /** Asking again is answered with the merge already queued, unless it asks for another one. */
  private static assertSameQueuedMerge(session: Session, branch: string | null, previewId: string | null): void {
    const queued = queuedMergeBranch(session);
    const elsewhere = queued !== null && branch !== null && branchName(queued) !== branchName(branch);
    if (!elsewhere && (previewId === null || previewId === session.mergeHeldPreviewId)) return;
    throw new ConflictException({
      code: 'MERGE_ALREADY_QUEUED',
      message: `A merge of this session${queued ? ` into ${branchName(queued)}` : ''} is already waiting. Cancel it first.`,
    });
  }

  /** What a merge that waits is answered with; null when it left the line meanwhile. */
  private async queuedBehindHoldAnswer(
    ownerId: string, id: string, by: { requestedBy?: MergeRequester; requestedById?: string; requestedBySessionId?: string },
  ) {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId }, include: { workspace: { select: { repoUrl: true } } } });
    if (!session) return null;
    const viewer = { ownerId, people: [by.requestedById ?? await askerInSession(this.prisma, by.requestedBySessionId ?? id) ?? NOBODY] };
    const queued = await queuedMergeDto(this.prisma, viewer, session);
    return queued && queuedBehindHold(id, queued, by.requestedBy === 'AGENT');
  }

  /**
   * Send a merge that waited, now that its turn has come: the hold's turn is this merge (`holdId`), or no hold has its
   * branch any more (null). Every gate a merge pressed now meets is met again (docs/design/parallel-landing-queue.md
   * §3.12.3). `SENT`: it is `pending`, like any merge. `SKIPPED`: it cannot go now and keeps its place; `SKIPPED_AGAIN`
   * when whoever asked was told so before. `LEFT`: it is in no line any more; a refusal is recorded as a failed merge,
   * because nobody is waiting on a response to read it from.
   * `NOT_YET`: its commit is still being confirmed, its branch is held again, or, out of a line, another merge is out.
   */
  async dispatchQueuedMerge(id: string, holdId: string | null, now = new Date()): Promise<'SENT' | 'SKIPPED' | 'SKIPPED_AGAIN' | 'LEFT' | 'NOT_YET'> {
    let queuedOn: string | null = null;
    let asleep: string | null = null;
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      queuedOn = null;
      asleep = null;
      // Two passes at the same moment take turns, so that also out of a line one merge of a repository goes in at a time.
      if (!holdId) {
        await tx.$executeRaw`
          SELECT pg_advisory_xact_lock(4002532, hashtext("owner_id"::text)) FROM "session" WHERE "id" = ${id}::uuid`;
      }
      await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${id}::uuid FOR UPDATE`;
      const session = await tx.session.findUnique({
        where: { id },
        include: {
          workspace: { select: { repoUrl: true } },
          assignedRunner: { select: { status: true, capabilities: true, ...RUNNER_BEATS } },
        },
      });
      if (!session?.mergeHeldAt) return 'LEFT' as const;
      if (holdId) {
        const hold = await lockHoldInTx(tx, holdId);
        if (hold?.turnKind !== 'SESSION_MERGE' || hold.turnId !== id) return 'NOT_YET' as const;
        // Two passes at the same moment were given the same turn, and the other has passed it over already.
        if (session.mergeHeldSkippedAt && session.mergeHeldSkippedAt >= hold.turnAt!) return 'LEFT' as const;
      } else if (await mustWaitFor(tx, {
        ownerId: session.ownerId, repoUrl: session.workspace?.repoUrl, branch: queuedMergeBranch(session), kind: 'SESSION_MERGE', id,
      }, { lock: true }) || await tx.session.count({
        where: {
          id: { not: id }, ownerId: session.ownerId, workspace: { repoUrl: session.workspace?.repoUrl ?? null },
          mergeStatus: 'pending', mergeWaitedHoldId: { not: null },
        },
      }) > 0) {
        return 'NOT_YET' as const;
      }
      const waited = { id, queuedAt: session.mergeHeldAt };
      const leave = async (left: DelayedLeft, data: Prisma.SessionUncheckedUpdateInput = {}) => {
        await tx.session.update({ where: { id }, data: { ...QUEUED_MERGE_CLEARED, ...data } });
        await recordMergeLeftInTx(tx, waited, left, now);
        return 'LEFT' as const;
      };
      if (session.deletedAt || session.assignedRunnerId !== session.mergeHeldRunnerId) return leave('WITHDRAWN');
      const cannotGo = session.mergeStatus === 'pending' || session.commitStatus === 'pending' ? 'BUSY'
        : !runnerIsOnline(session.assignedRunner, now.getTime()) ? 'RUNNER_OFFLINE'
          : SessionsService.mergeWaitsForTurn(session) && mergeFencesTurn(session.assignedRunner?.capabilities) ? 'TURN_RUNNING'
            : null;
      if (cannotGo) {
        if (cannotGo === 'RUNNER_OFFLINE') asleep = session.assignedRunnerId;
        // Out of its line, it is looked at every minute; it was passed over once.
        if (holdId || !session.mergeHeldSkippedAt) {
          await tx.session.update({ where: { id }, data: { mergeHeldSkippedAt: now, mergeHeldSkippedReason: cannotGo } });
          await recordSkipInTx(tx, { kind: 'SESSION_MERGE', ...waited }, cannotGo, now);
        }
        return session.mergeHeldSkippedAt ? 'SKIPPED_AGAIN' as const : 'SKIPPED' as const;
      }
      // The runner has yet to report the tip it was asked for. Its next report is due within half a minute.
      if (session.mergeHeldShaAskedAt && now.getTime() - session.mergeHeldShaAskedAt.getTime() < 60_000) return 'NOT_YET' as const;
      // Whoever asked is told how it ended, also when it never starts.
      const settled = {
        mergeRequestedBy: session.mergeHeldBy, mergeRequestedById: session.mergeHeldById,
        mergeRequestedBySessionId: session.mergeHeldBySessionId, mergeOperationId: null,
        mergeWaitedHoldId: session.mergeHeldHoldId, mergeWaitedSince: session.mergeHeldAt,
      };
      try {
        if (session.mergeHeldById) await assertInCharge(tx, session.ownerId, session.mergeHeldById, { sessionId: id });
        const queued = await this.queueMerge(tx, session.ownerId, id, session.mergeHeldTarget, {
          ...(session.mergeHeldPreviewId
            ? { recoveryAction: 'apply', previewId: session.mergeHeldPreviewId } : { pinnedSourceSha: queuedCommit(session) }),
          requestedBy: session.mergeHeldBy === 'USER' || session.mergeHeldBy === 'AGENT' ? session.mergeHeldBy : undefined,
          requestedById: session.mergeHeldById,
          requestedBySessionId: session.mergeHeldBySessionId,
          itsTurn: true,
        });
        if (!queued.operationId) return leave('ALREADY_MERGED', { ...settled, mergeStatus: 'merged', mergeError: null });
        queuedOn = queued.queuedOn;
        await recordMergeLeftInTx(tx, waited, 'SENT', now);
        // The time a runner has to take it up counts from here.
        if (holdId) await tx.landingHold.update({ where: { id: holdId }, data: { turnAt: now }, select: { id: true } });
        return 'SENT' as const;
      } catch (error) {
        // queueMerge refuses before it writes anything, so this transaction is still good to write in.
        if (!(error instanceof HttpException)) throw error;
        return leave('REFUSED', { ...settled, mergeStatus: 'error', mergeError: error.message });
      }
    }, loggedRetry(this.logger, 'sessions.dispatchQueuedMerge'));
    if (queuedOn) this.realtime.notifyRunnerWake(queuedOn);
    // A Cloud Runner asleep is woken, and the merge goes in once it is there.
    if (asleep) await this.wakeManagedRunner(asleep, 'session');
    if (outcome !== 'NOT_YET') this.realtime.publishSessionUpdated(id);
    return outcome;
  }

  /** The session row of a merge that waits, locked, for whoever asked for it or is in charge of the session. */
  private async lockQueuedMerge(
    tx: Prisma.TransactionClient, ownerId: string, id: string, by: { personId: string } | { sessionId: string },
  ): Promise<Session> {
    await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid FOR UPDATE`;
    const session = await tx.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    assertEngineSessionRow(session);
    if (!session.mergeHeldAt) {
      throw new ConflictException({ code: 'NO_QUEUED_MERGE', message: 'No merge of this session is waiting.' });
    }
    if ('personId' in by) {
      if (by.personId !== session.mergeHeldById) await assertInCharge(tx, ownerId, by.personId, { sessionId: id });
    } else if (by.sessionId !== id && by.sessionId !== session.mergeHeldBySessionId) {
      throw new ForbiddenException('Only the session that asked for this merge, or the one it merges, may change it.');
    }
    return session;
  }

  /** Take a waiting merge out of the line. What is merged or running already is not undone. */
  async cancelQueuedMerge(ownerId: string, id: string, by: { personId: string } | { sessionId: string }) {
    await withTransactionRetry(this.prisma, async (tx) => {
      const { mergeHeldAt } = await this.lockQueuedMerge(tx, ownerId, id, by);
      await tx.session.update({ where: { id }, data: QUEUED_MERGE_CLEARED });
      await recordMergeLeftInTx(tx, { id, queuedAt: mergeHeldAt! }, 'CANCELLED', new Date());
    }, loggedRetry(this.logger, 'sessions.cancelQueuedMerge'));
    this.realtime.publishSessionUpdated(id);
    this.mergeLine?.();
    return { ok: true as const, cancelled: true as const };
  }

  /** Let a waiting merge take in the commits made since it was queued. It keeps its place. */
  async includeNewerCommits(ownerId: string, id: string, by: { personId: string } | { sessionId: string }) {
    await withTransactionRetry(this.prisma, async (tx) => {
      const session = await this.lockQueuedMerge(tx, ownerId, id, by);
      if (session.mergeHeldPreviewId) {
        throw new ConflictException('This merge is for a checked candidate. Cancel it and check the branch again to include newer commits.');
      }
      const gate = await mergeDispatchGate(tx, {
        ownerId, sessionId: id, taskId: session.taskId, targetBranch: queuedMergeBranch(session) ?? '',
        effectiveTargetBranch: session.mergeHeldTarget ?? '', requestedBy: 'personId' in by ? 'USER' : 'AGENT',
      });
      if (gate.decision === 'ALLOWED' && gate.checkpointId && gate.sourceSha !== session.branchSha) {
        throw new ConflictException(`BRANCH_TIP_MISMATCH: the verified checkpoint of this task is ${gate.sourceSha?.slice(0, 12)}`);
      }
      await tx.session.update({ where: { id }, data: { mergeHeldSha: session.branchSha, mergeHeldShaAskedAt: new Date() } });
    }, loggedRetry(this.logger, 'sessions.includeNewerCommits'));
    this.realtime.publishSessionUpdated(id);
    const session = await this.prisma.session.findFirstOrThrow({ where: { id, ownerId }, include: { workspace: { select: { repoUrl: true } } } });
    const person = 'personId' in by ? by.personId : await askerInSession(this.prisma, by.sessionId) ?? NOBODY;
    return { ok: true as const, queuedMerge: await queuedMergeDto(this.prisma, { ownerId, people: [person] }, session) };
  }

  /**
   * Done on a check that found the session already on origin — `confirm-landed`, S3 of the merge-recovery repair
   * loop — inside {@link queueMerge}'s transaction, after every refusal it makes: the recovery is current (its
   * previewId) and is an ALREADY_LANDED check naming its source (mergeRecoveryConfirmable), no operation is in
   * flight, and the §7 gate allows it. Nothing is sent to a runner. The session is recorded merged at the source
   * the check found on origin, in one write of its row (I3), and the MATCHED_BY_CONTENT receipt beside it is what
   * mergeDispatchGate answers a later merge of that source into that target with. Answers as that gate does.
   *
   * The receipt is written here rather than by MergeReceiptService because that service reaches TasksService,
   * which nothing this file imports may reach.
   */
  private async confirmLanded(
    tx: Prisma.TransactionClient,
    session: { id: string; ownerId: string; taskId: string | null; branch: string | null },
    recovery: MergeRecovery,
    confirmedById?: string | null,
  ) {
    const sourceSha = recovery.sourceSha!;
    const tip = /^[0-9a-f]{40}$/.test(recovery.remoteSha ?? '') ? recovery.remoteSha! : null;
    await tx.session.update({
      where: { id: session.id },
      data: {
        mergeStatus: 'merged',
        mergeTarget: recovery.targetBranch,
        mergeError: null,
        mergeRecovery: Prisma.DbNull,
        mergeRecoveryAction: null,
        mergedAt: new Date(),
        mergedSourceSha: sourceSha,
        branchMerged: true,
      },
    });
    const task = session.taskId
      ? await tx.task.findUnique({ where: { id: session.taskId }, select: { projectId: true } })
      : null;
    const idempotencyKey = mergeReceiptIdempotencyKey({
      sessionId: session.id, sourceSha, targetBranch: recovery.targetBranch, result: MATCHED_BY_CONTENT,
    });
    // What the check found and the owner confirmed: origin/<target>, at the tip the check read, carries every one
    // of the session's commits as the commits `landedCommits` names. Nothing moved, so the tip is named before
    // and after, as the runner's own already-merged answer names it. A second Done of the same source keeps the
    // first receipt.
    await tx.sessionMergeReceipt.createMany({
      data: [{
        ownerId: session.ownerId,
        sessionId: session.id,
        taskId: session.taskId,
        projectId: task?.projectId ?? null,
        result: MATCHED_BY_CONTENT,
        sourceBranch: session.branch!,
        sourceSha,
        targetBranch: recovery.targetBranch,
        targetShaBefore: tip,
        targetShaAfter: tip,
        rebaseBaseSha: null,
        conflicts: [],
        recordedBy: 'USER',
        detail: {
          source: 'confirm-landed',
          ...(confirmedById ? { requestedById: confirmedById } : {}),
          previewId: recovery.previewId,
          ...(recovery.checkedAt ? { checkedAt: recovery.checkedAt } : {}),
          // The origin commit that carries each of the session's: what keeps this row checkable later.
          landedCommits: (recovery.landedCommits ?? []).map((c) => ({ sha: c.sha, sourceSha: c.sourceSha })),
        },
        idempotencyKey,
      }],
      skipDuplicates: true,
    });
    const receipt = await tx.sessionMergeReceipt.findFirstOrThrow({
      where: { sessionId: session.id, idempotencyKey },
      select: { id: true },
    });
    return { decision: 'ALREADY_LANDED' as const, receiptId: receipt.id, sourceSha, targetSha: tip };
  }

  /** Whether a merge on this session's runner still holds its turns back, and they it (mergeFencesTurn). A
   *  plain read of the runner's declared capabilities; no runner is the older answer, that they do. */
  private async mergeFencesTurnOn(tx: Prisma.TransactionClient, runnerId: string | null): Promise<boolean> {
    if (!runnerId) return true;
    const runner = await tx.runner.findUnique({ where: { id: runnerId }, select: { capabilities: true } });
    return mergeFencesTurn(runner?.capabilities);
  }

  /** {@link mergeToMain}'s "wait for the current turn to finish": the session is open and not parked
   *  idle, or it is being ended. */
  private static mergeWaitsForTurn(session: TurnStateFacts & { finishedAt: Date | null; cancelRequestedAt: Date | null }): boolean {
    return !isReleased(session) && (!isParked(session) || !!session.cancelRequestedAt);
  }

  /**
   * Queue the merge a session asked for of itself during its own turn (`mergeAfterTurnAt`, kept by
   * {@link queueMerge}), now that a turn of it has ended. Called after the settle or finalize that ended
   * the turn has committed (RunnerApiController#checkRecoveryAfterTurn), with the row re-read under the
   * lock {@link queueMerge} takes:
   *
   * - nothing owed → nothing is written;
   * - the turn that ended did not succeed (`turnSucceeded` false: it failed or was stopped), or the
   *   session was released for anything but its work finishing (a failure, a stop, an engine that exited by
   *   itself; releaseFinishedTheWork) → the request is dropped: the turn that asked did not finish, so its
   *   work is not merged on its word;
   * - another turn already running (a queued follow-up started) → nothing is written, and that turn's
   *   end asks again;
   * - a merge already in flight, or the work already in the target → the request is answered by it, and
   *   cleared;
   * - otherwise queued through {@link queueMerge} as the session's own (`AGENT`) merge, whose write clears
   *   the request. A refusal there is recorded on the session as a failed merge (`mergeStatus` 'error'),
   *   because nobody is waiting on a response to read it from.
   */
  async mergeAfterOwnTurn(id: string, turnSucceeded = true): Promise<'QUEUED' | 'DEFERRED' | 'NOTHING_OWED' | 'DROPPED' | 'ANSWERED' | 'REFUSED'> {
    let queuedOn: string | null = null;
    let wrote = false;
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      queuedOn = null;
      wrote = false;
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return 'NOTHING_OWED' as const;
      const session = await tx.session.findUniqueOrThrow({
        where: { id },
        select: {
          ownerId: true, ...TURN_STATE_SELECT, ...RELEASE_WORK_SELECT, cancelRequestedAt: true, mergeStatus: true,
          mergeAfterTurnAt: true, mergeAfterTurnTarget: true, mergeHeldAt: true,
        },
      });
      if (!session.mergeAfterTurnAt) return 'NOTHING_OWED' as const;
      const settle = { mergeAfterTurnAt: null, mergeAfterTurnTarget: null };
      const clear = async (data: Prisma.SessionUncheckedUpdateInput = settle) => {
        await tx.session.update({ where: { id }, data });
        wrote = true;
      };
      // Released for anything but its work finishing (decision D5, design §12.3: the end reason and the kind, never the
      // terminal status): a failure, a stop, or an engine that exited by itself.
      if (!turnSucceeded || (isReleased(session) && !releaseFinishedTheWork(session))) {
        await clear();
        return 'DROPPED' as const;
      }
      if (SessionsService.mergeWaitsForTurn(session)) return 'DEFERRED' as const;
      if (session.mergeStatus === 'pending') {
        await clear();
        return 'ANSWERED' as const;
      }
      try {
        const queued = await this.queueMerge(tx, session.ownerId, id, session.mergeAfterTurnTarget,
          { requestedBy: 'AGENT', requestedBySessionId: id });
        if (queued.outcome && typeof queued.outcome === 'object' && 'behindHold' in queued.outcome) {
          // Queueing it cleared the request; one that was in the line already answers it.
          if (session.mergeHeldAt) await clear();
          wrote = true;
          return 'QUEUED' as const;
        }
        if (!queued.operationId) {
          await clear();
          return 'ANSWERED' as const;
        }
        queuedOn = queued.queuedOn;
        wrote = true;
        return 'QUEUED' as const;
      } catch (error) {
        // queueMerge refuses before it writes anything, so this transaction is still good to write in.
        if (!(error instanceof HttpException)) throw error;
        await clear({ ...settle, mergeStatus: 'error', mergeError: error.message });
        return 'REFUSED' as const;
      }
    }, loggedRetry(this.logger, 'sessions.mergeAfterOwnTurn'));
    if (queuedOn) this.realtime.notifyRunnerWake(queuedOn);
    if (wrote) this.realtime.publishSessionUpdated(id);
    return outcome;
  }

  /**
   * The target of a session's Merge moved under the pull request it waits on (docs/design/protected-branch-landing.md
   * §4.6 step 4, J-T17): the merge is queued again through {@link queueMerge}, for whoever asked for the first one,
   * and rebuilds on the new tip into the same landing branch, so the same pull request updates. A turn running now is
   * waited out (`mergeAfterTurnAt`, which {@link mergeAfterOwnTurn} takes up when it ends). A session no longer waiting
   * on this pull request is left alone; a refusal is recorded as a failed merge, because nobody is waiting on a
   * response to read it from.
   */
  async mergeAgainForPullRequest(id: string, pullRequestId: string, target: string): Promise<'QUEUED' | 'AFTER_TURN' | 'MOVED_ON' | 'REFUSED'> {
    let queuedOn: string | null = null;
    const outcome = await withTransactionRetry(this.prisma, async (tx) => {
      queuedOn = null;
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return 'MOVED_ON' as const;
      const session = await tx.session.findUniqueOrThrow({
        where: { id },
        select: {
          ownerId: true, ...TURN_STATE_SELECT, cancelRequestedAt: true, mergeStatus: true,
          mergePullRequestId: true, mergeRequestedBy: true, mergeRequestedById: true, mergeRequestedBySessionId: true,
          mergePinnedSha: true,
        },
      });
      if (session.mergeStatus !== 'pull_request' || session.mergePullRequestId !== pullRequestId) return 'MOVED_ON' as const;
      // A merge of one commit has nothing to wait for: the turn's own commits are not part of it, and the merge owed at
      // the turn's end would take them. On a runner that cannot merge beside a turn, queueMerge refuses it.
      if (SessionsService.mergeWaitsForTurn(session) && !session.mergePinnedSha) {
        await tx.session.update({ where: { id }, data: { mergeAfterTurnAt: new Date(), mergeAfterTurnTarget: target } });
        return 'AFTER_TURN' as const;
      }
      const requestedBy = session.mergeRequestedBy === 'USER' || session.mergeRequestedBy === 'AGENT'
        ? session.mergeRequestedBy as MergeRequester
        : undefined;
      try {
        const queued = await this.queueMerge(tx, session.ownerId, id, target, {
          requestedBy, requestedById: session.mergeRequestedById, requestedBySessionId: session.mergeRequestedBySessionId,
          pinnedSourceSha: session.mergePinnedSha,
        });
        queuedOn = queued.queuedOn;
        if (queued.outcome && typeof queued.outcome === 'object' && 'behindHold' in queued.outcome) return 'QUEUED' as const;
        return queued.operationId ? 'QUEUED' as const : 'MOVED_ON' as const;
      } catch (error) {
        // queueMerge refuses before it writes anything, so this transaction is still good to write in.
        if (!(error instanceof HttpException)) throw error;
        await tx.session.update({ where: { id }, data: { mergeStatus: 'error', mergeError: error.message } });
        return 'REFUSED' as const;
      }
    }, loggedRetry(this.logger, 'sessions.mergeAgainForPullRequest'));
    if (queuedOn) this.realtime.notifyRunnerWake(queuedOn);
    this.realtime.publishSessionUpdated(id);
    return outcome;
  }

  /** Recoveries a preview may not replace: each is a landing being finished, by its own retry or sync. */
  private static readonly LANDING_UNFINISHED = ['LOCAL_SYNC_PENDING', 'PUSH_FAILED', 'REMOTE_NOT_VERIFIED'];

  /**
   * Check a merge recovery again because a repair session's turn ended — S1 of the merge-recovery
   * repair loop (project 34hIv3wbdtsxpc5RzDlOk). `id` is the session that owns the recovery, the repair
   * session's parent, and `turnEndedAt` when that repair turn ended; null takes up only the check this
   * session already owes, which the end of its own turn is the moment for.
   *
   * The check is a preview queued through {@link queueMerge}, the path the owner's Check again takes,
   * and it is queued when every one of these holds: the recovery is not a landing still being finished
   * (LANDING_UNFINISHED); the turn ended after the recovery was last checked (`checkedAt` — a recovery
   * without one reads as checked before it); no merge or commit is in flight on this session; and its
   * runner can check (SESSION_MERGE_RECOVERY_V1). While this session runs a turn of its own, when
   * mergeToMain refuses a merge, the turn's end is kept in `mergeRepairTurnEndedAt` instead, and all of
   * it is judged again when that turn ends.
   *
   * Once per repair turn. Each turn's end reaches here once — only the completion that answers a turn
   * applies, and a finalize only for a turn that was still running — and what is owed is taken up under
   * this row's lock and cleared in the one write that queues the check or finds it unneeded. A check
   * that fails is that turn's answer: nothing queues it again. No client asks for any of it.
   */
  async checkAfterRepairTurn(id: string, turnEndedAt: Date | null): Promise<RepairTurnCheck> {
    // What the committed attempt did, for the wake and the announcement after it; reset by each run.
    let queuedOn: string | null = null;
    let wrote = false;
    const outcome = await withTransactionRetry(this.prisma, async (tx): Promise<RepairTurnCheck> => {
      queuedOn = null;
      wrote = false;
      // The row mergeToMain locks: this decision, a merge being queued and a turn starting or ending
      // on this session are serial, so a turn cannot start between the judgment and the write.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session" WHERE id = ${id}::uuid FOR UPDATE`;
      if (locked.length === 0) return 'NOTHING_OWED';
      const session = await tx.session.findUniqueOrThrow({
        where: { id },
        select: {
          ownerId: true, ...TURN_STATE_SELECT, cancelRequestedAt: true, assignedRunnerId: true, mergeStatus: true,
          commitStatus: true, mergeRecovery: true, mergeRepairTurnEndedAt: true,
        },
      });
      const owed = session.mergeRepairTurnEndedAt;
      const endedAt = owed && (!turnEndedAt || owed > turnEndedAt) ? owed : turnEndedAt;
      if (!endedAt) return 'NOTHING_OWED';
      // Whatever is decided below, a check owed until now is taken up by it.
      const settle = owed ? { mergeRepairTurnEndedAt: null } : {};
      const recovery = readMergeRecovery(session.mergeRecovery);
      let verdict: RepairTurnCheck;
      if (!recovery) verdict = 'NO_RECOVERY';
      else if (SessionsService.LANDING_UNFINISHED.includes(recovery.code)) verdict = 'LANDING_UNFINISHED';
      // NaN — no checkedAt, or one that does not parse — is never >=, so it reads as earlier.
      else if (Date.parse(recovery.checkedAt ?? '') >= endedAt.getTime()) verdict = 'ALREADY_CHECKED';
      else if (SessionsService.mergeWaitsForTurn(session)) verdict = 'DEFERRED';
      else if (session.mergeStatus === 'pending' || session.commitStatus === 'pending') verdict = 'OPERATION_IN_FLIGHT';
      else {
        const runner = session.assignedRunnerId
          ? await tx.runner.findUnique({ where: { id: session.assignedRunnerId }, select: { capabilities: true } })
          : null;
        verdict = runner?.capabilities.includes(SESSION_MERGE_RECOVERY_V1) ? 'QUEUED' : 'RUNNER_CANNOT_CHECK';
      }
      if (verdict === 'QUEUED') {
        const queued = await this.queueMerge(tx, session.ownerId, id, recovery!.targetBranch,
          { recoveryAction: 'preview' }, settle);
        queuedOn = queued.queuedOn;
        wrote = true;
      } else if (verdict === 'DEFERRED') {
        if (owed?.getTime() !== endedAt.getTime()) {
          await tx.session.update({ where: { id }, data: { mergeRepairTurnEndedAt: endedAt } });
          wrote = true;
        }
      } else if (owed) {
        await tx.session.update({ where: { id }, data: settle });
        wrote = true;
      }
      return verdict;
    }, loggedRetry(this.logger, 'sessions.checkAfterRepairTurn'));
    // As mergeToMain does: the runner heartbeats now rather than at its next tick.
    if (queuedOn) this.realtime.notifyRunnerWake(queuedOn);
    // No client asked, so none is waiting on a response: the detail it shows has to be told it moved.
    if (wrote) this.realtime.publishSessionUpdated(id);
    return outcome;
  }

  /**
   * The longest a caller may hold the request open waiting for a merge, and how often the wait
   * looks. Five minutes because the floor can be a heartbeat — when the wake is lost,
   * `runloop.go`'s ticker is 30 seconds, so the runner does not even READ the command before
   * then — and a ceiling below a few multiples of that would make the parameter useless for the
   * one merge it exists for.
   */
  private static readonly MERGE_WAIT_MAX_SECONDS = 300;
  private static readonly MERGE_WAIT_POLL_MS = 250;

  /** `waitSeconds` as the rest of this path may assume it: a whole number of seconds in range, or
   *  null for "the caller did not ask to wait" — which is every existing caller. */
  private static mergeWaitSeconds(value: number | undefined | null): number | null {
    if (value === undefined || value === null) return null;
    if (!Number.isInteger(value) || value < 1 || value > SessionsService.MERGE_WAIT_MAX_SECONDS) {
      throw new BadRequestException(
        `waitSeconds must be a whole number of seconds from 1 to ${SessionsService.MERGE_WAIT_MAX_SECONDS}`,
      );
    }
    return value;
  }

  /**
   * Hold the request until this merge has an outcome, and hand that outcome back inline.
   *
   * WHY, because the shape is the whole point. `{ ok: true }` means "queued", and a caller who does
   * not already know a second tool exists reads it as "merged". That is not hypothetical: a
   * coordinator asked twice to merge a branch that conflicts, was told `ok: true` twice, concluded
   * the tool had swallowed the failure, and went off to re-derive the conflict with `git
   * merge-tree` — while the result, both conflicting paths and git's own message sat in a receipt
   * nobody had thought to ask for. So a waiting call NEVER gets a bare `ok: true`. It gets one
   * envelope, in every case, and the envelope says which of the two things is true: an outcome
   * (`SETTLED`, with the receipt `merge_receipts` would serve — the same shape, not a second
   * spelling of it) or no outcome yet (`TIMED_OUT`, saying so, naming the operation still in flight
   * and where to read it later).
   *
   * The server cannot merge anything itself — the checkout is the runner's — so this is a wait, not
   * a takeover: it polls the two facts the runner's own report writes, under the operation this
   * call queued, and changes nothing.
   */
  private async awaitMergeConclusion(
    ownerId: string,
    sessionId: string,
    operationId: string | null,
    waitSeconds: number,
    by: { requestedBy?: MergeRequester; requestedById?: string; requestedBySessionId?: string } = {},
  ) {
    const deadline = Date.now() + waitSeconds * 1000;
    for (;;) {
      const session = await this.prisma.session.findFirst({
        where: { id: sessionId, ownerId },
        select: { mergeStatus: true, mergeHeldAt: true },
      });
      // The branch was held after this merge was asked for and before a runner took it up: it waits in line now.
      if (session?.mergeHeldAt) {
        const answer = await this.queuedBehindHoldAnswer(ownerId, sessionId, by);
        if (answer) return answer;
      }
      // The runner's report writes the receipt and this column in ONE transaction, so a status that
      // has left `pending` means whatever receipt this merge produced is already readable.
      const mergeStatus = session?.mergeStatus ?? null;
      if (mergeStatus !== null && mergeStatus !== 'pending') {
        const receipt = await this.mergeOutcomeReceipt(ownerId, sessionId, operationId, mergeStatus);
        return {
          outcome: 'SETTLED' as const,
          operationId,
          mergeStatus,
          receipt,
          receiptAbsentReason: receipt ? null : ('NO_RECEIPT_RECORDED' as const),
          nextStep: receipt
            ? null
            : 'this merge recorded no checkable receipt — the runner named no source commit, so ' +
              '`mergeStatus` above is the whole of what it reported',
        };
      }
      const remaining = deadline - Date.now();
      // A stopping apiserver stops waiting (common/graceful-stop.ts): the merge is the runner's, and goes on.
      if (remaining <= 0 || isStopping()) {
        return {
          outcome: 'TIMED_OUT' as const,
          operationId,
          mergeStatus,
          receipt: null,
          receiptAbsentReason: 'MERGE_STILL_RUNNING' as const,
          next: mergePendingNext(sessionId),
          nextStep:
            (remaining > 0
              ? 'no outcome yet: this server is restarting, so it stopped waiting early. None is claimed here: the merge is still queued '
              : `no outcome after ${waitSeconds}s, and none is claimed here: the merge is still queued `) +
            `as operation ${operationId ?? '(none recorded)'}. A runner picks a merge up on its ` +
            'next heartbeat, which ticks every 30 seconds, so a shorter wait than that times out ' +
            'even for a merge that then succeeds. Read the outcome with merge_receipts on this ' +
            'session, or ask again with a longer waitSeconds.',
        };
      }
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(SessionsService.MERGE_WAIT_POLL_MS, remaining)),
      );
    }
  }

  /**
   * The receipt this concluded merge produced, in `merge_receipts`' own shape.
   *
   * Found by the operation id the runner echoes onto `detail` — and, failing that, by the newest
   * receipt whose result agrees with the status the session just reached. The fallback is not
   * belt-and-braces: asking twice to merge a branch that conflicts is exactly the case this whole
   * parameter exists for, and the second attempt reports an outcome identical to the first, whose
   * receipt is therefore skipped by MR4's idempotency key. Without the fallback the caller who
   * waited would be told "settled, no receipt" while the receipt describing that very conflict sat
   * one row away.
   */
  private async mergeOutcomeReceipt(
    ownerId: string,
    sessionId: string,
    operationId: string | null,
    mergeStatus: string,
  ) {
    const byOperation = operationId
      ? await this.prisma.sessionMergeReceipt.findFirst({
          where: { sessionId, ownerId, detail: { path: ['operationId'], equals: operationId } },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        })
      : null;
    if (byOperation) return mergeReceiptRow(byOperation as unknown as MergeReceiptRow);
    const results = MERGE_RECEIPT_RESULTS.filter(
      (result) => mergeStatusForResult(result) === mergeStatus,
    );
    if (results.length === 0) return null;
    const latest = await this.prisma.sessionMergeReceipt.findFirst({
      where: { sessionId, ownerId, result: { in: [...results] } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    return latest ? mergeReceiptRow(latest as unknown as MergeReceiptRow) : null;
  }

  /**
   * Queue a "commit this idle session's uncommitted worktree changes onto its branch" for the
   * runner that's hosting it. The checkout is only stable between turns: committing while the
   * top-level turn or a sub-workspace is still running can capture a half-built snapshot.
   * `AWAITING_INPUT` plus an empty sub-workspace set is therefore the authoritative server-side gate;
   * the UI's disabled button is only a convenience, not the safety boundary.
   *
   * Running background shells (`runningBgShells`) are NOT part of the gate. Workspaces leave
   * long-lived processes up — dev servers, watchers — which never exit, so their launch ids never
   * clear and gating on them disabled Commit permanently for that session. A commit racing a
   * background writer is re-committable; a permanently blocked one isn't.
   *
   * The runner is woken to pick the request up at once (else on its next heartbeat, ≤30s),
   * commits, and reports the outcome back into `commitStatus`/`commitError` (clearing
   * `worktreeDirty` on success, so the bar flips to Merge). Idempotent while a commit is already
   * pending.
   *
   * An ENDED session is admitted on one condition: its checkout still reports uncommitted changes.
   * This endpoint used to refuse every finished session with "its work is already committed",
   * which was the runner's intention rather than an observation — when finalization's `git add`
   * or `git commit` was refused (a stale `index.lock` in the checkout's git dir is enough), the
   * work stayed in the checkout and this was the door that could have put it on the branch,
   * bolted shut by the assumption that it never needed to be open. Nothing is running in an
   * ended session's checkout, so the idle gate below has nothing left to protect; `worktreeDirty`
   * is the whole precondition, and a session that really did commit everything reports false and
   * is refused exactly as before.
   */
  async commitWorktree(ownerId: string, id: string, personId?: string) {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    assertEngineSessionRow(session);
    if (session.isolationStatus !== 'worktree' || !session.branch) {
      throw new BadRequestException('session has no worktree to commit');
    }
    const ended = !isHeldPastClaim(session);
    if (ended && session.worktreeDirty !== true) {
      throw new ConflictException('the session has ended — its work is already committed');
    }
    if (!ended && session.cancelRequestedAt) {
      throw new ConflictException('the session has ended — its work is already committed');
    }
    if (!ended && !isParked(session)) {
      throw new ConflictException('wait for the current turn to finish before committing');
    }
    if (!ended && session.runningSubagents.length > 0) {
      throw new ConflictException('wait for the running sub-workspace to finish before committing');
    }
    if (!session.assignedRunnerId) {
      throw new ConflictException('no runner is associated with this session');
    }
    if (session.commitStatus === 'pending') return { ok: true };
    if (session.mergeStatus === 'pending') {
      throw new ConflictException('wait for the pending branch merge to finish');
    }
    await this.assertRunnerTakes(this.prisma, session, personId ?? onlyPersonOf(session));

    // Close the read→write race with a turn starting (or background work being recorded)
    // after the checks above. A plain update would still queue a commit against the now-active
    // checkout. updateMany turns the same idle predicates into an atomic compare-and-set.
    //
    // An ended session's race is the opposite one — it can only be RESUMED, which would put a turn
    // back in the checkout — so the predicate that has to hold is that it is still ended and still
    // reports work the branch does not have.
    // Not live (`LIVE`: held past its claim) is released or queued; idle is parked.
    const idle: Prisma.SessionWhereInput = ended
      ? { OR: [{ finishedAt: { not: null } }, turnStateFilter(['QUEUED'])], worktreeDirty: true }
      : {
          ...turnStateFilter([null]),
          cancelRequestedAt: null,
          runningSubagents: { isEmpty: true },
        };
    const queued = await this.prisma.session.updateMany({
      where: {
        id,
        ownerId,
        ...idle,
        commitStatus: session.commitStatus,
        mergeStatus: session.mergeStatus,
      },
      data: {
        commitStatus: 'pending',
        commitRequestedAt: new Date(),
        commitOperationId: randomUUID(),
        commitOperationOwner: null,
        commitError: null,
        commitResultMessage: null,
      },
    });
    if (queued.count === 0) {
      // A concurrent identical request may have won the compare-and-set. Keep the endpoint
      // idempotent in that case; every other transition means the checkout is no longer safe.
      const current = await this.prisma.session.findFirst({ where: { id, ownerId } });
      const stillCommittable =
        current != null &&
        (isHeldPastClaim(current)
          ? isParked(current) &&
            !current.cancelRequestedAt &&
            current.runningSubagents.length === 0
          : current.worktreeDirty === true);
      if (current?.commitStatus === 'pending' && stillCommittable) {
        return { ok: true };
      }
      if (current?.mergeStatus === 'pending') {
        throw new ConflictException('wait for the pending branch merge to finish');
      }
      throw new ConflictException(
        'the session is no longer idle — wait for its current work to finish',
      );
    }
    // As for a merge: have the runner heartbeat now rather than at its next 30s tick.
    this.realtime.notifyRunnerWake(session.assignedRunnerId);
    return { ok: true };
  }

  /**
   * Adopt the worktree's ACTUAL current HEAD branch as the session's tracked branch. When the
   * workspace ran `git checkout -b` inside the worktree, the work moved onto a branch Orbit wasn't
   * tracking — `session.branch` still names the original (often already-merged) branch, so the bar
   * shows "On <worktreeBranch> — not tracked" instead of a stale "✓ In main". Adopting re-points
   * `branch` to that HEAD so Merge / diff / the "in main" verdict all act on the real work.
   *
   * Pure server-side: the runner already computes live worktree state (diff base, branchMerged)
   * on its real HEAD and the merge command reads `session.branch` fresh each heartbeat, so no
   * runner round-trip is needed — the swap takes effect on the next report. The stale fork point
   * and merge verdict are cleared so the runner's next report re-derives them for the new branch.
   */
  async adoptWorktreeBranch(ownerId: string, id: string) {
    // Retried whole: one locked re-read decides whether the branch may be re-pointed.
    return withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findUniqueOrThrow({ where: { id } });
      assertEngineSessionRow(session);
      if (session.isolationStatus !== 'worktree') {
        throw new BadRequestException('session has no worktree to adopt a branch from');
      }
      if (
        pendingWorktreeOperationMayBeExecuting(
          session.mergeStatus,
          session.mergeOperationId,
          session.mergeOperationOwner,
          session.mergeRequestedAt,
        ) ||
        pendingWorktreeOperationMayBeExecuting(
          session.commitStatus,
          session.commitOperationId,
          session.commitOperationOwner,
          session.commitRequestedAt,
        )
      ) {
        throw new ConflictException('wait for the pending worktree operation to finish');
      }
      const target = session.worktreeBranch?.trim();
      if (!target) {
        throw new ConflictException('the runner has not reported the worktree branch yet');
      }
      if (target === session.branch) {
        throw new BadRequestException('the worktree is already on the tracked branch');
      }
      await tx.session.update({
        where: { id },
        data: {
          branch: target,
          ...QUEUED_MERGE_CLEARED,
          // The adopted branch has its own fork point + merge state: clear the stale ones (they
          // described the old branch) so the runner's next report re-derives the diff base.
          baseSha: null,
          mergeStatus: null,
          mergeOperationId: null,
          mergeOperationOwner: null,
          mergeError: null,
          mergedAt: null,
          mergedSourceSha: null,
          branchMerged: null,
        },
      });
      return { ok: true, branch: target };
    }, loggedRetry(this.logger, 'sessions.adoptWorktreeBranch'));
  }

  /**
   * Close the red merge failure strip (the ✕ on it): clear a settled 'conflict' or 'error' so the bar
   * goes back to Merge, or to "✓ In main" when the branch landed another way. Nothing in git changes —
   * the failed merge already left both tips where they were. One statement predicated on the failure
   * still being there and no merge recovery open, so a merge queued or settled since, or a recovery
   * (which has its own panel), is never the one cleared. Closing it again is a no-op.
   */
  async dismissMergeFailure(ownerId: string, id: string) {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    assertEngineSessionRow(session);
    const { count } = await this.prisma.session.updateMany({
      where: { id, ownerId, mergeStatus: { in: ['conflict', 'error'] }, mergeRecovery: { equals: Prisma.AnyNull } },
      data: { mergeStatus: null, mergeError: null, mergeOperationId: null, mergeOperationOwner: null },
    });
    if (count > 0) this.realtime.publishSessionUpdated(id);
    return { ok: true, dismissed: count > 0 };
  }

  /**
   * Stop a session and settle it to CANCELLED — unlike {@link end}, which reaches the same
   * status under 'ended' and so still reads as dormant/resumable. A PENDING session is
   * finalized in place (while any prior warm runtime is cancelled); other open states receive
   * an end control. No-op (returns false) if already terminal or already ending.
   *
   * `reason` records who called it off. CANCELLED is a person stopping the run
   * (TasksService.batchStop). TASK_CANCELLED is the work item itself going away
   * (TasksService deleting the task) — a *graceful* reason, so a runner that never honors the
   * end is force-finalized to CANCELLED by the reaper instead of being recorded as a run
   * failure. Nothing failed: the task was withdrawn.
   */
  async cancel(
    ownerId: string,
    id: string,
    reason: SessionEndReason = SessionEndReason.CANCELLED,
  ): Promise<boolean> {
    const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    if (isReleased(session) || session.cancelRequestedAt) return false;
    return this.endOpen(ownerId, id, reason);
  }

  /**
   * Linearize send/claim/end on the Session row. A still-PENDING session is settled
   * directly; RUNNING/AWAITING_INPUT/INTERRUPTED gets an end control for its runtime.
   * This avoids stale pre-lock status reads creating PENDING+cancelRequestedAt wedges.
   */
  private async endOpen(
    ownerId: string,
    sessionId: string,
    reason: SessionEndReason,
  ): Promise<boolean> {
    const ended = await this.transitionEnd(ownerId, sessionId, reason);
    if (!ended.changed) return false;
    this.publishEndIntent(sessionId, ended);
    return true;
  }

  /**
   * Persist an end intent and, optionally, its filing destination under one Session
   * row lock. This method deliberately has no realtime/runner side effects: callers
   * emit those only after the transaction commits.
   */
  private async transitionEnd(
    ownerId: string,
    sessionId: string,
    reason: SessionEndReason,
    lifecycle?: 'completedAt' | 'deletedAt',
    requireNoProjectBinding = false,
    endTurnContent?: string,
  ) {
    // Retried whole. Every terminal transition is decided from the Session row under its lock, so a
    // re-run sees whichever end actually committed rather than re-applying one that did not.
    const ended = await withTransactionRetry(
      this.prisma,
      (tx) => this.transitionEndLocked(tx, ownerId, sessionId, reason, lifecycle, requireNoProjectBinding, endTurnContent),
      loggedRetry(this.logger, 'sessions.transitionEnd'),
    );
    await reprojectAfterSettledChecks(this.prisma, ended.checksSettled, this.logger);
    if (ended.settledProjectId) await this.routeSettledFacts(ended.settledProjectId);
    if (ended.settledProjectId || (ended.changed && lifecycle === 'deletedAt')) {
      await this.deliverLandingFixesAfterFinish(sessionId);
    }
    return ended;
  }

  /**
   * Revision 42 (§12.5 W7): an end that finished a work session here — one that never ran — or moved it to Trash may have
   * handed back the failed landing it held (SESSION_ENDED); it is the coordinator's from that commit, and delivered now. Found by
   * `ModuleRef` as `routeSettledFacts` finds its router; without one, the coordinator's next turn end delivers it.
   */
  private async deliverLandingFixesAfterFinish(sessionId: string): Promise<void> {
    if (!this.moduleRef) return;
    try {
      const { ProjectOpenItemService } = await import('../projects/project-open-item.service.js');
      await this.moduleRef.get(ProjectOpenItemService, { strict: false }).offerLandingFixesTo(sessionId);
    } catch (e) {
      this.logger.warn(`landing fixes handed back by an end not delivered: ${e instanceof Error ? e.message : e}`);
    }
  }

  /**
   * §12.15 P-M1: re-derive a project's facts after a finish that decided a DONE task's landing. The router
   * is found by `ModuleRef` and imported at the call (see the constructor); a context without one has
   * nothing to deliver, and the next delivery derives the same facts.
   */
  async routeSettledFacts(projectId: string): Promise<void> {
    if (!this.moduleRef) return;
    try {
      const { CompletionInputRouter } = await import('../projects/completion-input-router.service.js');
      await this.moduleRef.get(CompletionInputRouter, { strict: false }).routeSettledWork([projectId]);
    } catch (e) {
      this.logger.warn(`project facts after a settled finish not re-derived: ${e instanceof Error ? e.message : e}`);
    }
  }

  /**
   * transitionEnd's work, inside the caller's transaction: it takes the Session row lock itself, and a
   * caller ending several sessions in one transaction (completeProjectSessions) holds them already.
   */
  private async transitionEndLocked(
    tx: Prisma.TransactionClient,
    ownerId: string,
    sessionId: string,
    reason: SessionEndReason,
    lifecycle?: 'completedAt' | 'deletedAt',
    requireNoProjectBinding = false,
    /** What the `end` turn says, when it says anything: KEEP_BACKGROUND_WORK_END_CONTENT for a handover (complete). */
    endTurnContent?: string,
  ): Promise<{
    changed: boolean;
    runnerId: string | null;
    status: LegacyStatusWord;
    lifecycleState: SessionLifecycleState;
    /** @deprecated Compatibility representation of lifecycleState. */
    filingState: SessionFilingState;
    endReason: SessionEndReason | null;
    projectBound: boolean;
    /** The Agent checks this end settled, for their projects' DONE after the commit. */
    checksSettled?: SettledCriterionCheck[];
    /** The project of a DONE task whose route this end decided (§12.15 P-M1); its facts are re-derived after the commit. */
    settledProjectId?: string;
  }> {
    const locked = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM "session"
      WHERE id = ${sessionId}::uuid AND "owner_id" = ${ownerId}::uuid
      FOR UPDATE`;
    if (locked.length === 0) throw new NotFoundException('session not found');
    const session = await tx.session.findUniqueOrThrow({ where: { id: sessionId } });
    // End and Trash both land here; the platform's landing container is not a person's to close or
    // throw away (§2.9 LS6).
    assertEngineSessionRow(session);
    if (requireNoProjectBinding) {
      // Every Project binding path takes this same Session lock first. A non-locking lookup made
      // after acquiring it therefore decides a stable fact: an existing adopter is preserved,
      // while a future adopter cannot pass the deleted_at guard until this transaction commits.
      const project = await tx.project.findFirst({
        where: { coordinatorSessionId: sessionId },
        select: { id: true },
      });
      if (project) {
        return {
          changed: false,
          runnerId: session.assignedRunnerId,
          // The projected word (session-legacy-words.ts); an engine session is never a landing container.
          status: legacySessionStatus(session),
          lifecycleState: deriveSessionLifecycleState(session),
          filingState: deriveSessionFilingState(session),
          endReason:
            session.endReason == null ? null : (session.endReason as SessionEndReason),
          projectBound: true,
        };
      }
    }
    if (lifecycle === 'completedAt' && session.deletedAt != null) {
      throw new ConflictException(
        'a session in Trash must be moved to Open before it can be completed',
      );
    }
    const now = new Date();
    // Keep the first filing timestamp stable across retries. This matters especially
    // for deletedAt, which starts the Trash retention clock.
    const lifecycleData: {
      completedAt?: Date;
      /** @deprecated Rolling-version compatibility mirror. */
      archivedAt?: Date;
      deletedAt?: Date;
      /** A completed or trashed session is out of the auto-retry sweep for good: its arm could never fire. */
      retryAt?: null;
      retryClaimedAt?: null;
    } & Partial<typeof QUEUED_MERGE_CLEARED> = {};
    let finalCompletedAt = session.completedAt ?? session.archivedAt;
    let finalDeletedAt = session.deletedAt;
    if (lifecycle === 'completedAt' && finalCompletedAt == null) {
      lifecycleData.completedAt = now;
      // Keep old replicas and clients coherent during the compatibility window.
      lifecycleData.archivedAt = now;
      lifecycleData.retryAt = null;
      lifecycleData.retryClaimedAt = null;
      finalCompletedAt = now;
    }
    if (lifecycle === 'deletedAt' && session.deletedAt == null) {
      lifecycleData.deletedAt = now;
      // A merge that waits for a held branch leaves the line with it.
      if (session.mergeHeldAt) Object.assign(lifecycleData, QUEUED_MERGE_CLEARED);
      lifecycleData.retryAt = null;
      lifecycleData.retryClaimedAt = null;
      finalDeletedAt = now;
    }
    const lifecycleState = deriveSessionLifecycleState({
      completedAt: finalCompletedAt,
      deletedAt: finalDeletedAt,
    });
    const filingState = deriveSessionFilingState({
      completedAt: finalCompletedAt,
      deletedAt: finalDeletedAt,
    });
    if (isReleased(session) || session.cancelRequestedAt) {
      if (Object.keys(lifecycleData).length > 0 || requireNoProjectBinding) {
        await tx.session.update({
          where: { id: sessionId },
          data: {
            ...lifecycleData,
            ...(requireNoProjectBinding ? { titleManagedByProject: false } : {}),
          },
        });
      }
      return {
        changed: false,
        runnerId: session.assignedRunnerId,
        status: legacySessionStatus(session),
        lifecycleState,
        filingState,
        endReason:
          session.endReason == null ? null : (session.endReason as SessionEndReason),
        projectBound: false,
      };
    }
    await terminalizePendingCurrentWorkSteers(tx, sessionId, {
      code: CURRENT_WORK_SESSION_ENDED,
      reason: 'CURRENT_WORK was not delivered because the session ended.',
    });
    // Both branches below retire every queued message, a Watch wake among them: its delivery
    // stops reading DELIVERED first (watches/watch-wake-drain.ts).
    await deadLetterQueuedWatchWakes(tx, sessionId, {
      code: 'OBSERVER_SESSION_ENDED',
      ending: `an end was requested: ${reason}`,
    });
    // An exception item queued for this project's coordinator goes back to being owed, and to the
    // account owner: a conversation that is ending cannot read it (projects/project-open-item.ts).
    await returnQueuedTurns(tx, sessionId, { code: 'SESSION_ENDED', ending: true });
    // Outcomes queued back to this session as an asker are let go, to be held for it and written on
    // its task. The requests queued here are left to the end itself: the status write below (or the
    // finalize after it) closes them RECIPIENT_ENDED, which wins over UNDELIVERED (session-request.ts).
    await settleUnrunSessionRequests(tx, sessionId, { code: 'SESSION_ENDED', closesRequests: false, retryArmed: false });
    // An Agent check this run was, ended before its verdict (projects/criterion-check-ended.ts).
    let settledProjectId: string | undefined;
    const checksSettled = await settleChecksOfEndedRun(
      tx,
      { sessionId, taskId: session.taskId },
      `its run was ended (${reason})`,
    );
    const queuedBeforeEnd = turnStateOf(session) === 'QUEUED';
    if (queuedBeforeEnd) {
      await tx.session.update({
        where: { id: sessionId },
        data: {
          ...lifecycleData,
          ...(requireNoProjectBinding ? { titleManagedByProject: false } : {}),
          // Released: no turn (plan §2.2 #24).
          turnState: null,
          endReason: reason,
          cancelRequestedAt: now,
          finishedAt: now,
          // A queued session can still be holding what its last run left running — a job parked
          // with the session and never reaped — and CANCELLED is the end of the line for it
          // (CLEARED_RUNNING_WORK). The runner is told to stop by the same cancelRequestedAt,
          // and what its drain then reports is refused: this status has closed the door.
          ...CLEARED_RUNNING_WORK,
        },
      });
      // A session that ends before it ran is still a finish of the task's work, and may be the one
      // a DONE task's identity was waiting for (§10.5 O-L4 3).
      const settlement = await settleDeliveredIdentityAfterFinish(tx, session);
      if (settlement === 'FROZEN' || settlement === 'IDENTITY_UNKNOWN') {
        settledProjectId = (await tx.task.findUnique({ where: { id: session.taskId! }, select: { projectId: true } }))
          ?.projectId ?? undefined;
      }
      await retireSessionInboxGeneration(tx, sessionId);
      // A wakeup filed onto a `bg-wake:` turn still queued goes with the drain below, unrun: dropped with
      // the session it was to wake, and taken out of its loop's runs (runner-api/wake-turn-withdraw.ts).
      await settleUnrunWakeTurns(tx, sessionId, { drained: true });
      // A turn HELD for its translation is never leased and stays as it is (DRAIN_SKIPS_HELD).
      await tx.conversationTurn.updateMany({
        where: { sessionId, status: { notIn: DRAIN_SKIPS_HELD } },
        data: { status: 'ANSWERED', answeredAt: now },
      });
    } else {
      await tx.session.update({
        where: { id: sessionId },
        data: {
          ...lifecycleData,
          ...(requireNoProjectBinding ? { titleManagedByProject: false } : {}),
          cancelRequestedAt: now,
          endReason: reason,
        },
      });
      // A `bg-wake:` turn queued here is one of the messages retired below: the wakeups filed onto it are
      // dropped with the session that is ending, and taken out of their loop's runs
      // (runner-api/wake-turn-withdraw.ts).
      await settleUnrunWakeTurns(tx, sessionId, { drained: true });
      // Retire queued messages in place. This prevents replay while preserving target FKs,
      // attachments and clientTurnId receipts as durable audit evidence.
      await tx.conversationTurn.updateMany({
        where: { sessionId, kind: 'message', status: 'PENDING' },
        data: { status: 'ANSWERED', answeredAt: now },
      });
      await this.insertTurnLocked(tx, sessionId, {
        kind: 'end',
        clientTurnId: randomUUID(),
        ...(endTurnContent !== undefined ? { content: endTurnContent } : {}),
      });
    }
    // Revision 42 (§12.5 W7): a work session moved to Trash hands back the failed landing it holds, SESSION_ENDED, in
    // this transaction (the items are rank 60, after this Session's rank 30). Its finish cannot decide it: a trashed
    // session is no work a delivered identity is read from (`readDeliveredIdentity`), so no settlement reaches W7.
    if (lifecycle === 'deletedAt' && session.startsTaskWork) {
      await handBackLandingFixesOfSession(tx, sessionId, 'SESSION_ENDED');
    }
    return {
      changed: true,
      runnerId: session.assignedRunnerId,
      // The word the queued end wrote, else the session's projected word as it was read.
      status: queuedBeforeEnd ? 'CANCELLED' as const : legacySessionStatus(session),
      lifecycleState,
      filingState,
      endReason: reason,
      projectBound: false,
      checksSettled,
      settledProjectId,
    };
  }

  /** Emit runner/control-plane effects for a newly persisted end intent. */
  private publishEndIntent(
    sessionId: string,
    ended: {
      changed: boolean;
      runnerId: string | null;
    },
  ): void {
    if (!ended.changed) return;
    // PENDING sessions settle synchronously to CANCELLED and will never receive runner STATUS.
    // The full summary carries taskId, letting task lists clear queued immediately. Live-session
    // end intents also publish safely here; their later finalize event remains authoritative.
    this.realtime.publishSessionUpdated(sessionId);
    this.realtime.publishQueuedTurnsChanged(sessionId);
    if (ended.runnerId) this.realtime.requestCancel(ended.runnerId, sessionId);
    this.realtime.notifyInbox(sessionId);
  }

  /**
   * Pending (or all) tool-permission approvals for a session the caller owns.
   *
   * A `PENDING` row is not by itself a question somebody can still answer, and asking for the
   * pending ones is asking which ones are. Nothing writes to the row when the asking ends: the
   * engine polls for a decision without a wall-clock cap (`runner-go/mcp.go`) and `approval` has no
   * expiry column, so a call the engine gave up on — and a card whose turn was reclaimed — leaves
   * it exactly as the runner wrote it. A client that goes on offering it takes a person's answer
   * and delivers it to nobody, because the poll loop that would have consumed it died with the
   * turn; a surface that looks answerable and silently is not is worse than no surface
   * (`docs/completion-input-routing.md` §A2 D1).
   *
   * A row is offered while either reader this product has is still there to take an answer, and
   * there are exactly two:
   *
   *   - the turn it was raised in. That is the whole of `stillBeingAsked` for a card that names no
   *     job, and two committed facts end it: the session is not generating — `isSessionGenerating`
   *     is already the predicate for "which sessions can be holding a live approval", and the one
   *     the per-workspace badge counts with, so a dead card stopped being counted long before it
   *     stopped being shown — and the tool call this approval was raised for already has a result,
   *     which is what the engine abandoning the call writes and the only trace it leaves while the
   *     turn runs on;
   *   - the runner-hosted job a card names (`approval.background_job_id`, migration 0291). That
   *     process is the asker's reader and it OUTLIVES the turn by construction, so the turn decides
   *     nothing for such a card: it is a question while the job is up, and `abandoned-approvals.ts`
   *     collects it when the job goes. Without this half the card a job is polling for was simply
   *     invisible on a parked conversation — the job waiting, the row PENDING, and every surface
   *     saying nobody was asking.
   *
   * Neither is a clock and neither writes anything: the row is left as it stands, a listing that
   * asks for any other status is untouched, and the question an unanswered evidence card was about
   * is still on the decision rail's derived read (`pending-evidence-judgments.ts`).
   */
  async listApprovals(ownerId: string, id: string, status?: string, toolName?: string, credential?: AuthCredential, readerId = ownerId): Promise<ApprovalInfo[]> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      // The turn state's columns for isSessionGenerating (common/session-generating.ts).
      select: { id: true, ...TURN_STATE_SELECT, engineTurnActive: true, runningBgShells: true,
        scheduleRun: { select: { accessLevel: true, schedule: { select: { accessLevel: true } } } } },
    });
    if (!session) throw new NotFoundException('session not found');
    const approvals = await this.prisma.approval.findMany({
      where: { sessionId: id, ...(status ? { status } : {}), ...(toolName ? { toolName } : {}) },
      orderBy: { createdAt: 'asc' },
    });
    const answerable = status === 'PENDING' ? await this.stillBeingAsked(session, approvals) : approvals;
    const shown = await visibleQuestions(this.prisma, answerable);
    // In a team, whose answer each waits for (card-deciders.ts): everybody else reads the card with its buttons off.
    const deciders = await decidersFor(this.prisma, ownerId, readerId,
      readerId === ownerId ? new Map() : await cardDeciders(this.prisma, ownerId, shown.filter((a) => a.status === 'PENDING')));
    const langs = readerId !== ownerId && shown.length ? await translationLanguages(this.prisma, readerId) : null;
    const cards = shown.map((a) => {
      if (readerId !== ownerId) {
        const translation = translationInto(a.translation, langs?.owner);
        if (!translation && langs && a.status === 'PENDING') {
          translateApprovalCard(this.translationDeps(), id, a.id, a.input, langs, a.toolName, true);
        }
        a.translation = (translation ?? null) as Prisma.JsonValue;
      }
      const decider = deciders.get(a.id);
      return { ...this.toApprovalInfo(a, runAccessLevel(session.scheduleRun) === 'CHECK_ONLY'), ...(decider ? { decider } : {}) };
    });
    if (status === 'PENDING' && (!toolName || toolName === AGY_HOOKS_TRUST_TOOL_NAME)) {
      cards.push(...await this.childTrustCards(ownerId, id, readerId, credential));
    }
    const ids = cards.filter(card => card.toolName === 'orbit_project_create' && card.status === 'ALLOWED').map(card => card.id);
    if (!ids.length) return cards;
    const projects = await this.prisma.project.findMany({
      where: { ownerId, createdByApprovalId: { in: ids } },
      select: { createdByApprovalId: true, id: true, coordinatorSessionId: true },
    });
    const byApproval = new Map(projects.map(({ createdByApprovalId, ...project }) => [createdByApprovalId, project]));
    return cards.map(card => ({ ...card, createdProject: byApproval.get(card.id) }));
  }

  /**
   * The approvals of the account that wait on this reader, in whatever conversation each was asked, with who asks
   * (docs/team-design.md §7.3). The title of a conversation the reader does not see is taken out of the answer
   * (auth/work-redaction.ts).
   */
  async approvalsWaitingOn(ownerId: string, readerId: string): Promise<ApprovalInfo[]> {
    const pending = await this.prisma.approval.findMany({
      where: { status: 'PENDING', session: { ownerId, completedAt: null, archivedAt: null, deletedAt: null, cancelRequestedAt: null } },
      orderBy: { createdAt: 'asc' },
      select: { ...ASKED_CARD, session: { select: { title: true } } },
    });
    const answered = readerId === ownerId ? null : await answeredBy(this.prisma, { ownerId, people: [readerId] }, pending.map(({ id }) => id));
    const waiting = pending.filter(({ id }) => !answered || answered.has(id));
    const [askers, ...listed] = await Promise.all([
      askersOf(this.prisma, ownerId, waiting),
      // What an answer could still reach, as each conversation lists it.
      ...[...new Set(waiting.map(({ sessionId }) => sessionId))].map((id) => this.listApprovals(ownerId, id, 'PENDING', undefined, undefined, readerId)),
    ]);
    const cards = new Map(listed.flat().map((card) => [card.id, card]));
    return waiting.flatMap(({ id, session }) => {
      const card = cards.get(id);
      return card ? [{ ...card, sessionTitle: session.title, requestedById: askers.get(id) ?? null }] : [];
    });
  }

  /**
   * The hooks trust cards still asked by the sessions this one created (agy-refusal-notice.ts): their owner may never
   * open those, so they can be answered here, where `decideApproval` takes them to the session that asked.
   */
  private async childTrustCards(ownerId: string, parentSessionId: string, readerId: string, credential?: AuthCredential): Promise<ApprovalInfo[]> {
    const asked = await this.prisma.approval.findMany({
      where: { status: 'PENDING', ...this.ofCreatedSession(ownerId, parentSessionId, credential) },
      include: { session: { select: { id: true, title: true, ...TURN_STATE_SELECT, engineTurnActive: true, runningBgShells: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const shown: typeof asked = [];
    for (const card of asked) {
      if ((await this.stillBeingAsked(card.session, [card])).length > 0) shown.push(card);
    }
    // In a team, whose answer each waits for, as the session that asked lists it (listApprovals).
    const deciders = await decidersFor(this.prisma, ownerId, readerId,
      readerId === ownerId ? new Map() : await cardDeciders(this.prisma, ownerId, shown));
    return shown.map(({ session, ...card }) => {
      const decider = deciders.get(card.id);
      return {
        ...this.toApprovalInfo(card), childSession: { id: session.id, title: session.title?.trim() || 'Untitled session' },
        ...(decider ? { decider } : {}),
      };
    });
  }

  /** The hooks trust cards of the sessions `parentSessionId` created, inside the workspaces a token is confined to. */
  private ofCreatedSession(ownerId: string, parentSessionId: string, credential?: AuthCredential) {
    const confinedTo = credential?.kind === 'PAT' ? credential.workspaceIds : [];
    return {
      toolName: AGY_HOOKS_TRUST_TOOL_NAME,
      session: { ownerId, parentSessionId, ...(confinedTo.length > 0 ? { workspaceId: { in: confinedTo } } : {}) },
    };
  }

  /**
   * The `PENDING` rows an answer could still reach, on the readers `listApprovals` names.
   *
   * Which reader a card has is decided by the card: one that names a runner-hosted job is read by
   * that process and by nothing else — it may have been filed while no turn was in flight at all —
   * so its job settles it and the turn is not consulted. Everything else is read by the turn it was
   * raised in, which is why the generating check and the finished-call read apply to those and to
   * those only. Both halves are the reaper's own rule (`readByLiveBackgroundJob`,
   * `abandoned-approvals.ts`), so a card leaves this list exactly where it stops being answerable.
   */
  private async stillBeingAsked<
    T extends { id: string; toolUseId: string | null; backgroundJobId: string | null; subagentRunId?: string | null },
  >(
    session: TurnStateFacts & {
      id: string;
      engineTurnActive: boolean;
      runningBgShells: string[];
    },
    approvals: T[],
  ): Promise<T[]> {
    if (approvals.length === 0) return approvals;
    const generating = isSessionGenerating(session);
    // A SubAgent's card is read by its child engine (docs/subagent-design.md §5.3): a question while its
    // run is RUNNING and the child's call has no result yet, whatever the parent's turn is doing.
    const asksForSubagent = approvals.some((a) => !!a.subagentRunId);
    const runningSubagentRuns = new Set(
      asksForSubagent
        ? (
            await this.prisma.subagentRun.findMany({
              where: { sessionId: session.id, status: 'RUNNING' },
              select: { id: true },
            })
          ).map((run) => run.id)
        : [],
    );
    const raised = approvals
      .filter((a) => a.backgroundJobId === null && (generating || !!a.subagentRunId))
      .map((a) => a.toolUseId)
      .filter((id): id is string => id !== null);
    // An old runtime sent no tool_use id, so its rows can never be paired with a result and are
    // left alone: this drops a card on evidence that it is over, never on the absence of it. The
    // read is skipped when there is nothing the turn could tell us about — no id to pair against,
    // or a turn that is not running, which leaves its cards over whatever the calls say.
    const over = await returnedToolCalls(this.prisma, raised.map((toolUseId) => ({ sessionId: session.id, toolUseId })));
    const returned = (toolUseId: string | null) => toolUseId !== null && over.has(toolCallKey(session.id, toolUseId));
    return approvals.filter((a) =>
      a.subagentRunId
        ? readByRunningSubagent(a, runningSubagentRuns) && !returned(a.toolUseId)
        : a.backgroundJobId === null
          ? generating && !returned(a.toolUseId)
          : readByLiveBackgroundJob(a, session.runningBgShells),
    );
  }

  /** Record a human allow/deny on a pending approval; the runner's next read picks
   *  it up and returns it to claude's --permission-prompt-tool.
   *
   *  `credential` is the door the decider came in by, recorded on the decision that lands
   *  (`decided_credential_kind`, 0500). A FEISHU one is a click on a Feishu card
   *  (docs/feishu-bot-design.md §7.2): its clicker's open_id and the card's message_id are recorded
   *  beside it, and it carries only a plain allow or deny — "always allow" widens a standing grant and
   *  "Create and start" starts work, both of which stay in the app — so either is refused before anything
   *  is written. A Feishu decision that lands also writes an Activity row. A DINGTALK one is a click on a DingTalk card
   *  (docs/design/dingtalk-bot.md §4) and held to the same; who clicked and on which card is in its Activity row alone. */
  async decideApproval(
    ownerId: string,
    id: string,
    approvalId: string,
    dto: ApprovalDecisionRequest,
    credential?: AuthCredential,
    /** Who decides: the request's own person, and on a Feishu card the member its open_id maps to (docs/team-design.md §8.2). */
    actorId = ownerId,
  ): Promise<ApprovalInfo> {
    const feishu = credential?.kind === 'FEISHU' ? credential : null;
    const dingtalk = credential?.kind === 'DINGTALK' ? credential : null;
    if ((feishu || dingtalk) && (dto.rememberRules !== undefined || dto.startAfterCreate !== undefined)) {
      throw new BadRequestException(`a decision from a ${feishu ? 'Feishu' : 'DingTalk'} card is a plain allow or deny: "always allow" and "Create and start" stay in Orbit`);
    }
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: {
        id: true, workspaceId: true, sessionKind: true, ownerId: true, engine: true, provider: true, providerBuiltin: true,
        parentSessionId: true,
        scheduleRun: { select: { accessLevel: true, schedule: { select: { accessLevel: true } } } },
      },
    });
    if (!session) throw new NotFoundException('session not found');
    // Answering a tool-permission card is an engine door (§2.9 LS6).
    assertEngineSessionRow(session);
    if (actorId !== ownerId) {
      const card = await this.prisma.approval.findFirst({ where: { id: approvalId, sessionId: id }, select: ASKED_CARD });
      // One that is not this session's may be a created session's: below, where who answers it is asked there.
      if (card) await assertAnswersCard(this.prisma, ownerId, actorId, card);
      // The rule is kept on the workspace, where it answers for everybody who works in it.
      if (card && dto.rememberRules?.length) await assertAdmin(this.prisma, ownerId, actorId, '"Always allow" applies to the whole team, so only an admin can choose it. Allow this once instead.');
    }
    if (dto.behavior !== 'allow' && dto.behavior !== 'deny') {
      throw new BadRequestException('behavior must be "allow" or "deny"');
    }
    // "Create and start" is a second yes of the single-task create card and of no other card: the
    // runner reads it off the poll as "start the task this create writes", so on a card that writes
    // no task there is nothing it could start, and a refusal starts nothing. Nor on a card whose
    // runner predates it (`input.acceptsStartAfterCreate`, recorded when the card was filed): that
    // runner would only create the task. All are refused here rather than stored as a choice the
    // runner would ignore.
    if (dto.startAfterCreate != null && typeof dto.startAfterCreate !== 'boolean') {
      throw new BadRequestException('startAfterCreate must be a boolean');
    }
    const startAfterCreate = dto.startAfterCreate === true;
    if (startAfterCreate) {
      if (dto.behavior !== 'allow') {
        throw new BadRequestException(
          'startAfterCreate goes only with "allow": a refused task is not created, so there is nothing to start',
        );
      }
      const asked = await this.prisma.approval.findFirst({
        where: { id: approvalId, sessionId: id },
        select: { toolName: true, input: true },
      });
      if (!asked) throw new NotFoundException('approval not found');
      if (asked.toolName !== TASK_CREATE_APPROVAL_TOOL) {
        throw new BadRequestException(
          `startAfterCreate applies only to a single task create card (${TASK_CREATE_APPROVAL_TOOL}), and this card is ${asked.toolName}`,
        );
      }
      if ((asked.input as { acceptsStartAfterCreate?: unknown } | null)?.acceptsStartAfterCreate !== true) {
        throw new BadRequestException(
          'startAfterCreate needs a card filed by a runner that starts what it creates, and this one predates it: ' +
            'create the task with the plain yes, then start it',
        );
      }
      // A startWhen task starts when its condition fires (docs/condition-triggers-design.md §6.2); "and start" would
      // write a runAt beside it, which a task may not have.
      if ((asked.input as { startWhen?: unknown } | null)?.startWhen != null) {
        throw new BadRequestException(
          'startAfterCreate does not apply to a task that starts when its condition holds: create it with the plain yes',
        );
      }
    }
    const status = dto.behavior === 'allow' ? 'ALLOWED' : 'DENIED';
    // A workspace write's card holds its variables' values only while it asks (workspace-write-card-values.ts).
    const answering = await this.prisma.approval.findFirst({
      where: { id: approvalId, sessionId: id },
      select: { toolName: true, input: true, translation: true, status: true, backgroundJobId: true },
    });
    if (!answering) {
      // Or the hooks trust card of a session this one created, listed here as well (childTrustCards): decided there.
      const child = await this.prisma.approval.findFirst({
        where: { id: approvalId, ...this.ofCreatedSession(ownerId, id, credential) },
        select: { sessionId: true, status: true },
      });
      if (child?.status === 'PENDING') return this.decideApproval(ownerId, child.sessionId, approvalId, dto, credential, actorId);
      if (child) throw new ConflictException('That session is no longer waiting for this answer.');
      throw new NotFoundException('approval not found');
    }
    // A hooks trust card (agy-hook-trust.ts). Its yes writes the approval of that file for the account, so it is the
    // owner's own press in Orbit and nothing else: not a click in Feishu or DingTalk, and never with "always allow". Its "Use
    // Bypass for this session" is a no that also changes the session's mode, and belongs to no other card.
    const trustCard = answering?.toolName === AGY_HOOKS_TRUST_TOOL_NAME
      ? (answering.input as unknown as AgyHooksTrustCardInput)
      : null;
    if (dto.useBypass != null && typeof dto.useBypass !== 'boolean') {
      throw new BadRequestException('useBypass must be a boolean');
    }
    const useBypass = dto.useBypass === true;
    if (useBypass && (!trustCard || dto.behavior !== 'deny')) {
      throw new BadRequestException('useBypass goes only with "deny" on a hooks trust card (orbit_agy_hooks_trust)');
    }
    // A root runner is never handed Bypass: the press would decline the card and leave the message held for nothing.
    if (useBypass && trustCard?.bypassUnavailable) {
      throw new BadRequestException(AGY_HOOKS_TRUST_COPY.bypassUnavailable);
    }
    if (trustCard && dto.behavior === 'allow') {
      if (feishu || dingtalk) throw new BadRequestException('trusting a hooks.json is answered in Orbit, where the card lists what it runs');
      if (dto.rememberRules !== undefined) throw new BadRequestException('a hooks trust card has no "always allow"');
    }
    // Before the decision, so a mode change that is refused leaves the card asking. The reload this queues waits for
    // the held turn to end, so the runner moves that turn to Bypass on the answer itself (antigravity_acp_trust.go).
    if (useBypass && answering?.status === 'PENDING') {
      await this.updateConfig(ownerId, id, { permissionMode: 'bypassPermissions' }, credential);
    }
    // CHECK_ONLY scheduled approvals remember only the complete command, computed here. Older clients'
    // prefixes express intent but never become the stored grant. Other approvals keep the client's rules.
    const checkOnlyRules = dto.behavior === 'allow' && !!dto.rememberRules?.length && !!answering
      && runAccessLevel(session.scheduleRun) === 'CHECK_ONLY';
    if (checkOnlyRules) {
      const refused = checkOnlyRuleRefusal(answering!, dto.rememberRules!);
      if (refused) throw new BadRequestException({ code: SCHEDULE_CHECK_ONLY_RULE_REFUSED, message: refused });
    }
    // A runner-hosted job's card keeps its rules to where its command runs: a sandbox's, or the machine's (§7.3).
    const rememberRules = checkOnlyRules
      ? checkOnlyCommandRules(answering!)
      : dto.rememberRules && answering?.backgroundJobId
        ? backgroundJobCardRules(answering.input, dto.rememberRules)
        : dto.rememberRules;
    // Settings › Translation (3A, reply-translation.ts): what the engine reads is in the account's agent language —
    // options the owner picked in translation mapped back to the card's own, their own words translated. A failed translation
    // records nothing (422 TRANSLATION_FAILED). Only for a card still asking: a late click is a no-op anyway.
    let english: { message?: string; answers?: QuestionAnswers } = { message: dto.message, answers: dto.answers };
    if (answering?.status === 'PENDING' && (dto.message !== undefined || dto.answers)) {
      const langs = await translationLanguages(this.prisma, actorId);
      english = await agentDecision(
        answering.input,
        (actorId === ownerId ? answering.translation : translationInto(answering.translation, langs?.owner)) as ApprovalTranslation | null,
        dto,
        langs,
        { door: 'approval-decision', sessionId: id },
      );
    }
    // Only the first decision on a still-PENDING approval applies (idempotent). A Feishu card's
    // decision is also an Activity row (docs/feishu-bot-design.md §7.2): written in the same
    // transaction, and only by the decision that lands, so a replayed event or a stale card's
    // click records nothing more.
    const decide = async (db: Prisma.TransactionClient) => {
      const landed = await db.approval.updateMany({
      where: { id: approvalId, sessionId: id, status: 'PENDING' },
      data: {
        status,
        startAfterCreate,
        ...(answering && holdsWorkspaceWriteValues(answering.toolName)
          ? { input: withoutEnvValues(answering.input) as Prisma.InputJsonValue }
          : {}),
        ...(trustCard && useBypass ? { input: { ...trustCard, useBypass: true } as unknown as Prisma.InputJsonValue } : {}),
        message: english.message ?? (useBypass ? AGY_HOOKS_USE_BYPASS_MESSAGE : null),
        answers: english.answers ? (english.answers as Prisma.InputJsonValue) : Prisma.DbNull,
        // Literal scheduled grants are matched here on every request. Never send them back as
        // engine patterns: wildcard characters in the approved command must remain literal.
        // Other approvals keep their existing session permission updates.
        rememberRule:
          dto.behavior === 'allow' && !checkOnlyRules && rememberRules?.length
            ? (rememberRules as unknown as Prisma.InputJsonValue)
            : Prisma.DbNull,
        decidedById: actorId,
        decidedCredentialKind: credential?.kind ?? null,
        decidedFeishuOpenId: feishu?.openId ?? null,
        decidedFeishuMessageId: feishu?.messageId ?? null,
        decidedAt: new Date(),
      },
    });
      // The approval itself, written with the yes that landed and by no other (agy-hook-trust.ts).
      if (trustCard && status === 'ALLOWED' && landed.count > 0) {
        await recordAgyHookTrust(db, ownerId, approvalId, trustCard);
      }
      if (status === 'ALLOWED' && landed.count > 0) {
        const by = { actorId, credential };
        if (RESOURCE_CARDS.has(answering.toolName)) {
          await recordForTeam(db, ownerId, by, 'team.card_allowed', {
            card: answering.toolName, cardId: approvalId, name: cardSubject(answering.input),
          });
        }
        // The rules apply to everybody's sessions in the agent. A rule can quote a command of a private one, so the log
        // names the tools only.
        if (rememberRules?.length && session.workspaceId) {
          await recordForTeam(db, ownerId, by, 'team.card_allowed', async () => ({
            card: 'ALWAYS_ALLOW', cardId: approvalId, keys: [...new Set(rememberRules.map((rule) => rule.toolName))],
            name: (await db.workspace.findUnique({ where: { id: session.workspaceId! }, select: { name: true } }))?.name,
          }));
        }
      }
      if (feishu && landed.count > 0) {
        await db.activity.create({
          data: {
            actorId,
            type: 'feishu.approval.decided',
            credentialKind: 'FEISHU',
            payload: {
              sessionId: id, approvalId, behavior: dto.behavior,
              appId: feishu.appId, openId: feishu.openId, messageId: feishu.messageId ?? null,
            } as Prisma.InputJsonValue,
          },
        });
      }
      if (dingtalk && landed.count > 0) {
        await db.activity.create({
          data: {
            actorId: ownerId,
            type: 'dingtalk.approval.decided',
            credentialKind: 'DINGTALK',
            payload: {
              sessionId: id, approvalId, behavior: dto.behavior,
              appId: dingtalk.appId, staffId: dingtalk.staffId, messageId: dingtalk.messageId ?? null,
            } as Prisma.InputJsonValue,
          },
        });
      }
      return landed;
    };
    const res = await withTransactionRetry(this.prisma, (tx) => decide(tx), loggedRetry(this.logger, 'sessions.decideApproval'));
    const a = await this.prisma.approval.findFirst({ where: { id: approvalId, sessionId: id } });
    if (!a) throw new NotFoundException('approval not found');
    if (res.count > 0) {
      // Only the decision that actually landed writes the standing grant: a second, losing
      // click on an already-answered approval must not widen anything.
      if (dto.behavior === 'allow' && session.workspaceId) {
        await this.rememberForWorkspace(
          session.workspaceId, actorId, approvalId, rememberRules, checkOnlyRules,
        );
      }
      this.realtime.publish(id, {
        seq: 0,
        type: RunEventType.APPROVAL_RESOLVED,
        payload: { id: approvalId, behavior: dto.behavior },
        ts: new Date().toISOString(),
      });
      // And off the session that created this one, which shows its hooks trust card too. No `behavior`: that hints
      // the session's runner, and the parent's has nothing waiting for this.
      if (trustCard && session.parentSessionId) {
        this.realtime.publish(session.parentSessionId, {
          seq: 0,
          type: RunEventType.APPROVAL_RESOLVED,
          payload: { id: approvalId, status },
          ts: new Date().toISOString(),
        });
      }
    }
    return this.toApprovalInfo(a);
  }

  /** `decideApproval` for a card named by itself: whoever answers it may not see the conversation it was asked in. */
  async decideApprovalById(
    ownerId: string, approvalId: string, dto: ApprovalDecisionRequest, credential?: AuthCredential, actorId = ownerId,
  ): Promise<ApprovalInfo> {
    const asked = await this.prisma.approval.findFirst({ where: { id: approvalId, session: { ownerId } }, select: { sessionId: true } });
    if (!asked) throw new NotFoundException('approval not found');
    return this.decideApproval(ownerId, asked.sessionId, approvalId, dto, credential, actorId);
  }

  /** Persist "always allow" rules on the workspace this session belongs to, so its other and
   *  later sessions start with them (see WorkspacePermissionRule). Duplicates are skipped by
   *  the unique index, so re-approving something already granted is a no-op rather than a
   *  second row. A session with no workspace stores nothing — the decision still applies to
   *  the running session through the runner's read of it, as it always did. */
  private async rememberForWorkspace(
    workspaceId: string,
    createdById: string,
    approvalId: string,
    rules: PermissionRule[] | undefined,
    fromScheduleRun = false,
  ): Promise<void> {
    // Scheduled commands stay literal data: never normalize them into engine rule syntax.
    const stored = fromScheduleRun
      ? (rules ?? []).map((rule) => ({ toolName: rule.toolName, ruleContent: rule.ruleContent! }))
      : normalizePermissionRules(rules).filter((rule) => !reachesPastOneMcpTool(rule.toolName));
    if (!stored.length) return;
    await this.prisma.workspacePermissionRule.createMany({
      data: stored.map((rule) => ({
        workspaceId,
        toolName: rule.toolName,
        ruleContent: rule.ruleContent,
        createdById,
        approvalId,
        ...(fromScheduleRun ? { fromScheduleRun: true } : {}),
      })),
      skipDuplicates: true,
    });
  }

  private toApprovalInfo(a: {
    id: string;
    sessionId: string;
    toolName: string;
    input: Prisma.JsonValue;
    toolUseId: string | null;
    backgroundJobId: string | null;
    subagentRunId?: string | null;
    status: string;
    message: string | null;
    createdAt: Date;
    decidedAt: Date | null;
    decidedCredentialKind?: string | null;
    coordinatorFallback?: string | null;
    translation?: Prisma.JsonValue | null;
  }, checkOnly = false): ApprovalInfo {
    return {
      id: a.id,
      sessionId: a.sessionId,
      toolName: a.toolName,
      input: checkOnly && a.toolName === 'Bash' && a.input && typeof a.input === 'object' && !Array.isArray(a.input)
        ? { ...a.input, orbitScheduleCheckOnly: true } : a.input,
      toolUseId: a.toolUseId ?? undefined,
      backgroundJobId: a.backgroundJobId ?? undefined,
      ...(a.subagentRunId ? { subagentRunId: a.subagentRunId } : {}),
      answeredBy: a.decidedCredentialKind === 'COORDINATOR' ? 'COORDINATOR' : null,
      coordinatorFallback: a.coordinatorFallback as ApprovalInfo['coordinatorFallback'] ?? null,
      status: a.status as ApprovalStatus,
      message: a.message ?? undefined,
      createdAt: a.createdAt.toISOString(),
      decidedAt: a.decidedAt?.toISOString(),
      ...(a.translation ? { translation: a.translation as unknown as ApprovalTranslation } : {}),
    };
  }

  /**
   * Revive an ended session with a new user message. The same Session row goes back
   * to PENDING so its assigned runner re-claims it and resumes the existing runtime
   * context rather than starting fresh. Requires that runner to be online because the
   * transcript lives on its disk.
   */
  /**
   * A placeholder runtime id used only to DERIVE capabilities on a read (see `get`).
   *
   * Never written. It exists so `deriveSessionCapabilities` answers the question it is being asked
   * — "would a resume of this row work" — rather than the question the un-repaired row spells,
   * without the read having to write to make that true. The real id is minted inside the revive
   * transaction, once the task fence has let it through.
   */
  private static readonly RESUMABLE_PROJECTION = '00000000-0000-4000-8000-000000000000';

  /**
   * §13.6 SU6 for one task, as the sentence every entry point uses.
   *
   * Both halves in one read: the task's own retirement, and — when it is a verification — its
   * subject's. The second is the one that used to reach callers as a raw `check_violation` from
   * 0130's guard, because nothing above the database asked it.
   *
   * `locked` takes the rows `FOR SHARE`, which is what makes it a fence rather than a check: used
   * inside the revive transaction, a supersession committing concurrently either lands before this
   * read (and is seen) or waits for this transaction (and applies to a row already resumed).
   */
  /**
   * §13.1 AG6's sentence, and the marker AutoRetry keys its permanent stand-down on.
   *
   * A constant rather than a formatted string: `AutoRetryService` has to tell this refusal apart
   * from the ordinary "it failed again" so it can DISARM instead of re-arming, and matching on a
   * shared constant is the only version of that which cannot drift from what is thrown.
   */
  static readonly AGGREGATE_PARENT_REFUSAL =
    'this task is completed by its declared completion owner, so it has no work of its own to run';

  /**
   * @param startsTaskWork whether the operation being judged is the TASK's work.
   *
   * §13.6 SU6's refusal is CATEGORICAL — reviving a replaced attempt is refused whoever asks and
   * whatever the turn is for, because nothing on the row separates a person from the sweep. §13.1
   * AG6's is not, and the difference is the whole reason this parameter exists: an aggregate parent
   * is a row you may legitimately open a session ABOUT — read it, ask it a question, salvage
   * something from a run that stopped. What it may not have is a session doing its WORK, because
   * that is the thing its subtasks are for. Applying the aggregate arm unconditionally would refuse
   * every conversation on a roll-up node, which is both wrong and the opposite of a wedge's exit.
   */
  private async taskWorkRefusalFor(
    db: Prisma.TransactionClient | PrismaService,
    taskId: string,
    locked = false,
    startsTaskWork = true,
  ): Promise<string | null> {
    // §13.1 AG6 rides on the same read. A resume that hands a task its own work is a dispatch by
    // another name: the row was a legal leaf when it ran and the task has since become an aggregate
    // parent, so reviving it would put a Worker back on a row whose completion now belongs to the
    // recomputation. `hasDirectChildren` is owner-scoped like every other reader of this predicate,
    // because that is the scope aggregation itself walks.
    //
    // Said HERE rather than inside the statement, and that is not only taste: `db-write-inventory`
    // finds a statement's lock clause by reading a window of lines after the `$queryRaw`, so five
    // lines of prose in the middle pushed `FOR SHARE OF t` out of view and this method stopped
    // counting as a lock site the inventory could see.
    const [facts] = await db.$queryRaw<Array<TaskWorkFacts & {
      completionPolicy: string; completionCriterion: string; verifiesTaskId: string | null;
      hasDirectChildren: boolean;
    }>>(Prisma.sql`
      SELECT t."terminal_reason" AS "terminalReason", t."superseded_by_task_id" AS "supersededByTaskId",
             subject."terminal_reason" AS "subjectTerminalReason", subject."superseded_by_task_id" AS "subjectSupersededByTaskId",
             t."completion_policy"::text AS "completionPolicy", t."completion_criterion"::text AS "completionCriterion",
             t."verifies_task_id" AS "verifiesTaskId",
             EXISTS (SELECT 1 FROM "task" c
                      WHERE c."parent_task_id" = t."id" AND c."owner_id" = t."owner_id")
               AS "hasDirectChildren"
        FROM "task" t
        LEFT JOIN "task" subject ON subject."id" = t."verifies_task_id"
       WHERE t."id" = ${taskId}::uuid
       ${locked ? Prisma.sql`FOR SHARE OF t` : Prisma.empty}
    `);
    if (!facts) return null;
    if (startsTaskWork && taskStartOwnedByCompletion({
      completionPolicy: facts.completionPolicy as TaskCompletionPolicyValue,
      completionCriterion: facts.completionCriterion as 'EXECUTABLE' | 'VERIFICATION' | 'EVIDENCE_JUDGMENT',
      verifiesTaskId: facts.verifiesTaskId,
      hasDirectChildren: facts.hasDirectChildren,
    })) {
      return SessionsService.AGGREGATE_PARENT_REFUSAL;
    }
    return taskWorkRefusal(facts, uuidToBase62);
  }

  /**
   * Where a message goes when its revive lost 0130's execution claim.
   *
   * The run this session belongs to has been replaced — by Run Now, by a sweep, by the auto-run
   * the task list reconciles — and the person is still looking at the one it replaced. Until now
   * the whole answer was a refusal, and the message was never delivered anywhere: the platform
   * knew which run holds the task and said so in a sentence, while the thing the person actually
   * asked for (say this to whoever is doing the work) was left undone. So this ROUTES.
   *
   * Three answers, and which one it is turns on what the person chose, never on what would be
   * convenient:
   *
   *   they named no provider, or the one already running — the message is delivered to the run
   *     that holds the claim and the answer says which run that was, so the client can follow;
   *   they named another provider — a run's provider is fixed for its lifetime, so this can only
   *     be done by stopping that run, which is destructive and is therefore ASKED
   *     (`TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED`) before it is done;
   *   the confirmation names that run — it is stopped through the ordinary stop, and this message
   *     opens the continuing round on the provider that was chosen.
   *
   * Nothing here stops a run that nobody asked to stop, and nothing here moves a running session
   * onto another provider.
   *
   * The execution claim index (`session_task_execution_claim_idx_finished_at`, migration 1426, beside
   * 0130's `session_task_execution_claim_idx` until release B) makes "one live Session per task" a
   * property of the database, and a revive writes a LIVE status — so a task whose run has already been re-dispatched (Run Now,
   * a sweep, the auto-run the task list reconciles) refuses the revive at that index. The refusal is
   * correct; what used to happen with it was not. The raw `P2002` reached the API as a 500 with a
   * PostgreSQL sentence in it, in front of somebody who pressed "Retry now" on a failed run of a
   * task that is at that moment running somewhere else, and said nothing about which session has it.
   *
   * READ AFTER THE TRANSACTION HAS ROLLED BACK, and that is not a detail: the transaction that
   * raised this is aborted, so any further statement inside it answers 25P02 rather than a row.
   * Nothing of the revive was written (the flip is the last thing the transaction does), so this
   * read is of the world the refusal is about.
   *
   * The predicate is the index's own (`task_id`, not in the Trash, `finished_at IS NULL`) rather than
   * "the newest" or "the live one": a reader narrower than the index it explains answers "nothing
   * holds the claim" for rows that do.
   */
  private async routeOntoTheHeldClaim(
    ownerId: string,
    id: string,
    dto: SessionResumeDto,
    taskId: string | null,
    workspaceId: string | null,
    opts?: { routeToCurrentRun?: boolean; translate?: boolean; listed?: boolean; sentById?: string },
  ): Promise<SessionResumeAnswer> {
    if (taskId !== null) {
      // `NOT: { id }` is belt-and-braces — every path here arrives with THIS row terminal, so it
      // cannot be in the index — and it is what keeps the sentence from naming the caller's own
      // session if that ever stops being true.
      const holder = await this.prisma.session.findFirst({
        where: { taskId, deletedAt: null, ...heldFilter(), NOT: { id } },
        select: {
          id: true,
          ...LEGACY_STATUS_SELECT,
          workspaceId: true,
          startsTaskWork: true,
          cancelRequestedAt: true,
          engine: true,
          provider: true,
          providerBuiltin: true,
        },
      });
      if (holder) {
        const inTheWay = () => taskAlreadyRunning({
          taskPublicId: uuidToBase62(taskId),
          sessionPublicId: uuidToBase62(holder.id),
          // The projected word: a held run's, from its turn state.
          sessionStatus: legacySessionStatus(holder),
          onAnotherAgent: holder.workspaceId != null && holder.workspaceId !== workspaceId,
          ending: holder.cancelRequestedAt != null,
          notWork: holder.startsTaskWork === false,
        });
        // Only a person routes — see `resume`'s `routeToCurrentRun`. Every server-driven caller
        // keeps the refusal it has always had.
        if (!opts?.routeToCurrentRun) throw inTheWay();
        // Already on its way out, whoever asked for that — including the request one delivery ago
        // that asked for it below. Nothing can take a message: `createTurn` refuses a session with
        // `cancel_requested_at` set, and a revive still loses the claim until the runner lets go of
        // it. Said as the retryable answer it is, so the repeat of this same `clientTurnId` lands
        // the moment the claim is free.
        if (holder.cancelRequestedAt != null) throw inTheWay();
        // Nothing was chosen, or what was chosen is what is already running: this is a message, not
        // a switch. It goes to the run doing the work, and the answer names that run so the client
        // can follow it there.
        //
        // Per-session overrides that rode along (model, effort, permission mode, fast mode) are
        // deliberately NOT carried over: they configure the session they were sent for, and this
        // message is being delivered into a different one that is already running under its own.
        // What was chosen is compared with what is running as the pair it is — the engine this session
        // runs on and the credential named for it — not by its slug: the same key under another CLI is
        // another run (docs/provider-engine-contract.md §3.5).
        const running = { engine: await sessionEngine(this.prisma, { ...holder, ownerId }), provider: holder.provider };
        const chosen = dto.provider === undefined ? null : await this.chosenOnThisSession(ownerId, id, dto.provider);
        if (!chosen || (chosen.provider === running.provider && chosen.engine === running.engine)) {
          // ...unless the message brought files with it. An `attachment` row is scoped to ONE
          // session (`assertLinkableAttachments`), so the only two things this could do are hand
          // the other run the words without the screenshot they are about, or fail on the
          // attachment with a sentence about ids. Both are worse than the structured refusal this
          // door has always given, which at least names the run to open and re-send in.
          if (dto.attachmentIds?.length) throw inTheWay();
          const delivered = await this.createTurn(ownerId, holder.id, dto, { translate: opts?.translate, listed: opts?.listed, sentById: opts?.sentById });
          return {
            ...delivered,
            revived: false as const,
            routedToSessionId: uuidToBase62(holder.id),
          };
        }
        // A different provider was named. The switch itself was already judged — the revive that
        // brought us here ran `resolveProviderSwitch` inside its transaction and would have thrown
        // before reaching the index if the two ran on different runtimes — so what is left is the
        // destructive half: this can only be done by ending the run that is going.
        if (dto.stopSessionId !== holder.id) {
          const [runningProvider, requestedProvider] = credentialPairLabels(running, chosen);
          throw taskRunProviderSwitchConfirmation({
            taskPublicId: uuidToBase62(taskId),
            sessionPublicId: uuidToBase62(holder.id),
            sessionStatus: legacySessionStatus(holder),
            runningProvider,
            requestedProvider,
          });
        }
        // Confirmed, and naming this run. The ordinary stop — the one the Stop button and
        // `batch-stop` take — so the branch and the worktree are left exactly as they are and the
        // runner winds its process down rather than being orphaned.
        await this.cancel(ownerId, holder.id);
        // And then the message goes where it was always going: this session, on the provider that
        // was chosen, with this message opening it. A holder that had not started yet is already
        // out of the claim when this re-enters; one with a process to wind down still holds it, and
        // the re-entry answers with the ending refusal above rather than pretending otherwise.
        // It cannot loop: a stop is authorised for ONE named session, so a claim that changed hands
        // in between asks its own question instead of being stopped by this answer.
        return this.resume(ownerId, id, dto, opts);
      }
    }
    // No holder: the claim was taken and released between the failed write and this read, or this
    // row was never in a position to lose one. Nothing of this request landed either way, and a
    // retry does not meet what refused it.
    throw new ConflictException(
      'this session could not be revived: its task\'s execution claim was taken and released '
        + 'while the revive was being written — nothing was changed; retry',
    );
  }

  async resume(
    ownerId: string,
    id: string,
    dto: SessionResumeDto,
    opts?: {
      batch?: { id: string; maxConcurrent: number } | null;
      /**
       * §13.6 SU6: this turn is the TASK's work, not a comment on it.
       *
       * Set by the paths that run a task (Run Now, the sweeps, a batch) when they hand a paused run
       * the task's prompt. An @-mention deliberately does not set it: replying in a session about a
       * task is not executing the task, and marking it as such would make the reaper close that
       * conversation the moment the task settled. Written in the same UPDATE that revives the row,
       * so 0130's guard judges the value this turn is actually starting under.
       */
      startsTaskWork?: boolean;
      /**
       * The run request this turn is being delivered FOR — see `create`'s own `fence`. Proved
       * inside the transaction that revives the session and writes the turn, so a holder whose
       * lease was taken over cannot deliver a prompt the request no longer wants.
       */
      fence?: TaskRunEffectFence;
      /**
       * Orchestration's attempt charge — see `createTurn`'s own. Forwarded verbatim to the live
       * delegation below and invoked inside the revive transaction, because the orchestration
       * door reaches both branches through one verb: a caller that may not steer a running
       * attempt may not buy the same turn by reviving the session it belongs to instead.
       */
      participateSendTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
      /**
       * Who the turn is a message from — see `createTurn`'s own. Carried onto both branches: the
       * live delegation below and the revive, because the session-to-session doors reach both
       * through this one verb and a message is no less another session's for having woken its
       * recipient up.
       */
      senderSessionId?: string;
      /**
       * Who outside Orbit sent the turn — see `createTurn`'s own. Carried onto both branches: a
       * guest's message to an ended session revives it (docs/session-guests-design.md §5, D5) and is
       * no less the guest's for that.
       */
      externalSender?: ExternalTurnSender;
      /**
       * What rides on the turn — see `createTurn`'s own. Carried onto both branches for the reason
       * `senderSessionId` is: a request is no less a request for having woken its recipient up.
       */
      onTurnWritten?: (tx: Prisma.TransactionClient, turn: ConversationTurn) => Promise<void>;
      /** Which client sent the turn — see `createTurn`'s own. Carried onto both branches. */
      senderClient?: TurnSenderClient;
      /** The member who sent the turn — see `createTurn`'s own. Carried onto both branches. */
      sentById?: string;
      /** The message a Feishu reply was made to — see `createTurn`'s own. Carried onto both branches. */
      quotedMessage?: string;
      /** The owner's words, translated already — see `createTurn`'s own. Carried onto both branches. */
      translated?: { content: string; from: TranslationLanguage };
      /**
       * This request is a PERSON saying something now — the HTTP resume door, and only that one.
       *
       * It is what decides whether a message whose session has been replaced is ROUTED to the run
       * that holds the task instead of refused. Every other caller of resume is a server replaying
       * or dispatching something: the auto-retry sweeper re-sends a message that was typed into
       * THIS run before a quota killed it, the task planner hands a paused run the task's own
       * prompt, the coordinator delivers to the session it addressed. Routing those would push
       * words that belong to one conversation into whichever run the task happens to be on — so
       * they keep the refusal, and the person's door gets the routing.
       */
      routeToCurrentRun?: boolean;
      /**
       * The HTTP resume door's credential. A personal access token may not re-apply `permissionMode`
       * on the way back in, for the reason `updateConfig` refuses it one (§5 of
       * docs/personal-access-token-design.md): reviving a session is another way of setting its mode.
       */
      credential?: AuthCredential;
      /** The owner's own door: Settings › Translation applies, as `createTurn`'s `translate`. On both
       *  branches — a revived session's message is held like any other (insertHeldOpeningLocked's rule:
       *  the claim does not hand out a session whose only work is held). */
      translate?: boolean;
      /** A person sent the turn — see `createTurn`'s own. Carried onto both branches. */
      listed?: boolean;
    },
  ): Promise<SessionResumeAnswer> {
    refuseOwnerFieldsToToken(opts?.credential, { permissionMode: dto.permissionMode });
    assertPromptSize(dto.content, 'message');
    if (opts?.translated) assertPromptSize(opts.translated.content, 'message');
    // A chat's next message may revive it, and carries its page and selection here as on a live one.
    const wikiContext = readWikiChatContext(dto.wikiContext);
    const driveContext = readDriveChatContext(dto.driveContext);
    const requestFingerprint = resumeRequestFingerprint(dto);
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      include: {
        assignedRunner: { select: { id: true, status: true, ...RUNNER_BEATS } },
      },
    });
    if (!session) throw new NotFoundException('session not found');
    if (wikiContext && !session.wikiChatSpaceId) throw wikiContextOutsideChat();
    if (driveContext && session.openedBy !== 'DRIVE_CHAT') throw driveContextOutsideChat();
    const scheduleContext = session.scheduleChatAt ? readSchedulePageChatContext(dto.context) : null;
    // Reviving is an engine door: the platform's landing container has nothing to revive (§2.9 LS6).
    assertEngineSessionRow(session);
    // The run this request may stop is an engine door too, named in the body rather than the path.
    if (dto.stopSessionId) {
      const stop = await this.prisma.session.findFirst({
        where: { id: dto.stopSessionId, ownerId },
        select: { sessionKind: true },
      });
      if (stop) assertEngineSessionRow(stop);
    }
    // A session's engine never changes (docs/provider-engine-contract.md §3.5): naming another one is
    // refused on the live path too, where the turn joins the process already running.
    // The one exception is asked for by name, and only of a stopped session (docs/limit-engine-switch-design.md).
    const engineSwitch = dto.switchEngine === true ? await this.prepareEngineSwitch(session, dto) : null;
    if (!engineSwitch) await this.assertSameEngine(this.prisma, session, dto.engine);
    // §13.6 SU6, and it comes BEFORE the runtime repair below on purpose.
    //
    // A resume of a session whose task was replaced is refused — by 0130's revive guard if it gets
    // that far, and by this if it does not. The order matters because the repair underneath writes
    // to the Session: `runtime_session_id` and `numTurns` are the record of what that run actually
    // did, and rewriting them for a resume that is then refused would edit the history of a run to
    // no purpose. Read once, checked once, before anything with an effect.
    //
    // No exemption for a person here, unlike a fresh session_create: reviving a terminal row is
    // indistinguishable on the row itself from the auto-retry sweep doing it, so the rule that can
    // be enforced is the categorical one. Salvage stays available by opening a NEW session.
    // §13.6 SU6, applied to what THIS request is, not to the row's history.
    //
    // Three shapes reach here and they are not the same question:
    //
    //   a live salvage continuing as a salvage — the row is `starts_task_work = false`, the request
    //     does not claim otherwise, and 0130's guard deliberately lets a live row keep moving
    //     between live statuses. Refusing it would mean a person could open a session on a replaced
    //     attempt, get one reply, and never be able to ask a second question;
    //   a live row being handed the TASK's work (`opts.startsTaskWork`) — that is a new claim about
    //     what the run is for, and it is judged;
    //   a terminal revival — judged categorically, whoever asks: nothing on the row separates a
    //     person reviving it from the auto-retry sweep doing so.
    const continuesSalvage = isHeldPastClaim(session)
      && !session.startsTaskWork
      && !opts?.startsTaskWork;
    if (session.taskId && !continuesSalvage) {
      // The two refusals part company here. Supersession is categorical — a terminal revival is
      // refused whoever asks. §13.1 AG6 asks a narrower question: is THIS turn the task's work?
      // A terminal non-work session revived to read or salvage is not, and must stay resumable.
      const effectiveStartsTaskWork = session.startsTaskWork || opts?.startsTaskWork === true;
      const refusal = await this.taskWorkRefusalFor(
        this.prisma, session.taskId, false, effectiveStartsTaskWork,
      );
      if (refusal) {
        throw new ConflictException(`this session's run may not be resumed: ${refusal}`);
      }
    }
    // A Claude row with turns but no runtime session id has no conversation to resume. That
    // wedges the capabilities check: MISSING_CONTEXT blocks resume because the session
    // appears to have lost its conversation. A fresh id with `numTurns` reset makes the runner do
    // a first spawn (--session-id) instead of a doomed --resume.
    //
    // NOT WRITTEN HERE. It used to be, and that made it the first side effect of a resume that
    // could still be refused several checks later — by Trash, by a pending worktree operation, or
    // (§13.6 SU6) by a supersession that committed after the read above. The caller got an error
    // and the Session's own history had been edited anyway: `runtime_session_id` and `numTurns` are
    // the record of what that run did. The repair now happens inside the revive transaction, on the
    // row re-read under `FOR UPDATE`, so a refusal takes it with it.
    const needsRuntimeRepair =
      session.provider === 'claude' && session.numTurns > 0 && !session.runtimeSessionId
      // One waiting to be seeded from Orbit's record has a conversation: the claim names it.
      && session.seedFromRecord == null;
    if (needsRuntimeRepair) {
      // The in-memory copy only, so the capability derivations below judge the world the
      // transaction is going to create. Nothing is persisted until that transaction commits.
      session.runtimeSessionId = randomUUID();
      session.numTurns = 0;
    }
    const initialCapabilities = deriveSessionCapabilities(session);
    if (initialCapabilities.resumeBlockedReason === 'TRASHED') {
      throw SessionsService.resumeBlocked('TRASHED', id);
    }
    if (initialCapabilities.resumeBlockedReason === 'ENDING') {
      throw SessionsService.resumeBlocked('ENDING', id);
    }
    // Still live — a normal turn belongs on the running process, not a revive. But a
    // "Resolve in session" rebase reaches resume() on a live session too: the bar offers it
    // while the session is still AWAITING_INPUT, and its whole point is to clear the failed
    // merge so the bar offers Merge afresh once the workspace rebases. The revive path below does
    // that for ended sessions (mergeStatus: null); mirror it here, since createTurn doesn't.
    // Only a *settled* outcome is stale. createTurn performs that cleanup under
    // its Session row lock so it cannot erase an operation queued after this fast read.
    if (isHeldPastClaim(session) && !session.cancelRequestedAt) {
      const live = await this.createTurn(ownerId, id, dto, {
        clearSettledWorktreeState: true,
        // Carried through: a live paused run being handed the task's prompt is the task's work,
        // and the row has to say so in the same transaction that writes the turn.
        startsTaskWork: opts?.startsTaskWork,
        // ...and so does the right to deliver it. This is the path a task resume actually takes —
        // `AWAITING_INPUT` and `INTERRUPTED` are both LIVE — so a fence applied only to the revive
        // below would be a fence on the branch nobody uses.
        fence: opts?.fence,
        participateSendTransaction: opts?.participateSendTransaction,
        senderSessionId: opts?.senderSessionId,
        sentById: opts?.sentById,
        senderClient: opts?.senderClient,
        externalSender: opts?.externalSender,
        quotedMessage: opts?.quotedMessage,
        translated: opts?.translated,
        onTurnWritten: opts?.onTurnWritten,
        requestFingerprint,
        translate: opts?.translate,
        listed: opts?.listed,
      });
      // Nothing was revived: this turn joined a process that was already running. Said out loud
      // because the orchestration door offers resume as a fallback for `send`, and the caller
      // has to be able to tell "I restarted an engine" from "it was still up".
      return { ...live, revived: false as const };
    }
    if (
      initialCapabilities.resumeBlockedReason &&
      initialCapabilities.resumeBlockedReason !== 'NOT_TERMINAL' &&
      initialCapabilities.resumeBlockedReason !== 'NO_RUNNER' &&
      initialCapabilities.resumeBlockedReason !== 'RUNNER_OFFLINE'
    ) {
      throw SessionsService.resumeBlocked(initialCapabilities.resumeBlockedReason, id, session.assignedRunnerId);
    }
    // Before the offline gate below: a managed runner that is asleep, draining, starting or waiting
    // for capacity is asked to wake, and comes back by itself — so its revive is queued, the way a
    // message to a parked session waits for its runner, instead of refused as offline.
    const askedManagedRunner = initialCapabilities.resumeBlockedReason === 'RUNNER_OFFLINE';
    const managedAnswer = askedManagedRunner
      ? await this.wakeManagedRunner(session.assignedRunnerId, 'resume')
      : NOT_MANAGED;
    const managedComingBack = managedAnswer.comingBack;
    // A managed runner that is FAILED, fencing or being deleted is not "offline, wait for it": it does
    // not come back by itself, so the refusal names it as a person's to repair (session-recovery.ts).
    if (askedManagedRunner && managedAnswer.managed && !managedAnswer.comingBack && session.assignedRunnerId) {
      throw managedRunnerFailedRefusal(session.assignedRunnerId, { type: 'SESSION', id }, managedAnswer);
    }

    // Re-check capability and revive under the same Session row lock used by complete/delete.
    // This closes the race where Trash could win after the fast read but before the turn insert.
    // Retried whole. A resume reads the session, its project capacity and its worktree state under
    // locks taken inside the closure and writes from that read; nothing outside it moves between
    // attempts, and the runner is notified after this returns.
    // Settings › Translation on the revive: its message is laid down HELD (insertHeldOpeningLocked's rule).
    const reviveOptimizedTranslation = readOptimizedTranslation(dto.optimizedTranslation);
    const reviveHeldFrom = opts?.translate && dto.skipTranslation !== true && dto.kind !== 'shell' && dto.content?.trim()
      && !isSlashCommand(dto.content)
      ? (await workTranslation(this.prisma, ownerId, { sessionId: id }, opts.sentById))?.langs.owner ?? null
      : null;
    const revived = await withTransactionRetry(this.prisma, async (tx) => {
      // THE RIGHT TO DO THIS, FIRST, and held to commit. A delivery whose lease was taken over
      // while it was getting here must not write the turn anyway — the receipt would refuse its
      // answer afterwards, which reports the contradiction rather than preventing it. Taken before
      // the rows below because it is not one of them: it fences the REQUEST, and a request that is
      // no longer this delivery's has no business taking a project, a task or a session at all.
      if (opts?.fence) await this.assertFenceHeld(tx, opts.fence);
      // PROJECT FIRST — the one order this system takes these three rows in.
      //
      // A revive ends by writing a live status onto this row, which reaches
      // `session_project_capacity_serialize` and takes the project. Taken there, the order would be
      // session → task → project, against every Coordinator path's project → task → session, and
      // the two interleave into a native 40P01 that reaches a caller as a 500. Taken here it is the
      // same three rows in the same order as everybody else, so the cycle cannot be built.
      //
      // Only when this session belongs to a task in a project — which is exactly when the capacity
      // trigger would have taken it, so nothing acquires a lock it did not already end up holding.
      const [scope] = await tx.$queryRaw<Array<{ taskId: string; projectId: string | null }>>(
        Prisma.sql`
          SELECT s."task_id" AS "taskId", t."project_id" AS "projectId"
            FROM "session" s JOIN "task" t ON t."id" = s."task_id"
           WHERE s."id" = ${id}::uuid AND s."owner_id" = ${ownerId}::uuid
        `,
      );
      // The scope read above took no lock, so it is a guess about BOTH halves: which project the
      // task is in, and whether it is in one at all. A task with no project can be moved INTO one
      // between the two reads, and this transaction would then reach
      // `session_project_capacity_serialize` holding nothing — session → task → P2, against every
      // P2 → task path. Null is not the safe case; it is the case with nothing to lock, which is
      // why the confirmation below runs either way.
      if (scope) {
        if (scope.projectId) {
          await tx.$queryRaw`
            SELECT 1 FROM "project" WHERE "id" = ${scope.projectId}::uuid FOR NO KEY UPDATE`;
        }
        // The project was read WITHOUT a lock a moment ago, so it is a guess until the task row
        // confirms it. Two things can have happened in between, and both end in a cycle rather than
        // a wrong answer: the task moved to another project (this transaction now holds the OLD
        // project while the capacity trigger below will reach for the NEW one), or a writer already
        // holds the task and is waiting for a project this transaction holds.
        //
        // NOWAIT, for the same reason 0130's `task_supersession_project_lock_order` uses it:
        // waiting is what builds a cycle, and refusing immediately cannot. Then re-read the scope
        // THROUGH the lock and require it to be the one that was locked. Either answer leaves this
        // transaction with nothing written.
        let confirmed: Array<{ projectId: string | null }>;
        try {
          confirmed = await tx.$queryRaw<Array<{ projectId: string | null }>>(Prisma.sql`
            SELECT t."project_id" AS "projectId"
              FROM "session" s JOIN "task" t ON t."id" = s."task_id"
             WHERE s."id" = ${id}::uuid AND s."owner_id" = ${ownerId}::uuid
             FOR SHARE OF t NOWAIT
          `);
        } catch (error) {
          if (!isLockNotAvailable(error)) throw error;
          throw new ConflictException(
            'this session\'s task is being written right now, so the run cannot be resumed in ' +
              'this request — nothing was changed; retry',
          );
        }
        // Compared in BOTH directions, including null → project and project → null: what matters is
        // that the row this transaction locked is the row the capacity trigger will reach for.
        if ((confirmed[0]?.projectId ?? null) !== (scope.projectId ?? null)) {
          throw new ConflictException(
            'this session\'s task moved to another project while the resume was being prepared — ' +
              'nothing was changed; retry',
          );
        }
      }
      // NOWAIT, and only here. This transaction already holds the project and the task (above), so
      // an ordinary wait on the session row closes the loop against any writer that took the
      // session first — which, for an UPDATE, is every writer, since PostgreSQL locks the target
      // row before a BEFORE ROW trigger can take anything else. `createTurn`'s own lock is
      // deliberately blocking; it holds nothing and must not drop a user's turn.
      let locked: Array<{ id: string }>;
      try {
        locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "session"
          WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
          FOR UPDATE NOWAIT`;
      } catch (error) {
        if (!isLockNotAvailable(error)) throw error;
        throw new ConflictException(
          'this session is being written right now, so it cannot be revived in this request — ' +
            'nothing was changed; retry',
        );
      }
      if (locked.length === 0) throw new NotFoundException('session not found');
      const current = await tx.session.findUniqueOrThrow({
        where: { id },
        include: {
          assignedRunner: { select: { id: true, status: true, ...RUNNER_BEATS, capabilities: true, capabilitiesReportedAt: true, engines: true } },
        },
      });
      // Everything was locked in the order project → task → session, but the SESSION was the last
      // one taken, so its own fields are the ones that could have moved in between. Re-checked
      // against the scope this transaction actually holds: a rebind to another task means the
      // project and task it locked are not this session's any more.
      if ((current.taskId ?? null) !== (scope?.taskId ?? null)) {
        throw new ConflictException(
          'this session was rebound to another task while the resume was being prepared — ' +
            'nothing was changed; retry',
        );
      }
      // §13.6 SU6, re-read under the Session row lock this transaction already holds and the Task
      // row it takes here. The check before the transaction is the friendly one; this is the fence.
      // A supersession that commits between them makes this refuse, and because it refuses INSIDE
      // the transaction, every write below — the runtime repair, the turn, the status flip — is
      // rolled back with it. The order is Session → Task, matching `complete`/`delete` and the
      // revive path itself; 0130's guard takes the Task from a Session write for the same reason.
      // The commit-point half, and it reaches only a REVIVAL — the live path returned above through
      // `createTurn`. A revival is judged categorically; see the pre-check for why.
      if (current.taskId) {
        const refusal = await this.taskWorkRefusalFor(
          tx, current.taskId, true, current.startsTaskWork || opts?.startsTaskWork === true,
        );
        if (refusal) {
          throw new ConflictException(`this session's run may not be resumed: ${refusal}`);
        }
      }
      // The runtime repair, now that nothing after it can refuse. Written on the locked row, in the
      // transaction that also writes the turn, so the two are one act.
      if (opts?.startsTaskWork && !current.startsTaskWork) {
        await tx.session.update({ where: { id }, data: { startsTaskWork: true } });
        current.startsTaskWork = true;
      }
      if (needsRuntimeRepair && !current.runtimeSessionId) {
        await tx.session.update({
          where: { id },
          data: { runtimeSessionId: session.runtimeSessionId, numTurns: 0 },
        });
        current.runtimeSessionId = session.runtimeSessionId;
        current.numTurns = 0;
      }
      const capabilities = deriveSessionCapabilities(current);
      if (capabilities.resumeBlockedReason === 'TRASHED') {
        throw SessionsService.resumeBlocked('TRASHED', id);
      }
      if (capabilities.resumeBlockedReason === 'ENDING') {
        throw SessionsService.resumeBlocked('ENDING', id);
      }

      // Idempotent retry: once another request queued this clientTurnId, return it even
      // if the runner went offline in the meantime. Trash/ending still win above.
      const existing = await tx.conversationTurn.findUnique({
        where: { sessionId_clientTurnId: { sessionId: id, clientTurnId: dto.clientTurnId } },
        include: { attachments: { select: { id: true } } },
      });
      if (existing) {
        const expectedKind = dto.kind === 'shell' ? 'shell' : 'message';
        const storedAttachments = existing.attachments.map((attachment) => attachment.id).sort();
        const expectedAttachments = expectedTurnAttachments(
          id,
          dto.clientTurnId,
          dto.attachmentIds,
          storedAttachments,
        );
        if (
          existing.kind !== expectedKind
          || (existing.displayPrompt ?? existing.content) !== dto.content
          || (existing.requestFingerprint != null
            && existing.requestFingerprint !== requestFingerprint)
          || expectedAttachments.length !== storedAttachments.length
          || expectedAttachments.some(
            (attachmentId, index) => attachmentId !== storedAttachments[index],
          )
          || !sameWikiChatContext(existing.wikiContext, wikiContext)
          || !sameDriveChatContext(existing.driveContext, driveContext)
          || !sameSchedulePageChatContext(existing.scheduleContext, scheduleContext)
        ) {
          throw new ConflictException(
            'clientTurnId was already used with a different resume payload',
          );
        }
      }
      if (!isReleased(current)) {
        if (existing) return { turn: existing, wasCompleted: false, wasRevived: false, switchLine: null };
        throw SessionsService.resumeBlocked('NOT_TERMINAL', id);
      }
      if (
        capabilities.resumeBlockedReason &&
        capabilities.resumeBlockedReason !== 'NO_RUNNER' &&
        capabilities.resumeBlockedReason !== 'RUNNER_OFFLINE'
      ) {
        throw SessionsService.resumeBlocked(capabilities.resumeBlockedReason, id, current.assignedRunnerId);
      }
      if (existing) return { turn: existing, wasCompleted: false, wasRevived: false, switchLine: null };
      await this.assertRunnerTakesFrom(tx, current, opts);
      if (capabilities.resumeBlockedReason && !(capabilities.resumeBlockedReason === 'RUNNER_OFFLINE' && managedComingBack)) {
        throw SessionsService.resumeBlocked(capabilities.resumeBlockedReason, id, current.assignedRunnerId);
      }
      if (
        (pendingWorktreeOperationMayBeExecuting(
          current.mergeStatus,
          current.mergeOperationId,
          current.mergeOperationOwner,
          current.mergeRequestedAt,
        ) && await this.mergeFencesTurnOn(tx, current.assignedRunnerId)) ||
        pendingWorktreeOperationMayBeExecuting(
          current.commitStatus,
          current.commitOperationId,
          current.commitOperationOwner,
          current.commitRequestedAt,
        )
      ) {
        throw new ConflictException('wait for the pending worktree operation to finish');
      }

      // Validate image refs only for a new turn. On retry, attachments are already linked
      // to the existing turn and must not invalidate the idempotent response.
      const attachmentIds = await this.assertLinkableAttachments(
        ownerId,
        id,
        dto.clientTurnId,
        dto.attachmentIds,
        tx,
      );
      // A revive keeps its runtime and durable id. Resolve that boundary and the still-unverified
      // Harness permission policy before accepting the next turn.
      if (engineSwitch) await this.assertEngineSwitchStands(tx, current, engineSwitch);
      const next = engineSwitch ? engineSwitch.next : await this.resolveProviderSwitch(tx, current, {
        engine: dto.engine,
        provider: dto.provider,
        model: dto.model,
      });
      // The engine it revives on is its own, whichever credential it now takes.
      const resumeRuntime = next.engine;
      if (resumeRuntime === AgentProvider.GROK && (!current.assignedRunner?.capabilitiesReportedAt ||
          !current.assignedRunner.capabilities?.includes('provider:grok'))) {
        throw new ConflictException(GROK_RUNNER_UPGRADE_ERROR);
      }
      if (resumeRuntime === AgentProvider.PI && (!current.assignedRunner?.capabilitiesReportedAt ||
          !current.assignedRunner.capabilities?.includes('provider:pi'))) {
        throw new ConflictException(PI_RUNNER_UPGRADE_ERROR);
      }
      if (resumeRuntime === AgentProvider.CURSOR) {
        if (!current.assignedRunner?.capabilitiesReportedAt || !current.assignedRunner.capabilities?.includes('provider:cursor')) {
          throw new ConflictException(cursorRunnerRefusal(current.assignedRunner));
        }
        // D5, as on a live switch (updateConfig): revived on another key or sign-in, a conversation it
        // has would have to go with it.
        // Not on a switch of engine, which starts a new one.
        const refusal = next.changed && !engineSwitch ? cursorMoveRefusal(current, current.assignedRunner) : null;
        if (refusal) throw new ConflictException(refusal);
        normalizeBuiltinPermissionMode(
          resumeRuntime,
          next.model ?? current.model ?? '',
          resolvePermissionMode(dto.permissionMode ?? current.permissionMode, null),
        );
      }
      if (resumeRuntime === AgentProvider.DSH) {
        if (!current.assignedRunner?.capabilitiesReportedAt || !current.assignedRunner.capabilities?.includes('provider:dsh')) {
          throw new ConflictException(DSH_RUNNER_UPGRADE_ERROR);
        }
        normalizeBuiltinPermissionMode(
          resumeRuntime,
          next.model ?? current.model ?? '',
          resolvePermissionMode(dto.permissionMode ?? current.permissionMode, null),
        );
        // Nothing is written: the session stays as it was and revives once the CLI is installed.
        const unavailable = dshRuntimeUnavailable(current.assignedRunner.engines);
        if (unavailable) throw new ConflictException(unavailable);
      }
      // The orchestration charge, in the same place createTurn puts it: past idempotency and
      // every refusal above, before the row it is paying for. A revive that is refused after
      // this — or a transaction retried whole — rolls the charge back with the turn.
      await opts?.participateSendTransaction?.(tx);
      // Self-heal terminal rows produced before generation retirement was deployed
      // (or by an older replica during a rolling upgrade). Otherwise a same-process
      // takeover returns early and the fresh engine cannot replace that active marker.
      await retireSessionInboxGeneration(tx, id);
      const turn = await this.insertTurnLocked(tx, id, {
        kind: dto.kind === 'shell' ? 'shell' : 'message',
        content: opts?.translated && dto.content ? opts.translated.content : dto.content,
        ...(opts?.translated && dto.content
          ? { displayPrompt: dto.content, translationState: 'DONE', translationLang: opts.translated.from }
          : {}),
        clientTurnId: dto.clientTurnId,
        requestFingerprint,
        ...(opts?.listed ? { byPerson: true } : {}),
        ...(opts?.senderSessionId ? { senderSessionId: opts.senderSessionId } : {}),
        ...(opts?.sentById ? { sentById: opts.sentById } : {}),
        ...senderClientColumns(opts?.senderClient),
        ...externalSenderColumns(opts?.externalSender),
        ...(opts?.quotedMessage ? { quotedMessage: opts.quotedMessage } : {}),
        ...(wikiContext ? { wikiContext: wikiContext as unknown as Prisma.InputJsonValue } : {}),
        ...(driveContext ? { driveContext: driveContext as unknown as Prisma.InputJsonValue } : {}),
        ...(scheduleContext ? { scheduleContext: scheduleContext as unknown as Prisma.InputJsonValue } : {}),
        ...(reviveHeldFrom && dto.content ? heldTurnColumns(dto.content, reviveHeldFrom) : {}),
      });
      await this.linkAttachments(turn.id, attachmentIds, tx);
      await opts?.onTurnWritten?.(tx, turn);
      // This turn takes the place of the retry the failed run was waiting on, which the write below
      // disarms: what it kept for its re-send will not get one (§8 criterion 26, session-request.ts).
      // The sweep's own re-send, and the failure card's Retry, took their request onto this turn just
      // above, and leave nothing for it.
      if (current.retryAt != null || current.retryClaimedAt != null) {
        await closeRequestsTheRetryWillNotResend(tx, id);
      }
      // A revive may also move the session to another provider on the same runtime. Unlike a live
      // switch there is no process to reload: the row goes PENDING and the claim below resolves
      // the environment from it, which is also why a model the new provider doesn't serve is
      // simply cleared — claim re-resolves an unset model against the provider it is claiming for.
      // …and onto one of the runner's accounts when it moves onto the built-in Codex or Claude engine,
      // as a live switch does (updateConfig). The claim that picks the revive up carries the
      // conversation there.
      const accounts = engineSwitch ? engineSwitch.accounts : await this.accountOnProviderSwitch(tx, id, next, dto.account);
      // Written before the row is held again: a released session's line is numbered here (writeSystemLine).
      const switchLine = engineSwitch && await writeSystemLine(tx, id, `engine-switch:${turn.id}`, {
        noticeKind: 'engine-switched',
        notice: engineSwitchNotice(engineSwitch.from, next.engine, next.model),
        fromEngine: engineSwitch.from,
        toEngine: next.engine,
        model: next.model ?? null,
      });
      // Normalized for the engine that will run it: a Codex, Kimi or Antigravity session on a key or a
      // pool has that engine's levels, not the Claude ones its slug used to be read as.
      const normalizedEffort =
        dto.effort !== undefined ? normalizeEffortForProvider(resumeRuntime, dto.effort) : undefined;
      // Fast mode re-applied on the way back up. No process to reload here — the row goes PENDING
      // and the claim builds one from it — so the only question is whether the value is true, and
      // the claim polices it against whatever model this revive resolves to.
      const normalizedFastMode = dto.fastMode !== undefined ? dto.fastMode === true : undefined;
      // Its sender, read as createTurn reads one.
      const sentBy = dto.content && opts?.senderSessionId
        ? await readSessionMessageFrom(tx, ownerId, opts.senderSessionId)
        : null;
      const sentByOrbit = dto.content
        ? await readOrbitMessageFrom(tx, id, turn, opts?.senderSessionId ?? null)
        : null;
      await tx.session.update({
        where: { id },
        data: {
          // Held again with its turn waiting for a claim (plan §2.2 #25).
          turnState: 'QUEUED',
          // A terminal revive starts a fresh runner-supervisor epoch. Keep the
          // reserved handoff owner in the claim snapshot until a capable runner
          // drains any predecessor and restores its process owner. Owner-fenced
          // inbox/events/ack/finalize writes stay closed throughout that drain.
          inboxLeaseOwner: newTerminalResumeHandoffOwner(),
          cancelRequestedAt: null,
          endReason: null,
          // Held again (design §4.2).
          finishedAt: null,
          // And no longer a run held for, or released after, its lost runner (sessions/lost-runner-run.ts).
          runnerLostAt: null,
          error: null,
          // The failure's classification goes with its error (routing-account-health-design §5.1).
          ...CLEARED_RUN_FAILURE,
          result: null,
          lastTurnAt: new Date(),
          ...(opts?.listed ? { listedAt: new Date() } : {}),
          ...ownerSentColumns(turn, { listed: opts?.listed, externalSender: opts?.externalSender, senderSessionId: opts?.senderSessionId }),
          // Previewed from enqueue, as in createTurn: a revive waits for a slot like any other
          // turn, and until the runner reports it the row would show the reply from before. With
          // its sender, as there.
          ...(dto.content
            ? pendingMessageColumns(dto.content, sentBy, sentByOrbit, externalSenderOf(externalSenderColumns(opts?.externalSender)))
            : {}),
          // A merge that waited for a held branch and is going in now goes on, as in createTurn.
          ...(current.mergeStatus === 'pending' && current.mergeWaitedHoldId ? {} : {
            mergeStatus: null,
            mergeOperationId: null,
            mergeOperationOwner: null,
            mergeError: null,
            mergedAt: null,
            mergedSourceSha: null,
            branchMerged: null,
          }),
          commitStatus: null,
          commitOperationId: null,
          commitOperationOwner: null,
          commitError: null,
          commitResultMessage: null,
          // A resumable Completed session moves back to Open. Trash was rejected above.
          completedAt: null,
          archivedAt: null,
          // As in createTurn: a new message — the user's or the sweeper's own — disarms the
          // auto-retry. This is the route the sweeper itself takes for a terminal session, and the
          // turn it writes is the one a claim was waiting for (migration 0354): both go together.
          retryAt: null,
          retryClaimedAt: null,
          ...(next.model !== undefined
            ? { model: next.model }
            : next.keepsModel
              ? {}
              : { model: null }),
          // As a live switch (updateConfig): off the free models, it is no trial any more.
          ...(current.freeTrial && !isOpenCodeFreeModelId(next.model ?? (next.keepsModel ? current.model : null))
            ? { freeTrial: false }
            : {}),
          ...(dto.permissionMode !== undefined ? { permissionMode: dto.permissionMode } : {}),
          ...(dto.effort !== undefined ? { effort: normalizedEffort } : {}),
          ...(normalizedFastMode !== undefined ? { fastMode: normalizedFastMode } : {}),
          // Its engine recorded before its credential moves, so nothing derives it from the new one.
          ...(next.recordsEngine ? { engine: next.engine } : {}),
          ...(next.changed
            ? { provider: next.provider, providerBuiltin: next.providerBuiltin }
            : {}),
          ...accounts,
          // The old engine's conversation stays behind, and the new one starts from Orbit's record of it. Its effort
          // and mode are what that engine makes of the session's.
          ...(engineSwitch
            ? {
                runtimeSessionId: null,
                seedFromRecord: seedAfterEngineSwitch(current.seedFromRecord, engineSwitch.from) as Prisma.InputJsonValue,
                effort: engineSwitch.effort,
                permissionMode: engineSwitch.permissionMode,
              }
            : {}),
          ...(opts?.batch !== undefined
            ? {
                batchId: opts.batch?.id ?? null,
                batchMaxConcurrent: opts.batch?.maxConcurrent ?? null,
              }
            : {}),
        },
      });
      return {
        turn,
        switchLine,
        wasCompleted: (current.completedAt ?? current.archivedAt) != null,
        wasRevived: true,
      };
    }, loggedRetry(this.logger, 'sessions.resume'))
      // The one duplicate key this UPDATE can reach — another live Session already holds this task's
      // execution claim (1426, and 0130's index beside it until release B) — answered as the refusal it is instead of as the 500 a bare P2002
      // becomes. Caught outside the transaction, because naming the holder means reading, and the
      // transaction that raised this cannot answer a read. Any other duplicate is somebody else's
      // fact and goes on being thrown as it is.
      .catch(async (error: unknown) => {
        if (!isExecutionClaimConflict(error)) throw error;
        return {
          routed: await this.routeOntoTheHeldClaim(
            ownerId, id, dto, session.taskId, session.workspaceId, opts,
          ),
        } as const;
      });
    // The message was delivered somewhere else, or a round was continued by re-entering resume.
    // Either way this delivery's receipt is that one, and none of the post-commit work below
    // belongs to it: nothing on THIS row was revived.
    if ('routed' in revived) return revived.routed;
    // As createTurn: a file sent again is a new row.
    if (dto.attachmentIds?.length) await flagDriveUsage(this.prisma, [ownerId]);
    // Un-filing is a list-membership change with no STATUS event of its own — mirror restore()
    // and signal the control plane, so every other client moves the row out of Completed and
    // into Open without polling.
    //
    // A revive that never left Open has the same gap one step in from the sidebar: the row just
    // went from a terminal status back to PENDING and nothing announces it either. The claim that
    // follows (queue.claim, PENDING → RUNNING) publishes nothing, so the next control event this
    // session produces is its turn_end — a whole turn later. Invisible when the sender is the one
    // resuming (it updates itself), glaring when the server resumes on its own: AutoRetryService
    // re-sending a quota-killed message left every open console still drawing the failure it was
    // armed on ("Retrying automatically."), over a transcript stream that was paused at that
    // failure and only re-opens once the client believes the session is live again.
    if (revived.switchLine) announceSystemLine(this.realtime, revived.switchLine);
    if (revived.wasCompleted) this.realtime.publishSessionCreated(id);
    else if (revived.wasRevived) this.realtime.publishSessionUpdated(id);
    this.queue.notifySessionQueued(session.assignedRunnerId);
    // A revived run waits for its runner like any queued turn: a managed one not asked above — its
    // heartbeat still looked fresh — is asked now.
    if (revived.wasRevived && !askedManagedRunner) await this.wakeManagedRunner(session.assignedRunnerId, 'resume');
    if (revived.wasRevived && revived.turn.status === HELD_TURN_STATUS) {
      this.realtime.publishQueuedTurnsChanged(id);
      this.startTurnTranslation(ownerId, id, revived.turn.id, reviveOptimizedTranslation);
    }
    return {
      ...(turnTranslationOf(revived.turn) ? { translation: turnTranslationOf(revived.turn) } : {}),
      turnId: revived.turn.id,
      seq: revived.turn.seq,
      kind: revived.turn.kind,
      // This transaction revived a terminal row with this turn as its first executable. A fast
      // read that found the session live returned through createTurn above instead, preserving
      // createTurn's row-locked accepted/queued/steer decision verbatim.
      placement: 'accepted' as const,
      // Whether THIS request restarted the engine — not whether the session is running now. A
      // retry that replays a committed turn reports false: it spent nothing and started nothing,
      // and the revive it is replaying was reported to whoever won the race.
      revived: revived.wasRevived,
    };
  }

  /**
   * Why this conversation cannot be handed a message — or `null` when it can.
   *
   * The answer two doors need and neither may write for itself. `resume` is the door that
   * DELIVERS a message; this is the same question asked without delivering anything, which is
   * what a door that may only open a REPLACEMENT when the conversation a project names can no
   * longer receive has to ask first (contract §7.5, the agent's `ensure`).
   *
   * Two authorities, in the order the delivering door reaches them:
   *
   *   1. `deriveSessionCapabilities().canSend` — alive, or ended in a way that can still be
   *      revived. One predicate for trashed, ending, never-started, lost-context, no-runner and
   *      runner-offline, and the same one every Session payload publishes as `canSend`, so a
   *      card's affordance and this door cannot come to opposite answers about one row;
   *   2. §13.6 SU6 — a run whose task was replaced or abandoned may not be resumed, whoever
   *      asks, and `canSend` cannot see it: that row is healthy and its runner is up. Read
   *      through `taskWorkRefusalFor`, the same predicate the revive is fenced by, and applied
   *      to the same shape of turn the message is: a message, never the task's own work.
   *
   * The caller's own standing — a live session, orchestration enabled — is the DOOR's gate and
   * deliberately not read here: this is about the conversation being written to.
   */
  async receiveBlockedReasonFor(
    ownerId: string,
    sessionId: string,
  ): Promise<SessionReceiveBlockedReason | null> {
    const session = await this.prisma.session.findFirst({
      where: { id: sessionId, ownerId },
      include: { assignedRunner: { select: { id: true, status: true, ...RUNNER_BEATS } } },
    });
    if (!session) return 'SESSION_GONE';
    const capabilities = deriveSessionCapabilities(session);
    if (!capabilities.canSend) {
      // `canSend` is false on exactly three paths — in Trash, ending, or ended with no revival —
      // and each of them names its reason in that same derivation. `SESSION_GONE` is unreachable
      // here; it is what keeps this door from ever reading "no reason given" as "deliverable" if
      // that derivation grows a path that does not.
      return capabilities.resumeBlockedReason ?? 'SESSION_GONE';
    }
    // A live conversation ABOUT a task is not the task's work, and 0130's guard deliberately lets
    // it keep going — refusing a message here would leave a salvage somebody can reply to once and
    // never again. The same carve-out `resume` makes, spelled the same way.
    const continuesSalvage =
      isHeldPastClaim(session) && !session.startsTaskWork;
    if (session.taskId && !continuesSalvage) {
      const refusal = await this.taskWorkRefusalFor(
        this.prisma, session.taskId, false, session.startsTaskWork,
      );
      if (refusal) return 'RUN_RETIRED';
    }
    return null;
  }

  /**
   * Move a session from Open to Completed. Reversible. A session that
   * hasn't ended is completed too: we recycle its runner process first (enqueue an
   * `end` control turn + signal the runner to cancel) so a live claude isn't orphaned.
   * The status settles to CANCELLED async while the row already sits in Completed.
   */
  async complete(ownerId: string, id: string, opts: { handingOver?: boolean; withdrawPendingQuestions?: boolean } = {}) {
    // A coordinator handing over (ProjectsService.coordinator's replace with a handoff) ends the same way, but its
    // `end` turn says to leave the session's SubAgent runs and bg_run jobs running: their wake goes to the successor
    // (docs/coordinator-handoff-v2-design.md §1). Every other Complete stops them.
    const ended = await this.transitionEnd(
      ownerId,
      id,
      SessionEndReason.COMPLETED,
      'completedAt',
      false,
      opts.handingOver ? KEEP_BACKGROUND_WORK_END_CONTENT : undefined,
    );
    // Everything below is deliberately post-commit. A failed end-turn insert rolls back
    // both the intent and completedAt, and therefore produces no runner/realtime signal.
    this.publishEndIntent(id, ended);
    // Complete is a lifecycle change with no STATUS event — signal the control plane so
    // other clients drop the row without polling.
    this.realtime.publishSessionLifecycleChanged(
      id,
      ended.status,
      ended.endReason,
      ended.lifecycleState,
    );
    // The owner confirmed that the questions this session still asks go unanswered: they end here, so the sweep below
    // has nothing to bring the session back to Open for. Without it, a waiting question brings it straight back.
    if (opts.withdrawPendingQuestions) await this.expirePendingQuestions(ownerId, id);
    await this.returnIfStillWaiting(ownerId, [id]);
    return { ok: true };
  }

  /** Every PENDING owner request this session asked ends EXPIRED (`expirePendingAskedBy`), told as an expiry is. */
  private async expirePendingQuestions(ownerId: string, id: string): Promise<void> {
    const ended = await withTransactionRetry(
      this.prisma,
      (tx) => expirePendingAskedBy(tx, ownerId, [id], new Date()),
      loggedRetry(this.logger, 'sessions.expirePendingQuestions'),
    );
    if (ended.length > 0) this.realtime.publishOwnerSignalChanged(ownerId, [id]);
  }

  /**
   * After sessions were filed in Completed or Trash: one with a question still waiting on the owner
   * (an owner request it asked, or a task move it asked or coordinates the target of) comes straight
   * back to Open (`returnWaitingSessionsToOpen`), told as a restore is. Never a reason for the
   * filing to fail: the periodic sweep brings back anything this misses.
   */
  private async returnIfStillWaiting(ownerId: string, ids: readonly string[]): Promise<void> {
    if (ids.length === 0) return;
    try {
      const back = await returnWaitingSessionsToOpen(this.prisma, this.logger, { ownerId, sessionIds: ids });
      for (const { id } of back) this.realtime.publishSessionCreated(id);
    } catch (error) {
      this.logger.warn(`could not bring waiting sessions back to Open: ${(error as Error).message}`);
    }
  }

  /**
   * A finished project's Complete (docs/session-list-projects-design.md §3.6): its coordinator and
   * every member still in Open, in whichever workspace, moved to Completed in one transaction, each
   * by the transition its own Complete makes, so one still running is ended the way Complete ends
   * it. The members are the ones `GET /sessions?projectId=` lists in Open, read by the same SQL
   * (session-project-membership.ts): never a LANDING container, and nothing already Completed or in
   * Trash. Answers how many moved.
   *
   * Only a DONE or CANCELLED project: an OPEN one is refused 409 PROJECT_STILL_OPEN, and another
   * owner's project, or none, is a 404. Both are decided before anything is locked, and the status
   * again under the project row once the members are held (rank 30, then 40), so a Reopen cannot
   * land between the check and the moves.
   */
  async completeProjectSessions(ownerId: string, projectId: string): Promise<{ completed: number }> {
    const moved = await withTransactionRetry(this.prisma, async (tx) => {
      refuseUnlessProjectFinished(await tx.project.findFirst({
        where: { id: projectId, ownerId },
        select: { status: true },
      }));
      const members = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT s.id FROM session s
        WHERE s.owner_id = ${ownerId}::uuid
          AND s.kind = 'CONVERSATION'
          AND COALESCE(s.completed_at, s.archived_at) IS NULL AND s.deleted_at IS NULL
          AND ${sessionInProjectSql('s', projectId)}
        ORDER BY s.id
        FOR UPDATE OF s`;
      const [held] = await tx.$queryRaw<Array<{ status: string }>>`
        SELECT "status"::text AS "status" FROM "project" WHERE "id" = ${projectId}::uuid FOR SHARE`;
      refuseUnlessProjectFinished(held);
      const ended = [];
      for (const { id } of members) {
        ended.push({
          id,
          end: await this.transitionEndLocked(tx, ownerId, id, SessionEndReason.COMPLETED, 'completedAt'),
        });
      }
      return ended;
    }, loggedRetry(this.logger, 'sessions.completeProjectSessions', {
      // One member after another, each waiting for its row: a project with many still open can take
      // longer than Prisma's 5 s interactive-transaction default.
      transaction: { maxWait: 10_000, timeout: 30_000 },
    }));
    // What each one's own Complete sends, after the commit.
    for (const { id, end } of moved) {
      this.publishEndIntent(id, end);
      this.realtime.publishSessionLifecycleChanged(id, end.status, end.endReason, end.lifecycleState);
    }
    await this.returnIfStillWaiting(ownerId, moved.map(({ id }) => id));
    return { completed: moved.length };
  }

  /**
   * Why `slug`, one of `ownerId`'s account pools, may not be written as anything's provider — it has no
   * account that can run — or null when it may, or names no pool of theirs (QueueService's answer; the
   * claim chooses from the same members). Every door that takes a provider asks it: opening a session
   * and switching one here, and TasksService's pin and mention delivery through this.
   */
  accountPoolRefusal(ownerId: string, slug: string, db?: Prisma.TransactionClient): Promise<string | null> {
    return this.queue.accountPoolRefusal(ownerId, slug, db);
  }

  /**
   * The (engine, credential) pair a resume of session `id` naming `provider` moves it onto: its own
   * engine, which never changes, and the credential the switch stores for that slug (a retired name is
   * its key; the built-in `dsh` is the default DeepSeek key). The revive already judged the switch, so
   * a slug that no longer resolves is compared as it was named.
   */
  private async chosenOnThisSession(
    ownerId: string,
    id: string,
    provider: string,
  ): Promise<{ engine: AgentProvider | null; provider: string }> {
    const session = await this.prisma.session.findFirst({
      where: { id, ownerId },
      select: { engine: true, provider: true, providerBuiltin: true, ownerId: true },
    });
    const engine = session ? await sessionEngine(this.prisma, session) : null;
    return { engine, provider: await switchTargetSlug(this.engineProviderDeps(), ownerId, provider) };
  }

  /**
   * What the engine/provider resolution reads with (providers/engine-provider.ts): the database — this
   * service's, or the caller's transaction — and the account-pool refusal every door gives a pool that
   * can take no session.
   */
  engineProviderDeps(db: Prisma.TransactionClient = this.prisma): EngineProviderDeps {
    return { db, poolRefusal: (ownerId, slug, client) => this.accountPoolRefusal(ownerId, slug, client) };
  }

  /**
   * What continuing `session` on `dto.engine` would write, or null when that is the engine it runs on already (a replay
   * of a switch that went through is one). The target passes what a new session on this runner passes, and one that
   * could not start now is refused rather than queued: the person is leaving an engine that cannot run.
   */
  private async prepareEngineSwitch(
    session: Session,
    dto: Pick<SessionResumeDto, 'engine' | 'provider' | 'model' | 'account' | 'permissionMode' | 'effort'>,
  ): Promise<EngineSwitch | null> {
    const engine = requestedEngine(dto.engine);
    if (!engine || !dto.provider) {
      throw new BadRequestException('switchEngine needs the engine and the provider to continue on');
    }
    const from = await sessionEngine(this.prisma, session);
    if (!from) throw sessionEngineUnknown();
    if (from === engine) return null;
    const runnerId = session.assignedRunnerId;
    const runner = runnerId && await this.prisma.runner.findUnique({
      where: { id: runnerId }, select: { name: true, displayName: true, capabilities: true },
    });
    assertMaySwitchEngine(session, await this.coordinatesProject(this.prisma, session.id), runner || null);
    const workspace = session.workspaceId && await this.prisma.workspace.findUnique({
      where: { id: session.workspaceId },
      select: { env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true },
    });
    if (dto.account !== undefined && dto.account !== AUTOMATIC_ACCOUNT && !isAccountEngine(dto.provider)) {
      throw new BadRequestException('an account goes with an engine signed in on the runner');
    }
    const account = dto.account !== undefined && dto.account !== AUTOMATIC_ACCOUNT && isAccountEngine(dto.provider)
      ? { [ACCOUNT_CHOICE[dto.provider]]: dto.account } : {};
    const start = await resolveSessionMachineStart(this.prisma, this.engineProviderDeps(), {
      ownerId: session.ownerId,
      requestedById: session.requestedById,
      dto: {
        engine, provider: dto.provider, model: dto.model, ...account,
        permissionMode: dto.permissionMode ?? session.permissionMode ?? undefined,
        effort: dto.effort ?? session.effort ?? undefined,
      } as CreateSessionDto,
      workspace: workspace || undefined,
      freeTrial: null,
    }, runnerId!);
    // Orbit's own models are chosen for a new session, never as the way on from a limit (docs/orbit-models-design.md §7).
    if (start.columns.provider === ORBIT_MODELS_PROVIDER_SLUG) {
      throw engineSwitchRefused('ENGINE_SWITCH_TARGET_UNAVAILABLE', "A session can't continue on Orbit's models. Start a new session to use them.");
    }
    if (start.pass !== 1) throw engineSwitchRefused('ENGINE_SWITCH_TARGET_UNAVAILABLE', start.reason);
    const { engine: _engine, provider, providerBuiltin, model, permissionMode, effort, freeTrial: _trial, ...accounts } = start.columns;
    return {
      from, runnerId: runnerId!, accounts,
      permissionMode: permissionMode ?? session.permissionMode, effort: effort || null,
      next: {
        engine, recordsEngine: true, provider, providerBuiltin, credential: null, customRow: null, changed: true,
        model, keepsModel: false,
      },
    };
  }

  private async coordinatesProject(db: Prisma.TransactionClient, sessionId: string): Promise<boolean> {
    return !!(await db.project.findFirst({ where: { coordinatorSessionId: sessionId }, select: { id: true } }));
  }

  /** prepareEngineSwitch's own conditions, asked again of the row the switch is about to write. */
  private async assertEngineSwitchStands(
    tx: Prisma.TransactionClient,
    session: Session & { assignedRunner: { capabilities: string[] } | null },
    prepared: EngineSwitch,
  ): Promise<void> {
    const runner = session.assignedRunner && { name: 'the runner', displayName: null, capabilities: session.assignedRunner.capabilities };
    assertMaySwitchEngine(session, await this.coordinatesProject(tx, session.id), runner);
    if (session.assignedRunnerId !== prepared.runnerId || await sessionEngine(tx, session) !== prepared.from) {
      throw engineSwitchRefused('ENGINE_SWITCH_CHANGED', 'The session changed while it was being switched. Try again.');
    }
  }

  /** ENGINE_IMMUTABLE for a request naming an engine other than the one `session` runs on. */
  private async assertSameEngine(
    db: Prisma.TransactionClient,
    session: SessionEngineFacts,
    engine: unknown,
  ): Promise<void> {
    const named = requestedEngine(engine);
    if (!named) return;
    const runsOn = await sessionEngine(db, session);
    if (runsOn && runsOn !== named) throw engineImmutable(runsOn, named);
  }

  /** accountPoolRefusal, as the 400 this service's own doors answer with. */
  private async assertUsablePool(ownerId: string, slug: string, db?: Prisma.TransactionClient): Promise<void> {
    const refusal = await this.accountPoolRefusal(ownerId, slug, db);
    if (refusal) throw new BadRequestException(refusal);
  }

  /**
   * Resolve a requested provider change against the one a session is already on.
   *
   * A switch re-points the session at another identity — a second account with the same vendor,
   * or a different endpoint — without moving it to another CLI. The runtime has to match on both
   * sides: the transcript, the resume id and the wire protocol all belong to the CLI that started
   * the session, so claude→codex is not a setting but a different session. Same runtime,
   * different credentials IS a setting — the engine re-spawns with the new environment and
   * --resume, and the conversation carries over.
   *
   * `keepsModel` answers the other half. Each provider owns its model space: a vendor whose own
   * CLI reports the models (Anthropic on claude, OpenAI on codex) shares one space with the
   * built-in engine, so the session keeps the model it is running; a provider that maintains its
   * own list keeps it only when that list has it. False means the caller must let the model
   * re-resolve against the new provider rather than carry an id it does not serve.
   *
   * Caller holds the Session row lock — both call sites (updateConfig, resume) decide and persist
   * under it, so a concurrent switch cannot interleave with a model write.
   */
  /**
   * Which of its runner's accounts a session moving onto the built-in Codex or Claude engine runs on
   * there — the live switch (updateConfig) and the revive (resume) alike. The Provider menu lists each
   * engine's accounts under it, as the New Session picker does, so a switch can name one:
   *
   * - `automatic`: the account Automatic picks, unpinned — where the workspace leaves it to Orbit.
   * - an account id: that one, pinned, as picking it in the menu of a session already there does
   *   (switchAccount) — refused when the runner does not report it, it is signed out, or the runner
   *   cannot carry the conversation there.
   * - omitted: Automatic's pick, unless the session is pinned to one of that engine's accounts. Left
   *   to follow its workspace instead, a session moved off an API key onto Claude ran on Default
   *   whatever Default had left — straight into a spent weekly window while two accounts had room.
   *
   * The columns to write; empty when the switch lands on no such engine, or nothing moves.
   */
  private async accountOnProviderSwitch(
    tx: Prisma.TransactionClient,
    id: string,
    next: ResolvedProviderSwitch,
    account: string | undefined,
  ): Promise<AccountSwitchWrite> {
    const engine: AccountEngine | null =
      next.changed && next.providerBuiltin && isAccountEngine(next.provider) ? next.provider : null;
    if (account !== undefined && !engine) {
      throw new BadRequestException(
        "an account goes with a switch onto the built-in Codex, Claude, Antigravity, Kimi or Cursor CLI engine — a session already there moves with PATCH /sessions/:id/account",
      );
    }
    if (!engine) return {};
    if (account !== undefined && account !== AUTOMATIC_ACCOUNT && !ACCOUNT_ID_PATTERN.test(account)) {
      throw new BadRequestException('account must be "automatic", "default" or the id of one of the runner\'s accounts');
    }
    const session = await tx.session.findUniqueOrThrow({
      where: { id },
      select: {
        ownerId: true,
        requestedById: true,
        assignedRunnerId: true,
        model: true,
        numTurns: true,
        codexAccountPinned: true,
        claudeAccountPinned: true,
        antigravityAccountPinned: true,
        kimiAccountPinned: true,
        cursorAccountPinned: true,
        workspace: {
          select: {
            env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
          },
        },
        assignedRunner: {
          select: { engines: true, accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true, runtimeDefaultModels: true, modelCatalog: true, ...RUNNER_LOGINS },
        },
      },
    });
    const write = (to: string, pinned: boolean): AccountSwitchWrite =>
      ({ [ACCOUNT_CHOICE[engine]]: to, [ACCOUNT_PINNED[engine]]: pinned });
    const runner = session.assignedRunner && loginsFor(session.assignedRunner, session);
    if (account === undefined || account === AUTOMATIC_ACCOUNT) {
      if (account === AUTOMATIC_ACCOUNT && !workspaceLeavesAccountToOrbit(engine, session.workspace, runner)) {
        throw new BadRequestException("this session's workspace decides its account");
      }
      const pinned = session[ACCOUNT_PINNED[engine]];
      if (account === undefined && pinned) return {};
      const now = new Date();
      // Automatic's pick passes over an account that account health takes out (§7.6).
      const assignedRunner = runner && await withAccountHealth(this.prisma, session.ownerId, session.assignedRunnerId, runner, now);
      const to = automaticAccountOnSwitch(
        { ...session, assignedRunner }, engine, now, runModelOn(engine, next.model ?? (next.keepsModel ? session.model : null), runner),
      );
      if (to) return write(to, false);
      // Asked for by name, Automatic unpins even when it has nowhere to move the session yet.
      if (account === AUTOMATIC_ACCOUNT) return { [ACCOUNT_PINNED[engine]]: false };
      return {};
    }
    // As Orbit uses them: a Default its owner removed from Orbit is no account to switch to.
    const row = (runner ? usedRunnerEngines({ ...runner, accountNames: null }) : null)
      ?.find((entry) => entry.engine === engine)
      ?.accounts?.find((entry) => entry.id === account);
    if (!runner || !row) throw new BadRequestException("that account is not one this session's runner reports");
    if (row.auth === 'no') throw new ConflictException("that account is signed out on this session's runner");
    if (runnerAccountPausedUntil(runner.accountPauses, engine, account)) {
      throw new ConflictException('That account is paused — resume it before switching');
    }
    if (session.numTurns > 0 && !runnerCarriesAccounts(runner, engine)) {
      throw new ConflictException(
        "this session's runner cannot move a conversation to another account yet — it updates itself when no turn is running",
      );
    }
    return write(account, true);
  }

  private async resolveProviderSwitch(
    tx: Prisma.TransactionClient,
    session: {
      ownerId: string;
      provider: string;
      providerBuiltin: boolean;
      engine: string | null;
      model: string | null;
      runtimeSessionId: string | null;
    },
    request: { engine?: unknown; provider?: string; model?: string | null },
  ): Promise<ResolvedProviderSwitch> {
    // The engine never moves; the credential may, to one that engine runs (engine-provider.ts, §3.5).
    const next = await resolveSessionSwitch(this.engineProviderDeps(tx), session, request);
    return {
      ...next,
      // DeepSeek Harness reads its models from its own runtime catalogue on whatever DeepSeek key it
      // spends, so a session moving between keys keeps its model; elsewhere a key with its own list
      // keeps it only when that list has it.
      keepsModel:
        !next.changed ||
        next.engine === AgentProvider.DSH ||
        !next.customRow ||
        ownsModel(next.customRow, session.model ?? ''),
    };
  }

  /**
   * Change the model / permission mode / effort / fast mode / provider of an already-started
   * session.
   *
   * The new values are persisted and a control turn is queued for the live runtime, and which
   * turn that is depends on what moved. The provider is spawn-only: the process was built with
   * its environment, so a `reload` — tear down, re-spawn with --resume and the new flags, full
   * context kept — is the only way to change it, and the inbox holds that turn until no message
   * is in flight so it cannot abort a running turn. Claude's fast mode is spawn-only for the same
   * kind of reason in a different place: Claude Code has no `--fast` and reads `fastMode` out of the
   * settings file its process was built with, exactly once, so a control frame asking for it is
   * answered `success` and changes nothing (measured — runner-go/claude_fastmode_requestbody_test.go).
   * Codex's fast lane is a per-request service tier and needs no such thing, but every Codex field
   * already rides the reload (see `acceptsLiveConfig`), so it lands on the next turn all the same.
   * Model, permission mode and effort are not spawn-only: a resident engine can be told about all
   * three, so they travel as `setconfig`, which the inbox hands over mid-turn. A PATCH that moves
   * both halves queues both, setconfig first — unless the provider switch re-resolves the model,
   * which is the one value a process still on the old endpoint cannot be told (see
   * `modelCrossesProvider` below).
   *
   * Telling one requires a runtime with a control protocol to hear it, which is claude alone;
   * for the ACP and one-shot runtimes the whole config rides the reload, exactly as it always
   * did — see `acceptsLiveConfig` below.
   *
   * A not-yet-claimed (PENDING) session needs neither: the claim reads the new values.
   *
   * `credential` is the user door's. A personal access token may not change the permission mode at
   * all, to any value: a mode that runs without asking would take approvals — which only a login may
   * answer — out of the session's way (docs/personal-access-token-design.md §5). The rest is a token's.
   *
   * The stored `permissionMode` is the owner's intent: only a mode this PATCH names writes it, and never the mode the
   * engine is told. That is the intent as a claim hands it (claimPermissionMode): Auto stays Auto on a model whose
   * catalogue row lists none, since that row is a probe's prediction; the engine says what it settles on and the
   * runner corrects it when it settles lower, as on a claim. Only the substitutions that are not predictions remain —
   * Bypass on a root runner, a scheduled run on Claude Code, and DeepSeek Harness's and Cursor's refusals — and each is
   * logged and carried on the control turn, whose acknowledgement records it with the actual mode
   * (actual-permission-mode.ts). `origin` says who asked, which the control
   * turns' keys carry (configTurnKey) so the actual-mode change they cause names it: the owner (with `senderClient`,
   * the app the request came from, on the turn's own columns), or Orbit itself.
   */
  async updateConfig(
    ownerId: string,
    id: string,
    dto: SessionConfigDto,
    credential?: AuthCredential,
    by: { origin: ConfigChangeOrigin; senderClient?: TurnSenderClient; senderSessionId?: string } = { origin: 'OWNER' },
  ) {
    // Model, permission mode, effort, provider and account are all engine-path settings (§2.9 LS6).
    await this.assertEngineSession(ownerId, id);
    refuseOwnerFieldsToToken(credential, { permissionMode: dto.permissionMode });
    if (
      dto.model === undefined &&
      dto.permissionMode === undefined &&
      dto.effort === undefined &&
      dto.fastMode === undefined &&
      dto.provider === undefined &&
      dto.account === undefined
    ) {
      // An engine alone changes nothing — a session's engine never does — and naming another is said so.
      if (dto.engine !== undefined) {
        const session = await this.prisma.session.findFirst({
          where: { id, ownerId },
          select: { engine: true, provider: true, providerBuiltin: true, ownerId: true },
        });
        if (!session) throw new NotFoundException('session not found');
        await this.assertSameEngine(this.prisma, session, dto.engine);
      }
      throw new BadRequestException('nothing to update');
    }
    // Retried whole: a locked re-read decides what the new config may be, and the inbox nudge
    // below happens once, after commit — as does the substitution's log line, set by the attempt that committed.
    let substitutionLine: string | null = null;
    const queuedControlTurn = await withTransactionRetry(this.prisma, async (tx) => {
      // Serialize config patches with each other and with claim/end transitions. The effective
      // model/mode pair must be derived from the latest row: two concurrent partial PATCHes must
      // not restore each other's stale model or leave Auto paired with an unsupported model.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');

      const session = await tx.session.findUniqueOrThrow({
        where: { id },
        include: {
          workspace: true,
          assignedRunner: {
            select: {
              runtimeDefaultModels: true, modelCatalog: true, runsAsRoot: true, engines: true, defaultRemoved: true,
              accountPauses: true, planUsage: true, capabilities: true, capabilitiesReportedAt: true,
            },
          },
          // The account-level permission default, which replaced the per-workspace one.
          ...WORK_PREFERENCES,
          // A scheduled run's level, which holds its Claude engine in Auto (claimPermissionMode).
          scheduleRun: { select: { accessLevel: true, trigger: true, schedule: { select: { accessLevel: true } } } },
        },
      });
      if (isReleased(session)) {
        throw new ConflictException('the session has ended');
      }
      const next = await this.resolveProviderSwitch(tx, session, {
        engine: dto.engine,
        provider: dto.provider,
        model: dto.model,
      });
      // D5: a Cursor CLI session that has talked moves to another key, or between a key and the runner's
      // sign-in, only on a runner that carries its conversation there — none does yet.
      if (next.changed && next.engine === AgentProvider.CURSOR) {
        const refusal = cursorMoveRefusal(session, session.assignedRunner);
        if (refusal) throw new ConflictException(refusal);
      }
      const accounts = await this.accountOnProviderSwitch(tx, id, next, dto.account);
      const poolRuntime = next.credential?.kind === 'pool' ? next.credential.engine : null;
      // Resolved on the session's own engine: the switch moved the credential, not the CLI.
      const exec = resolveProviderExec({
        engine: next.engine,
        declaredProvider: poolRuntime ?? next.provider,
        declaredProviderBuiltin: poolRuntime ? true : next.providerBuiltin,
        customRow: next.customRow,
        // A model naming a configured key is refused here, with its reason, when the key cannot run.
        openCodeKeys:
          next.provider === AgentProvider.OPENCODE && openCodeKeyOf(next.model ?? session.model)
            ? await openCodeKeyRows(tx, ownerId)
            : undefined,
        sessionModel: next.model ?? (next.keepsModel ? session.model : null),
        usesRuntimeDefaultModel: session.usesRuntimeDefaultModel,
        runtimeDefaultModels: session.assignedRunner?.runtimeDefaultModels,
        workspaceModel: session.workspace?.model,
        modelCatalog: session.assignedRunner?.modelCatalog,
        workspaceEnv: session.workspace?.env as Record<string, string> | null,
        codexAccount: accounts.codexAccount ?? session.codexAccount ?? session.workspace?.codexAccount,
        claudeAccount: accounts.claudeAccount ?? session.claudeAccount ?? session.workspace?.claudeAccount,
        antigravityAccount:
          accounts.antigravityAccount ?? session.antigravityAccount ?? session.workspace?.antigravityAccount,
        kimiAccount: accounts.kimiAccount ?? session.kimiAccount ?? session.workspace?.kimiAccount,
        cursorAccount: accounts.cursorAccount ?? session.cursorAccount ?? session.workspace?.cursorAccount,
        // Read for the model and what it takes, never for the environment: whose login runs it is dispatch's to say.
        runner: session.assignedRunner && everyLogin(session.assignedRunner),
      });
      if (exec.provider === AgentProvider.DSH && (!session.assignedRunner?.capabilitiesReportedAt ||
        !session.assignedRunner.capabilities?.includes('provider:dsh'))) {
        throw new ConflictException(DSH_RUNNER_UPGRADE_ERROR);
      }
      if (exec.provider === AgentProvider.GROK && (!session.assignedRunner?.capabilitiesReportedAt ||
          !session.assignedRunner.capabilities?.includes('provider:grok'))) {
        throw new ConflictException(GROK_RUNNER_UPGRADE_ERROR);
      }
      if (exec.provider === AgentProvider.PI && (!session.assignedRunner?.capabilitiesReportedAt ||
          !session.assignedRunner.capabilities?.includes('provider:pi'))) {
        throw new ConflictException(PI_RUNNER_UPGRADE_ERROR);
      }
      if (exec.provider === AgentProvider.CURSOR && (!session.assignedRunner?.capabilitiesReportedAt ||
        !session.assignedRunner.capabilities?.includes('provider:cursor'))) {
        throw new ConflictException(cursorRunnerRefusal(session.assignedRunner));
      }
      const requestedPermissionMode =
        (dto.permissionMode as PermissionMode | undefined) ??
        resolvePermissionMode(session.permissionMode, preferencesHolderOf(session));
      // What the engine is told; the row keeps requestedPermissionMode, the intent. As a claim hands it: the intent, but
      // for the substitutions that are not predictions (claim-permission-mode.ts), each logged here and carried on the
      // control turn for the mode change it causes. A model whose catalogue row lists no Auto is told Auto all the same.
      const handed = claimPermissionMode(
        exec.provider,
        requestedPermissionMode,
        runAccessLevel(session.scheduleRun),
        session.assignedRunner?.runsAsRoot,
        runTrigger(session.scheduleRun),
      );
      const normalizedPermissionMode = handed.mode;
      substitutionLine = handed.substitution
        ? claimPermissionModeLogLine({
          sessionId: id,
          path: 'CONFIG_CHANGE',
          provider: exec.provider,
          model: exec.model,
          mode: normalizedPermissionMode,
          substitution: handed.substitution,
        })
        : null;
      const normalizedEffort =
        dto.effort !== undefined
          ? normalizeEffortForProvider(exec.provider, dto.effort)
          : undefined;
      // What the engine is told about effort. For a model whose row declares the levels it accepts,
      // the claim spawned it on a level mapped onto that list, so every move that could leave it on
      // one the model refuses — the effort itself, the model, the provider — states the mapped
      // effective effort, and the row keeps the value the person picked. For everything else it is
      // the value stored below, exactly as before.
      const engineEffort =
        exec.reasoningLevels &&
        (dto.effort !== undefined || next.changed || exec.model !== session.model)
          ? normalizeEffortForRuntimeModel(
              exec.provider,
              dto.effort !== undefined ? normalizedEffort : (session.effort ?? session.workspace?.effort),
              exec.model,
              undefined,
              exec.reasoningLevels,
            )
          : normalizedEffort;
      // Clamped here, unlike on create: every part of the question — the runtime this session
      // executes on, the model it is being pointed at, and (for Codex) the tiers that model's row
      // in the assigned runner's catalogue advertises — is resolved above, so a PATCH that asks for
      // the fast lane where there is none is answered by storing the truth rather than a setting
      // the engine would drop without saying so.
      const normalizedFastMode =
        dto.fastMode !== undefined
          ? dto.fastMode === true &&
            fastModeAvailable(
              exec.provider,
              exec.model,
              session.assignedRunner?.modelCatalog as RunnerModelCatalog | null,
            )
          : undefined;
      await tx.session.update({
        where: { id },
        data: {
          lastTurnAt: new Date(), // reset the idle clock so the reaper won't tear down mid-reload
          // The model as resolved, and the mode as INTENDED: an inherited account default is snapshotted as
          // before, but a model with no Auto never writes Default over it. What the engine runs in is
          // session.actualPermissionMode, recorded when the engine takes the change.
          model: exec.model,
          // Moved off the free models, onto the owner's own: no trial any more, and the workspace default follows it.
          ...(session.freeTrial && !isOpenCodeFreeModelId(exec.model) ? { freeTrial: false } : {}),
          permissionMode: requestedPermissionMode,
          ...(dto.effort !== undefined ? { effort: normalizedEffort } : {}),
          ...(normalizedFastMode !== undefined ? { fastMode: normalizedFastMode } : {}),
          // Its engine recorded before its credential moves, so nothing derives it from the new one.
          ...(next.recordsEngine ? { engine: next.engine } : {}),
          ...(next.changed
            ? { provider: next.provider, providerBuiltin: next.providerBuiltin }
            : {}),
          ...accounts,
        },
      });

      if (turnStateOf(session) === 'QUEUED') return false;
      // A claim marks the row RUNNING before buildSession lazily seeds the opening prompt. A
      // config PATCH in that small window must seed it first; otherwise the control turn would
      // become the first turn and the claim path could mistake it for the opening message.
      if (session.numTurns === 0) await this.ensurePromptSeeded(tx, session);
      // Whether there is anything to say the new config TO. `setconfig` is a stream-json
      // control_request, and claude is the only runtime spoken to that way: codex and kimi are
      // driven over ACP/JSON-RPC, opencode runs one process per turn, antigravity's stream-json
      // input takes nothing but user messages (agy exits on a control_request, contract §1.1), and
      // none of their session loops has an arm for the kind — one filed there is acked on delivery
      // and applied by nobody, which is worse than the wait this split removed. For them the live
      // half stays what it always was: part of the re-spawn, effort included.
      //
      // Asked of the RUNTIME, the way deliverSteer asks its own question, and read off
      // `resolveProviderExec` — whose `provider` IS that runtime (the session's engine), resolved after
      // the switch above. A configured (BYOK) slug is its owner's word and says nothing about
      // the CLI underneath; judged by the slug, the borrowers of the claude runtime would be the
      // ones losing the frame.
      const acceptsLiveConfig = exec.provider === AgentProvider.CLAUDE;
      const effortMoved = dto.effort !== undefined && normalizedEffort !== session.effort;
      const fastModeMoved =
        normalizedFastMode !== undefined && normalizedFastMode !== session.fastMode;
      // Which half of the config actually moved decides what is queued. The provider is
      // spawn-only — a process's environment is decided when it is built, so the only way to
      // change it is to build another one, and that is what `reload` is. Model, permission mode
      // and effort are not: a resident engine can be told about each, so they go out as
      // `setconfig`, which the inbox hands over mid-turn instead of holding until the running
      // turn ends. Effort joined them on measured behaviour, not on principle — an
      // apply_flag_settings frame moves the effort of the API calls the RUNNING turn goes on to
      // make (runner-go/claude_setconfig.go), which is the whole reason it stopped being worth a
      // re-spawn. Claude's fast mode went the other way on the same evidence: the frame is
      // accepted, answered `success`, and every later request in the turn still goes out without it
      // — so it joins the provider on the spawn-only side even on the runtime that HAS a control
      // channel. (On Codex `acceptsLiveConfig` is false, so this term changes nothing there.)
      const respawns = !acceptsLiveConfig || next.changed || fastModeMoved;
      // The key an OpenCode model names lives in the process environment (resolveProviderExec).
      const openCodeKeyMoved =
        exec.provider === AgentProvider.OPENCODE &&
        openCodeKeyOf(exec.model)?.slug !== openCodeKeyOf(session.model)?.slug;
      // A switch that re-resolves the MODEL must not be said to the running engine, whatever else
      // moved beside it. Every value on this PATCH was resolved against the provider the session
      // is moving TO, while the process a control frame reaches is still talking to the one it is
      // moving FROM — and the CLI answers for the endpoint it is configured against, not for a
      // model some other provider serves. Measured 2026-09-16 on a live claude session
      // (anthropic-2 / claude-opus-5) moved to deepseek: the model frame was refused (`Model
      // 'deepseek-flash' not found`), the runner took the re-spawn its refusal path promises —
      // applying the committed config to job.Agent, but taking its environment from the reload
      // turn, which the inbox had not delivered yet — and the engine came up as deepseek-flash
      // against the ANTHROPIC endpoint. The resumed turn died on that endpoint's 404 ("There's an
      // issue with the selected model (deepseek-flash)"), the session's run failed, and the switch
      // the person asked for was left not in effect. `next.changed` queues the reload regardless,
      // and the reload carries model, permission mode and effort, so nothing is lost by leaving
      // all three to it.
      const modelCrossesProvider = next.changed && exec.model !== session.model;
      // …and the control frame goes whenever the live half moved. A PATCH that moved nothing at
      // all still sends one rather than falling silent: re-stating the committed pair is what
      // this kind costs, and it is cheaper than the reload that used to be sent here.
      const setsLiveConfig =
        acceptsLiveConfig &&
        !modelCrossesProvider &&
        (!respawns ||
          exec.model !== session.model ||
          // Against what the engine runs in now: the intent no longer says that.
          normalizedPermissionMode !== (session.actualPermissionMode ?? session.permissionMode) ||
          effortMoved);
      // A session header is attribution only. Keep it only if it names this owner's session.
      const senderSession = by.senderSessionId && UUID_SHAPE.test(by.senderSessionId)
        ? await tx.session.findFirst({
            where: { id: by.senderSessionId, ownerId, deletedAt: null },
            select: { id: true },
          })
        : null;
      const sender = {
        senderClient: by.origin === 'ORBIT' ? 'orbit'
          : credential?.kind === 'PAT' ? 'pat'
          : senderSession ? 'session'
          : 'unknown',
        ...senderClientColumns(by.senderClient),
        senderSessionId: senderSession?.id,
      };
      // Both are enqueued under this same row lock, so their payload is exactly the config
      // committed above. Order matters when both go: the re-spawn re-applies every flag anyway,
      // so putting it last keeps the control frame from being work that is immediately redone.
      if (setsLiveConfig) {
        await this.insertTurnLocked(tx, id, {
          kind: 'setconfig',
          content: JSON.stringify({
            model: exec.model,
            permissionMode: normalizedPermissionMode,
            // Why the mode is not the one asked for, when it is not; the runner reads none of it, and its
            // acknowledgement records it with the mode (recordSetConfigAck). `undefined` is dropped.
            permissionModeSubstitution: handed.substitution ?? undefined,
            // Stated only when this PATCH stated it, unlike the pair above. A session with no
            // effort of its own runs on its WORKSPACE's (the claim resolves `session.effort ??
            // workspace.effort`), so the session's committed value is not what the engine was
            // built with — restating it every time would tell a live engine to drop a workspace
            // default nobody touched. `undefined` is dropped by JSON.stringify, and the runner
            // reads an absent effort as "say nothing about effort". (A model with declared levels
            // is the exception engineEffort makes: there a model change is an effort change too.)
            effort: engineEffort,
          }),
          // Who asked, for the actual-mode change its acknowledgement records (configTurnKey).
          clientTurnId: configTurnKey(by.origin),
          ...sender,
        });
      }
      // `effort: undefined` is omitted by JSON.stringify when it did not change.
      if (respawns) {
        await this.insertTurnLocked(tx, id, {
          kind: 'reload',
          content: JSON.stringify({
            model: exec.model,
            permissionMode: normalizedPermissionMode,
            // As on setconfig: recorded with the mode when the reload is delivered.
            permissionModeSubstitution: handed.substitution ?? undefined,
            effort: engineEffort,
            // Stated only when this PATCH moved it, like `effort` and for the same reason: the
            // runner reads an absent `fastMode` as "say nothing about fast mode" and keeps what
            // the process it is replacing was running with.
            fastMode: fastModeMoved ? normalizedFastMode : undefined,
            // The identity only. It tells the runner its process environment is stale — the
            // credential behind it is resolved when the inbox delivers this turn, so a decrypted
            // provider key never lands in conversation_turn.
            // An OpenCode session moving between keys (or onto its machine's own config) needs a new
            // OPENCODE_CONFIG_CONTENT just as a provider switch does, so it names its provider too.
            provider: next.changed || openCodeKeyMoved ? next.provider : undefined,
          }),
          // Who asked, as on setconfig: its delivery records the mode it re-spawns the engine in.
          clientTurnId: configTurnKey(by.origin),
          ...sender,
        });
      }
      return true;
    }, loggedRetry(this.logger, 'sessions.updateConfig'));
    if (queuedControlTurn && substitutionLine) this.logger.log(substitutionLine);
    if (queuedControlTurn) this.realtime.notifyInbox(id);
    return { ok: true };
  }

  /**
   * Which of its runner's accounts a session on the built-in Codex or Claude engine runs on, picked in
   * the composer's Provider menu. An account the runner reports pins the session to it — its usage
   * limit then waits for the reset. `automatic` leaves it to Orbit: the session stays where it is until
   * that account's limit stops it, and moves then — or at once, when the account it is on is spent
   * already and another has room.
   *
   * A move is spawn-only, as a provider is: the account IS the engine's environment. On a live session
   * a `reload` naming the engine re-spawns it on the new account once no turn is in flight, and the
   * runner carries the conversation across (CODEX_ACCOUNT_MOVE_V1, CLAUDE_ACCOUNT_MOVE_V1); a runner
   * that declares neither is refused the move, since it would resume where the conversation is. A
   * Cursor CLI session is refused only once it has talked (cursorMoveRefusal): before that it has no
   * conversation to carry. An ended or unclaimed one just stores it, for the claim that runs it next —
   * at once, if it was waiting out the old account's reset. The next engine start says so in the
   * transcript.
   */
  async switchAccount(ownerId: string, id: string, account: unknown, senderClient?: TurnSenderClient) {
    // Switching the runner account a session runs on is an engine door (§2.9 LS6).
    await this.assertEngineSession(ownerId, id);
    if (typeof account !== 'string' || (account !== AUTOMATIC_ACCOUNT && !ACCOUNT_ID_PATTERN.test(account))) {
      throw new BadRequestException('account must be "automatic", "default" or the id of one of the runner\'s accounts');
    }
    const reload = await withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findUniqueOrThrow({
        where: { id },
        select: {
          // For isHeldPastClaim (common/session-release.ts).
          ...TURN_STATE_SELECT,
          engine: true,
          provider: true,
          providerBuiltin: true,
          model: true,
          retryAt: true,
          // Whether a Cursor CLI session has a conversation to carry (cursorMoveRefusal).
          numTurns: true,
          runtimeSessionId: true,
          engineTurnActive: true,
          codexAccount: true,
          codexAccountPinned: true,
          claudeAccount: true,
          claudeAccountPinned: true,
          antigravityAccount: true,
          antigravityAccountPinned: true,
          kimiAccount: true,
          kimiAccountPinned: true,
          cursorAccount: true,
          cursorAccountPinned: true,
          workspace: {
            select: {
              env: true, model: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
            },
          },
          assignedRunnerId: true,
          ownerId: true,
          requestedById: true,
          assignedRunner: {
            select: {
              engines: true, accountNames: true, accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true, ...RUNNER_LOGINS,
            },
          },
        },
      });
      // An engine's accounts are its sign-ins on the runner: only a session whose credential IS that
      // sign-in — the engine's own slug, on the engine it names — runs on one of them.
      const engine: AccountEngine | null = isAccountEngine(session.provider) ? session.provider : null;
      if (
        !engine ||
        !isBuiltinProvider(session.provider, session.providerBuiltin) ||
        (recordedEngine(session.engine) ?? engine) !== engine ||
        !session.assignedRunner
      ) {
        throw new BadRequestException(
          "only a session on the built-in Codex, Claude, Antigravity, Kimi or Cursor CLI engine runs on one of its runner's accounts",
        );
      }
      const runner = loginsFor(session.assignedRunner, session);
      const column = ACCOUNT_CHOICE[engine];
      const choice = { [column]: session[column] ?? session.workspace?.[column] };
      // Where it is by the runner's report alone, so a session still on a Default its owner removed from
      // Orbit, or on no login of its requester's, is seen to leave it.
      const env = withoutLoginFolders(session.workspace?.env as Record<string, string> | null, runner);
      const current = reportedRunAccount(engine, env, choice, runner.engines);
      if (!current) throw new BadRequestException("this session spends a key of its own, not one of its runner's accounts");
      // As Orbit uses them: a Default its owner removed is no account to pick or to move to.
      const accounts = usedRunnerEngines(runner)?.find((entry) => entry.engine === engine)?.accounts;
      // Antigravity's quota travels with its engine health, and is weighed with the rest here.
      const usage = withEnginePlanUsage(runner.planUsage as PlanUsage | null, sanitizeRunnerEngines(runner.engines));
      const now = new Date();
      let to = current;
      let pinned = true;
      let notice: string | null = null;
      if (account === AUTOMATIC_ACCOUNT) {
        if (!workspaceLeavesAccountToOrbit(engine, session.workspace, runner)) {
          throw new BadRequestException("this session's workspace decides its account");
        }
        pinned = false;
        // What account health says of the runner's accounts: Automatic passes over one it takes out as it
        // passes over a paused one, and leaves one it is on (§7.6).
        const healthy = await withAccountHealth(this.prisma, ownerId, session.assignedRunnerId, runner, now);
        const model = session.model ?? session.workspace?.model;
        // Off a Default its owner removed from Orbit, to the account Automatic picks among those left.
        const offDefault = current === DEFAULT_ACCOUNT ? remainingAccount(engine, healthy, now, model) : null;
        const paused = runnerAccountPausedUntil(runner.accountPauses, engine, current, now) !== null;
        const block = paused ? null : accountBlockOn(engine, healthy, current, now);
        const spent = paused || block !== null
          || planUsageBlockedUntil(usage, engine, now, current, model) != null;
        // Each with its pause, and an account health takes out read as paused (accountsOn).
        const roomier = !offDefault && spent ? accountToMoveTo(engine, accountsOn(engine, healthy, now), usage, now, current, { model }) : null;
        if (offDefault) {
          to = offDefault.id;
          notice = accountSwitchNotice(engine, { from: current, to, defaultRemoved: true, first: !!runner.noLoginFor }, runner);
        } else if (roomier) {
          to = roomier;
          notice = accountSwitchNotice(engine, {
            from: current, to, ...(paused ? { paused: true } : block ? { blocked: block.reason } : {}),
          }, runner);
        }
      } else {
        const row = accounts?.find((entry) => entry.id === account);
        if (!row) throw new BadRequestException("that account is not one this session's runner reports");
        if (row.auth === 'no') throw new ConflictException("that account is signed out on this session's runner");
        if (runnerAccountPausedUntil(runner.accountPauses, engine, account, now)) {
          throw new ConflictException('That account is paused — resume it before switching');
        }
        to = account;
        if (to !== current) notice = `Switched to ${accountLabel(engine, to, runner)}`;
      }
      const moves = to !== current;
      // A Cursor CLI session that has not talked has no conversation to carry, so it moves on any runner;
      // one that has, only on a runner that carries it (D5).
      const cursorRefusal = moves && engine === AgentProvider.CURSOR ? cursorMoveRefusal(session, runner) : null;
      if (cursorRefusal) throw new ConflictException(cursorRefusal);
      if (moves && engine !== AgentProvider.CURSOR && !runnerCarriesAccounts(runner, engine)) {
        throw new ConflictException(
          "this session's runner cannot move a conversation to another account yet — it updates itself when no turn is running",
        );
      }
      const live = isHeldPastClaim(session);
      await tx.session.update({
        where: { id },
        data: {
          [column]: to,
          [ACCOUNT_PINNED[engine]]: pinned,
          ...(notice ? { poolSwitchNotice: notice } : {}),
          // A session waiting out the old account's reset goes now, on the one with room.
          ...(moves && session.retryAt && session.retryAt > now ? { retryAt: now } : {}),
        },
      });
      if (!moves || !live) return false;
      await this.insertTurnLocked(tx, id, {
        kind: 'reload',
        content: JSON.stringify({ provider: engine }),
        clientTurnId: randomUUID(),
        senderClient: 'unknown',
        ...senderClientColumns(senderClient),
      });
      return true;
    }, loggedRetry(this.logger, 'sessions.switchAccount'));
    if (reload) this.realtime.notifyInbox(id);
    return { ok: true };
  }

  /**
   * Move the sessions a runner named as keeping account `account` of `engine` from being removed onto
   * another of its accounts — Automatic's pick among the rest (accountInPlaceOf), unpinned — the way
   * switchAccount moves one: a live session gets a `reload`, which re-spawns it there with its
   * conversation carried once no turn is in flight, and the runner can then remove the account.
   *
   * Answers the sessions that cannot leave: no other signed-in account to go to, a runner that cannot
   * carry the conversation, a Cursor CLI conversation that has talked. A session already off the
   * account (moved by an earlier report, its turn still running) or no longer the runner's is not one.
   */
  async moveOffRemovedAccount(
    runnerId: string,
    engine: AccountEngine,
    account: string,
    sessionIds: string[],
  ): Promise<string[]> {
    const stuck: string[] = [];
    for (const id of sessionIds) {
      const outcome = await withTransactionRetry(this.prisma, async (tx) => {
        const locked = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM "session"
          WHERE id = ${id}::uuid AND "assigned_runner_id" = ${runnerId}::uuid
          FOR UPDATE`;
        if (locked.length === 0) return 'gone' as const;
        const session = await tx.session.findUniqueOrThrow({
          where: { id },
          select: {
            // For isHeldPastClaim (common/session-release.ts).
            ...TURN_STATE_SELECT,
            engine: true,
            provider: true,
            providerBuiltin: true,
            retryAt: true,
            numTurns: true,
            runtimeSessionId: true,
            model: true,
            engineTurnActive: true,
            poolSwitchNotice: true,
            ownerId: true,
            requestedById: true,
            codexAccount: true,
            claudeAccount: true,
            antigravityAccount: true,
            kimiAccount: true,
            cursorAccount: true,
            workspace: {
              select: {
                env: true, codexAccount: true, claudeAccount: true, antigravityAccount: true, kimiAccount: true, cursorAccount: true,
              },
            },
            assignedRunner: {
              select: {
                engines: true, accountNames: true, accountPauses: true, defaultRemoved: true, planUsage: true, capabilities: true, ...RUNNER_LOGINS,
              },
            },
          },
        });
        const runner = session.assignedRunner && loginsFor(session.assignedRunner, session);
        if (
          !runner ||
          session.provider !== engine ||
          !isBuiltinProvider(session.provider, session.providerBuiltin) ||
          (recordedEngine(session.engine) ?? engine) !== engine
        ) {
          return 'stuck' as const;
        }
        const column = ACCOUNT_CHOICE[engine];
        const choice = { [column]: session[column] ?? session.workspace?.[column] };
        const env = withoutLoginFolders(session.workspace?.env as Record<string, string> | null, runner);
        if (reportedRunAccount(engine, env, choice, runner.engines) !== account) {
          return 'leaving' as const;
        }
        const now = new Date();
        // Automatic's ranking, with an account that account health takes out passed over as a paused one is (§7.6).
        const to = accountInPlaceOf(engine, await withAccountHealth(this.prisma, session.ownerId, runnerId, runner, now), account, now, session.model);
        if (!to) return 'stuck' as const;
        if (engine === AgentProvider.CURSOR ? cursorMoveRefusal(session, runner) : !runnerCarriesAccounts(runner, engine)) {
          return 'stuck' as const;
        }
        await tx.session.update({
          where: { id },
          data: {
            [column]: to,
            [ACCOUNT_PINNED[engine]]: false,
            ...(session.poolSwitchNotice
              ? {}
              : { poolSwitchNotice: accountSwitchNotice(engine, { from: account, to, removed: true }, runner) }),
            ...(session.retryAt && session.retryAt > now ? { retryAt: now } : {}),
          },
        });
        // An ended or unclaimed session just stores it, for the claim that runs it next.
        if (!isHeldPastClaim(session)) return 'leaving' as const;
        await this.insertTurnLocked(tx, id, {
          kind: 'reload',
          content: JSON.stringify({ provider: engine }),
          clientTurnId: randomUUID(),
          senderClient: 'orbit',
        });
        return 'reloaded' as const;
      }, loggedRetry(this.logger, 'sessions.moveOffRemovedAccount'));
      if (outcome === 'stuck') stuck.push(id);
      if (outcome === 'reloaded') this.realtime.notifyInbox(id);
    }
    return stuck;
  }

  /**
   * Apply a finished Set as default swap of Claude accounts on a runner (docs/claude-default-swap-contract.md §5): in one
   * transaction, every record Orbit keys by the two account ids follows its account (swapClaudeAccountRecords), and
   * each live session on either account is given a reload, so its next turn starts in its account's new folder. The
   * former Default is named by `formerDefaultEmail`, the runner's `now.accountEmail`, until the owner renames it. After
   * the commit, each is hinted, which delivers what the swap held. Null when the swap is not the pending one.
   */
  async applyClaudeAccountSwap(
    runnerId: string,
    added: string,
    attempt: Date,
    formerDefaultEmail: string | null = null,
    defaultMoved = true,
  ): Promise<ClaudeAccountSwapApplied | null> {
    const applied = await withTransactionRetry(
      this.prisma,
      (tx) => swapClaudeAccountRecords(tx, runnerId, added, attempt, async (lockTx, ids) => {
        await lockTx.$queryRaw`SELECT id FROM "session" WHERE id = ANY(${ids}::uuid[]) ORDER BY id FOR UPDATE`;
        const content = JSON.stringify({ provider: AgentProvider.CLAUDE });
        for (let i = 0; i < ids.length; i += 1000) {
          const chunk = ids.slice(i, i + 1000);
          const latest = await lockTx.conversationTurn.groupBy({
            by: ['sessionId'],
            where: { sessionId: { in: chunk } },
            _max: { seq: true },
          });
          const maxSeq = new Map(latest.map((row) => [row.sessionId, row._max.seq ?? 0]));
          await lockTx.conversationTurn.createMany({
            data: chunk.map((sessionId) => ({
              sessionId,
              seq: (maxSeq.get(sessionId) ?? 0) + 1,
              kind: 'reload',
              content,
              clientTurnId: randomUUID(),
              status: 'PENDING',
              senderClient: 'orbit',
            })),
          });
        }
      }, formerDefaultEmail, defaultMoved),
      loggedRetry(this.logger, 'sessions.applyClaudeAccountSwap', { transaction: { maxWait: 10_000, timeout: 30_000 } }),
    );
    for (const id of applied?.release ?? []) this.realtime.notifyInbox(id);
    return applied;
  }

  /**
   * Rename a session's display title. Unlike updateConfig this carries no runner side
   * effects and is allowed in any status (a dormant/ended session can still be renamed),
   * so there's no terminal guard and no reload turn.
   */
  /**
   * The session's Settings panel (docs/mocks/session-settings): its own env vars and notification
   * overrides. Owner-only, and open on every session not in Trash — live, Completed or ended alike —
   * because none of it touches the runner: a changed env reaches the engine at its next start
   * (envChangedAt against envAppliedAt says one is owed). Answers the new `settings`.
   */
  async updateSettings(ownerId: string, id: string, body: unknown): Promise<SessionSettings> {
    const write = parseSessionSettingsPatch(body);
    const settings = await withTransactionRetry(this.prisma, async (tx) => {
      // Serialized with other settings patches, so "did env change" is decided on the latest row.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findFirst({
        where: { id, ownerId },
        include: { workspace: { select: { env: true } } },
      });
      if (!session) throw new NotFoundException('session not found');
      if (session.deletedAt) {
        throw new ConflictException('the session is in Trash; restore it before changing its settings');
      }
      // A landing's row belongs to the platform (§2.9 LS6), as for rename and config.
      assertEngineSessionRow(session);
      const data: Prisma.SessionUpdateInput = {};
      if (write.env !== undefined) {
        const next = write.env ?? {};
        if (!sameEnv(stringEnv(session.env), next)) {
          data.env = write.env && Object.keys(write.env).length > 0
            ? (write.env as Prisma.InputJsonValue)
            : Prisma.DbNull;
          data.envChangedAt = new Date();
        }
      }
      if (write.notifyTurnFinished !== undefined) data.notifyTurnFinished = write.notifyTurnFinished;
      if (write.notifyNeedsYou !== undefined) data.notifyNeedsYou = write.notifyNeedsYou;
      if (write.notificationsMuted !== undefined) data.notificationsMuted = write.notificationsMuted;
      const updated = Object.keys(data).length > 0
        ? await tx.session.update({ where: { id }, data })
        : session;
      return sessionSettingsOf(updated, session.workspace?.env, SessionsService.engineLive(updated));
    }, loggedRetry(this.logger, 'sessions.updateSettings'));
    // The owner's other clients and tabs redraw the panel without waiting for a turn, as for rename.
    this.realtime.publishSessionUpdated(id);
    return settings;
  }

  /**
   * The Settings panel's Restart (POST /sessions/:id/restart): reload the live engine so it runs on the
   * session's env as it stands. Queued as a `reload` turn, which the inbox hands out with the env
   * resolved at that moment (RunnerApiController.reloadProviderEnv) and only while no message or shell
   * turn is in flight — so a restart asked for mid-turn happens when that turn ends (`afterTurn`).
   * A reload already queued that will carry the env is the restart: nothing more is queued.
   *
   * An ended engine is refused 409 ENGINE_NOT_RUNNING: there is nothing to reload, and the claim that
   * starts the next one builds it with the env as it is then. So is `person`'s on a member's own runner
   * that does not take their work (assertRunnerTakes).
   */
  async restart(
    ownerId: string, id: string, senderClient?: TurnSenderClient, person: string = ownerId,
  ): Promise<SessionRestartResponse> {
    const { afterTurn, queued } = await withTransactionRetry(this.prisma, async (tx) => {
      // Serialized with the settings PATCH and other restarts, so two restarts cannot both queue one.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      const session = await tx.session.findFirst({ where: { id, ownerId } });
      if (!session) throw new NotFoundException('session not found');
      if (session.deletedAt) {
        throw new ConflictException('the session is in Trash; restore it before restarting it');
      }
      assertEngineSessionRow(session);
      if (!SessionsService.engineLive(session)) {
        throw new ConflictException({
          code: 'ENGINE_NOT_RUNNING',
          message: 'The session has ended, so there is no engine to restart. Its next message starts one with the new env.',
        });
      }
      await this.assertRunnerTakes(tx, session, person);
      const inFlight = await tx.conversationTurn.findFirst({
        where: { sessionId: id, kind: { in: ['message', 'shell'] }, status: 'IN_FLIGHT' },
        select: { id: true },
      });
      const pending = await tx.conversationTurn.findMany({
        where: { sessionId: id, kind: 'reload', status: 'PENDING' },
        select: { id: true, content: true },
      });
      if (pending.some((turn) => reloadCarriesEnv(turn.content))) {
        return { afterTurn: inFlight != null, queued: false };
      }
      await this.insertTurnLocked(tx, id, {
        kind: 'reload',
        content: RESTART_RELOAD_CONTENT,
        clientTurnId: randomUUID(),
        senderClient: 'unknown',
        ...senderClientColumns(senderClient),
      });
      return { afterTurn: inFlight != null, queued: true };
    }, loggedRetry(this.logger, 'sessions.restart'));
    if (queued) this.realtime.notifyInbox(id);
    return { queued: true, afterTurn };
  }

  async rename(ownerId: string, id: string, rawTitle: string) {
    const title = (rawTitle ?? '').trim();
    if (!title) throw new BadRequestException('title must not be empty');
    if (title.length > 200) throw new BadRequestException('title is too long (max 200 chars)');
    const session = await this.prisma.session.findFirst({ where: { id, ownerId } });
    if (!session) throw new NotFoundException('session not found');
    // A landing's title is written by the server (titleManagedByProject); renaming it is an engine
    // door's act (§2.9 LS6).
    assertEngineSessionRow(session);
    // One statement is the ownership boundary: a manual rename and opting out of project-driven
    // synchronization either both land or neither does. Always clear the bit, even when the text
    // happens to equal the project title — equality is not intent and would introduce an ABA bug.
    await this.prisma.session.update({
      where: { id },
      data: { title, titleManagedByProject: false },
    });
    // A rename has no STATUS/TURN_END behind it, so without this the owner's OTHER clients (and
    // other tabs) keep the old title until the session's next turn.
    this.realtime.publishSessionUpdated(id);
    return { ok: true, title };
  }

  /**
   * Announce a title write committed by the Project service. Kept here so callers do not need a
   * second realtime dependency merely to publish the same session.updated nudge as `rename`.
   */
  announceProjectSessionChanged(id: string): void {
    this.realtime.publishSessionUpdated(id);
  }

  /** Stop following a deleted Project without racing a Session that was immediately promoted into
   * another one. Binding paths lock Session before Project, so taking that same Session lock first
   * fences every adopter. The Project check is deliberately a SECOND statement: under READ
   * COMMITTED it receives a fresh snapshot after any adopter we waited for has committed. */
  async releaseProjectTitleManagement(ownerId: string, id: string): Promise<void> {
    await withTransactionRetry(this.prisma, async (tx) => {
      const locked = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "session"
         WHERE "id" = ${id}::uuid
           AND "owner_id" = ${ownerId}::uuid
           AND "title_managed_by_project" = TRUE
         FOR UPDATE`);
      if (locked.length === 0) return;
      const adopted = await tx.project.findFirst({
        where: { coordinatorSessionId: id },
        select: { id: true },
      });
      if (adopted) return;
      await tx.session.updateMany({
        where: { id, ownerId, titleManagedByProject: true },
        data: { titleManagedByProject: false },
      });
    }, loggedRetry(this.logger, 'sessions.releaseProjectTitleManagement'));
  }

  /**
   * Soft-delete a session (moves it to the trash view). No data is removed — the
   * transcript and billing stay; restore brings it back. There is no hard delete.
   * A session that hasn't ended is deleted too: like `complete`, we recycle its runner
   * process first so a live runtime isn't orphaned. Status settles to
   * CANCELLED async while the row already sits in Trash.
   */
  async remove(ownerId: string, id: string) {
    const ended = await this.transitionEnd(ownerId, id, SessionEndReason.DELETED, 'deletedAt');
    // Nobody watches a session in the Trash: its guests' and links' viewer streams end (viewer-stream.service.ts).
    this.realtime.publishViewerRevoked({ sessionId: id });
    this.publishEndIntent(id, ended);
    // Soft-delete is a list-membership change with no STATUS event — signal the control plane.
    this.realtime.publishSessionLifecycleChanged(
      id,
      ended.status,
      ended.endReason,
      ended.lifecycleState,
    );
    await this.returnIfStillWaiting(ownerId, [id]);
    return { ok: true };
  }

  /** Soft-delete a provisional coordinator only if no Project adopted it. The relation check,
   * managed-title release and Trash transition share the Session lock, closing the create→bind
   * race that an ordinary check followed by `remove` would leave open. */
  async discardProjectCoordinatorCandidate(ownerId: string, id: string): Promise<boolean> {
    const ended = await this.transitionEnd(
      ownerId,
      id,
      SessionEndReason.DELETED,
      'deletedAt',
      true,
    );
    if (ended.projectBound) return false;
    this.realtime.publishViewerRevoked({ sessionId: id });
    this.publishEndIntent(id, ended);
    this.realtime.publishSessionLifecycleChanged(
      id,
      ended.status,
      ended.endReason,
      ended.lifecycleState,
    );
    return true;
  }

  /** Bring a Completed or soft-deleted session back to Open. */
  async restore(ownerId: string, id: string) {
    // Retried whole. Restoring something already restored is the same answer on any attempt.
    await withTransactionRetry(this.prisma, async (tx) => {
      // Serialize with purge: if restore wins, purge re-reads an Open row and refuses;
      // if purge wins, this lock query sees no row and restore returns 404.
      const locked = await tx.$queryRaw<Array<{ id: string; sessionKind: string }>>`
        SELECT id, "kind" AS "sessionKind" FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException('session not found');
      assertEngineSessionRow(locked[0]);
      await tx.session.update({
        where: { id },
        data: { completedAt: null, archivedAt: null, deletedAt: null },
      });
    }, loggedRetry(this.logger, 'sessions.restore'));
    // Back in Open — same signal as a brand-new session (the control plane's
    // session.created carries a full summary either way).
    this.realtime.publishSessionCreated(id);
    return { ok: true };
  }

  /** Pin a session to the top of the list (personal ordering; never touches the runner). */
  async pin(ownerId: string, id: string) {
    assertEngineSessionRow(await this.get(ownerId, id)); // ownership check (404s otherwise)
    await this.prisma.session.update({ where: { id }, data: { pinnedAt: new Date() } });
    return { ok: true };
  }

  /**
   * `POST /sessions/:id/run-now` (docs/mocks/queued-run-now): start this session's queued message over its runner's
   * limit, one turn (run-now.ts). The runner is woken at once so its claim takes it.
   */
  async runNow(ownerId: string, id: string, actingSessionId: string | null) {
    refuseRunNowForSession(actingSessionId);
    assertEngineSessionRow(await this.get(ownerId, id)); // ownership check (404s otherwise); a landing is the platform's
    const granted = await this.grantRunNowPass(ownerId, id);
    if (!granted.alreadyPassed) this.realtime.publishSessionUpdated(id);
    this.queue.notifySessionQueued(granted.runnerId);
    return { ok: true, turnId: granted.turnId, alreadyPassed: granted.alreadyPassed };
  }

  /**
   * A new conversation a person opens in the app with a message, on a runner, run or batch with no free slot, starts at
   * once over the limit, as if they had pressed Run now on it: they are waiting on its answer. Whatever Run now would
   * refuse (a free slot, an offline or updating runner, one too old to run over its limit) leaves it queued as before,
   * first in line for the next slot (personWaitingSql). An opening held for its translation is refused at create and
   * asked again when it is released (releaseHeldTurn). Called before the queue is woken, so the claim that wake starts
   * already sees the pass.
   */
  private async startNewSessionOverLimit(ownerId: string, id: string): Promise<void> {
    try {
      await this.grantRunNowPass(ownerId, id);
    } catch (e: unknown) {
      if ((e as { getResponse?: () => { code?: string } })?.getResponse?.()?.code === RUN_NOW_REFUSED) return;
      this.logger.warn(`Starting new session ${id} over its runner's limit failed: ${(e as Error)?.message ?? e}`);
    }
  }

  private grantRunNowPass(ownerId: string, id: string) {
    return withTransactionRetry(this.prisma, async (tx) => {
      // The session row first, as every turn write takes it: the seed and the pass are then one decision about it.
      const [session] = await tx.$queryRaw<Array<
        { id: string; prompt: string; importedAt: Date | null; wikiChatSpaceId: string | null } & Parameters<typeof openingSenderOf>[0]
      >>`SELECT id, prompt, imported_at AS "importedAt", wiki_chat_space_id AS "wikiChatSpaceId", opened_by AS "openedBy",
                requested_by_id AS "requestedById", prompt_by_orbit AS "promptByOrbit", parent_session_id AS "parentSessionId", task_id AS "taskId"
            FROM "session" WHERE id = ${id}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
      if (!session) throw new NotFoundException('session not found');
      return grantRunNow(tx, ownerId, id, () => this.ensurePromptSeeded(tx, session));
    }, loggedRetry(this.logger, 'sessions.runNow'));
  }

  /**
   * `POST /sessions/:id/start-anyway`: let this session's first run start below its runner's Keep Free floor
   * (start-anyway.ts). The runner is woken at once so its claim takes it.
   */
  async startAnyway(ownerId: string, id: string, actingSessionId: string | null) {
    refuseStartAnywayForSession(actingSessionId);
    assertEngineSessionRow(await this.get(ownerId, id)); // ownership check (404s otherwise); a landing is the platform's
    const granted = await withTransactionRetry(this.prisma, async (tx) => {
      const [session] = await tx.$queryRaw<Array<{ id: string }>>`
        SELECT id FROM "session" WHERE id = ${id}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
      if (!session) throw new NotFoundException('session not found');
      return grantStartAnyway(tx, ownerId, id);
    }, loggedRetry(this.logger, 'sessions.startAnyway'));
    if (!granted.alreadyWaived) this.realtime.publishSessionUpdated(id);
    this.queue.notifySessionQueued(granted.runnerId);
    return { ok: true, alreadyWaived: granted.alreadyWaived };
  }

  /** Remove a session's pin, dropping it back into time order. */
  async unpin(ownerId: string, id: string) {
    assertEngineSessionRow(await this.get(ownerId, id)); // ownership check (404s otherwise)
    await this.prisma.session.update({ where: { id }, data: { pinnedAt: null } });
    return { ok: true };
  }

  /**
   * `POST /sessions/:id/move` (docs/session-folders-move-design.md §5.4): file a session in a
   * folder, or move it to another machine or workspace.
   *
   * A machineId in its own workspace carries the branch through switchMachine, asked of both machines by `person`:
   * without one, by nobody in particular.
   *
   * Without a machine choice, a move within its own workspace files it in one of that workspace's
   * folders, or in none. Any session outside Trash may be filed, a running one included: a folder
   * is filing only, and nothing that runs a session reads it.
   *
   * To another workspace: see moveToWorkspaceLocked. What moves is the conversation; the code stays
   * on the session's branch in the old workspace's repository.
   *
   * Locks, lowest rank first (common/lock-order.ts). The named workspace FOR SHARE (15), as
   * rebindCoordinator holds its landing: a live, enabled one of the caller's cannot be deleted or
   * disabled under a move into it. The target folder FOR KEY SHARE (25): a folder delete takes the
   * folder and then, through ON DELETE SET NULL, the sessions in it, so a move that held its
   * session while waiting for the folder would be the other half of that cycle — and FOR KEY SHARE
   * is the lock the UPDATE's foreign-key check takes anyway, taken earlier rather than added. Then
   * the session FOR NO KEY UPDATE (30), written once.
   */
  async move(ownerId: string, id: string, dto: MoveSessionDto, person: string = ownerId) {
    const folderId = dto.folderId ?? null;
    const workspaceId = dto.workspaceId ?? null;
    if (dto.machineId) {
      const current = await this.prisma.session.findFirst({ where: { id, ownerId }, select: { workspaceId: true } });
      if (!current) throw new NotFoundException('session not found');
      if (!workspaceId || workspaceId === current.workspaceId) {
        if (!current.workspaceId) throw new ConflictException('The session has no workspace.');
        return this.switchMachine(ownerId, id, current.workspaceId, dto, person);
      }
    }
    if (workspaceId) await this.releaseForMove(ownerId, id, workspaceId, folderId, dto.machineId);
    const moved = await withTransactionRetry(this.prisma, async (tx) => {
      const { workspace, folder, session } = await this.lockMoveRows(tx, ownerId, id, workspaceId, folderId);
      if (workspaceId && workspaceId !== session.workspaceId) {
        const queuedFor = await this.moveToWorkspaceLocked(tx, ownerId, id, { workspaceId, held: !!workspace, machineId: dto.machineId }, folder, folderId);
        return { from: session.workspaceId, workspaceId, changed: true, queuedFor };
      }
      if (dto.machineId) throw new ConflictException('The session moved while you were choosing a machine.');
      if (session.deletedAt) {
        throw new ConflictException('this session is in Trash; restore it before moving it');
      }
      if (
        folderId &&
        (!folder || folder.ownerId !== ownerId || folder.workspaceId !== session.workspaceId)
      ) {
        throw new BadRequestException("folderId must be a folder of this session's workspace");
      }
      const unmoved = { from: session.workspaceId, workspaceId: session.workspaceId };
      if (session.folderId === folderId) return { ...unmoved, changed: false };
      await tx.session.update({ where: { id }, data: { folderId } });
      return { ...unmoved, changed: true };
    }, loggedRetry(this.logger, 'sessions.move'));
    if (moved.workspaceId !== moved.from) {
      // The cached workspace is what every later control event of this session names as its
      // `agentId`, and only a session ending evicts it — so it goes before anything is announced.
      // Both workspaces are announced as well: a workspace's default runtime is read off its newest
      // session, which this move may have taken away from one and given to the other.
      this.realtime.forgetSessionOwner(id);
      this.realtime.publishSessionUpdated(id);
      if (moved.from) this.realtime.publishWorkspaceChanged(id, moved.from, false);
      if (moved.workspaceId) this.realtime.publishWorkspaceChanged(id, moved.workspaceId, false);
      // A session the region check held moved still queued: its new runner may take it now.
      if ('queuedFor' in moved && moved.queuedFor) this.queue.notifySessionQueued(moved.queuedFor);
    } else if (moved.changed) {
      // The list row moved; other clients learn where from the summary's folderId.
      this.realtime.publishSessionUpdated(id);
    }
    return { id, workspaceId: moved.workspaceId, folderId };
  }

  private async lockMoveRows(
    tx: Prisma.TransactionClient, ownerId: string, id: string, workspaceId: string | null, folderId: string | null,
  ) {
    // A move to another workspace or machine also makes its sandboxes forget their previews' files (moveToWorkspaceLocked),
    // under the account's sandbox lock, which every unit that holds it takes before any row.
    if (workspaceId) await lockSandboxAccount(tx, ownerId);
    const [workspace] = workspaceId
      ? await tx.$queryRaw<Array<{ id: string }>>`
          SELECT "id" FROM "workspace"
           WHERE "id" = ${workspaceId}::uuid AND "owner_id" = ${ownerId}::uuid
             AND "deleted_at" IS NULL AND "enabled" = TRUE
             -- The owner's Drive-chat workspace takes no session moved into it (visible-workspace.ts).
             AND "system_purpose" IS NULL
             FOR SHARE`
      : [];
    const [folder] = folderId
      ? await tx.$queryRaw<Array<{ ownerId: string; workspaceId: string }>>`
          SELECT "owner_id" AS "ownerId", "workspace_id" AS "workspaceId"
            FROM "session_folder"
           WHERE "id" = ${folderId}::uuid
             FOR KEY SHARE`
      : [];
    const [session] = await tx.$queryRaw<
      Array<{ workspaceId: string | null; folderId: string | null; deletedAt: Date | null; sessionKind: string }>
    >`
      SELECT "workspace_id" AS "workspaceId", "folder_id" AS "folderId", "deleted_at" AS "deletedAt",
             "kind" AS "sessionKind"
        FROM "session"
       WHERE "id" = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
         FOR NO KEY UPDATE`;
    if (!session) throw new NotFoundException('session not found');
    assertEngineSessionRow(session);
    return { workspace, folder, session };
  }

  /** The attempt is committed with the end intent. Neither runner waits on an open transaction.
   * A released source (including a retry) pushes through the heartbeat instead of ending again.
   *
   * The request waits as long as a client does (moveReleaseWaitMs). A first checkout on the new machine can take
   * longer, so the switch goes on without the request, up to moveCheckoutWaitMs, and the session says how it ended.
   * The answer is then a 409, since installed clients draw any 2xx as "Moved from …" and show a 409's own words. */
  private async switchMachine(ownerId: string, id: string, workspaceId: string, dto: MoveSessionDto, person: string) {
    const operationId = randomUUID();
    const answerBy = Date.now() + SessionsService.moveReleaseWaitMs;
    const expiresAt = new Date(answerBy);
    const attempt = await withTransactionRetry(this.prisma, async tx => {
      await tx.$queryRaw`SELECT id FROM "session" WHERE id = ${id}::uuid AND owner_id = ${ownerId}::uuid FOR UPDATE`;
      const subject = await this.readMoveSubject(tx, ownerId, id);
      if (!subject) throw new NotFoundException('session not found');
      const { session } = subject;
      assertEngineSessionRow(session);
      const workspace = await tx.workspace.findFirst({
        where: { id: workspaceId, ownerId, ...VISIBLE_WORKSPACE },
        select: { enabled: true, machines: SessionsService.MOVE_MACHINES },
      });
      if (!workspace || session.workspaceId !== workspaceId) throw new ConflictException('Workspace not found.');
      const { machines, source, reason } = this.machineChoices(subject, workspace, person);
      const target = machines.find(m => m.machineId === dto.machineId);
      if (reason) throw new ConflictException(reason);
      if (!source || !target) throw new ConflictException('Machine not found in this workspace.');
      if (target.reason) throw new ConflictException(target.reason);
      const folderId = dto.folderId === undefined ? session.folderId : dto.folderId;
      if (folderId && !await tx.sessionFolder.findFirst({ where: { id: folderId, ownerId, workspaceId } })) {
        throw new BadRequestException("folderId must be a folder of this session's workspace");
      }
      const held = isHeld(session);
      await tx.sessionMachineMove.deleteMany({ where: { sessionId: id, expiresAt: { lte: new Date() } } });
      const inserted = await tx.sessionMachineMove.createMany({
        data: [{
          sessionId: id, operationId, runnerId: source.runnerId, workDir: source.workDir,
          branch: session.branch!, phase: held ? 'release' : 'push', expiresAt,
        }],
        skipDuplicates: true,
      });
      if (!inserted.count) throw new ConflictException('A machine switch is already in progress.');
      // The locked half of endOpen, so takeover-leases can never see MOVED without the attempt.
      const end = held ? await this.transitionEndLocked(tx, ownerId, id, SessionEndReason.MOVED) : null;
      const before = await tx.session.findUniqueOrThrow({ where: { id } });
      return { source, target, folderId, end, before };
    }, loggedRetry(this.logger, 'sessions.switchMachine'));
    const { source, target, folderId, end, before } = attempt;
    const key = { sessionId: id, operationId };
    let withTarget = () => {};
    const stillMoving = new Promise<void>(resolve => { withTarget = resolve; }).then(async () => {
      await new Promise(resolve => setTimeout(resolve, answerBy - Date.now()).unref());
      throw new ConflictException({
        code: 'MACHINE_SWITCH_RUNNING',
        message: `Still moving to ${target.runnerName}. The conversation will say whether it moved.`,
      });
    });
    const run = async () => {
      if (end?.changed) this.publishEndIntent(id, end);
      else this.realtime.notifyRunnerWake(source.runnerId);
      const waitFor = async (phase: 'pushed' | 'fetched', until: number, released?: Session) => {
        while (!isStopping() && Date.now() < until) {
          const row = await this.prisma.sessionMachineMove.findFirst({
            where: key, include: { session: { select: { updatedAt: true } } },
          });
          if (!row) break;
          if (row.error) throw new ConflictException(row.error);
          // A message took the session back: the last transaction would refuse it, so say so now.
          if (released && row.session.updatedAt.getTime() !== released.updatedAt.getTime()
            && !unchangedButRecap(released, await this.prisma.session.findUniqueOrThrow({ where: { id } }))) {
            throw new ConflictException(MOVE_REFUSAL.CHANGED);
          }
          if (row.phase === phase && row.ref && row.sha) return { ref: row.ref, sha: row.sha };
          // Kept alive from here rather than given the whole limit at once: the attempt of an apiserver that was
          // killed then blocks the next switch no longer than moveReleaseWaitMs.
          if (released && row.expiresAt.getTime() - Date.now() < SessionsService.moveReleaseWaitMs / 2) {
            await this.prisma.sessionMachineMove.updateMany({
              where: key, data: { expiresAt: new Date(Date.now() + SessionsService.moveReleaseWaitMs) },
            });
          }
          await new Promise(resolve => setTimeout(resolve, SessionsService.MOVE_RELEASE_POLL_MS));
        }
        throw new ConflictException(phase === 'pushed' ? MOVE_REFUSAL.RELEASE_TIMED_OUT
          : `${target.runnerName} did not confirm the session branch in time.`);
      };
      const tip = await waitFor('pushed', answerBy);
      const released = await this.prisma.session.findUniqueOrThrow({ where: { id } });
      if (!isReleased(released) || released.assignedRunnerId !== source.runnerId
        || released.workspaceMachineId !== before.workspaceMachineId || released.workspaceId !== workspaceId
        || released.branch !== before.branch || released.folderId !== before.folderId
        || (end ? released.endReason !== SessionEndReason.MOVED : !unchangedButRecap(before, released))) {
        throw new ConflictException(MOVE_REFUSAL.END);
      }
      await this.machineMoveLine(key, `Moving to ${target.runnerName}…`);
      await this.prisma.sessionMachineMove.update({
        where: key, data: {
          runnerId: target.runnerId, workDir: target.workDir, phase: 'fetch',
          expiresAt: new Date(Date.now() + SessionsService.moveReleaseWaitMs),
        },
      });
      withTarget();
      this.realtime.notifyRunnerWake(target.runnerId);
      await waitFor('fetched', Date.now() + SessionsService.moveCheckoutWaitMs, released);
      await withTransactionRetry(this.prisma, async tx => {
        const { workspace, folder } = await this.lockMoveRows(tx, ownerId, id, workspaceId, folderId);
        const consumed = await tx.sessionMachineMove.deleteMany({
          where: { ...key, phase: 'fetched', expiresAt: { gt: new Date() } },
        });
        if (!consumed.count) throw new ConflictException('The machine switch expired. Try again.');
        await this.moveToWorkspaceLocked(tx, ownerId, id, {
          workspaceId, held: !!workspace, machineId: target.machineId,
          sync: {
            ...tip, person, released, sourceRunnerId: source.runnerId, branch: before.branch!,
            runnerId: target.runnerId, workDir: target.workDir,
          },
        }, folder, folderId);
      }, loggedRetry(this.logger, 'sessions.switchMachine'));
    };
    const switching = run().then(async () => {
      this.realtime.publishSessionUpdated(id);
      await this.machineMoveLine(key, `Moved from ${runnerLabel(source.runner)} to ${target.runnerName}`);
      return { id, workspaceId, folderId };
    }, async error => {
      // The request that would have carried the reason may be gone.
      this.logger.warn(`Session ${id} did not move to ${target.runnerName}: ${error}`);
      await this.prisma.sessionMachineMove.deleteMany({ where: key });
      await this.machineMoveLine(key, `Couldn't move to ${target.runnerName}`);
      throw error;
    });
    this.machineSwitches.add(switching);
    const settled = () => { this.machineSwitches.delete(switching); };
    switching.then(settled, settled);
    return Promise.race([switching, stillMoving]);
  }

  /** Switches still running, most of them without a request to hold the stop back (switchMachine). */
  private readonly machineSwitches = new Set<Promise<unknown>>();

  /** Each running switch sees the stop at its next poll. Wait while it takes its attempt back and says so. */
  async onModuleDestroy(): Promise<void> {
    await Promise.allSettled(this.machineSwitches);
  }

  /** One line of a switch. A message can have the session working again by now, and a live runner numbers its own
   *  events: writeSystemLine hands it the line then. */
  private async machineMoveLine({ sessionId, operationId }: { sessionId: string; operationId: string }, notice: string) {
    const written = await withTransactionRetry(this.prisma,
      tx => writeSystemLine(tx, sessionId, `machine-move:${operationId}:${notice}`, { notice }),
      loggedRetry(this.logger, 'sessions.machineMoveLine'),
    ).catch(error => {
      // A notice must not change a committed switch into an apparent failure or hide a runner's refusal.
      this.logger.warn(`Could not record the machine switch notice for ${sessionId}: ${error}`);
      return null;
    });
    announceSystemLine(this.realtime, written);
  }

  /** How long a move waits for the session's runner to let it go (releaseForMove). Below the 60 seconds an
   *  Apple client's request waits for an answer by default. Not readonly: a spec shortens it. */
  static moveReleaseWaitMs = 45_000;
  /** How long a machine switch waits for the new machine to fetch and check out the branch. The first live switch
   *  (2026-12-30) took 52 seconds from the release, and a larger repository or a slower disk takes several times
   *  that. No request waits this long, and a message ends the wait at once. Not readonly: a spec shortens it. */
  static moveCheckoutWaitMs = 10 * 60_000;
  private static readonly MOVE_RELEASE_POLL_MS = 250;

  /**
   * The step of a move to another workspace that comes before its transaction: an idle session that is still held is
   * let go of here, and the move waits until it is released. Only a released session moves, because releasing is when
   * its runner commits what it left uncommitted (session-move.ts sessionMoveVerdict); clients used to do this
   * themselves as "End and Move", which showed the person a session ending that, for them, only moved.
   *
   * Nothing is released for a move that would be refused anyway: the session's own rules, the target workspace's and
   * the folder are asked first, as the panel asks them, so a refusal leaves the session as it was. The transaction
   * then asks every rule again on locked rows; a session woken by a new message in between is refused there
   * (MOVE_REFUSAL.END). A session already released, one the region check holds, and a move within the session's own
   * workspace pass straight through.
   *
   * The release is the runner's to do, so it has to be online, unless the end was already asked for (then it is under
   * way, and the reaper finishes it if the runner never does). A runner still committing when the wait runs out is a
   * 409 saying so: the session stays where it was, released, and a second press moves it at once.
   */
  private async releaseForMove(ownerId: string, id: string, workspaceId: string, folderId: string | null, machineId?: string): Promise<void> {
    const subject = await this.readMoveSubject(this.prisma, ownerId, id);
    if (!subject) throw new NotFoundException('session not found');
    const { session, runtime, verdict } = subject;
    if (session.workspaceId === workspaceId || verdict.reason || !verdict.needsEnd) return;
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, ownerId, ...VISIBLE_WORKSPACE },
      select: { enabled: true, machines: SessionsService.MOVE_MACHINES },
    });
    // A workspace that is gone: the transaction says which way.
    if (!workspace) return;
    const target = moveTargetOf(workspace, onlyPersonOf(session), machineId);
    if (machineId && !target.machineId) throw new ConflictException('Machine not found in this workspace.');
    const sourceRunner = session.assignedRunner;
    const refusal = moveTargetRefusal({ runtime, assignedRunnerId: session.assignedRunnerId }, target);
    if (refusal) throw new ConflictException(refusal);
    if (folderId) {
      const folder = await this.prisma.sessionFolder.findFirst({ where: { id: folderId, ownerId, workspaceId }, select: { id: true } });
      if (!folder) throw new BadRequestException('folderId must be a folder of the workspace the session moves to');
    }
    if (!session.cancelRequestedAt) {
      if (!(sourceRunner && runnerIsOnline(sourceRunner))) throw new ConflictException(moveNeedsRunnerOnline(sourceRunner));
      // Its own reason, so every client draws the moved session as a held idle one rather than as ended (board
      // docs/mocks/session-move-released). Everything else about the end is ENDED's.
      await this.endOpen(ownerId, id, SessionEndReason.MOVED);
    }
    const deadline = Date.now() + SessionsService.moveReleaseWaitMs;
    for (;;) {
      const row = await this.prisma.session.findFirst({ where: { id, ownerId }, select: { finishedAt: true } });
      if (!row || isReleased(row)) return;
      const remaining = deadline - Date.now();
      // A stopping apiserver stops waiting (common/graceful-stop.ts): the release is the runner's, and goes on.
      if (remaining <= 0 || isStopping()) throw new ConflictException(MOVE_REFUSAL.RELEASE_TIMED_OUT);
      await new Promise((resolve) => setTimeout(resolve, Math.min(SessionsService.MOVE_RELEASE_POLL_MS, remaining)));
    }
  }

  /**
   * A project's coordinator takes its project along: the project is coordinated from wherever its
   * conversation runs. Called by moveToWorkspaceLocked after the session row is written, so
   * `project_coordinator_pointer_guard` (0126) reads the pair as it now stands — the session already
   * in the new workspace. The project row is rank 40, above the session's 30 (common/lock-order.ts),
   * and this UPDATE is what takes it. Conditional on the pointer still naming this session.
   */
  private async moveCoordinationWith(
    tx: Prisma.TransactionClient,
    ownerId: string,
    projectId: string,
    sessionId: string,
    workspaceId: string,
  ): Promise<void> {
    await tx.project.updateMany({
      where: { id: projectId, ownerId, coordinatorSessionId: sessionId },
      data: { coordinatorWorkspaceId: workspaceId },
    });
  }

  /**
   * The cross-workspace half of {@link move}, inside its transaction, with the session row locked
   * and — when it is one the session can go to — the named workspace. Every §5.2 condition is asked
   * again on those rows (session-move.ts), so whatever changed since the Move panel was drawn — the
   * session woke up, the workspace was disabled — is refused with the reason that is true now: a 409
   * the client shows as it is. Only an ended session moves; ending an idle one is the client's step
   * (End and Move), because ending is when its runner commits what it left uncommitted.
   *
   * Then ONE write of the session row, which re-checks each of its foreign keys once (I3): it
   * belongs to the new workspace and folder; it is assigned to the new workspace's runner, which is
   * where dispatch, resume and the session lists look for it; its branch keeps its name; what
   * described the old checkout is cleared, for the new runner to report afresh; and its account
   * columns follow §5.1 (accountsAfterMove).
   */
  private async moveToWorkspaceLocked(
    tx: Prisma.TransactionClient,
    ownerId: string,
    id: string,
    to: { workspaceId: string; held: boolean; machineId?: string; sync?: {
      person: string; released: Session; sourceRunnerId: string; branch: string; runnerId: string; workDir: string; ref: string; sha: string;
    } },
    folder: { ownerId: string; workspaceId: string } | undefined,
    folderId: string | null,
  ): Promise<string | null> {
    if (!to.held) {
      const workspace = await tx.workspace.findFirst({
        where: { id: to.workspaceId, ownerId },
        select: { deletedAt: true, enabled: true },
      });
      if (workspace?.deletedAt) throw new ConflictException('This workspace was deleted.');
      if (workspace && !workspace.enabled) throw new ConflictException('This workspace is disabled.');
      throw new ConflictException('Workspace not found.');
    }
    if (folderId && (!folder || folder.ownerId !== ownerId || folder.workspaceId !== to.workspaceId)) {
      throw new BadRequestException('folderId must be a folder of the workspace the session moves to');
    }
    const subject = await this.readMoveSubject(tx, ownerId, id);
    if (!subject) throw new NotFoundException('session not found');
    const { session, runtime, verdict, regionHeld } = subject;
    if (verdict.reason) throw new ConflictException(verdict.reason);
    if (verdict.needsEnd) throw new ConflictException(MOVE_REFUSAL.END);
    const workspace = await tx.workspace.findUniqueOrThrow({
      where: { id: to.workspaceId },
      select: { enabled: true, enableWorktree: true, machines: SessionsService.MOVE_MACHINES },
    });
    const target = moveTargetOf(workspace, onlyPersonOf(session), to.machineId);
    if (to.machineId && !target.machineId) throw new ConflictException('Machine not found in this workspace.');
    const sourceRunner = session.assignedRunner;
    if (to.sync) {
      const choices = this.machineChoices(subject, workspace, to.sync.person);
      const choice = choices.machines.find(m => m.machineId === to.machineId);
      const refusal = choices.reason ?? choice?.reason;
      if (refusal) throw new ConflictException(refusal);
      if (!isReleased(session) || session.workspaceId !== to.workspaceId
        || session.assignedRunnerId !== to.sync.sourceRunnerId || session.branch !== to.sync.branch
        || !unchangedButRecap(to.sync.released, await tx.session.findUniqueOrThrow({ where: { id } }))
        || target.runnerId !== to.sync.runnerId || target.workDir !== to.sync.workDir) {
        throw new ConflictException(MOVE_REFUSAL.CHANGED);
      }
    } else {
      const refusal = moveTargetRefusal({ runtime, assignedRunnerId: session.assignedRunnerId }, target);
      if (refusal) throw new ConflictException(refusal);
    }
    const fromWorktree = session.workspace?.enableWorktree ?? session.branch != null;
    const sameRunner = target.runnerId === session.assignedRunnerId;
    // Its files are elsewhere now, and a move takes no saved mount along: a preview of them asks its agent once more.
    await clearKeptMount(tx, { accountId: ownerId, keptMountSessionId: id });
    await tx.session.update({
      where: { id },
      data: {
        workspaceId: to.workspaceId,
        folderId,
        assignedRunnerId: target.runnerId,
        workspaceMachineId: target.machineId,
        branch: to.sync ? session.branch : branchAfterMove(session, fromWorktree, workspace.enableWorktree),
        moveSyncRef: to.sync?.ref ?? null,
        moveSyncSha: to.sync?.sha ?? null,
        ...(to.sync ? { branchSha: to.sync.sha } : {}),
        // A folder below the old workspace's directory names nothing in the new one.
        workSubdir: null,
        baseSha: null,
        changedFiles: Prisma.DbNull,
        isolationStatus: null,
        mergeStatus: null,
        mergeError: null,
        mergeRecovery: Prisma.DbNull,
        mergeRecoveryAction: null,
        mergeRequestedAt: null,
        // A merge that waits for a held branch leaves the line: its commit is on the machine it was queued on.
        ...QUEUED_MERGE_CLEARED,
        mergeOperationId: null,
        mergeOperationOwner: null,
        mergedAt: null,
        mergedSourceSha: null,
        branchMerged: null,
        worktreeBranch: null,
        worktreeDirty: null,
        mergeTarget: null,
        mergeTargets: [],
        ...accountsAfterMove({
          sameRunner,
          session,
          from: session.workspace,
          runnerEngines: sourceRunner?.engines,
        }),
        // A conversation its engine cannot take to where the session goes is handed over: the next claim starts a new
        // one there, seeded from Orbit's record of this one (session-move.ts handoffAfterMove). A machine switch gets
        // here only once the target confirmed the checkout, so one that fails leaves both columns as they were.
        ...(runtime !== null && (session.seedFromRecord != null || moveIsHandoff(runtime, sameRunner))
          ? handoffAfterMove(session, to.sync && sourceRunner ? runnerLabel(sourceRunner) : undefined)
          : {}),
        // A session the region check held moves still queued, its message with it, and the sentence that named the
        // machine it left goes: the claim on the one it moved to holds it again only if that machine is in such a
        // region too (§11).
        ...(regionHeld ? { error: null } : {}),
      },
    });
    if (!to.sync && session.coordinatorForProject) {
      await this.moveCoordinationWith(tx, ownerId, session.coordinatorForProject.id, id, to.workspaceId);
    }
    // Queued still: the runner it is now assigned to is the one to wake.
    return regionHeld ? target.runnerId : null;
  }

  private static readonly MOVE_MACHINES = {
    orderBy: PRIMARY_AUTO_MACHINE.orderBy,
    where: { deletedAt: null },
    select: {
      id: true, runnerId: true, workDir: true, schedulingMode: true, workDirIsGit: true, workDirExists: true, ...MACHINE_ADDED,
      runner: { select: { name: true, displayName: true, status: true, ...RUNNER_BEATS, capabilities: true, engines: true } },
    },
  } as const;

  /** What the move reads of a session: what §5.2 judges, and what the move then writes from. */
  private static readonly MOVE_SUBJECT = {
    id: true,
    ownerId: true,
    ...WORK_PEOPLE,
    title: true,
    // The turn state (session-move.ts), with the release column below.
    ...TURN_STATE_SELECT,
    // A region sentence says the session waits on its machine's region (session-move.ts regionHeld).
    error: true,
    // The release column: only an ended session moves (session-move.ts); with the status, the end reason and the last
    // turn's outcome, whether a retry is armed on a failure (common/session-release.ts).
    finishedAt: true,
    endReason: true,
    lastTurnOutcome: true,
    deletedAt: true,
    completedAt: true,
    importSourceCwd: true,
    taskId: true,
    dispatchOrigin: true,
    cancelRequestedAt: true,
    engineTurnActive: true,
    runningBgShells: true,
    runningSubagents: true,
    mergeStatus: true,
    commitStatus: true,
    mergeRecovery: true,
    retryAt: true,
    provider: true,
    providerBuiltin: true,
    engine: true,
    workspaceId: true,
    folderId: true,
    sessionKind: true,
    workspaceMachineId: true,
    assignedRunnerId: true,
    branch: true,
    // A handoff not taken yet: a move keeps the flag as it is (session-move.ts handoffAfterMove).
    seedFromRecord: true,
    changedFiles: true,
    branchMerged: true,
    mergeTarget: true,
    mergeTargets: true,
    claudeAccount: true,
    codexAccount: true,
    kimiAccount: true,
    cursorAccount: true,
    // At most one, by the unique index behind Project.coordinatorSessionId. Nothing in the database
    // keeps a coordinator in its workspace since 0164, so the move is what has to: it takes the
    // project's coordination workspace along (moveToWorkspaceLocked).
    coordinatorForProject: { select: { id: true, title: true } },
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
    workspace: {
      select: {
        env: true, claudeAccount: true, codexAccount: true, kimiAccount: true, cursorAccount: true, enableWorktree: true,
        defaultMergeTarget: true,
        // Where a session handed over came from, for the note its handoff opens with (handoffAfterMove).
        name: true,
      },
    },
    assignedRunner: { select: { name: true, displayName: true, status: true, ...RUNNER_BEATS, capabilities: true, engines: true } },
  } satisfies Prisma.SessionSelect;

  /**
   * A session and the verdict on whether it may leave its workspace (sessionMoveVerdict), read
   * through `db`: the move's own transaction, which holds the session row, or a plain read for the
   * panel. Null when the caller owns no such session.
   */
  private async readMoveSubject(db: Prisma.TransactionClient, ownerId: string, id: string) {
    const session = await db.session.findFirst({ where: { id, ownerId }, select: SessionsService.MOVE_SUBJECT });
    if (!session) return null;
    // Only an open session can still be asking or have work queued; on an ended one these are
    // leftovers that nothing will act on.
    const open = isHeld(session);
    const liveApprovals = open ? await countLiveApprovals(db, session) : 0;
    const queuedTurns = open
      ? await db.conversationTurn.count({
          where: {
            sessionId: id,
            kind: { in: ['message', 'shell', 'steer'] },
            status: { in: ['PENDING', 'IN_FLIGHT'] },
          },
        })
      : 0;
    // The session's own engine, which a move never changes and its credential never decided.
    const runtime = await sessionEngine(db, session);
    // Held in the queue for its runner's region (docs/claude-region-check-contract.md §11), with nothing of it out on a
    // delivery: the hold's sentence is on it, which the claim writes and clears.
    const regionHeld =
      turnStateOf(session) === 'QUEUED' &&
      isClaudeRegionError(session.error) &&
      (await db.conversationTurn.count({ where: { sessionId: id, status: 'IN_FLIGHT' } })) === 0;
    const verdict = sessionMoveVerdict({
      ...session,
      liveApprovals,
      queuedTurns,
      mergeRecoveryOpen: readMergeRecovery(session.mergeRecovery) != null,
      runtime,
      regionHeld,
    });
    return { session, runtime, verdict, regionHeld };
  }

  /** Both machines work for `person`, who switches: one pushes the branch, the other fetches it. So a member's own that is not
   *  open to the team does so only for its person, in a session of theirs (assertRunnerTakes). */
  private machineChoices(
    { session, runtime, verdict }: NonNullable<Awaited<ReturnType<SessionsService['readMoveSubject']>>>,
    workspace: { enabled: boolean; machines: Prisma.WorkspaceMachineGetPayload<typeof SessionsService.MOVE_MACHINES>[] },
    person: string,
  ) {
    const notTaken = (m: MachineAdded) => machineRefusal(m, person === onlyPersonOf(session) ? person : null)?.message;
    const runner = session.assignedRunner;
    const runnerName = runner ? runnerLabel(runner) : 'its runner';
    const source = workspace.machines.find(m => session.workspaceMachineId
      ? m.id === session.workspaceMachineId && m.runnerId === session.assignedRunnerId
      : m.runnerId === session.assignedRunnerId);
    let reason = verdict.reason;
    if (!runner || !runnerIsOnline(runner)) reason = moveNeedsRunnerOnline(runner);
    else if (!reason) {
      if (!runner.capabilities.includes(SESSION_MACHINE_MOVE_V1)) reason = `Update ${runnerName} to move sessions from here`;
      else if (!source) reason = 'The session’s machine is no longer in this workspace.';
      else if (notTaken(source)) reason = notTaken(source)!;
      else if (!session.branch || source.workDirIsGit === false || source.workDirExists === false) {
        reason = 'This session needs a Git branch and a shared remote to switch machines.';
      } else if (isHeld(session) && (!verdict.needsEnd || session.cancelRequestedAt)) reason = MOVE_REFUSAL.STOP;
    }
    const machines = workspace.machines.map(m => {
      const runnerOnline = runnerIsOnline(m.runner);
      const current = source?.id === m.id;
      const refusal = moveTargetRefusal(
        { runtime, assignedRunnerId: session.assignedRunnerId },
        { enabled: workspace.enabled, runnerId: m.runnerId, runner: m.runner, notTaken: notTaken(m) },
        { online: runnerOnline, git: m.workDirIsGit !== false && m.workDirExists !== false },
      );
      return {
        machineId: m.id, runnerId: m.runnerId, runnerName: runnerLabel(m.runner), runnerOnline,
        workDir: m.workDir, current, available: !reason && !refusal, reason: reason ? null : refusal,
      };
    });
    return { source, reason, machines };
  }

  /**
   * `GET /sessions/:id/move-targets`: what the Move panel shows (§4, §5.2–5.3) — the folders of the
   * session's workspace, each of the owner's other workspaces with whether the session can move
   * there and why not, whether the move releases it first, and what its confirmation says about the
   * code left behind. Judged here because only the server has every input: runner capabilities and
   * engines, liveness, the session's runtime. The same rules refuse `POST /sessions/:id/move`, which
   * asks them again on locked rows.
   */
  async moveTargets(reader: WorkReader, id: string): Promise<SessionMoveTargets> {
    const { ownerId, people: [person] } = viewerFrom(reader);
    const subject = await this.readMoveSubject(this.prisma, ownerId, id);
    if (!subject) throw new NotFoundException('session not found');
    const { session, runtime, verdict } = subject;
    const sourceRunner = session.assignedRunner;
    // Releasing is the old runner's to do — it commits what the session left uncommitted — so the move
    // of a held session needs it online (releaseForMove). A released one, or one already being let go, does not.
    const reason =
      verdict.reason ??
      (verdict.needsEnd && !session.cancelRequestedAt && !(sourceRunner && runnerIsOnline(sourceRunner))
        ? moveNeedsRunnerOnline(sourceRunner)
        : null);
    const workspaces = await this.prisma.workspace.findMany({
      where: { ownerId, ...VISIBLE_WORKSPACE },
      orderBy: [{ position: { sort: 'asc', nulls: 'last' } }, { createdAt: 'asc' }],
      select: {
        id: true,
        name: true,
        enabled: true,
        machines: SessionsService.MOVE_MACHINES,
      },
    });
    const folders = await this.prisma.sessionFolder.findMany({
      where: { ownerId },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      select: { id: true, workspaceId: true, name: true },
    });
    const filed = folders.length
      ? await this.prisma.session.groupBy({
          by: ['folderId'],
          // Open sessions only, as the list's Open view has them: a completed one is not counted.
          where: { ...seenWhere(reader, 'session'), deletedAt: null, completedAt: null, archivedAt: null, runSource: { notIn: [SessionRunSource.SCHEDULE, SessionRunSource.SCHEDULE_CHANGE] as SessionRunSource[] }, wikiChatSpaceId: null, folderId: { in: folders.map((f) => f.id) } },
          _count: { _all: true },
        })
      : [];
    const counts = new Map(filed.map((row) => [row.folderId, row._count._all]));
    const foldersOf = (workspaceId: string | null): SessionMoveFolder[] =>
      folders
        .filter((f) => f.workspaceId === workspaceId)
        .map((f) => ({ id: f.id, name: f.name, sessionCount: counts.get(f.id) ?? 0 }));
    const others = workspaces.filter((w) => w.id !== session.workspaceId);
    const seeds = await lastProviderByWorkspace(this.prisma, others.map((w) => w.id));
    const changedFiles = changedFileCount(session.changedFiles);
    const own = workspaces.find(w => w.id === session.workspaceId);
    const choices = own && this.machineChoices(subject, own, person);
    return {
      machineReason: choices?.reason ?? null,
      machines: choices?.machines ?? [],
      workspaceId: session.workspaceId,
      folderId: session.folderId,
      folders: foldersOf(session.workspaceId),
      reason,
      needsEnd: verdict.needsEnd,
      branch: session.branch,
      changedFiles,
      unmergedFiles: branchIsMerged(session) ? 0 : changedFiles,
      coordinates: session.coordinatorForProject
        ? { projectId: session.coordinatorForProject.id, title: session.coordinatorForProject.title }
        : null,
      mergeTarget: session.branch
        ? mergeTargetOf(
            session,
            session.workspace?.defaultMergeTarget,
            session.task && !session.task.codeless ? session.task.project?.codebases[0]?.integrationRef : null,
          )
        : null,
      targets: others.map((workspace): SessionMoveTarget => {
        const w = { ...workspace, ...moveTargetOf(workspace, onlyPersonOf(session)) };
        const sameRunner = w.runnerId != null && w.runnerId === session.assignedRunnerId;
        return {
          workspaceId: w.id,
          name: w.name,
          provider: seeds.get(w.id)?.provider ?? AgentProvider.CLAUDE,
          runnerId: w.runnerId,
          runnerName: w.runner ? runnerLabel(w.runner) : null,
          runnerOnline: w.runner ? runnerIsOnline(w.runner) : false,
          workDir: w.workDir,
          reason: moveTargetRefusal({ runtime, assignedRunnerId: session.assignedRunnerId }, w),
          // Carried as it is, rebuilt, or handed over to a new conversation: the engine's to say (§5.2).
          conversation: moveConversation(runtime, sameRunner),
          folders: foldersOf(w.id),
          // Where a new coordinator could open instead, when the conversation cannot come along: the
          // landing conditions `coordinatorLanding` and `sessions.create` hold a workspace to.
          startsCoordinator: !!session.coordinatorForProject && w.enabled && w.runnerId != null,
        };
      }),
    };
  }

  /**
   * Permanently delete a trashed session and everything hanging off it — events, turns,
   * tool calls, usage, approvals, diff, and session-scoped attachments all cascade away at
   * the DB level (ON DELETE CASCADE). Irreversible. Guarded to sessions already in Trash
   * (deletedAt set), so an Open/Completed session can never be hard-deleted in one step —
   * the user must soft-delete first (matching an "empty trash" flow). Tasks the session
   * created are detached (Task.creatorSessionId → null), not deleted.
   */
  async purge(ownerId: string, id: string) {
    // Retried whole, for the same reason as restore: it is decided from a locked re-read.
    await withTransactionRetry(this.prisma, async (tx) => {
      // The Trash guard and irreversible delete must share the same row lock as restore.
      // A pre-lock deletedAt read could otherwise delete a session restored in between.
      const locked = await tx.$queryRaw<Array<{ id: string; deletedAt: Date | null; sessionKind: string }>>`
        SELECT id, "deleted_at" AS "deletedAt", "kind" AS "sessionKind" FROM "session"
        WHERE id = ${id}::uuid AND "owner_id" = ${ownerId}::uuid
        FOR UPDATE`;
      const session = locked[0];
      if (!session) throw new NotFoundException('session not found');
      assertEngineSessionRow(session);
      if (!session.deletedAt) {
        throw new BadRequestException('session must be in Trash before it can be permanently deleted');
      }
      await tx.session.delete({ where: { id: session.id } });
      // That one delete cascades through the session's run_event rows — thousands of
      // wide, TOASTed rows in the two largest tables. It took 1.2s idle and 7–36s on a loaded
      // production database (2026-11-20), so Prisma's 5s default expired it into a 500 every time.
    }, loggedRetry(this.logger, 'sessions.purge', { transaction: { timeout: 60_000, maxWait: 10_000 } }));
    // The session's files went with it (`Attachment.session`, ON DELETE CASCADE).
    await flagDriveUsage(this.prisma, [ownerId]);
    this.realtime.publishViewerRevoked({ sessionId: id });
    return { ok: true };
  }

  /**
   * Empty Trash: permanently delete every session one workspace's Trash lists (`listQuery`'s trash
   * view), the way a person deleting each one would (`purge`). One at a time, each in its own
   * transaction: a single purge's cascade took up to 36 s on production. A session restored or purged
   * elsewhere meanwhile is left alone. Pinned or cited files do not hold a session here, as they do the
   * hourly purge: the person asked for it all to go.
   */
  async emptyTrash(reader: WorkReader, workspaceId: string): Promise<{ purged: number }> {
    const { ownerId } = viewerFrom(reader);
    const rows = await this.prisma.$queryRaw<Array<{ id: string }>>`
      SELECT s.id FROM "session" s
      WHERE ${seenSql(reader, 'session', 's')} AND s.workspace_id = ${workspaceId}::uuid
        AND s.deleted_at IS NOT NULL AND s.kind = 'CONVERSATION' AND s.help_ask IS NULL
        AND s.run_source NOT IN ('SCHEDULE', 'SCHEDULE_CHANGE') AND s.wiki_chat_space_id IS NULL`;
    let purged = 0;
    for (const { id } of rows) {
      try {
        await this.purge(ownerId, id);
        purged++;
      } catch (err) {
        if (!(err instanceof NotFoundException) && !(err instanceof BadRequestException)) throw err;
      }
    }
    return { purged };
  }
}
