import { GuideSession, HelpForError } from './help/HelpLearnMore';
import { useRowWidth, useSideFit } from '../lib/panelLayout';
import { usePanelWidth } from '../lib/usePanelWidth';
import { useLoadsInFlight } from '../lib/loadsInFlight';
import { useFirstReadsInFlight } from '../lib/firstReadsInFlight';
import { useRevealHeld } from '../lib/useRevealHeld';
import { useStripsHeld, useWaitsForStrips } from '../lib/useStripsHeld';
import { PanelResizer } from './ui/PanelResizer';
import { modelAfterCurrent, modelAfterLimit } from '../lib/quotaWindow';
import { renderSegments, useLocale, type Translator } from '../lib/locale';
import { cardAgo, localizedAgo } from '../lib/cardAgo';
import { dateLocales, spanWords } from '../lib/timeWords';
import { effortName, permissionNote } from '../lib/modelPickerCopy';
import { replyBanner, replyPlaceholder } from '../lib/composerReplyCopy';
import {
  managedSetupState,
  firstSessionProvider,
  t as englishT,
  parseTimelineMarkerId,
  TRASH_RETENTION_DAYS,
  type CoordinatorHandoffSuccessor,
  type LinkPreview,
  type LinkPreviewsResponse,
  type MergeRecoveryAction,
  type ProjectSidebarTaskCounts,
  type SessionCoordinatorHandoff,
  type SessionCoordinatorHandoffReceived,
  type SessionOwnerRequestKind,
  type UiLanguage,
} from '@orbit/shared';
import {
  ApiOutlined,
  AppstoreOutlined,
  ArrowDownOutlined,
  ArrowLeftOutlined,
  ArrowUpOutlined,
  CheckCircleFilled,
  CheckCircleOutlined,
  CaretRightFilled,
  CheckOutlined,
  ClockCircleOutlined,
  CloseCircleFilled,
  CloseOutlined,
  CodeOutlined,
  DeleteOutlined,
  DisconnectOutlined,
  DownloadOutlined,
  DownOutlined,
  EditOutlined,
  EllipsisOutlined,
  EyeOutlined,
  ExclamationCircleFilled,
  ExclamationCircleOutlined,
  ExportOutlined,
  FilterOutlined,
  FolderOutlined,
  FormOutlined,
  GlobalOutlined,
  InfoCircleOutlined,
  LeftOutlined,
  LinkOutlined,
  LoadingOutlined,
  MenuOutlined,
  MessageOutlined,
  MinusCircleOutlined,
  MoreOutlined,
  SettingOutlined,
  PaperClipOutlined,
  FolderOpenOutlined,
  PauseCircleOutlined,
  PauseOutlined,
  PlayCircleOutlined,
  PictureOutlined,
  PlusOutlined,
  ProjectOutlined,
  PushpinFilled,
  PushpinOutlined,
  RightOutlined,
  SearchOutlined,
  TagOutlined,
  TeamOutlined,
  ThunderboltOutlined,
  UndoOutlined,
  UnorderedListOutlined,
} from '@ant-design/icons';
import { keepPreviousData, useInfiniteQuery, useMutation, useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { AgentToolsDrawer, agentToolsMenuStatus } from './AgentToolsDrawer';
import { useReportChatOnScreen } from './BootGate';
import {
  applyReferencePick,
  chipDeletionRange,
  chipText,
  materializeReferences,
  referenceToken,
  replacePastedUrl,
  type ReferenceMap,
} from '../lib/composerRefs';
import { publicId, targetForPageURL } from '../lib/orbitLink';
import { machinePlacementStory, waitedDescription, waitedTitle, type SkippedMachine } from '../lib/machinePlacement';
import { MovedMachineLine, OtherMachines } from './MachinePlacementNotes';
import {
  ContextActions,
  CoordinatorHandedOverBanner,
  CoordinatorHandoffConfirm,
  CoordinatorHandoffFailure,
  CoordinatorHandoffProgress,
  CoordinatorHandoffReceivedCard,
  coordinatorHandoffRequest,
  failedSuccessorModelOf,
  type ContextActionsProps,
  type CoordinatorHandoffAction,
} from './CoordinatorHandoff';
import { coordinatorTakeOverPrompt, newCoordinatorPath, replaceProjectCoordinator } from './CoordinatorChange';
import {
  CoordinatorWaitingStrip,
  buildCoordinatorWaitingEntries,
  type CoordinatorWaitingMode,
} from './CoordinatorWaitingStrip';
import {
  NEAR_BOTTOM,
  READER_INPUT_GRACE_MS,
  TAIL_SAMPLE_ZERO,
  pinnedToTail,
  sampleTail,
  type TailScrollSample,
} from '../lib/tailPinning';
import {
  elementForSeq,
  JUMP_TO_LATEST,
  LOADING_NEWER,
  RECORD_FLASH_MS,
  RECORD_PARAM,
  itemAtOf,
  sessionItemHref,
  recordAtOf,
  recordScrollDelta,
} from '../lib/transcriptDeepLink';
import {
  capturePrependAnchor,
  restorePrependAnchor,
  type PrependAnchor,
} from '../lib/prependAnchor';
import { plainPreview } from '../lib/plainPreview';
import { navigateWithPaneSlide, showsConversation } from '../lib/paneTransition';
import { conversationProjectPage, setConversationProjectPage, useConversationProjectPage } from '../lib/conversationProjectPage';
import { useOpenMobileNav } from './AppShell';
import { createPortal } from 'react-dom';
import {
  type ComponentProps,
  type CSSProperties,
  type Dispatch,
  type DragEvent as ReactDragEvent,
  Fragment,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement,
  type ReactNode,
  type RefObject,
  type SetStateAction,
  type TouchEvent as ReactTouchEvent,
  memo,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLocation, useMatch, useNavigate, useSearchParams } from 'react-router-dom';
import { copyText } from '../lib/clipboard';
import { REPO_CLEANUP_QUEUED, repoCleanupConfirm } from '../lib/repoCleanup';
import { routeId, encodeId } from '../lib/idCodec';
import { useTaskColumnFit, useIsMobile, useMediaQuery } from '../lib/useMediaQuery';
import { rememberTaskRunSidebar, taskRunSidebarClosed } from '../lib/taskRunSidebar';
import {
  dragOffset,
  isFullSwipe,
  restingOffset,
  sessionMovable,
  sessionSwipeActions,
  settleSwipe,
  actionGeometry,
  actionWidths,
  type SwipeAction,
  type SwipeGeometry,
  type SwipeSide,
} from '../lib/sessionSwipe';
import { useControlPlaneLive, useRefreshSessionLists } from '../lib/useControlPlane';
import { listPollMs, pollWhileInFlight, promotionInFlight, streamPoll } from '../lib/listBudget';
import { useSessionProjectData } from '../lib/useSessionProjectData';
import { listingFolderRows, listingProjectRows, sessionListingView } from '../lib/sessionListing';
import {
  dropProjectFromListings,
  listingEntryCount,
  listingRows,
  patchListingRows,
  patchListings,
  type SessionListingPage,
} from '../lib/sessionListingData';
import {
  workspacesQuery,
  type Me,
  meQuery,
  providersQuery,
  SESSION_PAGE_SIZE,
  sessionQuery,
  sessionFoldersQuery,
  type SessionListView,
  sessionListingQuery,
  sessionsQuery,
  sessionTagsQuery,
  ownerConfirmationQuery,
  openProjectsQuery,
  sessionSearchQuery,
  projectDetailsQuery,
  projectCoordinatorStatusQuery,
  projectSessionsQuery,
  PROJECT_SESSION_REFRESH_MS,
  runnersQuery,
  workspaceSessionCountsQuery,
  pendingCriteriaDecisionsQuery,
  pendingDecisionsQuery,
  projectMergedPromotionsQuery,
  projectOpenItemsQuery,
  projectPromotionQuery,
  sessionCreatedTasksQuery,
  watchesQuery,
  projectDependencyGraphQuery,
  ownerRequestsQuery,
} from '../lib/queries';
import { SEARCH_HINT, openSessionSearch, setSessionSearchScope } from './SessionSearch';
import { SessionMoveModal, useSessionFolderFiling, type MoveDialogSession } from './SessionMoveModal';
import {
  SESSION_DRAG_THRESHOLD,
  dispatchWorkspaceDrop,
  dragCarriesFiles,
  dragEdgeScrollStep,
  folderDropVerdict,
  sessionRowDraggable,
  setActiveSessionDrag,
  setHoveredWorkspaceDrop,
  workspaceDropTakes,
  type DraggedSession,
} from '../lib/sessionDrag';
import {
  folderCopy,
  moveCopy,
  folderDeleteFailure,
  folderNameDraft,
  folderPageEmpty,
  folderNameFailure,
  filedListPage,
  listShowsFolders,
  placedByOwnFiling,
  sessionsInFolder,
  type SessionFolderRow,
} from '../lib/sessionFolders';
import {
  keptConversationFolderEntry,
  rememberConversationFolderPage,
  rememberListFolder,
} from '../lib/workspaceListFolder';
import { conversationListPage, folderPreview, folderPreviewOrder, readOpenFolders, writeOpenFolders } from '../lib/sessionFolderPreview';
import {
  sessionProjectCopy,
  PROJECT_ROW_FULL_SWIPE,
  projectAbbreviation,
  projectPauseLine,
  projectStateAction,
  listShowsProjects,
  projectSessionsButtonActive,
  sessionProjectListing,
  type ProjectRowPause,
  type ProjectStateAction,
  type SessionProjectLine,
  type SessionProjectRow,
  type SessionProjectEntry,
} from '../lib/sessionProjects';
import { moveProject } from './ProjectRunSettings';
import { SidebarNavIcon } from './SidebarNavIcon';
import { HeaderMoreIcon, HeaderShareIcon } from './SessionHeaderIcons';
import {
  type SessionTagRef,
  compareListed,
  sessionElapsed,
  sessionListedAt,
  sessionListSectionOptions,
  sessionSectionTitle,
  sessionTagSections,
  sessionTimeSections,
  sessionsWithTag,
} from '../lib/sessionGrouping';
import {
  type ConfiguredProvider,
  clampPermissionModeForEngine,
  fallbackPermissionMode,
  permissionModeSupported,
  contextWindowFor,
  DEFAULT_MODEL,
  DEFAULT_PERMISSION_MODE,
  defaultEngineOf,
  defaultModelFor,
  effectiveSessionEffort,
  effectiveSessionModel,
  effortOptionsFor,
  isLoginProvider,
  livePinnedModel,
  modelOptionsFor,
  type ModelOption,
  newSessionEffortFor,
  noModelsKey,
  newSessionModelFor,
  normalizeEffortFor,
  providerIdentityResolved,
  sessionEngineOf,
  sessionPick,
  supportsAuto,
  claudeModelName,
} from '../lib/workspaceDefaults';
import {
  LOCAL_SLASH_ITEMS,
  isLocalSlashCommand,
  localStatusRows,
  openSlash,
  pickSlash as replaceSlashToken,
  slashAssetMatchesEngine,
  slashCommandName,
  slashMatches as getSlashMatches,
  slashToken as getSlashToken,
  supportsRunnerSlashAssets,
  type ComposerSlashItem,
  type LocalStatusRow,
} from '../lib/slashCommands';
import {
  clearStoredSessionDraft,
  formatSessionDraftPreview,
  loadStoredSessionDrafts,
  saveStoredSessionDraft,
  syncSessionDraftMap,
} from '../lib/composerDrafts';
import { accountIsPaused } from '../lib/accountPause';
import { cursorUsageLimit, sessionPlanUsage } from '../lib/planUsage';
import {
  CURSOR_CLI,
  cursorAutoNote,
  cursorContextUnavailable,
  cursorMoveBlockedNote,
  cursorQueueNote,
  cursorRunningPlaceholder,
  cursorChipSettings,
  cursorConversationStarted,
  cursorModelPick,
  cursorSettingRows,
  runnerKnowsCursor,
} from '../lib/cursorRuntime';
import { PROVIDER_GLYPHS } from '../lib/providerGlyphs';
import { accountNameOf, accountPlanUsage, ANTIGRAVITY_ACCOUNT_LOGIN_CAPABILITY } from '../lib/engineAccounts';
import { poolAccountHelp, poolsAsProviders, providerPoolsQuery, sessionPoolAccount } from '../lib/providerPools';
import { isLoginPool, poolSessionLoginMember } from '../lib/codexLogin';
import { sharedPoolAsProviderPool, sharedPoolsQuery } from '../lib/sharedPools';
import {
  decideContextSeed,
  dirtyContextSeed,
  type ContextSeedState,
} from '../lib/contextSeed';
import { InitializeGitSteps, SessionOutputs } from './SessionOutputs';
import { mergeRepairLoopLive } from './MergeRecoveryPanel';
import { pullRequestCard } from './LandingPullRequest';
import { BrandMark, NewSessionProviderHero, type NewSessionPlace } from './NewSessionProviderHero';
import { orderWorkspaces, workspaceRunnerId } from '../lib/workspaceOrder';
import { runnerUpdateIndicator } from '../lib/runnerUpdateIndicator';
import { CreatedWorkspaceLine } from './CreatedWorkspaceLine';
import { MachineSetupCard, RevealedOnArrival, setupCredentialOf, type HistoryChoice } from './MachineSetupCard';
import { FreeModelCard, OrbitModelCard } from './FreeModelCard';
import { readModelStepChoice } from '../lib/firstRunModelStep';
import { ConnectModelDialog } from './ConnectModelDialog';
import { freeModelTrialQuery, freeTrialPillLabel, trialModelOf } from '../lib/freeModelTrial';
import { acceptOrbitModelsCredit, isOrbitModelsStop, ORBIT_MODELS_PROVIDER, orbitModelLabel, orbitModelsStart } from '../lib/orbitModels';
import { startHistoryImport } from '../lib/claudeHistoryImport';
import { ManagedRunnerNotice } from './ManagedRunnerNotice';
import { useNewAccount } from './WelcomeCard';
import type { LoginEngine } from '@orbit/shared';
import { isChatAppOrigin, sessionAnswersToLine, sessionChatBadge, sessionOriginTag, type SessionChatPlace } from '@orbit/shared';
import { useDriveEnabled } from '../lib/driveSwitch';
import { managedRowOf, managedRunnerStatusQuery, teamManagedRunnerQuery, useManagedRunnerId, useTeamManagedRunner, type ManagedRunner } from '../lib/managedRunner';
import {
  currentEngineChoice,
  draftFallback,
  currentProviderChoice,
  accountChoices,
  blockEngineChoices,
  engineChoices,
  engineTitleFor,
  keyName,
  keySettingsHref,
  NO_MODELS_CONFIGURED,
  providerNameOn,
  type ChoiceSources,
  type ProviderChoice,
} from '../lib/sessionProviderChoices';
import { engineSwitchTargets, type EngineSwitchTarget } from '../lib/engineSwitch';
import { withFeedbackReference, type FeedbackAttachment } from '../lib/feedbackReference';
import { addUserFeedbackSession, USER_FEEDBACK_KEY } from '../lib/help/userFeedback';
import { FeedbackDraftCard, SessionFeedbackCard } from './help/FeedbackCard';
import { clearKeyFixHandoff, readKeyFixHandoff, type KeyFixHandoff } from '../lib/keyFixPrompt';
import { BackgroundShellsTray } from './BackgroundShellsTray';
import { SessionCreatedTasksStrip } from './SessionCreatedTasksStrip';
import { SessionAgentsStrip } from './SessionAgentsStrip';
import { SessionSandboxesStrip, sessionSandboxesKey } from './SessionSandboxesStrip';
import { SessionWatchBadges, SessionWatchStrip } from './WatchRelations';
import { WatchEditorModal } from './WatchEditor';
import { WatchWakeNamesCtx } from './WatchWakeCard';
import { ExchangeTreeCtx, type ExchangeTree } from './OrbitExchangeFold';
import { idKey as exchangeIdKey, upstreamFromGraph } from '../lib/orbitExchangeFold';
import {
  sameResourceId,
  sessionWatching,
  watchingCountWord,
  watchingSessions,
  watchingWord,
  type SessionWatching,
} from '../lib/watches';
import { isQueuedWatchWake, queuedSubagentWake, returnsToComposer } from '../lib/queuedTurnRestore';
import { queuedJobWake } from '../lib/bgJobCard';
import {
  api,
  ApiError,
  type ApprovalInfo,
  armAutoRetry,
  completeSession,
  cancelAutoRetry,
  cancelQueuedTurn,
  runQueuedSessionNow,
  startSessionAnyway,
  steerQueuedTurn,
  adoptSessionBranch,
  dismissMergeFailure,
  commitSession,
  createMergeRepairSession,
  createInteractiveSession,
  createSessionFolder,
  deleteSession,
  emptySessionTrash,
  deleteSessionFolder,
  cleanUpWorkspaceRepo,
  enableWorkspaceIsolation,
  setWorkspaceWorktree,
  getSession,
  listApprovals,
  completeProjectSessions,
  mergeSessionToMain,
  type EventPageEvent,
  pinSession,
  purgeSession,
  getSessionRetryMessage,
  resendSessionRetryMessage,
  renameSession,
  renameSessionFolder,
  restoreSession,
  resumeSession,
  setSessionFolderPinned,
  type SessionDetail,
  type SessionFolder,
  type SessionListItem,
  sendTurn,
  type OptimizedSend,
  type TaskRunRoute,
  type TranscriptAroundAnchor,
  unpinSession,
  updateSessionConfig,
  switchSessionAccount,
  uploadAttachment,
  stopSubagentRun,
} from '../api';
import { DshRepairCard, TRANSCRIPT_MEDIA_SIZED } from './Transcript';
import { useAgentFix } from './AgentFix';
import { sandboxFixTarget } from '../lib/agentFix';
import type { SessionSearchHit } from '@orbit/shared';
import { useApprovalDecisions } from '../lib/approvalDecisions';
import {
  agentLanguageOf,
  answerRefusedUntranslated,
  heldForTranslation,
  translationLanguageOf,
  translationOn,
  translationTag,
  unavailableTranslationTag,
  useTranslationUnavailable,
} from '../lib/translation';
import { RefusedSendBack, TranslationCtx } from './TranslationParts';
import { mergeQueuedTurn, useSessionTranslation } from '../lib/useSessionTranslation';
import type { RunnerLoginState } from '@orbit/shared';
import {
  RunNeverStartedCard,
  runNeverStarted,
  type NeverStartedActions,
  type NeverStartedSession,
} from './RunNeverStartedCard';
import { loginKey, PROBE_WAIT_MS, probeReportsSignedIn } from './RunnerSignIn';
import { claudeRegionHeld, claudeRegionHeldWords, useClaudeRegionCheckAgain } from '../lib/claudeRegion';
import { approvalRememberOffered, DSH_RUNNER_CAPABILITY, dshRepair } from '../lib/dshRuntime';
import { DriveFilePicker } from './drive/DriveFilePicker';
import { FailureCardShownCtx, type FailureCardPresses } from './FailureCardFrame';
import { SessionFailureCard } from './SessionFailureCard';
import { hasDeepSeekBalance } from '../lib/deepseekBalance';
import { checkOutputTurnId, failureEventTs, failureWorkRan, lastMessageSeq, showsFailureCard } from '../lib/sessionFailure';
import { AcceptedTurnCancelCtx, AntigravityRepairCard, hasOpenTranscriptRepairCard, PendingSendCtx, StepsIncompleteContinueCtx, formatClock, type StepsIncompleteContinueHandle, Transcript, antigravityRepair, AttachmentImage, TurnStatusFootCtx, type AuthErrorHelp, type AutoRetryHelp, type CursorQuotaHelp, type FreeModelHelp, QueuedUserTurn, type SandboxFixHelp, type SteerWithdrawHandle, type TurnAttachmentRef, type TurnImage, type UnreadSteer, unreadSteersOf } from './Transcript';
import { PendingTray, type PendingTrayRow } from './PendingTray';
import { PROVIDERS_BASE, PROVIDERS_LIST_KEY, type ProviderRow } from '../lib/providerAdmin';
import { ApprovalPanel, decliningPrefix } from './ApprovalPanel';
import { approvalAction, delegateCallOfApproval, delegateDescription, subagentRunsKnown, useSubagentRuns } from '../lib/subagentRuns';
import { useComposerMachine, workspaceUsesRunner } from '../lib/composerMachine';
import { TeamMachineKeyHold, TeamMachinePrivateNotice } from './TeamMachineSessionNotices';
import { ComposerMachinePicker } from './ComposerMachinePicker';
import {
  SessionDecisionStrip,
  type StripPart,
  decisionRowKey,
  exceptionAroundTarget,
  findOwnerItemCard,
  revealCriteriaCard,
  revealCard,
  REVIEW_CARD_REVEALED,
  revealOpenItemCard,
  revealQuestionCard,
  revealSettlementCard,
  revealOwnerItemCard,
  type PendingDecisionRow,
} from './DecisionRail';
import {
  CriteriaDecisionReceipt,
  SessionCriteriaDecisionCard,
  type CriteriaDecisionReply,
} from './CriteriaDecisionCard';
import { AnsweredQuestionCard, CoordinatorQuestions, closedQuestionRows, coordinatorQuestions } from './CoordinatorQuestionCard';
import { ResolutionTurnsCtx, useSessionOwnerRequestInserts, useSessionOwnerRequestPointers } from './OwnerRequestCard';
import { scheduleCardPointers, useScheduleRunOfSession, useSessionScheduleCards, useSessionScheduleInserts } from './ScheduleCards';
import {
  OWNER_REQUEST_CHAT_PLACEHOLDER,
  OWNER_REQUEST_CHAT_PREFIX,
  ownerRequestChatContext,
  completeWithQuestionsCopy,
  questionsCompleteEnds,
  resolutionTurnRequestId,
  type OwnerRequest,
  type ResolutionTurnProgress,
} from '../lib/ownerRequests';
import { taskMoveSignal, useCrossingDecisionCards } from './CrossingDecisionCard';
import { AnsweredQuestionsCtx } from './OwnerAnswerLine';
import { answeredItemKey, answersHandedOver } from '../lib/ownerAnswer';
import { StartConfirmationCtx } from './ProjectStartedCard';
import { startConfirmationHandedOver } from '../lib/projectStarted';
import {
  ItemAsCard,
  exceptionCardRows,
  isOwnerExceptionCard,
  ownerExceptionRowsOf,
  resumeFuse,
  openItemChatBanner,
  openItemChatContext,
} from './ProjectProgressStatus';
import {
  ProjectPromotion,
  ProjectPromotionCard,
  ProjectPromotionReceipt,
  promotionChatBanner,
  promotionChatContext,
  promotionItem,
  promotionRecordMoment,
} from './ProjectPromotionCard';
import { ProjectMergeStrip } from './ProjectMergeStrip';
import { InlineLandingCard } from './InlineLandingCard';
import {
  activeLandingsPollInterval,
  isActiveCandidateClaimed,
  isCandidateTerminal,
  mountedLandingCandidateIds,
  projectActiveLandingsQuery,
} from '../lib/landingPolicy';
import { isLandingSessionDetail } from '../lib/landingSession';
import { SessionRecapCard, readHiddenRecap, recapHideKey, rememberHiddenRecap } from './SessionRecapCard';
import { heldByItsSession } from '../lib/landingFix';
import { ProjectStartDialog } from './StartProjectCard';
import {
  CHAT_FACTS_AS_ARMED,
  CHAT_SUBJECT_GONE,
  COORDINATOR_CHAT_PLACEHOLDER,
  chatAboutOf,
  chatIntentOf,
  chatSubjectIn,
  coordinatorChatPath,
  itemChat,
  type ChatAbout,
  type CoordinatorChatSubject,
} from '../lib/coordinatorChat';
import {
  canonicalTimelineMarkerId,
  createTimelinePlacementSource,
  criteriaDecisionReceiptRows,
  isPreWindowMoment,
  missingLiveTailMarkersSignature,
  placeAcceptanceConfirmationMarker,
  placeTimelineMarker,
  recordsBeforeConversation,
} from '../lib/decisionReceipt';
import { acceptanceConfirmationQuery } from '../lib/acceptanceConfirmation';
import {
  DECISION_SEND_BACK_LABEL,
  DECISION_SENDING_BACK_PREFIX,
  EvidenceDecisionReceipt,
  SessionEvidenceDecisionCard,
  evidenceDecisionCardRows,
  evidenceDecisionRefusal,
  sendEvidenceDecision,
} from './EvidenceDecisionCard';
import {
  ACCEPTANCE_PLAN_CHANGE_PREFIX,
  AcceptanceConfirmationReceipt,
  SessionAcceptanceConfirmationCard,
  acceptancePlanChangeContext,
  acceptancePlanChangePlaceholder,
  type SettlementPlanChat,
} from './AcceptanceConfirmationCard';
import {
  START_PROJECT_INTENT,
  mainBranchName,
  projectStarted,
  startMainBranch,
  startPageRow,
  type SettlementQuestion,
  type StartPageRow,
} from '../lib/projectStart';
import { type ProjectDoneDocument } from '../lib/projectDone';
import { ProjectDoneDeclineRow } from './ProjectDoneDeclineRow';
import { ProjectStaleDoneRow } from './ProjectStaleDoneRow';
import { ProjectSessionsDoneCard, SessionProjectSettlementCard } from './ProjectSettlementCard';
import {
  OWNER_SEND_BACK_LABEL,
  OWNER_SENDING_BACK_PREFIX,
  type OwnerConfirmationWaiting,
  OwnerDecisionReceipt,
  ReviewerReturnRecord,
  SessionOwnerConfirmationCard,
  ownerConfirmationWaitingIn,
  ownerDecisionReceiptsIn,
  ownerDecisionRefusal,
  refreshOwnerConfirmationViews,
  reviewerReturnsIn,
  sendOwnerDecision,
} from './OwnerConfirmationCard';
import { OwnerConfirmationReopen } from './OwnerConfirmationReopen';
import { underReviewLine } from './OwnerConfirmationReview';
import { ComposerFileChip } from './ComposerFileChip';
import { ComposerMirror } from './ComposerMirror';
import { ComposerRefMenu, rowTime, showsEmpty, type RefMenuRow, type RefMenuTone } from './ComposerRefMenu';
import { useSearchText } from '../lib/useSearchText';
import { infraMentions, OS_LABEL, runnerTitle, type MentionPick as AtPick } from '../lib/atMentions';
import { machineOs } from '../lib/machineOs';
import { FIND_HINT, openSessionFind, SessionFind } from './SessionFind';
import { ShareModal } from './ShareModal';
import { SessionSettingsDrawer } from './SessionSettingsDrawer';
import { SessionRightColumn } from './SessionRightColumn';
import type { Runner } from './TasksSidePanel';
import { accountsOf } from './AccountSelect';
import { PlanUsageIndicator } from './PlanUsageIndicator';
import { AccountPausedCard } from './AccountPausedCard';
import { RenameField } from './RenameField';
import { Button } from './ui/Button';
import { Checkbox } from './ui/Checkbox';
import { ProjectSessionsSheet } from './ProjectSessionsSheet';
import { useConfirm } from './ui/ConfirmDialog';
import { Image } from './ui/Image';
import { Menu, type MenuItem } from './ui/Menu';
import {
  DRAG_CARD_OFFSET,
  SessionListRow,
  useRowKeyFocus,
  type SessionRowController,
  type SessionRowPress,
  type SessionRowSwipe,
  type SessionRowSwipeButton,
  type SessionRowSwipeState,
} from './SessionListRow';
import { SessionListWindow, type SessionListWindowHandle } from './SessionListWindow';
import { Popover } from './ui/Popover';
import { RunnerUpdateIndicator } from './RunnerUpdateIndicator';
import { RunnerUpdateLaterMenu } from './RunnerUpdateLater';
import { RunnerUpdateNowButton, RunnerUpdateNowPress, useRunnerUpdateNow } from './RunnerUpdateNow';
import { runnerTakesUpdateNow } from '../lib/runnerUpdateNow';
import { Select } from './ui/Select';
import { Spinner } from './ui/Spinner';
import { Textarea } from './ui/Textarea';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { modeChangeInserts } from './PermissionModeLine';
import {
  CONNECT_OWN_MODEL_HREF,
  ModelGroupLabel,
  ModelOptionName,
} from './ModelOptionName';
import { ModeCapsuleValue, ModeOptionLabel, ModeReason, useModeCapsule } from './ModeCapsule';
import {
  autoMenuNote,
  liveRecordedMode,
  type ModeCapsule,
  modeCorrectionRefusals,
  ownerPickPending,
  permissionModeLabel,
  pickBecomesAccountDefault,
  standingRefusal,
} from '../lib/sessionPermissionMode';
import { usePermissionModeChangeHistory } from '../lib/permissionModeChangeHistory';
import type {
  SessionTurnIntent,
  SessionTurnPlacement,
  WatchView,
} from '@orbit/shared';
import {
  accountOfEnv,
  accountToStartOn,
  AgentProvider,
  isOpenCodeFreeModelId,
  orbitModel,
  CONTINUE_MESSAGE,
  ENGINE_CLI_NAMES,
  isEngine,
  quotaLimitModel,
  derivePermissionSemantics,
  encodeCursorModel,
  fastModeAvailable,
  isAccountEngine,
  MAX_PROMPT_CHARS,
  permissionModeAvailableOnRunner,
  runtimeTakesMidTurnSteer,
  STEER_WITHDRAW_ERRORS,
  withEnginePlanUsage,
  type AccountEngine,
} from '@orbit/shared';
import {
  failureFollowsAnsweredMessage,
  lastEchoedUserAttachmentRefs,
  lastTypedMessageEnded,
  lastTypedUserMessage,
} from '../lib/deliveredMessage';
import {
  firstEngineOn,
  installedLogins,
  isConnecting,
  machineDraftPath,
  machineName,
  workspaceCreateBody,
  SETUP_CONNECTING_POLL_MS,
  SETUP_POLL_MS,
  type PickedFolder,
} from '../lib/machineSetup';
import {
  composerPlaceholderFor,
} from '../lib/machineSetupCopy';
import { cloneHeardOf, githubRepositoryOf, hearClone, retryClone, useCloneHeard, useCloneHeardVersion } from '../lib/workspaceClone';
import { CloneWaitNotice, useCloneWait } from './CloneWaitNotice';
import { bindingPlanUsageRow, currentPlanUsageRows, modelPlanUsage } from '../lib/planUsage';
import { useToast } from '../lib/toast';
import { showToast } from '../lib/toastStore';
import { rememberSessionTag, setSessionTags } from '../lib/sessionTags';
import { useSessionTagLevel } from './SessionTagPicker';
import {
  isSessionBusy,
  isSessionLive,
  isSessionQueued,
  isSessionTerminal,
  sessionActivityOf,
  sessionActivityWord,
  sessionHoldReasonOf,
  sessionWaitingOnOf,
  sessionEndedBanner,
  sessionFailedOffline,
  isSessionWorking,
  sessionIsStarting,
  sessionLifecycleLabel,
  sessionLifecycleStateOf,
  drawnAsOpen,
  sessionReadingState,
  sessionRetryPending,
  sessionRunStateOf,
  sessionRunStatusOf,
  sessionSourceRefused,
} from '../lib/sessionState';
import {
  sessionDisplayState,
  sessionDisplayText,
  sessionMarks,
  sessionMarkWord,
  sessionReleasedByMove,
  sessionRowIcons,
  sessionRowMarks,
  sessionRunnerStopped,
  runnerStoppedLine,
  sandboxQueuedLine,
  sessionSandboxQueued,
  type SessionRowIcon,
} from '../lib/sessionDisplay';
import { SessionCreatedTasksIcon, SessionMarkChips, SessionRowIcons, SessionStateGlyph } from './SessionStateDisplay';
import { deliveryFailureExplanation, offersSteerWithdraw, steerDeliveryState } from '../lib/steerDelivery';
import { backgroundWorkIsActive, isSessionTurnActive, outlivingSessionWork } from '../lib/sessionActivity';
import {
  mainCheckoutAskPlaceholder,
  MainCheckoutCtx,
  type MainCheckoutAsk,
  type MainCheckoutTarget,
} from '../lib/mainCheckout';
import { useMainCheckoutController } from './MainCheckoutDrawer';
import type { MainCheckoutRepoHealth } from '@orbit/shared';
import type { OutlivingWork } from '../lib/sessionActivity';
import { shouldPollSessionDetail } from '../lib/sessionDetailPolling';
import { externalSenderLabel, parseExternalSender } from '../lib/externalSender';
import { coordinatorDeliverySentence, parseCoordinatorDelivery } from '../lib/coordinatorDelivery';
import { trashNoteWhen } from '../lib/trashNote';
import { transcriptPlaceholder } from '../lib/transcriptPaint';
import { useDelayedFlag } from '../lib/useDelayedFlag';
import { type AcceptedUserTurn, acceptedUserTurnEvent, queuedTurnEvent } from '../lib/acceptedUserTurn';
import { failureIsOfNewestEcho, withUndeliveredTurn } from '../lib/undeliveredTurn';
import { turnPlacementOf } from '../lib/turnPlacement';
import { commitFailureCopy, resolveCommitPrompt } from '../lib/commitFailure';
import { defaultSessionTurnIntent } from '../lib/sessionTurnIntent';
import { approvalKeys, newApprovalLanding, waitingSessions } from '../lib/approvalLanding';
import {
  composerDraftAfterSend,
  isCurrentWorkUnavailable,
  logicalSendToken,
  resolveConflictLogicalSendToken,
  type LogicalSendToken,
} from '../lib/composerSendState';
import {
  answerDeadline,
  dropPendingSend,
  isSendNotAnswered,
  markNotSent,
  newestSeq,
  SendNotAnsweredError,
  STOP_NOT_ANSWERED,
  withPendingSend,
} from '../lib/pendingSend';
import { STOP_ANSWER_CEILING_MS, STOP_SETTLE_GRACE_MS, stopAnswer, stopSession } from '../lib/stopAnswer';
import { inMemoryCopy, uploadFailureReason } from '../lib/uploadFailure';
import { compatibleUuid } from '../lib/uuid';
import {
  TASK_RUN_RESEND_AFTER_MS,
  TASK_RUN_RESEND_MAX_ATTEMPTS,
  providerSwitchNote as providerSwitchNoteFor,
  readTaskRunConflict,
  routedToSession,
  stillHeldAfterWaiting,
  stopSessionIdFor,
  type TaskRunConflict,
  type TaskRunConflictAction,
} from '../lib/taskRunHandoff';
import { TaskRunHandedOverNotice, TaskRunHandoffNotice, reportTaskRunConflict } from './TaskRunHandoffNotice';
import { newRunRequestToken, runRequestResend } from '../lib/runRequestToken';
import {
  isCompleteShortcutEligible,
  scopedAttachmentCreateBlockedMessage,
  sessionCapabilityOf,
  sessionResumeBlockedMessage,
  sessionResumeBlockedReasonOf,
  sessionSendBlockedMessage,
  sessionSendDispositionOf,
} from '../lib/sessionCapabilities';
import {
  QUEUED_NOTICE_DELAY_MS,
  STARTING_NOTICE_DELAY_MS,
  type QueuedGate,
  isRunnerStopping,
  isRunnerUpdating,
  pendingSlotDescription,
  runnerUpdatingDescription,
  runnerUpdatingMessageText,
  runnerUpdatingTag,
  runnerUpdatingTitle,
  runnerUpdatingWaited,
  cloneRowLabel,
  queuedLabel,
  queuedNoticeVisible,
  queuedTitle,
  isStartAnywayHeld,
  runnerSlotUsage,
  startingDescription,
  startingLabel,
  startingTitle,
  waitElapsedLabel,
  waitingNoticeFor,
  waitingNoticeScope,
} from '../lib/runnerSlots';
import {
  capacityHeldHint,
  capacityHeldTag,
  capacityHeldPop,
  capacityHeldTitle,
  capacityHeldWaited,
  heldByFullRunner,
  isCapacityHeld,
  runNowNote,
  runningOverLimitHint,
  runningOverLimitTag,
  type CapacityGate,
  type RunningOverLimit,
  type SlotMeter,
  slotWaitGate,
  waitingChipHint,
  waitingChipLines,
  waitingChipText,
  waitingTotal,
  type WaitingTally,
} from '../lib/queuedCapacity';
import { type QueuedTurn, type RunEvent, sessionBackgroundQuery, useSessionStream } from '../lib/useSessionStream';
import { SessionConversation } from './SessionConversation';
import { useWikiChatSessionCards } from './WikiDraftCard';
import { currentPromptSuggestion, offeredPromptSuggestion } from '../lib/promptSuggestion';
import { useCloseTaskOverPage, useOpenTaskOverPage, useShowTaskOverPage, useTaskOverPage } from '../lib/taskInPlace';
import { rightSlot, useRightSlot, useSlotOccupant } from '../lib/rightSlot';
import { closeHtmlFile, registerHtmlFilePanel, useOpenHtmlFile } from '../lib/htmlFilePanel';
import {
  OPTIMIZE_SHORTCUT,
  optimizedSendOf,
  usePromptOptimizer,
  type OptimizedInsert,
  type PromptOptimizerTarget,
} from './PromptOptimizer';
import { useProjectIntegration } from '../lib/pollOwner';
import { appUrl, inAccount, pagePath, roleAtLeast, useCurrentAccount, useMayWork, useSeveralAccounts } from '../lib/accounts';
import { useListScope, type ListScope } from '../lib/listScope';
import { waitsOnAnother, type Visibility } from '../lib/teamAccount';
import { PageAccountChip } from './accounts/AccountMark';
import { AnsweredBy, answersToMe, useDeciderOf, useRowWaitsOn, WorkAccessMenu, type WorkRef } from './accounts/WorkInCharge';
import { AudiencePill, MineTeam, useNewWorkVisibility, WorkMark } from './accounts/WorkVisibility';

// The queue's types live with the stream that keeps the queue (lib/useSessionStream); the modules
// and tests that import them from here still can.
export { queuedTurnFromActiveSnapshot, type QueuedTurn } from '../lib/useSessionStream';

export interface LocalStatusCard {
  id: string;
  rows: LocalStatusRow[];
}

interface SessionToastTarget {
  id: string;
  title: string;
  projectId?: string;
}

type PendingSessionOperation =
  | (SessionToastTarget & { token: number; kind: 'merge'; target?: string })
  | (SessionToastTarget & { token: number; kind: 'commit' });

// An attachment staged in the composer: uploaded to the control plane (POST /api/attachments)
// the moment it's picked/pasted, then sent by id with the turn. `previewUrl` is a local
// object URL for the thumbnail — set only for inline images; a non-image file renders as a
// chip (name + size) instead. `id` is set once the upload resolves.
//
// `file` is the local blob, and only something picked here has one. An attachment handed back out
// of a message that was already sent — withdrawn, or taken back undelivered — has no blob and needs
// none: its bytes are on the server under `id`, which is the whole of what a send references. So
// what the chip shows is carried beside the blob rather than read out of it, and `size` is absent
// for the ones the server describes (the queue snapshot reports id and mime, not length).
const NO_COMPOSER_IMAGES: ComposerImage[] = [];

export interface ComposerImage {
  uid: string;
  file?: File;
  name: string;
  mime: string;
  size?: number;
  previewUrl?: string;
  status: 'uploading' | 'done';
  id?: string;
}

/** One press of Send, named so a refusal can be kept beside the message it refused and re-sent
 *  unchanged once the reader has answered it. */
interface ComposerSendVars {
  content: string;
  images: ComposerImage[];
  /** Attachments the control plane already holds, referenced by id — what a re-send carries
   *  of the message it re-sends. Nothing is uploaded again; the bytes never moved. */
  attachmentIds?: string[];
  /** Known mime/name metadata for `attachmentIds`, so optimistic bubbles and put-back chips keep their kinds. */
  attachmentRefs?: readonly TurnAttachmentRef[];
  shell?: boolean;
  intent?: SessionTurnIntent;
  /** Set only by answering a `CONFIRM_SWITCH` — the one thing that authorises stopping the
   *  run that holds this task. Carried on the SEND rather than held in state so the
   *  authorisation travels with the message it was given for. */
  stopSessionId?: string;
  /** Which control pressed Send. Only the auto-retry card's own Retry names itself, and only so
   *  that a refusal about who holds the task is answered where the press was — on the card, whose
   *  offer to re-send is what stopped being true — instead of twice, in two places at once. */
  source?: 'autoRetry';
  /** Prompt optimizer (D2): the text is still exactly what Use put in the box. */
  optimized?: OptimizedSend;
  /** The free-model line's Try: the session is moved onto this model, through its config door while it is live and
   *  on the resume that revives it otherwise, and the words go out on it. */
  model?: string;
  /** Sent by no composer (Compact, from the Context popover; the free-model line's Try): the composer has nothing to do with it,
   *  and what it holds may be somebody's next thought. */
  held?: boolean;
  /** Drawn in the transcript as a pending bubble from the press on (lib/pendingSend): the key of
   *  that bubble. Its words left the composer at the press, so the answer never touches the box. */
  pendingKey?: string;
  /** The pending bubble's own key on the wire, kept for its Retry so a send that did arrive is not
   *  taken twice. */
  clientTurnId?: string;
  /** A new session's first message waiting as a bubble: the create request's own key, so its Retry
   *  answers with the session a lost answer may already have made (migration 1730). */
  clientRequestId?: string;
  /** A new session on the free-model trial (board free-model-trial/01): OpenCode on this pinned free model, and
   *  whether this press is the account's acceptance (`freeTrialConsent`). */
  freeTrial?: { model: string; consent: boolean };
  /** A new session on Orbit's own model of this name, the free credit already accepted. */
  orbitModel?: string;
  /** A new session on the engine a sign-in from the free-model card just made work, on that sign-in. */
  signedInEngine?: string;
  /** A new session in a team: who sees it, as the composer said at the press. */
  visibility?: Visibility;
  /** A new session started from this report, which `content` ends in the reference of; `words` is the text without it. */
  feedback?: FeedbackAttachment & { words: string };
}

/** Navigation state for opening a project's page from here: its "← Back" comes back to this
 *  page (read off the browser's own URL — useLocation() trails it by a render) instead of the list. */
function returnHereState(): { returnTo: string } {
  return { returnTo: pagePath() + window.location.search };
}

/** A send's files, as a pending bubble draws them and as Put back stages them again. */
function pendingAttachmentsOf(vars: ComposerSendVars): { id: string; mime?: string; name?: string }[] {
  const refById = new Map((vars.attachmentRefs ?? []).map((ref) => [ref.id, ref]));
  return [
    ...vars.images.flatMap((im) => (im.id ? [{ id: im.id, mime: im.mime || 'application/octet-stream', name: im.name }] : [])),
    ...(vars.attachmentIds ?? []).map((id) => {
      const ref = refById.get(id);
      return { id, ...(ref?.mime ? { mime: ref.mime } : {}), ...(ref?.name ? { name: ref.name } : {}) };
    }),
  ];
}

// The image types Claude takes as inline content blocks: shown as a thumbnail and capped
// tighter (kept in sync with the runner's image-block dispatch, and with the guest door's
// COMPOSER_IMAGE_TYPES / MAX_COMPOSER_IMAGE_BYTES in attachments.media.ts). Anything else is a
// generic file — any type, up to the server's 25MB cap (attachments.media.ts).
export const ALLOWED_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif'];
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_FILE_BYTES = 25 * 1024 * 1024;

// Compact byte size for a staged file chip ("12 KB", "3.4 MB").
const fmtBytes = (n: number): string => {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / (1024 * 1024)).toFixed(1)} MB`;
};

// UI label <-> claude --permission-mode value — the full set claude 2.1.x accepts.
// Prompting modes (Default/Plan/Accept Edits) work without a TTY because the runner
// routes permission prompts to the orbit approval panel (the MCP permission_prompt
// tool). "Don't Ask" auto-denies anything not pre-allowed; "Bypass" skips all checks.
const MODE_TO_PERMISSION: Record<string, string> = {
  Default: 'default',
  Plan: 'plan',
  'Accept Edits': 'acceptEdits',
  Auto: 'auto',
  "Don't Ask": 'dontAsk',
  Bypass: 'bypassPermissions',
};
const PERMISSION_TO_MODE: Record<string, string> = Object.fromEntries(
  Object.entries(MODE_TO_PERMISSION).map(([label, value]) => [value, label]),
);
const MODE_OPTIONS = Object.keys(MODE_TO_PERMISSION);

type RecordedMode = { actualPermissionMode?: string | null; actualPermissionModeAt?: string | null };
/** The mode the server last recorded a session's engine running in, from whichever of its list row, its detail
 *  and the runner's newest event of it loaded (liveRecordedMode) recorded it later: the row moves first (the Open
 *  list draws the column), the detail on its own read, and a refused or made correction with its event, live. */
function newerRecordedMode(...recorded: Array<RecordedMode | null | undefined>): string | null {
  let newest: RecordedMode | null = null;
  for (const one of recorded) {
    if (!one?.actualPermissionMode) continue;
    if (!newest || Date.parse(one.actualPermissionModeAt ?? '') > Date.parse(newest.actualPermissionModeAt ?? '')) newest = one;
  }
  return newest?.actualPermissionMode ?? null;
}

// New-session hotkey hint. The chord itself accepts ⌘/Ctrl on every platform; only the
// label differs — ⌘ on macOS, Ctrl elsewhere (matches ApprovalPanel's convention). The
// hint is only *shown* in standalone/PWA mode, because a normal browser tab reserves ⌘N
// for "New Window" and the page can't override it — advertising it there would mislead.
const IS_MAC =
  typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent);
const NEW_SESSION_HINT = IS_MAC ? '⌘N' : 'Ctrl N';
const COMPLETE_SESSION_HINT = IS_MAC ? '⌘D' : 'Ctrl D';
/** A runner that carries a session's conversation onto another of its accounts (runner
 *  codex_account_move.go, claude_account_move.go) — the one kind the composer offers the move on.
 *  An Antigravity conversation lives in the session's own directory, never in an account's, so there
 *  is nothing to carry: a runner that keeps Antigravity accounts at all can move one. */
const ACCOUNT_MOVE_CAPABILITY: Record<AccountEngine, string> = {
  codex: 'codex-account-move/v1',
  claude: 'claude-account-move/v1',
  antigravity: ANTIGRAVITY_ACCOUNT_LOGIN_CAPABILITY,
  kimi: 'kimi-account-move/v1',
  cursor: 'cursor-account-move/v1',
};
/** Where a session, and its workspace, keep the account each engine runs on — and whether a session's
 *  was picked by hand. */
const ACCOUNT_FIELD = {
  codex: 'codexAccount',
  claude: 'claudeAccount',
  antigravity: 'antigravityAccount',
  kimi: 'kimiAccount',
  cursor: 'cursorAccount',
} as const satisfies Record<AccountEngine, string>;
const ACCOUNT_PINNED_FIELD = {
  codex: 'codexAccountPinned',
  claude: 'claudeAccountPinned',
  antigravity: 'antigravityAccountPinned',
  kimi: 'kimiAccountPinned',
  cursor: 'cursorAccountPinned',
} as const satisfies Record<AccountEngine, string>;
/** What the composer sends to put a session back on Automatic (PATCH /sessions/:id/account). */
const AUTOMATIC_ACCOUNT = 'automatic';

// 94_000 → "94k", 1_000_000 → "1M". Compact token count for the context gauge.
const fmtTokens = (n: number): string =>
  n >= 1_000_000
    ? `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)}M`
    : n >= 1000
      ? `${Math.round(n / 1000)}k`
      : `${n}`;

// The latest usable context-window occupancy (tokens). New runners report it on
// `turn_end`; a lightweight status event can also refresh the gauge without ending the
// active turn. Older runners omit the field; keep scanning so a later missing value
// does not blank a known reading. Derived from `events` — which holds the boot tail
// page (so it's right on cold open) plus live appends — rather than a separate live signal.
// The window that reading is a fraction of, taken from the same event rather than looked up: the
// runner reports both halves together (see the runner's model_window.go), because a denominator
// resolved separately can describe a different model than the numerator it lands under — a
// mid-session model switch, or a table that never knew this CLI's answer. Older runners send no
// window; the caller then falls back to contextWindowFor.
export function lastContextReading(events: RunEvent[]): { tokens: number; window?: number } {
  for (let i = events.length - 1; i >= 0; i--) {
    const payload = events[i].payload as { contextTokens?: unknown; contextWindow?: unknown } | undefined;
    const ct = payload?.contextTokens;
    if (typeof ct !== 'number' || ct <= 0) continue;
    const cw = payload?.contextWindow;
    return { tokens: ct, window: typeof cw === 'number' && cw > 0 ? cw : undefined };
  }
  return { tokens: 0 };
}

// Donut gauge for the context pill — a distinct silhouette from the linear plan-usage bar so the
// session-local context metric doesn't read as "another usage bar". Brand blue until it
// fills, then ramps amber (≥75%) → red (≥90%) as the window fills. Dashed and empty for an engine
// that never reports one (`unavailable`), apart from the solid empty ring of a reading still to come.
function ContextRing({ pct, tier, unavailable }: { pct: number; tier: 'neutral' | 'warn' | 'danger'; unavailable?: boolean }) {
  const r = 5.5;
  const circ = 2 * Math.PI * r;
  const frac = Math.min(100, Math.max(0, pct)) / 100;
  return (
    <svg
      className={`context-ring context-ring-${tier}`}
      width="14"
      height="14"
      viewBox="0 0 14 14"
      aria-hidden="true"
    >
      <circle
        className="context-ring-track"
        cx="7"
        cy="7"
        r={r}
        fill="none"
        strokeWidth={unavailable ? 1.5 : 2.5}
        strokeDasharray={unavailable ? '2.2 2.2' : undefined}
      />
      {!unavailable && (
        <circle
          className="context-ring-fill"
          cx="7"
          cy="7"
          r={r}
          fill="none"
          strokeWidth="2.5"
          strokeLinecap="round"
          strokeDasharray={circ}
          strokeDashoffset={circ * (1 - frac)}
          transform="rotate(-90 7 7)"
        />
      )}
    </svg>
  );
}

// Context-window gauge for the composer footer: the ring above + percent of the model's context
// window filled by the latest turn; hover/click reveals the token counts. Distinct from plan
// usage — that's the subscription rate limit.
function ContextWindowIndicator({
  tokens,
  reportedWindow,
  model,
  provider,
  modelCatalog,
  configured,
  unavailable,
  actions,
}: {
  tokens: number;
  /** The window this session reported alongside its tokens, when it did. */
  reportedWindow?: number;
  model: string;
  provider?: string;
  modelCatalog?: Runner['modelCatalog'];
  configured?: ConfiguredProvider[];
  /** Why there will never be a reading: an engine that does not report context use (Cursor CLI over
   *  ACP, docs/cursor-runtime-contract.md §4.1), in a sentence. Never a 0% or a token count then. */
  unavailable?: string;
  /** Compact and Start a new coordinator, below the gauge (board 01); absent where neither applies. */
  actions?: Omit<ContextActionsProps, 'pct' | 'onPicked'>;
}) {
  const { t } = useLocale();
  // Controlled, so picking an action closes the popover it was picked in.
  const [open, setOpen] = useState(false);
  if (unavailable) {
    return (
      <Popover
        title={t('sessions.composerContext')}
        side="top"
        align="end"
        openOnHover
        open={open}
        onOpenChange={setOpen}
        nativeButton={false}
        trigger={
          <span className="composer-pill composer-usage" aria-label={t('sessions.composerContextUnavailable')}>
            <ContextRing pct={0} tier="neutral" unavailable />
            <span className="composer-usage-pct">—</span>
          </span>
        }
      >
        <div className="cu-pop">
          <div className="cu-row">
            <div className="cu-head">
              <span className="cu-label">{t('sessions.composerContextWindow')}</span>
              <span className="cu-pct">{t('common.unavailable')}</span>
            </div>
            <div className="cu-reset">{unavailable}</div>
          </div>
        </div>
        {actions && <ContextActions {...actions} pct={0} onPicked={() => setOpen(false)} />}
      </Popover>
    );
  }
  const windowTokens = reportedWindow ?? contextWindowFor(model, modelCatalog, configured, provider);
  // Two things can be missing, and they are not the same thing. Occupancy is missing until the
  // engine reports it — a fresh session, or a first turn still running; "0%" would claim the
  // window is empty when it is in fact filling. The window can be missing too, and then there is
  // no percentage to show at all: the tokens are still a fact worth displaying, but dividing them
  // by a guess is how this gauge spent a release reading 83% when it should have read 17%.
  const known = tokens > 0;
  const sized = (windowTokens ?? 0) > 0;
  const pct = known && sized ? Math.min(100, Math.round((tokens / windowTokens!) * 100)) : 0;
  const headline = !known ? '—' : sized ? `${pct}%` : fmtTokens(tokens);
  const pop = (
    <div className="cu-pop">
      <div className="cu-row">
        <div className="cu-head">
          <span className="cu-label">{t('sessions.composerContextWindow')}</span>
          <span className="cu-pct">{headline}</span>
        </div>
        {sized && (
          <div className={`runner-util ${pct >= 90 ? 'danger' : pct >= 75 ? 'full' : ''}`}>
            <span className="runner-util-fill" style={{ width: `${pct}%` }} />
          </div>
        )}
        <div className="cu-reset">
          {!known
            ? sized
              ? t('sessions.composerNotReportedWindow', { window: fmtTokens(windowTokens!) })
              : t('sessions.composerNotReported')
            : sized
              ? t('sessions.composerTokensOf', { tokens: fmtTokens(tokens), window: fmtTokens(windowTokens!) })
              : t('sessions.composerTokensNoWindow', { tokens: fmtTokens(tokens) })}
        </div>
      </div>
    </div>
  );
  const tier = pct >= 90 ? 'danger' : pct >= 75 ? 'warn' : 'neutral';
  return (
    <Popover
      title={t('sessions.composerContext')}
      side="top"
      align="end"
      openOnHover
      open={open}
      onOpenChange={setOpen}
      // The pill stays the span it was drawn as; the popover makes it a button for the keyboard.
      nativeButton={false}
      trigger={
        <span
          className="composer-pill composer-usage"
          aria-label={
            !known
              ? t('sessions.composerContextNotReported')
              : sized
                ? t('sessions.composerContextUsed', { percent: String(pct) })
                : t('sessions.composerContextTokens', { tokens: fmtTokens(tokens) })
          }
        >
          <ContextRing pct={pct} tier={tier} />
          <span className="composer-usage-pct">{headline}</span>
        </span>
      }
    >
      {pop}
      {actions && <ContextActions {...actions} pct={pct} onPicked={() => setOpen(false)} />}
    </Popover>
  );
}

type TranslateFn = Translator['t'];

const PICKED_MENU_KEYS = {
  complete: 'sessions.consolePickedComplete',
  delete: 'sessions.consolePickedTrash',
  restore: 'sessions.consolePickedOpen',
  purge: 'sessions.consolePickedDelete',
} as const;
type PickedAction = keyof typeof PICKED_MENU_KEYS;

/** Copy for rows picked with Shift/⌘-click and for emptying Trash (docs/mocks/session-multi-select-trash). */
const pickedCopy = (t: TranslateFn) => ({
  sessions: (n: number) => t('sessions.listSessionCount', { count: n }),
  menu: (action: PickedAction, n: number) => t(PICKED_MENU_KEYS[action], { count: String(n) }),
  clear: t('sessions.listClearSelection'),
  filed: (n: number, folder: string | null) =>
    folder ? t('sessions.consolePickedFiled', { count: n, folder }) : t('sessions.consolePickedUnfiled', { count: n }),
  selectAll: t('sessions.consoleSelectAll'),
  purgeTitle: (n: number) => t('sessions.listDeleteCountTitle', { count: n }),
  purgeBody: (n: number) => t('sessions.consolePickedPurgeBody', { count: n }),
  questionsTitle: (sessions: number) => t('sessions.listWithdrawTitle', { count: sessions }),
  questionsBody: t('sessions.listWithdrawDetail'),
  cannotComplete: (n: number) => t('sessions.listCannotComplete', { count: n }),
  emptyTitle: t('sessions.listEmptyTrashTitle'),
  // The count when the whole Trash is loaded, as Gmail's "This action will affect all N conversations".
  emptyBody: (workspace: string | null, n: number | null) => {
    const trash = workspace ? t('sessions.consoleTrashOf', { workspace }) : t('sessions.consoleThisTrash');
    return n == null ? t('sessions.consoleEmptyTrashAll', { trash }) : t('sessions.consoleEmptyTrashCount', { count: n, trash });
  },
  // What the reaper does on its own (apiserver reaper.service.ts), said where the Trash is listed.
  retention: t('sessions.consoleTrashRetention', { days: String(TRASH_RETENTION_DAYS) }),
});

// The slices of the session list, in menu order. Open is the overwhelmingly common
// one, so the others live in the header's scope menu rather than a permanent tab row. All, the widest,
// leads (docs/mocks/session-scope-all): Open and Completed together, never Trash.
type SessionView = SessionListView;
const SESSION_VIEWS = [
  { value: 'all', label: 'sessions.listAll' },
  { value: 'open', label: 'common.statusOpen' },
  { value: 'completed', label: 'common.statusCompleted' },
  { value: 'trash', label: 'common.statusTrash' },
] as const satisfies readonly { value: SessionView; label: string }[];

// How close to the end of the loaded session list the scroll has to get before the next
// page is asked for — the last row in view this many items from the end, so the list is already
// widened by the time the user reaches the bottom.
const SESSION_LOAD_MORE_ROWS = 4;
/** How long a finger rests on a phone's session row before its menu opens, as iOS's context menu. */
const LONG_PRESS_MS = 500;

// Drag-resizable width of the left session column, persisted across reloads.
type ListSection = {
  key: string;
  title: string;
  tag: SessionTagRef | null;
  sessions: Array<SessionProjectEntry<SessionListItem>>;
};
const SESSION_COL_KEY = 'orbit.sessionColWidth';
// The project's sessions column at the conversation's right edge: the list's widths, its own width.
const PROJECT_COL_KEY = 'orbit.projectColWidth';
// Whether the user folded the project column by hand (owner 2026-11-11, board 4): kept per browser, and
// it stays folded until the title bar's Project sessions button is pressed again.
const PROJECT_COLUMN_FOLDED_KEY = 'orbit.projectColumnFolded';
/** The list's view when the owner last chose All or Open: All is kept (docs/mocks/session-scope-all ④), Open is
 *  the default. Completed and Trash are visits, so they are not. */
const SESSION_LIST_VIEW_KEY = 'orbit.sessionListView';
const storedSessionView = (): SessionView => {
  try {
    return localStorage.getItem(SESSION_LIST_VIEW_KEY) === 'all' ? 'all' : 'open';
  } catch {
    return 'open';
  }
};
// Narrower than this, the conversation does not take the column beside it: the column folds by itself,
// and unfolds again once the window is wide enough (owner 2026-11-11, board 4).
const PROJECT_COLUMN_MIN_CONVERSATION = 480;
// The project column may be dragged to half the window, but never so wide that the conversation drops under
// PROJECT_COLUMN_MIN_CONVERSATION, and never capped below 480px (as on the Mac).
const PROJECT_COL_MAX_FLOOR = 480;
// Session settings as a column in the project column's slot (docs/mocks/session-settings-column): its own width.
const SETTINGS_COL_KEY = 'orbit.settingsColWidth';
const SETTINGS_COL_MIN = 300;
const SETTINGS_COL_DEFAULT = 340;
// The conversation may narrow further beside its settings than beside the project column before the column has to
// lie over it: the settings are a passing look, and floating them is what the column replaced.
const SETTINGS_MIN_CONVERSATION = 360;
// An HTML file a reply linked, in the same slot (docs/mocks/html-preview-panel): its own width, wider than a
// list's, since a mock board is drawn for a desktop. The conversation may narrow to 360px beside it, as beside its
// settings: the reply that explains the board is short, and looked at in passing. With less room it lies over the
// conversation, as the project column does.
const HTML_COL_KEY = 'orbit.htmlColWidth';
const HTML_MIN_CONVERSATION = 360;
const HTML_COL_MIN = 360;
const HTML_COL_DEFAULT = 700;
const SESSION_COL_MIN = 200;
const SESSION_COL_MAX = 560;
const SESSION_COL_DEFAULT = 320;

// The session list's sections that fold to their heading, each with the key that persists it across reloads.
const FOLD_KEYS: Record<string, string> = {
  Pinned: 'orbit.sessionPinnedCollapsed',
  'Needs you': 'orbit.sessionNeedsYouCollapsed',
};

// Two taps on the composer this close in time and place are one double-tap (the platforms' own
// double-tap window).
const DOUBLE_TAP_MS = 300;
const DOUBLE_TAP_SLOP_PX = 24;

// Distance from the top (px) at which scrolling up pulls in the next older page — and, in a window
// opened at a record, from the bottom at which scrolling down pulls in the next newer one.
const LOAD_OLDER_AT = 400;
// A ceiling on the pages "Jump to the beginning" may pull in at once — the same one ⌘F's jump
// runs under (SessionFind's MAX_LOAD_PAGES), for the same reason: 30 pages is well past the
// deepest session in this deployment, so it bounds a runaway without being a working limit. A
// session deeper than that keeps the control, and a second press carries on from where it left.
const JUMP_TO_START_PAGES = 30;
// The same ceiling on the pages the pill's search for the person's question may pull in.
const MINE_SEARCH_PAGES = JUMP_TO_START_PAGES;
// How long a pinned transcript's tail has to sit out of view, with no content update in between,
// before the jump-to-bottom button offers it anyway (`stranded`; the clients' ConsoleView waits the
// same). The follow a content update triggers lands just after the rows grew, and the gap read in
// between — the normal state while a reply streams — must not flash the button.
const STRANDED_AFTER_MS = 400;
// How long a card the transcript was opened at is held in place with nothing moving it (see
// landingRef): long enough for the rest of the first page, the receipts read beside it, translations
// and images to land above it, short enough that a reader who never touches the scroller is not held
// against a conversation that keeps changing.
const LANDING_QUIET_MS = 5000;
// How long a project row's request to open at a waiting card stands with no such card drawn: one
// answered elsewhere before the open is never drawn, and a request left standing fired on whatever
// waiting card appeared later, moving a reader by then reading something else.
const WAITING_REVEAL_EXPIRES_MS = 10_000;
/** A card still waiting on the reader, in the order the transcript draws them: a tool approval or
 *  question, a request Orbit's owner door asked, a coordinator's question not yet answered, an open
 *  item. Answered and snoozed forms carry none of these. On a phone a coordinator's question is its
 *  `ReviewCard` preview, the form itself in the dialog the preview opens: the preview is the one
 *  in the transcript, under the card's `question-<itemId>` id. An answered question's record is a
 *  `review-card` under `question-record-<itemId>`, drawn inside the transcript above the open one,
 *  so it is excluded by name: matching it sent the row to the oldest record loaded. */
export const WAITING_CARD_SELECTOR =
  '[data-waiting-card], .owner-request-card, .coordinator-question:not(.answered-question), .review-card[id^="question-"]:not(.answered-question-inline), [data-open-item]';
/** How far below the scroller's top edge a revealed waiting card's top comes to rest: a little air
 *  above the card. It used to clear the "Jump to the beginning" pill floating over the transcript;
 *  that pill is in the header now, outside the scroller. */
export const WAITING_CARD_GAP = 16;
/** How long a page of older messages may take before the top pill says "Loading earlier messages…":
 *  under a second, so a fast page shows nothing and a slow one is not a silent stall at the top. */
const LOADING_OLDER_SHOW_AFTER_MS = 1000;
/** Once said, how long it stays at least, so a page landing just after the delay does not flash it. */
const LOADING_OLDER_MIN_SHOWN_MS = 500;

// Shell-style composer history, kept per-session in localStorage so the Up/Down arrows
// recall only this session's recently sent prompts (never another session's). Stored
// oldest-first, newest last; capped so it can't grow without bound. Keyed by session id;
// a not-yet-created session (new-session draft) has no id and so no history to recall.
const HISTORY_KEY_PREFIX = 'orbit.composerHistory:';
const HISTORY_MAX = 100;
const historyKey = (sessionId: string): string => `${HISTORY_KEY_PREFIX}${sessionId}`;
function loadHistory(sessionId?: string | null): string[] {
  if (!sessionId) return [];
  try {
    const arr = JSON.parse(localStorage.getItem(historyKey(sessionId)) ?? '[]');
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
export function pushHistory(sessionId: string | undefined, entry: string): void {
  if (!sessionId) return;
  const e = entry.trim();
  if (!e) return;
  const list = loadHistory(sessionId);
  if (list[list.length - 1] === e) return; // skip if identical to the last sent
  list.push(e);
  while (list.length > HISTORY_MAX) list.shift();
  try {
    localStorage.setItem(historyKey(sessionId), JSON.stringify(list));
  } catch {
    // ignore quota/serialization errors — history is best-effort
  }
}

// Recent sessions read better as relative time ("3h ago"); anything older than a
// day falls back to an absolute month/day stamp. hour12:false keeps it compact.
const fmtTime = (d: string | undefined, t: TranslateFn, language: UiLanguage): string => {
  if (!d) return '';
  const at = new Date(d).getTime();
  const diff = Date.now() - at;
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  if (diff >= 0 && diff < min) return t('sessions.ownerRequestJustNow');
  if (diff >= 0 && diff < hour) return localizedAgo(`${Math.floor(diff / min)}m ago`, t);
  if (diff >= 0 && diff < day) return localizedAgo(`${Math.floor(diff / hour)}h ago`, t);
  return new Date(at).toLocaleString(dateLocales(language), {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

/** A row's time (contracts/session-list-order.fixtures.json): how long the turn has run while its spinner shows, nothing if
 *  the server sent no start, and otherwise when the row was listed, so the time agrees with where the row sits. */
export const sessionRowTime = (s: any, t: TranslateFn = englishT, language: UiLanguage = 'en'): string => {
  if (statusGlyphMotion(s) === 'spinner') return s.currentTurnStartedAt ? spanWords(sessionElapsed(s.currentTurnStartedAt), t) : '';
  return fmtTime(sessionListedAt(s) ?? undefined, t, language);
};

// Shorten a tool id for the live status line: mcp__orbit__task_create -> task_create;
// plain tool names (Bash, Read, Edit) pass through unchanged.
const fmtTool = (name: string): string => name.replace(/^mcp__[^_]+__/, '');

// The calls that launch a sub-agent (the server's RUNTIME_SUBAGENT_TOOLS, shortened by fmtTool). While
// one is still the tool in flight (a synchronous Agent, a foreground delegate) the row names the
// sub-agent's work — "Agent: <description>…" — rather than "Running delegate…".
const SUBAGENT_LAUNCH_TOOLS = new Set(['Task', 'Agent', 'Workflow', 'delegate']);

// The runner's own sentence about a finished commit — which background jobs were live in the
// checkout while it committed, and what it did about them (commitResultMessage). Trimmed because a
// whitespace-only value would otherwise draw an empty detail row; null and blank both mean "the
// runner said nothing", which is not a line to draw.
const runnerCommitLine = (value?: string | null): string | undefined => value?.trim() || undefined;

// "Background process running" / "N background processes running" — shown when a session is
// parked at AWAITING_INPUT but still has live background shells (server-tracked
// runningBgCount, from Session.runningBgShells), so it doesn't read as idle.
const bgRunningLabel = (n: number, t: TranslateFn): string => t('sessions.lineBackground', { count: Math.max(1, n) });

// "Running Agent" / "Running N agents" — shown while a session is working and has a sub-agent
// (Task/Agent tool) in flight (server-tracked runningSubagentCount, from Session.runningSubagents).
// These are the RUNTIME's own sub-agents, unrelated to a Workspace.
// The async Agent tool_result lands at once, so lastToolUse can't carry this on its own.
const subagentRunningLabel = (n: number, t: TranslateFn): string => t('sessions.lineRunningAgents', { count: Math.max(1, n) });

// The list row's words for the same, naming what the newest one is doing when the server knows
// (runningSubagentTitle, its launch call's description): "Agent: Deploy …" for one, "Running 2
// agents · Deploy …" for several. Without a title it is the label above. The row only — the header
// and the glyph keep the short label.
const subagentRunningLine = (s: any, t: TranslateFn): string => {
  const count = Math.max(1, s.runningSubagentCount ?? 0);
  const title = typeof s.runningSubagentTitle === 'string' ? s.runningSubagentTitle.trim() : '';
  return title ? t('sessions.lineAgentDoing', { count, title }) : t('sessions.lineRunningAgentsEllipsis', { count });
};

// Whether to draw this session as working. RUNNING is the dispatched case. The second one is a
// turn the runtime started for itself — a background task reporting in, a scheduled wake-up —
// which never reaches /turn-complete and so stays parked at AWAITING_INPUT for its whole
// duration, streaming tools and replies the whole time. Server-tracked
// (Session.engineTurnActive), since only the event stream can see it; absent when talking to an
// older control plane, which simply keeps the old parked reading. Both cases get the same glyph,
// header word and list line — without this the row says "Waiting for your reply" over a session
// the user can watch working. Outranks parkedWorkLabel below: this is the workspace itself
// generating, not something it left running behind a finished turn.
export const isGenerating = (s: any, state: string): boolean =>
  state === 'RUNNING' || (state === 'AWAITING_INPUT' && s.engineTurnActive === true);

// Live background work that outlives a parked (AWAITING_INPUT) turn — an async sub-workspace
// (Task/Workspace) and/or background shells. Returns the label to surface (sub-workspace wins) with
// the kind behind it, or null when the session is genuinely idle. Shared by the list line,
// status glyph and header so all three agree a parked-but-still-working session isn't
// "waiting for your reply" — and agree on how emphatically to say so: a sub-workspace is the
// workspace still working, while a background shell is usually a dev server or watcher the workspace
// deliberately left up, which keeps reporting for the rest of the session's life.
//
// `active` splits that last case in two without changing a word of it: the same glyph and the same
// "N background processes running" line, but breathing while at least one of those processes is a
// JOB with an end (backgroundWorkIsActive). A job is work the agent started and is waiting on; a
// `service` is the thing that made this static. Nothing else about the row moves.
type ParkedWork = { text: string; kind: OutlivingWork; active: boolean };

// The words for a wait that will resume this parked session: the caller's own for the watches it
// holds (`watching`), else the server's word when it says something else will (activity WAITING — a
// scheduled wake-up, an armed auto-retry, a watch the caller did not hand in). Null when nothing
// will, which is the only parked session that is really waiting for your reply. Null for a session the server calls
// IDLE: a wake to come is no reason to say anything special about it (the owner, 2026-11-27).
const resumeWords = (s: any, watching: string | null | undefined, t: TranslateFn): string | null =>
  sessionDisplayState(s)?.phase === 'IDLE'
    ? null
    : watching ?? (sessionActivityOf(s) === 'WAITING' ? sessionActivityWord('WAITING', t) : null);
const parkedWorkLabel = (s: any, t: TranslateFn): ParkedWork | null => {
  const kind = outlivingSessionWork(s);
  if (!kind) return null;
  return kind === 'subagent'
    ? { text: subagentRunningLabel(s.runningSubagentCount, t), kind, active: true }
    : { text: bgRunningLabel(s.runningBgCount, t), kind, active: backgroundWorkIsActive(s) };
};

// A queued turn the server says is on hold (`waitingOn` HOLD: the dispatch pause, a paused account, an
// unavailable provider) where the queue would otherwise say only "Queued": no gate of a runner names it.
// A paused account names itself (`holdReason`), whatever gate the runner reports beside it: only switching the
// account or resuming it lets the session start.
const holdWord = (s: any, t: TranslateFn): string | null => {
  if (sessionHoldReasonOf(s) === 'ACCOUNT_PAUSED') return sessionMarkWord('ACCOUNT_PAUSED', t);
  return sessionWaitingOnOf(s) === 'HOLD' && s.queuedReason === null ? sessionMarkWord('ON_HOLD', t) : null;
};

// The line shown under a session title. For a LIVE (openable) session that's working we
// surface its current state — the tool in flight, that it's blocked on you, or a bare
// "Running…" — so the row never collapses to just a title with no sign of progress.
// Otherwise it's the flattened last reply, falling back to the run's own state word.
// `tone` drives the colour: blue = working, amber = needs you, grey = queued, a left-up
// background process or a watch that will resume it, default = reply content.
type SessionLine = {
  text: string;
  tone: 'preview' | 'running' | 'approval' | 'queued' | 'background' | 'watching' | 'review' | 'warning';
  /** The row's tooltip, where the line leaves out why: a full runner, run or batch says which. */
  hint?: string;
};
// The line for a message the workspace hasn't answered yet, marked with who sent it (`sentBy`).
// Prefixed, because the preview line is otherwise the workspace's voice: unmarked, a message and a
// reply to it read exactly alike, and "has it answered me yet?" is the one question the list has to
// answer while a turn is running. Same flattening as a reply preview — it may be markdown too.
const sentLine = (text: string, sender: string, t: TranslateFn): SessionLine => ({
  text: t('sessions.lineSaid', { sender, text: plainPreview(text) }),
  tone: 'preview',
});
export const SENT_BY_YOU = englishT('sessions.lineYou');
// Who sent the message a row previews (`lastUserText`). "You" only for the owner's own words — and
// for every message from an older server, which names no sender. A message another Orbit session sent
// (`session_send`, `project_send`) names that session (`lastUserFrom`) as the conversation's card
// names it: its title, or what an untitled one is called (docs/session-list-projects-design.md §3.5,
// owner 2026-11-07). A coordinator's unanswered message is usually a task's report, which "You:" put
// in the owner's mouth.
//
// Somebody outside Orbit — a member of a connected Feishu group (`lastUserFromExternal`,
// docs/feishu-bot-design.md §8.2) — is named the way the conversation names them over their words:
// `From Feishu · <name>`. One message has one sender, so this is asked first.
const sentBy = (s: any, t: TranslateFn): string => {
  const outsider = parseExternalSender(s.lastUserFromExternal);
  if (outsider) return externalSenderLabel(outsider, t);
  const from = s.lastUserFrom;
  if (!from || typeof from !== 'object') return t('sessions.lineYou');
  return (typeof from.title === 'string' ? from.title.trim() : '') || t('sessions.listUntitled');
};
// Keep this literal declaration: native parity tests read the web source directly.
export const SENT_BY_ORBIT = 'Orbit';
// The line for a message Orbit wrote itself (`lastUserFromOrbit`, docs/session-list-projects-design.md
// §3.5, owner 2026-11-07), or null for anybody else's: Orbit says it, never "You", which put "You: From
// Orbit · project …" on a coordinator's row while it read the notification. A notification the
// conversation draws as a line says that line's own sentence, from the card the server read it with
// (`coordinatorDeliverySentence`); any other says its first line, flattened like a preview — the rest is
// written for the agent. An older server sends no mark, and every message reads as before.
const orbitLine = (s: any, t: TranslateFn): SessionLine | null => {
  const orbit = s.lastUserFromOrbit;
  if (!orbit || typeof orbit !== 'object') return null;
  const card = parseCoordinatorDelivery(orbit);
  const said = card
    ? coordinatorDeliverySentence(card)
    : plainPreview(String(s.lastUserText).split('\n').find((line) => line.trim() !== '') ?? '');
  return { text: t('sessions.lineSaid', { sender: SENT_BY_ORBIT, text: said }), tone: 'preview' };
};

// The five owner items, one word each: no project and no count, because a row is one line and the
// project it is about is the conversation the row already names (contract §7.6 V13). The native
// banner and card say these same words, and `OwnerItemCardsTests` holds the two ends to each other.
/** The kinds this row can name, and the words it says for each, for an item whose project's main branch
 *  is `main` by name (the item's `mainBranch`): a merge approval names the branch it merges into. A kind
 *  missing here — one this build does not know — falls back to the approval wording rather than naming
 *  nothing. */
const ownerItemWords = (main: string, t: TranslateFn): Record<string, string> => ({
  PROMOTION_APPROVAL: t('sessions.lineApproveMerge', { branch: main }),
  COORDINATOR_QUESTION: t('sessions.lineCoordinatorQuestion'),
  ESCALATED: t('sessions.lineEscalated'),
  FUSE_PAUSED: t('sessions.linePaused'),
  // Revision 29's fifth (§10.7, owner 2026-10-28): a banner says it as `Landed without your confirmation · <project>`.
  LANDED_WITHOUT_CONFIRMATION: t('sessions.lineLandedUnconfirmed'),
});
const OWNER_ITEM_NEED_SEPARATOR = ' · ';

/**
 * The item a row names: the oldest one it can name, which is the same item the needs-you bar above
 * the list points at. Mirrors `NeedsYouLogic.oldestItemWord` — an unparseable instant sorts last
 * rather than first, so it cannot beat an item whose wait is known.
 */
const ownerItemWord = (s: any, t: TranslateFn): string | null => {
  let oldest: { word: string; at: number } | null = null;
  for (const item of s.ownerItems ?? []) {
    const kindWord = ownerItemWords(mainBranchName(item?.mainBranch), t)[item?.kind];
    const word = item?.kind === 'ESCALATED' && item?.need
      ? `${kindWord}${OWNER_ITEM_NEED_SEPARATOR}${item.need}`
      : kindWord;
    if (!word) continue;
    const at = Date.parse(item?.since ?? '');
    const key = Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : at;
    if (oldest === null || key < oldest.at) oldest = { word, at: key };
  }
  return oldest?.word ?? null;
};

/** Why a message sent into a running turn waits for the next one when the turn is another member's. */
const ANOTHER_MEMBERS_TURN = "Another member's turn is running, so your message waits for the next one.";

// What a row that is waiting on you says. The server names the kind when everything it counted is
// one kind with words of its own (`waitingKind`), and the row says it: an OWNER_CONFIRMED task's run
// in the confirmation card's words, one of the four owner items in the words the bar and the card
// share — a row reading "Waiting for approval" over an escalated exception describes the one thing
// that is certainly not happening — and a project waiting to be started, "Ready to start". Anything
// else waiting on you keeps the approval wording.
// Only the words change — the row still carries no button: the one place to answer is the card in
// the session.
const waitingLabel = (s: any, t: TranslateFn): string => {
  if (s.waitingKind === 'OWNER_CONFIRMATION') return t('projects.confirmTaskWaiting');
  if (s.waitingKind === 'OWNER_ITEM') return ownerItemWord(s, t) ?? t('sessions.lineWaitingForApproval');
  // A project its coordinator asked to start: the row says what the card in it asks, not an
  // approval nobody is being asked for.
  if (s.waitingKind === 'START_REQUEST') return t('projects.startReadyToStart');
  if (s.waitingKind === 'DONE_REQUEST') return t('projects.doneReadyToClose');
  if (s.waitingKind === 'RECORD_AS_DONE') return t('projects.doneProjectRecordAsDoneRow');
  // What a session asked of you (`request_owner_action`), all of one kind, in that kind's word, and
  // task moves waiting on you: "Approve task move" / "Approve N task moves" (shared `ownerRequestRowWord`).
  if (s.waitingKind === 'MOVE_REQUEST') {
    const moves = (s.taskMoves ?? []).reduce((sum: number, group: { count: number }) => sum + group.count, 0);
    if (moves > 0) return t('sessions.lineApproveMoves', { count: moves });
  }
  const asked = s.waitingKind === 'OWNER_REQUEST'
    ? OWNER_REQUEST_ROW_KEYS[s.ownerRequests?.[0]?.kind as SessionOwnerRequestKind] : undefined;
  return t(asked ?? 'sessions.lineWaitingForApproval');
};
const OWNER_REQUEST_ROW_KEYS = {
  DECISION: 'sessions.lineDecisionForYou',
  SECRET: 'sessions.lineKeyNeeded',
  MANUAL_STEP: 'sessions.lineStepsForYou',
  CONFIRM: 'sessions.lineConfirmForYou',
  WIKI_CREATE: 'sessions.lineCreateWiki',
  PUBLIC_PREVIEW: 'sessions.linePublicPreview',
} as const satisfies Record<SessionOwnerRequestKind, string>;

// `watching` is this session as an observer — what its row says about the live watches that will
// resume it (lib/watches `watchingSessions`) — and absent wherever a caller holds no watches.
// `recaps` is the account's Session recaps switch (Settings): on unless turned off, and off means
// the row falls through to the raw reply exactly as it did before the recap existed. It only ever
// gates that one line — every live line above it is untouched.
// `machine` is the runner the session runs on, by name: a session held for the Claude region says
// that Anthropic is unavailable there (claudeRegionHeldWords), where it is known.
export const sessionLine = (
  s: any,
  live: boolean,
  watching?: SessionWatching | null,
  recaps = true,
  machine?: string | null,
  managedOfflineLabel?: string | null,
  t: TranslateFn = englishT,
): SessionLine => {
  // `sessionReadingState`, not the run's own status: a refused SOURCE is over (SR34) and its row
  // wears what a dead run wears, rather than the Starting line the wait would otherwise draw.
  const state = sessionReadingState(s);
  // Somebody is waiting on YOU here, which outranks everything else the row could say: every other
  // line reports what the workspace is doing, and this one is the only one you can act on.
  //
  // Deliberately OUTSIDE the generating gate it used to live inside. A blocked tool call keeps the
  // turn open, so "generating" was a free ride for it; the owner decisions the server now counts
  // here (see `owner-decision-signal.ts`) are held open by nobody, so they outlive the turn that
  // delivered their card and sit on a PARKED conversation. Inside the gate, a real criteria
  // decision waiting for an answer left this row reading as an idle reply preview.
  if (live && (s.pendingApprovals ?? 0) > 0)
    return { text: waitingLabel(s, t), tone: 'approval' };
  // The same place for a run whose report is still with its reviewer (contract §5 N3): its card is
  // drawn and can be pressed, but nobody is asking the owner yet, so the row says who has it in the
  // secondary tone — never the amber of a row waiting on you, and never counted.
  if (live && s.confirmationUnderReview)
    return { text: underReviewLine(s.confirmationUnderReview.reviewerTitle, t), tone: 'review' };
  // Outranks the generating preview below. While the engine is starting, or compacting, it has
  // produced nothing since the wait began, so that preview would echo the message back as though it
  // were being answered (see waitingNoticeFor). Blue, because this is progress — just not the
  // agent's yet.
  // Its runner stopped cleanly (the server's runnerAway): nothing runs, so no running line; it resumes when the
  // runner starts again.
  if (live && sessionRunnerStopped(s)) return { text: runnerStoppedLine(t), tone: 'queued' };
  // A claim a full runner keeps waiting for its slot reads as the queued wait it is, in the queued row's own words.
  const slotWait = live ? slotWaitGate(s) : null;
  if (slotWait) return { text: t('sessions.subagentWaitingForSlot'), tone: 'queued', hint: capacityHeldHint(slotWait, machine, Date.now(), t) };
  if (live && waitingNoticeFor(s)) return { text: `${startingLabel(s, t)}…`, tone: 'running' };
  if (live && isGenerating(s, state)) {
    if (s.lastToolUse && SUBAGENT_LAUNCH_TOOLS.has(fmtTool(s.lastToolUse)) && (s.runningSubagentCount ?? 0) > 0)
      return { text: subagentRunningLine(s, t), tone: 'running' };
    if (s.lastToolUse) return { text: t('sessions.lineRunningTool', { tool: fmtTool(s.lastToolUse) }), tone: 'running' };
    // A sub-workspace in flight: lastToolUse is already cleared (the async Workspace tool_result +
    // the parent's own system progress events), so surface it explicitly instead of falling
    // through to the muted last-reply preview, which reads as idle.
    if ((s.runningSubagentCount ?? 0) > 0)
      return { text: subagentRunningLine(s, t), tone: 'running' };
    // The workspace hasn't answered yet: show the message it was sent (the server keeps lastUserText
    // from the moment it is enqueued until a reply lands) instead of the previous turn's reply,
    // which would read as if this one had already been answered. It's content, not status — the
    // spinner already carries "working" — so it takes the muted preview tone, not blue.
    if (s.lastUserText) return orbitLine(s, t) ?? sentLine(s.lastUserText, sentBy(s, t), t);
    if (s.lastAssistantText) return { text: plainPreview(s.lastAssistantText), tone: 'preview' };
    return { text: t('sessions.lineRunning'), tone: 'running' };
  }
  if (live && state === 'QUEUED') {
    const held = claudeRegionHeldWords(s, machine, t);
    // A full runner, run or batch reads in plain words, and the tooltip says which one is full and how
    // the slots are taken (board session-row-runner-full: the owner picked C, plain words only, since
    // the row's own time already counts the wait).
    if (!held && isCapacityHeld(s))
      return { text: t('sessions.subagentWaitingForSlot'), tone: 'queued', hint: capacityHeldHint(s, machine, Date.now(), t) };
    // A runner draining for its update is the one queue word in the warning colour (board 2 ①): it
    // can last hours, and only the owner can shorten it.
    // Held by its clone, the row says git's percentage once this tab has heard one (board clone-progress-wait-card ④).
    const cloned = !held && s.queuedReason === 'WORKSPACE_CLONING' ? cloneHeardOf(s.workspace?.id) : null;
    if (cloned?.state === 'CLONING' && cloned.progress !== null) return { text: cloneRowLabel(cloned.progress, t), tone: 'queued' };
    // Keep Free's hold takes the warning colour too: only the owner can free the space (board
    // workspace-disk-low-mark, S2). So does a paused account: only the owner can switch or resume it.
    const owners =
      !held && (isRunnerUpdating(s) || s.queuedReason === 'disk_below_floor' || sessionHoldReasonOf(s) === 'ACCOUNT_PAUSED');
    return { text: held ?? holdWord(s, t) ?? queuedLabel(s, managedOfflineLabel, t), tone: owners ? 'warning' : 'queued' };
  }
  // Parked (AWAITING_INPUT) but still doing background work — a sub-workspace and/or background
  // shells that outlive the turn — so it doesn't read as idle. A spawned sub-workspace parks the
  // parent at AWAITING_INPUT while it runs, so this (not the RUNNING branch) is what usually
  // surfaces "Running Agent…".
  const parked = live ? parkedWorkLabel(s, t) : null;
  if (parked?.kind === 'subagent') return { text: subagentRunningLine(s, t), tone: 'running' };
  // Parked with its sandboxes all waiting for room: the strip's words take the line from the watch, the recap and the
  // reply, as the glyph takes the strip's clock (docs/mocks/sandbox-strip-queued-clock, option A).
  if (live && sessionSandboxQueued(s)) return { text: sandboxQueuedLine(t), tone: 'queued' };
  // Parked on a live watch that will resume it: not idle, not waiting on you, and — whatever else it
  // left running — not a background process (contract §9.2). Said in the strip's own line, so the row
  // and the strip above its composer read the same.
  const resume = resumeWords(s, watching?.line, t);
  if (live && resume && state === 'AWAITING_INPUT') return { text: resume, tone: 'watching' };
  // A background process it left up does not take the line from what the session said or was told:
  // the unanswered message, the recap and the reply all outrank it (the owner, 2026-11-16). The row's
  // glyph still says a process is up; the words only fill a row that has nothing else to say.
  // A message that never got an answer — the turn was interrupted, or failed, before any reply
  // landed — outranks the previous turn's reply: it's the newer of the two, and it's what the
  // session is left waiting on. The server only keeps lastUserText while it stands unanswered.
  if (s.lastUserText) return orbitLine(s, t) ?? sentLine(s.lastUserText, sentBy(s, t), t);
  // The rolling recap (0418) takes the place of the reply preview it used to show: the sentence
  // the server wrote about the session, not the raw last reply flattened down to one line. Only
  // here — below every live line above — so a working session still says what it is doing. Off
  // with the account's Session recaps switch, the row falls through to the reply preview below.
  // Unlabelled, as a project row's always was (the owner, 2026-10-22): the whole line is the
  // sentence, and when it was written is the Recap card's to say, at the conversation's end.
  if (recaps && typeof s.recapText === 'string' && s.recapText.trim())
    return { text: s.recapText.trim(), tone: 'preview' };
  if (s.lastAssistantText) return { text: plainPreview(s.lastAssistantText), tone: 'preview' };
  if (parked) return { text: t('sessions.lineBackgroundEllipsis', { count: Math.max(1, s.runningBgCount) }), tone: 'background' };
  // Nothing to preview at all (a run that died before even its user turn was recorded, or an older
  // row from before the server kept the pending message): say what happened rather than nothing.
  return { text: statusLabel(s, undefined, machine, managedOfflineLabel, t), tone: 'preview' };
};

// Whether a conversation is at rest for its Recap card (SessionRecapCard): nothing it is doing or
// asking outranks the summary of what it did. The lines that outrank the recap on its row
// (sessionLine above) and are work in hand — waiting on you, starting, generating, queued, an agent
// it started — keep the card away. A watch it is parked on, or a process it left running, is no
// turn of its own and does not.
export const restsForRecap = (s: any): boolean => {
  const state = sessionReadingState(s);
  return (s.pendingApprovals ?? 0) === 0
    && !waitingNoticeFor(s)
    && !isGenerating(s, state)
    && state !== 'QUEUED'
    && (s.runningSubagentCount ?? 0) === 0;
};

/**
 * Where the header's "back" goes for a session that coordinates a project, and what it is called.
 *
 * A coordinator conversation is opened from a project's page and executes no task, so the task
 * link beside it never applies and the way back used to be the browser's own button. Reads the
 * session's `projectId`/`projectTitle`: the link only exists in that direction — the project owns
 * the pointer — so both list and detail payloads project that relation onto the session row.
 */
export function projectBackLink(session: any): { path: string; title: string | null } | null {
  if (!session?.projectId) return null;
  return { path: `/projects/${encodeId(session.projectId)}`, title: session.projectTitle ?? null };
}

/** Relation metadata, deliberately separate from user-created tags. Optional `projectId` keeps
 * rolling upgrades quiet: an older API simply renders no badge. */
export function CoordinatorBadge({ projectId }: { projectId?: string | null }) {
  const { t } = useLocale();
  if (!projectId) return null;
  return (
    <Tooltip content={t('sessions.consoleCoordinatesProject')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="coordinator-badge">
        {t('sessions.listCoordinator')}
      </span>
    </Tooltip>
  );
}

/** Where and how the agent runs a guest's message, for the Share dialog's People who can reply: the session's own
 *  runner and permission mode, or the workspace's machine when the session names none. */
const guestContextOf = (
  s: any,
  fallbackRunner: string,
  managedRunnerId: string | null,
  accountPermissionMode: string | undefined,
  t: TranslateFn,
) => ({
  runnerName: (s.assignedRunner ? machineName(s.assignedRunner, managedRunnerId, t) : '') || fallbackRunner,
  // A session that stored no mode runs in the account's, else Auto, as the server resolves it.
  permissionMode:
    typeof s.permissionMode === 'string' ? s.permissionMode : (accountPermissionMode ?? DEFAULT_PERMISSION_MODE),
});

/** What the two-person icon beside a row's time says: people the owner invited can reply here. */
export const SESSION_GUESTS_TIP = englishT('sessions.consoleGuestsTip');

/** What the globe beside a row's time says: a public link opens this session right now. */
export const SESSION_SHARED_TIP = englishT('sessions.consoleSharedTip');

/** The title is the only flexible item: time, merge state, and coordinator relation stay visible
 * while a long title ellipsizes into whatever width remains. `completed` marks a Completed session in a
 * list that mixes lifecycles (All, which lists Open and Completed together, docs/mocks/session-scope-all):
 * its title steps back and a mark says so. */
export function SessionTitleRow({
  session: s,
  hoverTipOpen = false,
  icons = [],
  completed = false,
  live,
}: { session: any; hoverTipOpen?: boolean; icons?: readonly SessionRowIcon[]; completed?: boolean;
  /** A phone's state icon, which sits beside the time rather than leading the row. */
  live?: ReactNode }) {
  const { t, resolved } = useLocale();
  return (
    <div className="session-title-row">
      <div className={`session-title${completed ? ' is-completed' : ''}`}>{s.title}</div>
      {(s.chatOrigin === 'SCHEDULE_CHAT' || isChatAppOrigin(s.chatOrigin)) && (
        <span className="session-origin-tag" data-origin={s.chatOrigin}>{sessionOriginTag(s.chatOrigin, t)}</span>
      )}
      {completed && (
        <span className="session-completed-mark">
          <CheckOutlined aria-hidden />
          {t('common.statusCompleted')}
        </span>
      )}
      {(s.mergeStatus === 'error' || s.mergeStatus === 'conflict') && (
        <Tooltip
          content={t(s.mergeStatus === 'conflict' ? 'sessions.consoleMergeConflictTip' : 'sessions.consoleMergeFailedTip')}
          open={hoverTipOpen}
        >
          <span className="session-merge-badge">⚠</span>
        </Tooltip>
      )}
      <WorkMark work={s} />
      <SessionRowIcons icons={icons} />
      {live && <span className="session-live">{live}</span>}
      <SessionCreatedTasksIcon active={s.createdTasksActive} />
      {/* The list row's `shared` (docs/share-links-design.md §8). The tip is hover only: on a touch screen
          a tap opens the row. */}
      {s.shared === true && (
        <Tooltip content={t('sessions.consoleSharedTip')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="session-shared" aria-label={t('sessions.consoleSharedTip')}>
            <GlobalOutlined />
          </span>
        </Tooltip>
      )}
      {s.hasGuests === true && (
        <Tooltip content={t('sessions.consoleGuestsTip')} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
          <span className="session-guests" aria-label={t('sessions.consoleGuestsTip')}>
            <TeamOutlined />
          </span>
        </Tooltip>
      )}
      <span className="session-time">{sessionRowTime(s, t, resolved)}</span>
      <CoordinatorBadge projectId={s.projectId} />
    </div>
  );
}

/** The line above the message box while a group or somebody else is sent the next answer too, its name in bold
 *  (docs/mocks/session-chat-origin). */
export function SessionAnswersTo({ place }: { place: SessionChatPlace | null | undefined }) {
  const { t } = useLocale();
  const line = sessionAnswersToLine(place, t);
  if (!line) return null;
  const at = place?.name ? line.lastIndexOf(place.name) : -1;
  return (
    <div className="session-answers-to">
      <span aria-hidden>↗</span>
      <span>
        {at < 0 || !place?.name ? line : <>{line.slice(0, at)}<b>{place.name}</b>{line.slice(at + place.name.length)}</>}
      </span>
    </div>
  );
}

function SessionProjectProgressBar({ counts, runningCount }: { counts: ProjectSidebarTaskCounts; runningCount: number }) {
  const total = counts.total;
  const done = Math.min(counts.done, total);
  const failed = Math.min(counts.failed, total - done);
  const running = Math.min(runningCount, total - done - failed);
  const width = (count: number) => `${total > 0 ? count / total * 100 : 0}%`;
  return (
    <span className="session-project-progress-bar" aria-hidden="true">
      <span className="done" style={{ width: width(done) }} />
      <span className="running" style={{ width: width(running) }} />
      <span className="failed" style={{ width: width(failed) }} />
    </span>
  );
}

/** The start, under the progress line of a project nobody has started (docs/mocks/
 *  project-start-sessions-page; iOS `SessionProjectPage.startLine`): the coordinator's request —
 *  Ready to start, since when, what it suggests, Review and start — or, with none, the owner's own
 *  Start…, quiet. Either opens the start card over the page, and only that card's Start the project
 *  starts anything. Not counted as needing the reader, as a start request is counted nowhere. */
function SessionProjectStartRow({ start, projectId }: { start: StartPageRow; projectId: string }) {
  const { t } = useLocale();
  const copy = sessionProjectCopy(t);
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const asked = start.kind === 'asked' ? start.row : null;
  const settings = asked?.startRequest?.settings ?? null;
  // The integration read the landing line beside it holds (one query key): what the suggestion's
  // Directly into names is the main branch the start card opens with.
  const integration = useProjectIntegration(projectId);
  const standing = integration.data && typeof integration.data === 'object' ? integration.data : null;
  return (
    <div className="session-project-start">
      {asked ? (
        <div className="session-project-start-ask">
          <div className="session-project-start-line">
            <span className="session-project-start-dot is-asked" aria-hidden="true" />
            <span className="session-project-start-title">{t('projects.startReadyToStart')}</span>
            <span className="session-project-start-ago">
              {copy.startAsked(cardAgo(asked.waitingSince, Date.now(), t))}
            </span>
          </div>
          {settings ? (
            <div className="session-project-start-suggestion">
              {copy.startSuggestion(settings, startMainBranch(settings.upstreamRef, standing), standing?.folderNotGit)}
            </div>
          ) : null}
        </div>
      ) : (
        <div className="session-project-start-line">
          <span className="session-project-start-dot" aria-hidden="true" />
          <span>{copy.startNotAsked}</span>
        </div>
      )}
      <Tooltip content={copy.startHint}>
        <button type="button" className={`session-project-start-press${asked ? ' is-primary' : ''}`}
          onClick={() => setOpen(true)}>
          {asked ? copy.startReview : t('projects.startRowOwn')}
        </button>
      </Tooltip>
      <ProjectStartDialog projectId={projectId} asked={asked !== null} open={open} onClose={() => setOpen(false)}
        onViewTasks={() => {
          setOpen(false);
          navigate(`/projects/${encodeId(projectId)}`, {
            state: returnHereState(),
          });
        }} />
    </div>
  );
}

/** A paused project's line and its Resume, under the progress line where the start's row sits while
 *  nobody has started it. */
function SessionProjectPausedRow({ line, pause, resuming, onResume }: {
  line: SessionProjectLine;
  pause: ProjectRowPause;
  resuming: boolean;
  onResume: () => void;
}) {
  const { t } = useLocale();
  const mayWork = useMayWork();
  const copy = sessionProjectCopy(t);
  return (
    <div className="session-project-start is-paused">
      <div>
        <div className="session-project-start-line">
          <PauseOutlined className="session-project-pause-glyph" aria-hidden="true" />
          <span className="session-project-start-title">{line.text}</span>
        </div>
        {/* A daily-limit pause stops the coordinator only, so it does not claim this. */}
        {pause.kind === 'owner' ? (
          <div className="session-project-start-suggestion">{copy.pausedStill(0)}</div>
        ) : null}
      </div>
      {mayWork && <button type="button" className="session-project-start-press is-primary" disabled={resuming} onClick={onResume}>
        {copy.resume}
      </button>}
    </div>
  );
}

/** A project's icon and two lines, as a session row has them: the Projects glyph (the spinner while a
 *  member runs, a dot while one waits on you), the title and time, then the
 *  progress chip and the row's line (docs/session-list-projects-design.md §4.1–§4.2). The row around it
 *  is its coordinator's session row (`SessionListRow`). */
export function SessionProjectRowContent({ project, phone = false }: {
  project: SessionProjectRow<any>;
  /** Phone width: no leading glyph, and what it would say sits beside the time, as on iOS. */
  phone?: boolean;
}) {
  const { t, resolved } = useLocale();
  const copy = sessionProjectCopy(t);
  const counts = project.taskCounts;
  const statusDot = project.indicator && project.indicator !== 'running' && (
    <span
      className={`session-project-status ${project.indicator}${project.indicator === 'needs-you' && project.coordinatorDown === 'failed' && project.line.tone === 'failed' ? ' is-failed' : ''}`}
      data-state={project.indicator}
      aria-label={t('sessions.projectWaitingForYou')}
    />
  );
  return (
    <>
      {!phone && (
        <span className="session-icon session-project-icon">
          {project.indicator === 'running' ? <RunningStatusIcon /> : (
            <>
              <SidebarNavIcon name="projects" />
              {statusDot}
            </>
          )}
        </span>
      )}
      <div className="session-main">
        <div className="session-title-row">
          <div className="session-title">{project.title}</div>
          {/* The coordinator's title-line icons, with Failed / Retrying read as the line reads them, and the tasks it
              started outside the project, where a session row draws them; the project's own tasks are its bar
              (docs/mocks/project-row-created-tasks, option A). */}
          {project.coordinator && (
            <SessionRowIcons icons={[
              ...(project.coordinatorDown ? [project.coordinatorDown === 'failed' ? 'FAILED' as const : 'RETRYING' as const] : []),
              ...sessionRowIcons(project.coordinator).filter((icon) => icon !== 'FAILED' && icon !== 'RETRYING'),
            ]} />
          )}
          {phone && project.indicator && (
            <span className="session-live">{project.indicator === 'running' ? <RunningStatusIcon /> : statusDot}</span>
          )}
          <SessionCreatedTasksIcon active={project.coordinator?.createdTasksActive} />
          <span className="session-time">{fmtTime(sessionListedAt(project) ?? undefined, t, resolved)}</span>
        </div>
        <div className="session-sub">
          <Tooltip content={copy.progressHint(project.sessionCount, project.runningCount)} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
            <span
              className={`session-project-progress${project.status === 'DONE' ? ' done' : ''}${project.pause ? ' paused' : ''}`}
            >
              {counts ? (
                <>
                  <SessionProjectProgressBar counts={counts} runningCount={project.runningCount} />
                  {copy.progress(counts.done, counts.total)}
                </>
              ) : project.status}
            </span>
          </Tooltip>
          <Tooltip content={project.line.text} truncatedOnly align="start">
            <div
              className={`session-preview${project.line.tone === 'preview' ? '' : ` tone-${project.line.tone}`}`}
            >
              {project.line.glyph === 'pause' && <PauseOutlined className="session-project-pause-glyph" aria-hidden="true" />}
              {project.line.text}
            </div>
          </Tooltip>
        </div>
      </div>
    </>
  );
}

/** A project with no coordinator: no session is behind it, so it is no session row. Like a folder row it
 *  opens its page — the project's sessions — and its ⋯ has the project's own items; it is neither
 *  swiped, pinned, moved nor dragged (§4.3–§4.4). */
function SessionProjectOrphanRow({
  project,
  phone,
  onOpen,
  menu,
  menuOpen,
  onMenuOpenChange,
}: {
  project: SessionProjectRow<any>;
  phone: boolean;
  onOpen: () => void;
  menu: MenuItem[];
  menuOpen: boolean;
  onMenuOpenChange: (open: boolean) => void;
}) {
  const { t } = useLocale();
  const keyFocus = useRowKeyFocus();
  return (
    <div
      className={`session-row session-project-row${menuOpen ? ' menu-open' : ''}${keyFocus.className}`}
      data-project-id={project.projectId}
      role="button"
      tabIndex={0}
      onFocus={keyFocus.onFocus}
      onBlur={keyFocus.onBlur}
      onClick={onOpen}
      onContextMenu={(e) => { e.preventDefault(); onMenuOpenChange(true); }}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget || (e.key !== 'Enter' && e.key !== ' ')) return;
        e.preventDefault();
        onOpen();
      }}
    >
      <div className="session-swipe">
        <SessionProjectRowContent project={project} phone={phone} />
      </div>
      <div className="session-right">
        <div className="session-actions" onClick={(e) => e.stopPropagation()}>
          <Menu
            side="bottom"
            align="end"
            popupClassName="session-row-menu"
            items={menu}
            open={menuOpen}
            onOpenChange={onMenuOpenChange}
            trigger={
              <button type="button" className="session-kebab" aria-label={t('sessions.consoleProjectActions')}>
                <EllipsisOutlined />
              </button>
            }
          />
        </div>
      </div>
    </div>
  );
}

/** What a list row asks the list to do — open, rename, move, pause… — as the list's current functions.
 *  The list hands every row the same ref, so a row is not redrawn because the list was (SessionEntryRow). */
interface SessionListActions {
  swipe: (action: SwipeAction, s: any, returnFocus?: RefObject<HTMLElement | null>) => void;
  /** Rename… from a row's menu: its field opens once the menu has let go of focus. */
  rename: (id: string, kebab: HTMLElement | null | undefined) => void;
  /** The row's Rename… field closed, with the title to save or null. */
  renamed: (id: string, title: string | null) => void;
  /** A session row's click, Enter or Space; `page` for a row of a project's page. */
  openSession: (session: any, page: boolean) => void;
  /** A Shift-click (`range`) or ⌘/Ctrl-click on a row of the workspace's list: picks it (pickedSessions). */
  pick: (id: string, range: boolean) => void;
  /** A plain click on a row of the workspace's list: lets go of the picked rows, and starts the next run there. */
  unpick: (id: string) => void;
  /** The picked rows' action from a picked row's menu: to Trash, back to Open, or deleted for good. */
  picked: (action: PickedAction) => void;
  projectSessions: (projectId: string, openId?: string | null) => void;
  openProject: (projectId: string) => void;
  /** A project row's menu's Open Session: the session its line is about. */
  openTarget: (row: SessionProjectRow<any>) => void;
  /** A project row's click: its coordinator, or the member its line says waits on you. */
  openProjectRow: (row: SessionProjectRow<any>, coordinatorId: string) => void;
  completeProject: (row: SessionProjectRow<any>) => void;
  /** A project row's first swipe slot or state item: pause, resume or complete. */
  projectState: (row: SessionProjectRow<any>, action: ProjectStateAction) => void;
}

/** Two readings of one project row that draw the same: every field the same, or the same one level down
 *  (its line, its target, its pause, its members). */
function sameProjectRow(left: object, right: object): boolean {
  const a = left as Record<string, unknown>;
  const b = right as Record<string, unknown>;
  const keys = Object.keys(b);
  if (keys.length !== Object.keys(a).length) return false;
  return keys.every((key) => {
    const x = a[key];
    const y = b[key];
    if (x === y) return true;
    if (Array.isArray(x) && Array.isArray(y)) return x.length === y.length && x.every((item, i) => item === y[i]);
    if (x && y && typeof x === 'object' && typeof y === 'object') {
      const inner = Object.keys(y);
      return inner.length === Object.keys(x).length &&
        inner.every((k) => (x as Record<string, unknown>)[k] === (y as Record<string, unknown>)[k]);
    }
    return false;
  });
}

/**
 * One session's row in the list (or a project's page). Everything it says — its line, its glyph, its swipe
 * and its menu — is worked out here, when the row is drawn, from props that stay the same object while
 * the row reads the same: a watch frame, a clone frame or the open conversation's fresher detail redraws
 * the row it is about and no other (docs/session-list-scale-design.md §4).
 */
const DRAFT_PENCIL_SVG = (
  <svg width="10" height="10" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
    <path d="M11.65 2.15a1.5 1.5 0 0 1 2.12 2.12l-7.6 7.6a1 1 0 0 1-.46.26l-2.6.65a.5.5 0 0 1-.6-.6l.65-2.6a1 1 0 0 1 .26-.46l7.6-7.6Zm1.27.85a.3.3 0 0 0-.42 0l-1.05 1.05 1.27 1.27 1.05-1.05a.3.3 0 0 0 0-.42l-.85-.85ZM10.6 4.9 4.35 11.15l-.36 1.44 1.44-.36L11.68 5.98 10.6 4.9Z" />
  </svg>
);

const SessionEntryRow = memo(function SessionEntryRow({
  entry: s,
  detail,
  listView,
  page,
  fixing,
  watchingWord,
  watchingLine,
  draftPreviewText,
  draftAttachmentOnly,
  active,
  renaming,
  menuOpen,
  pressAt,
  swipeAt,
  dragging,
  dropTargets,
  recaps,
  machine,
  managedOfflineLabel,
  hoverTipOpen,
  picked,
  rows,
  actions,
}: {
  entry: SessionProjectEntry<SessionListItem> & { kind: 'session' };
  /** The open conversation's detail when this is its row, fresher than the list's; else null. */
  detail: any | null;
  /** The view the list shows; a project's page reads each row's own lifecycle instead. */
  listView: SessionView;
  page: boolean;
  /** A task session fixing its own failed landing, on the project's page. */
  fixing: boolean;
  watchingWord: string | null;
  watchingLine: string | null;
  /** Single-line unsent Composer draft preview for this session, or null when empty. */
  draftPreviewText: string | null;
  /** True when the draft consists only of staged attachments (no text). */
  draftAttachmentOnly: boolean;
  active: boolean;
  renaming: boolean;
  menuOpen: boolean;
  pressAt: SessionRowPress | null;
  swipeAt: SessionRowSwipeState | null;
  dragging: boolean;
  dropTargets: boolean;
  recaps: boolean;
  machine: string | null;
  /** The account's managed runner state label when it is not up (e.g. Waking up…), in place of Runner offline. */
  managedOfflineLabel?: string | null;
  hoverTipOpen: boolean | undefined;
  /** How many rows are picked when this is one of them, else 0. */
  picked: number;
  rows: SessionRowController;
  actions: RefObject<SessionListActions>;
}) {
  const { t } = useLocale();
  const actionSession = detail ?? s;
  // A clone frame moves the percentage on the row of a session held by its clone (sessionLine): that row
  // listens for it, and no other.
  useCloneHeard(actionSession.queuedReason === 'WORKSPACE_CLONING' ? actionSession.workspace?.id : null);
  const memberView: SessionView = page || listView === 'all'
    ? sessionLifecycleStateOf(actionSession).toLowerCase() as SessionView : listView;
  // A member whose project has no row here is a row of its own, filed by its own folder
  // (owner 2026-11-07).
  const mark = s.projectMark;
  const markName = mark ? projectAbbreviation(mark.title) : '';
  const movable = sessionMovable(s) || !!mark;
  const swipeActions = sessionSwipeActions(memberView, movable);
  const canCompleteRow = sessionCapabilityOf(actionSession, 'canComplete', true);
  const canRestoreRow = sessionCapabilityOf(actionSession, 'canRestore', true);
  // Open and Completed rows open their transcript; only
  // Trash rows stay closed.
  const openable = memberView !== 'trash';
  // The selected row may have a fresher detail payload than the list poll. Use the
  // merged row for both status surfaces so the banner and its list warning point at
  // the same canonical obligation during that refresh gap.
  const watching: SessionWatching | null = watchingWord != null ? { word: watchingWord, line: watchingLine ?? '' } : null;
  const asksAnother = openable && (actionSession.pendingApprovals ?? 0) > 0 && waitsOnAnother(actionSession);
  const waitsOn = useRowWaitsOn(actionSession, asksAnother);
  const ownLine = asksAnother && waitsOn
    ? { text: waitsOn, tone: 'preview' as const }
    : sessionLine(actionSession, openable, watching, recaps, machine, managedOfflineLabel, t);
  // A task session fixing its own failed landing says so on the project's page (web a ③).
  const line = fixing
    ? { ...ownLine, text: t('projects.landingFixSessionRowLine'), tone: 'preview' as const, hint: t('projects.landingFixSessionRowLine') }
    : ownLine;
  // As on iOS, a full swipe runs the leading edge's first action only when it can run.
  const canFullSwipe = memberView === 'open' ? canCompleteRow : canRestoreRow;
  const swipeButtons = {
    complete: { label: t('sessions.listComplete'), icon: <CheckOutlined />, disabled: !canCompleteRow },
    restore: { label: t('sessions.listMoveToOpen'), icon: <UndoOutlined />, disabled: !canRestoreRow },
    pin: s.pinnedAt
      ? { label: t('sessions.listUnpin'), icon: <PushpinFilled />, disabled: false }
      : { label: t('sessions.listPin'), icon: <PushpinOutlined />, disabled: false },
    share: { label: t('sessions.listShare'), icon: <ExportOutlined />, disabled: false },
    move: { label: t('sessions.folderMove'), icon: <FolderOutlined />, disabled: false },
    delete: { label: t('sessions.listDelete'), icon: <DeleteOutlined />, disabled: false },
    purge: { label: t('sessions.listDeletePermanently'), icon: <DeleteOutlined />, disabled: false },
  };
  const swipeButton = (action: SwipeAction): SessionRowSwipeButton => ({
    action, ...swipeButtons[action], run: () => actions.current.swipe(action, s),
  });
  // `close` closes the menu the item is in: the row's ⋯ menu or the one a held press opens;
  // `kebab` reads that ⋯ when the item is picked.
  const menuItem = (action: SwipeAction, close: () => void, kebab?: () => HTMLElement | null): MenuItem => ({
    key: action,
    icon: swipeButtons[action].icon,
    disabled: swipeButtons[action].disabled,
    danger: action === 'delete' || action === 'purge',
    label: action === 'complete' ? (
      <div className="session-menu-label">
        <span>{t('sessions.listComplete')}</span>
        <kbd>{COMPLETE_SESSION_HINT}</kbd>
      </div>
    ) : action === 'move' ? t('sessions.folderMoveEllipsis')
      : action === 'share' ? t('sessions.listShareEllipsis')
        : action === 'purge' ? t('sessions.listDeletePermanentlyEllipsis')
          : swipeButtons[action].label,
    title: action === 'complete'
      ? !canCompleteRow ? t('sessions.consoleCompleteUnavailable')
        : isSessionLive(actionSession) ? t('sessions.consoleCompleteEndsRun') : undefined
      : action === 'restore' && !canRestoreRow ? t('sessions.consoleOpenUnavailable') : undefined,
    // The menu stops its own clicks before they reach the row, which would open it.
    onSelect: () => {
      close();
      actions.current.swipe(action, s, kebab && { current: kebab() });
    },
  });
  // Rename… opens a field rather than acting, so it is no swipe action (as on iOS) and
  // sits with the other … items. A trashed session's title isn't edited (the header's
  // isn't either). Built only when a menu opens (SessionListRow).
  // A picked row's menu acts on every picked row: the actions that make sense for several at once.
  const pickedItem = (action: PickedAction, close: () => void): MenuItem => ({
    key: `picked-${action}`,
    icon: swipeButtons[action].icon,
    danger: action === 'delete' || action === 'purge',
    label: pickedCopy(t).menu(action, picked),
    onSelect: () => {
      close();
      actions.current.picked(action);
    },
  });
  const menuItems = (close: () => void, kebab?: () => HTMLElement | null): MenuItem[] =>
    picked > 1
      ? memberView === 'trash'
        ? [pickedItem('restore', close), { key: 'divider', type: 'separator' }, pickedItem('purge', close)]
        : [pickedItem(memberView === 'completed' ? 'restore' : 'complete', close), { key: 'divider', type: 'separator' }, pickedItem('delete', close)]
      : memberView === 'trash'
      ? [menuItem('restore', close), { key: 'divider', type: 'separator' }, menuItem('purge', close, kebab)]
      : [
          ...swipeActions.leading.map((action) => menuItem(action, close, kebab)),
          { key: 'divider', type: 'separator' },
          { key: 'rename', icon: <EditOutlined />, label: t('sessions.listRename'), onSelect: () => {
            close();
            actions.current.rename(s.id, kebab?.());
          } },
          menuItem('share', close),
          ...(movable ? [menuItem('move', close)] : []),
          { key: 'divider-delete', type: 'separator' },
          menuItem('delete', close, kebab),
        ];
  const stateIcon = (
    <StatusIcon session={actionSession} watching={watching?.word} machine={machine} managedOfflineLabel={managedOfflineLabel} />
  );
  return (
    <SessionListRow
      rows={rows}
      id={s.id}
      subject={actionSession}
      title={s.title || t('sessions.listUntitled')}
      className={[!openable && 'no-open', renaming && 'renaming'].filter(Boolean).join(' ') || undefined}
      active={active}
      editing={renaming}
      draggable={!page && sessionRowDraggable(s, {
        view: memberView, dropTargets, touch: rows.touch, renaming,
      })}
      swipe={{
        leading: swipeActions.leading.map(swipeButton),
        trailing: swipeActions.trailing.map(swipeButton),
        fullSwipe: canFullSwipe,
      }}
      menu={menuItems}
      menuOpen={menuOpen}
      pressAt={pressAt}
      swipeAt={swipeAt}
      dragging={dragging}
      picked={picked > 0}
      onPick={page || rows.touch ? undefined : (range) => actions.current.pick(s.id, range)}
      onOpen={() => {
        if (!page) actions.current.unpick(s.id);
        if (!openable) return;
        actions.current.openSession(actionSession, page);
      }}
    >
      {!rows.touch && <span className="session-icon">{stateIcon}</span>}
      <div className="session-main">
        {renaming ? (
          // Rename… on a session row: the title in a field where the row's two lines were.
          <RenameField
            label={t('sessions.consoleSessionTitle')}
            title={s.title ?? ''}
            onDone={(title) => actions.current.renamed(s.id, title || null)}
          />
        ) : (
          <>
            <SessionTitleRow
              session={s}
              hoverTipOpen={hoverTipOpen}
              icons={sessionRowIcons(actionSession)}
              completed={listView === 'all' && memberView === 'completed'}
              live={rows.touch ? stateIcon : undefined}
            />
            {/* One line under the title, and all of it is what the session is doing
                or waiting on, else its recap (sessionLine). Tags are filed and
                filtered by, not drawn on the row (the owner, 2026-10-22). */}
            <div className="session-sub">
              {/* A member whose project has no row in this workspace: the project's
                  abbreviation, which opens its sessions page (owner 2026-11-07); its
                  progress is in the hover (owner 2026-11-29, docs/mocks/session-row-project-abbr). */}
              {mark && (
                <Tooltip
                  content={mark.taskCounts
                    ? sessionProjectCopy(t).markProgressHint(mark.title, mark.taskCounts.done, mark.taskCounts.total)
                    : sessionProjectCopy(t).markHint(mark.title)}
                  align="start"
                >
                  <button
                    type="button"
                    className={`session-project-progress${mark.status === 'DONE' ? ' done' : ''}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      if (rows.takeClick()) actions.current.projectSessions(mark.projectId, s.id);
                    }}
                  >
                    {markName ? <span className="session-project-abbr">{markName}</span> : mark.status}
                  </button>
                </Tooltip>
              )}
              {openable && !fixing && !active && draftPreviewText !== null ? (
                <>
                  <span className="session-draft-pill" aria-hidden="true">
                    {DRAFT_PENCIL_SVG}
                    {t('sessions.listDraft')}
                  </span>
                  <Tooltip content={t('sessions.consoleDraftPreview', { text: draftPreviewText })} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
                    <div
                      className={`session-preview session-draft-preview${draftAttachmentOnly ? ' is-attachment' : ''}`}
                      aria-label={t('sessions.consoleDraftPreview', { text: draftPreviewText })}
                    >
                      {draftPreviewText}
                    </div>
                  </Tooltip>
                </>
              ) : (
                <Tooltip content={line.hint} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
                  <div
                    className={`session-preview${line.tone === 'preview' ? '' : ` tone-${line.tone}`}`}
                  >
                    {line.text}
                  </div>
                </Tooltip>
              )}
              <SessionMarkChips marks={sessionRowMarks(actionSession)} />
            </div>
          </>
        )}
      </div>
    </SessionListRow>
  );
});

/** A project's row in the list: its coordinator's session row with the project's content and actions, or,
 *  with no coordinator, an entry of its own (SessionProjectOrphanRow). Drawn as SessionEntryRow is. */
const ProjectEntryRow = memo(function ProjectEntryRow({
  entry: s,
  active,
  page,
  view,
  dropTargets,
  menuOpen,
  pressAt,
  swipeAt,
  dragging,
  picked,
  rows,
  actions,
}: {
  entry: SessionProjectRow<any>;
  active: boolean;
  page: boolean;
  view: SessionView;
  dropTargets: boolean;
  menuOpen: boolean;
  pressAt: SessionRowPress | null;
  swipeAt: SessionRowSwipeState | null;
  dragging: boolean;
  /** How many rows are picked when its coordinator is one of them, else 0. */
  picked: number;
  rows: SessionRowController;
  actions: RefObject<SessionListActions>;
}) {
  const { t } = useLocale();
  const copy = sessionProjectCopy(t);
  const coordinator = s.coordinator;
  const stateAction = projectStateAction(s, view, useMayWork());
  const runStateAction = (): void => {
    if (stateAction) actions.current.projectState(s, stateAction);
  };
  // Picked with other rows, the project's row acts on its coordinator with them (as a session row's menu does).
  const pickedMenu = (close: () => void): MenuItem[] => {
    const item = (action: PickedAction, icon: ReactNode): MenuItem => ({
      key: `picked-${action}`, icon, danger: action === 'delete' || action === 'purge',
      label: pickedCopy(t).menu(action, picked),
      onSelect: () => { close(); actions.current.picked(action); },
    });
    return view === 'trash'
      ? [item('restore', <UndoOutlined />), { key: 'divider', type: 'separator' }, item('purge', <DeleteOutlined />)]
      : [item(view === 'completed' ? 'restore' : 'complete', view === 'completed' ? <UndoOutlined /> : <CheckOutlined />),
          { key: 'divider', type: 'separator' }, item('delete', <DeleteOutlined />)];
  };
  const projectMenu = (close: () => void): MenuItem[] => picked > 1 ? pickedMenu(close) : [
    // A finished project's row can leave Open: Complete moves its coordinator and
    // the members still open to Completed (§4.3; board 2026-11-07, part ④).
    ...(stateAction === 'complete' ? [
      { key: 'complete', icon: <CheckOutlined />, label: copy.complete,
        onSelect: () => {
          close();
          actions.current.completeProject(s);
        } },
      { key: 'divider-complete', type: 'separator' as const },
    ] : []),
    { key: 'session', label: copy.openSession, icon: <MessageOutlined />, disabled: s.target.kind !== 'session',
      onSelect: () => { close(); actions.current.openTarget(s); } },
    { key: 'sessions', label: copy.sessions, icon: <UnorderedListOutlined />,
      onSelect: () => { close(); actions.current.projectSessions(s.projectId, coordinator?.id); } },
    { key: 'project', label: copy.openProject, icon: <ProjectOutlined />,
      onSelect: () => { close(); actions.current.openProject(s.projectId); } },
    { key: 'divider', type: 'separator' },
    ...(stateAction === 'pause' || stateAction === 'resume' ? [{
      key: stateAction, label: copy[stateAction],
      icon: stateAction === 'pause' ? <PauseCircleOutlined /> : <PlayCircleOutlined />,
      onSelect: () => { close(); runStateAction(); },
    }] : []),
    // These two act on the coordinator; with none they are shown and unavailable.
    { key: 'pin', label: coordinator?.pinnedAt ? copy.unpin : copy.pin, disabled: !coordinator,
      icon: coordinator?.pinnedAt ? <PushpinFilled /> : <PushpinOutlined />,
      onSelect: () => { close(); if (coordinator) actions.current.swipe('pin', coordinator); } },
    { key: 'move', label: copy.move, icon: <FolderOutlined />, disabled: !coordinator,
      onSelect: () => { close(); if (coordinator) actions.current.swipe('move', coordinator); } },
  ];
  // The orphan row's menu, built when it opens; the last one built stays while it closes.
  const orphanMenu = useRef<MenuItem[]>([]);
  // A project with no coordinator has no session behind it: an entry of its own, opening the
  // project's sessions page as a folder row opens its folder (§4.3–§4.4).
  if (!coordinator) {
    if (menuOpen) orphanMenu.current = projectMenu(rows.closeMenu);
    return (
      <SessionProjectOrphanRow
        project={s}
        phone={rows.touch}
        onOpen={() => { rows.closeMenu(); actions.current.projectSessions(s.projectId); }}
        menu={orphanMenu.current}
        menuOpen={menuOpen}
        onMenuOpenChange={(open) => rows.onMenuOpenChange(s.id, open)}
      />
    );
  }
  // The project's row is its coordinator's: Pin and Move act on it, and the members follow.
  return (
    <SessionListRow
      rows={rows}
      id={s.id}
      subject={coordinator}
      title={s.title}
      className="session-project-row"
      data={{ 'data-project-id': s.projectId }}
      active={active}
      draggable={!page && sessionRowDraggable(coordinator, {
        view, dropTargets, touch: rows.touch, renaming: false,
      })}
      swipe={{
        leading: [
          ...(stateAction ? [{
            action: stateAction, label: copy[stateAction], disabled: false,
            icon: stateAction === 'pause' ? <PauseCircleOutlined />
              : stateAction === 'resume' ? <PlayCircleOutlined /> : <CheckOutlined />,
            run: runStateAction,
          }] : []),
          {
            action: 'pin', label: coordinator.pinnedAt ? copy.unpin : copy.pin, disabled: false,
            icon: coordinator.pinnedAt ? <PushpinFilled /> : <PushpinOutlined />,
            run: () => actions.current.swipe('pin', coordinator),
          },
        ],
        trailing: [{ action: 'move', label: t('sessions.folderMove'), icon: <FolderOutlined />, disabled: false,
          run: () => actions.current.swipe('move', coordinator) }],
        fullSwipe: PROJECT_ROW_FULL_SWIPE,
      }}
      menu={projectMenu}
      menuLabel={t('sessions.consoleProjectActions')}
      menuOpen={menuOpen}
      pressAt={pressAt}
      swipeAt={swipeAt}
      dragging={dragging}
      picked={picked > 0}
      onPick={page || rows.touch ? undefined : (range) => actions.current.pick(coordinator.id, range)}
      onOpen={() => {
        if (!page) actions.current.unpick(coordinator.id);
        actions.current.openProjectRow(s, coordinator.id);
      }}
    >
      <SessionProjectRowContent project={s} phone={rows.touch} />
    </SessionListRow>
  );
});

/** One item of the session column (docs/session-list-scale-design.md §4): what the column draws, in its
 *  order, as one list the window mounts a part of. */
type ColumnItem =
  | { kind: 'top'; key: string }
  | { kind: 'folder-edit'; key: string; folderId: string | null }
  | { kind: 'folder'; key: string; row: SessionFolderRow }
  | { kind: 'head'; key: string; section: ListSection }
  /** A project page's Coordinator section, its heading and its row as one item. */
  | { kind: 'coordinator'; key: string; section: ListSection }
  | { kind: 'entry'; key: string; entry: SessionProjectEntry<SessionListItem> };

/** The column's sections as items: each heading, then its rows. On a project's page (`page`) its
 *  Coordinator section is one item. */
function sectionItems(sections: readonly ListSection[], page: boolean): ColumnItem[] {
  const items: ColumnItem[] = [];
  for (const sec of sections) {
    if (page && sec.key === 'Coordinator') {
      items.push({ kind: 'coordinator', key: `coordinator:${sec.sessions[0]?.id ?? ''}`, section: sec });
      continue;
    }
    items.push({ kind: 'head', key: `head:${sec.key}`, section: sec });
    for (const entry of sec.sessions) {
      items.push({ kind: 'entry', key: `${entry.kind === 'project' ? 'project' : 'session'}:${entry.id}`, entry });
    }
  }
  return items;
}

// State word for the session header — mirrors StatusIcon's branching (and its tooltip
// wording) so the glyph and the header label always agree.
//
// `watching` is this session as an observer: the word for the live watches that will resume it
// (lib/watches `watchingWord`), which the header reads instead of "Waiting for your reply" — a wake
// is coming, and nobody is being asked for one. Absent wherever a caller has no watches to hand
// (the search palette's rows), which keeps the previous reading rather than inventing one.
//
// `machine`, where the caller knows it, is the runner the session runs on: a session held for the
// Claude region reads 'Anthropic unavailable on {machine}' in place of its queue word.
export function statusLabel(
  session: any,
  watching?: string | null,
  machine?: string | null,
  managedOfflineLabel?: string | null,
  t: TranslateFn = englishT,
): string {
  // The state word is `phase` alone wherever the server sends the facts (lib/sessionDisplay); the marks beside it
  // are drawn by the caller. What follows is the reading for an older control plane, unchanged.
  const shown = sessionDisplayState(session, t);
  if (shown) return shown.word;
  // See sessionLine: a refused SOURCE reads as the failure it is.
  const state = sessionReadingState(session);
  // Same ordering as `sessionLine`, and outside the generating gate for the same reason: an owner
  // decision is not held open by a turn, so it is still waiting once the conversation parks.
  if ((session.pendingApprovals ?? 0) > 0) return waitingLabel(session, t);
  // Where `Waiting for your confirmation` would be, while the report is with its reviewer (§5 N3).
  if (session.confirmationUnderReview) return t('projects.confirmReviewUnder');
  if (state === 'SUCCEEDED') return t('sessions.displayFinished');
  const slotWait = slotWaitGate(session);
  if (slotWait) return queuedLabel(slotWait, undefined, t);
  if (waitingNoticeFor(session)) return startingLabel(session, t);
  if (isGenerating(session, state)) return t('sessions.displayRunning');
  if (state === 'AWAITING_INPUT') {
    // A sub-workspace is this workspace still working, so it outranks the wait it is parked on; a
    // background shell it left up is not, and a watch is not a process either (contract §9.2), so
    // the wait is said in the watch's own words before the tray's.
    const parked = parkedWorkLabel(session, t);
    if (parked?.kind === 'subagent') return parked.text;
    return resumeWords(session, watching, t) ?? parked?.text ?? t('sessions.lineWaitingForReply');
  }
  if (state === 'FAILED') {
    if (sessionRetryPending(session)) return t('sessions.displayRetrying');
    return t(sessionFailedOffline(session) ? 'sessions.lineDisconnected' : 'sessions.displayFailed');
  }
  if (state === 'INTERRUPTED') return t('sessions.displayInterrupted');
  if (state === 'ENDED') return t('sessions.displayEnded');
  return claudeRegionHeldWords(session, machine, t) ?? holdWord(session, t) ?? queuedLabel(session, managedOfflineLabel, t); // PENDING
}

// What a failed session's glyph says — StatusIcon's FAILED tooltips, word for word: the error
// itself where the header says only "Failed".
function failedTitle(session: any, t: TranslateFn): string {
  if (sessionRetryPending(session)) return t('sessions.consoleRetryingTip');
  const err: string = typeof session.error === 'string' ? session.error : '';
  if (sessionFailedOffline(session)) return t('sessions.consoleDisconnectedTip');
  return err || t('sessions.displayFailed');
}

/**
 * The word an Orbit link card says for the session it links to: the header's own, with the watching
 * word a session list row would give it — except a failure, which says what its glyph says (the
 * error itself), as the native card does. A preview carries the counts rather than the watch rows, so
 * `watchingCountWord` says what the strip says from what the card was handed.
 *
 * Module-level and not a closure: it is handed to every card of the conversation through the cards
 * context, and a fresh function on every render would re-render every one of them. The view hands it over
 * bound to the UI language, by a callback that only a change of language replaces.
 */
export function orbitLinkStateWord(row: any, t: TranslateFn = englishT): string {
  // With the facts: the state word and the marks, as one line (lib/sessionDisplay). The session card draws them as
  // its own pill and chips; a task's last run and a project's coordinator say them in its text.
  const shown = sessionDisplayText(row ?? {}, t);
  if (shown) return shown;
  // A decision waiting on the owner still outranks the failure, in the order `statusLabel` keeps.
  if (sessionRunStateOf(row) === 'FAILED' && !((row?.pendingApprovals ?? 0) > 0)) return failedTitle(row, t);
  return statusLabel(row, watchingCountWord(row?.watching, t), undefined, undefined, t);
}

/**
 * StatusIcon reduced to its motion, branch for branch in its order: the spinner of a session at
 * work, the breathing terminal of a background job in flight, or neither. A folder row reports
 * these for the sessions filed in it (lib/sessionFolders), so a folder and its rows can't disagree.
 */
export function statusGlyphMotion(session: any, watching?: string | null): 'spinner' | 'pulse' | null {
  // With the facts, the row's icon turns exactly when its state is Running (lib/sessionDisplay).
  const shown = sessionDisplayState(session);
  if (shown) return shown.icon === 'spinner' ? 'spinner' : null;
  // See sessionLine: nothing about a refused run is in motion.
  const state = sessionReadingState(session);
  if ((session.pendingApprovals ?? 0) > 0 || state === 'SUCCEEDED') return null;
  if (waitingNoticeFor(session) || isGenerating(session, state)) return 'spinner';
  if (state !== 'AWAITING_INPUT') return null;
  const work = parkedWorkLabel(session, englishT);
  if (!work || (watching && work.kind !== 'subagent')) return null;
  return work.kind === 'subagent' ? 'spinner' : work.active ? 'pulse' : null;
}

/** Whether a session counts toward a folder row's needs-you number: it waits on you, and not only to
 *  have its project started, which lights no tally anywhere (the rail's and the drawer's rule). */
export const sessionNeedsYou = (session: any): boolean =>
  (session.pendingApprovals ?? 0) > 0 && session.waitingKind !== 'START_REQUEST' && !waitsOnAnother(session);

/**
 * An open folder's rows under its row (board docs/mocks/session-folder-expand/03-web): the first page of the folder
 * page's own read, so opening the page after draws at once. Each row is the list's own (`entries`, `renderEntry`:
 * the same entries and the same row a session or a project draws outside a folder), then Show all when the
 * folder holds more. A refresh that fails keeps the rows it had.
 */
function FolderPreviewRows({ folderId, label, total, runnerId, workspaceId, view, selectedId, poll, entries, renderEntry, onShown, onShowAll }: {
  folderId: string;
  label: string;
  total: number;
  runnerId: string | null;
  workspaceId: string | null;
  view: 'open' | 'completed' | 'all';
  selectedId: string | null;
  poll: (query: { queryHash: string }) => number;
  entries: (pages: readonly SessionListingPage[]) => Array<SessionProjectEntry<SessionListItem>>;
  renderEntry: (entry: SessionProjectEntry<SessionListItem>) => ReactNode;
  /** The rows drawn, as the sessions ↑ / ↓ step onto (a project's by its coordinator); null once none are. */
  onShown: (folderId: string, sessions: SessionListItem[] | null) => void;
  onShowAll: () => void;
}) {
  const { t } = useLocale();
  const [scope] = useListScope('sessions');
  const q = useInfiniteQuery({
    ...sessionListingQuery({ runnerId, workspaceId, view, folderId, scope }),
    refetchInterval: poll,
  });
  const rows = q.data ? entries(q.data.pages) : [];
  const shown = folderPreview(rows, (e) => (e.kind === 'project' ? e.needsYou : sessionNeedsYou(e)), selectedId);
  const steps = shown.flatMap((e): SessionListItem[] => e.kind === 'project' ? e.coordinator ? [e.coordinator] : [] : [e]);
  const stepIds = steps.map((step) => step.id).join(' ');
  useEffect(() => {
    onShown(folderId, steps);
    return () => onShown(folderId, null);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the rows are told again when their ids change
  }, [folderId, stepIds]);
  if (!q.data) {
    return (
      <div className="session-folder-preview" role="group" aria-label={label} aria-busy={q.isPending}>
        {q.isPending
          ? [0, 1].map((i) => <div key={i} className="session-folder-note"><span className="session-folder-skeleton" /></div>)
          : (
            <div className="session-folder-note failed">
              {t('sessions.consoleFolderLoadFailed')}
              <button type="button" className="session-folder-retry" onClick={() => void q.refetch()}>{t('sessions.transcriptTryAgain')}</button>
            </div>
          )}
      </div>
    );
  }
  const count = Math.max(total, rows.length);
  return (
    <div className="session-folder-preview" role="group" aria-label={label}>
      {shown.length ? shown.map(renderEntry) : <div className="session-folder-note">{t('sessions.listNoSessions')}</div>}
      {q.isError && (
        <div className="session-folder-note failed">
          {t('sessions.consoleFolderRefreshFailed')}
          <button type="button" className="session-folder-retry" onClick={() => void q.refetch()}>{t('sessions.transcriptTryAgain')}</button>
        </div>
      )}
      {(count > shown.length || q.hasNextPage) && (
        <button type="button" className="session-folder-show-all" onClick={onShowAll}>
          {t('sessions.consoleShowAll', { count: String(count) })}
          <RightOutlined aria-hidden />
        </button>
      )}
    </div>
  );
}

// The spinner turns, and so does its box: its tip is placed once, as the replaced tip was, instead of bobbing with it.
function RunningStatusIcon() {
  const { t } = useLocale();
  return (
    <Tooltip content={t('sessions.displayRunning')} trackTrigger={false}>
      <LoadingOutlined spin style={{ color: 'var(--brand)', fontSize: 16 }} />
    </Tooltip>
  );
}

// One glyph per session state. Colour carries the meaning: blue = working,
// amber = needs a human decision, green = the run reported success, red = real failure,
// grey = neutral terminal (ended / interrupted / disconnected). A runner that
// went offline is reaped to FAILED with error 'runner offline'; that's a dropped
// connection, not a crash, so it gets the neutral disconnect glyph, not a red X.
// New payloads carry the authoritative runState. The resolver retains a centralized fallback
// for old servers whose raw status collapses graceful ends to CANCELLED.
//
// `watching` is the word for the live watches that will resume this session (`statusLabel`'s), and
// absent wherever a caller holds no watches.
export function StatusIcon({
  session,
  watching,
  machine,
  managedOfflineLabel,
}: {
  session: any;
  watching?: string | null;
  machine?: string | null;
  managedOfflineLabel?: string | null;
}) {
  const { t } = useLocale();
  // With the facts, one of three icons from `phase` (lib/sessionDisplay); the marks are drawn after the row's line.
  const shown = sessionDisplayState(session, t);
  if (shown) return <SessionStateGlyph state={shown} />;
  // See sessionLine: the glyph agrees with the word beside it on a refused run too.
  const state = sessionReadingState(session);
  const fontSize = 16;
  // First, and outside the generating gate — see `statusLabel`. The glyph and the label branch in
  // the same order on purpose: they are read together on one row.
  if ((session.pendingApprovals ?? 0) > 0)
    return (
      <Tooltip content={waitingLabel(session, t)}>
        <PauseCircleOutlined style={{ color: 'var(--warning-solid)', fontSize }} />
      </Tooltip>
    );
  // Under review: a clock in the neutral tone, beside the row's line in the same place (§5 N3).
  if (session.confirmationUnderReview)
    return (
      <Tooltip content={t('projects.confirmReviewUnder')}>
        <ClockCircleOutlined style={{ color: 'var(--text-3)', fontSize }} />
      </Tooltip>
    );
  if (state === 'SUCCEEDED')
    return (
      <Tooltip content={t('sessions.displayFinished')}>
        <CheckCircleFilled style={{ color: 'var(--success-solid)', fontSize }} />
      </Tooltip>
    );
  // Same spinner as Running — it is genuinely working — with the honest tooltip. A separate
  // glyph would read as a fourth outcome for what is still work in progress.
  if (waitingNoticeFor(session))
    return (
      <Tooltip content={startingTitle(session, t)} trackTrigger={false}>
        <LoadingOutlined spin style={{ color: 'var(--brand)', fontSize }} />
      </Tooltip>
    );
  if (isGenerating(session, state)) {
    return <RunningStatusIcon />;
  }
  if (state === 'AWAITING_INPUT') {
    const work = parkedWorkLabel(session, t);
    // A sub-workspace is the workspace itself still working, so it keeps the working spinner. A
    // background shell isn't: workspaces routinely leave a dev server or watcher up, and it never
    // exits, so spinning at it would mark the session busy for the rest of its life and drown
    // out the sessions that really are working. It gets a muted terminal-prompt glyph (the native
    // port's SF `terminal`) and keeps its label — breathing while a job is in flight (a bg_run
    // that will end), still while the only thing up is a `service`. Never spinning: the shape and
    // the colour keep meaning "not the agent working", and only the motion says "work is happening
    // here", which is the one claim a left-up process cannot make.
    //
    // Parked on a live watch, below a sub-workspace and above a left-up process: a wake is coming,
    // so neither the reply bubble nor the terminal fits — a watch is not a process (contract §9.2).
    // The strip's eye, still, because nothing here is running.
    const resume = resumeWords(session, watching, t);
    if (resume && work?.kind !== 'subagent')
      return (
        <Tooltip content={resume}>
          <EyeOutlined style={{ color: 'var(--text-3)', fontSize }} />
        </Tooltip>
      );
    if (work)
      return (
        <Tooltip content={work.text} trackTrigger={work.kind !== 'subagent'}>
          {work.kind === 'subagent' ? (
            <LoadingOutlined spin style={{ color: 'var(--brand)', fontSize }} />
          ) : (
            <CodeOutlined
              className={work.active ? 'status-glyph-active' : undefined}
              style={{ color: 'var(--text-3)', fontSize }}
            />
          )}
        </Tooltip>
      );
    return (
      <Tooltip content={t('sessions.lineWaitingForReply')}>
        <MessageOutlined style={{ color: 'var(--text-3)', fontSize }} />
      </Tooltip>
    );
  }
  if (state === 'FAILED') {
    // A failure the server is about to undo by itself is not red: the situation is handled and
    // nothing is being asked of the reader (the same reasoning the transcript's AutoRetryCard
    // draws neutral until the retries run out). Red would put it in the list's "look at me" set
    // for the 30 seconds before it fixes itself.
    if (sessionRetryPending(session))
      return (
        <Tooltip content={t('sessions.consoleRetryingTip')}>
          <ClockCircleOutlined style={{ color: 'var(--text-3)', fontSize }} />
        </Tooltip>
      );
    const err: string = typeof session.error === 'string' ? session.error : '';
    if (sessionFailedOffline(session))
      return (
        <Tooltip content={t('sessions.consoleDisconnectedTip')}>
          <DisconnectOutlined style={{ color: 'var(--text-3)', fontSize }} />
        </Tooltip>
      );
    return (
      <Tooltip content={err || t('sessions.displayFailed')}>
        <CloseCircleFilled style={{ color: 'var(--error)', fontSize }} />
      </Tooltip>
    );
  }
  if (state === 'INTERRUPTED')
    return (
      <Tooltip content={t('sessions.displayInterrupted')}>
        <MinusCircleOutlined style={{ color: 'var(--text-3)', fontSize }} />
      </Tooltip>
    );
  // Every deliberate end — filed, ended, stopped, task-driven — draws the same neutral check.
  // Grey rather than green because the run reported no verdict of its own, and one glyph
  // rather than three because resume eligibility never depended on which act ended it.
  if (state === 'ENDED')
    return (
      <Tooltip content={t('sessions.displayEnded')}>
        <CheckCircleOutlined style={{ color: 'var(--text-3)', fontSize }} />
      </Tooltip>
    );
  // PENDING — waiting for an active turn slot, or held for the Claude region, as the row says.
  return (
    <Tooltip content={claudeRegionHeldWords(session, machine, t) ?? holdWord(session, t) ?? queuedTitle(session, managedOfflineLabel, t)}>
      <ClockCircleOutlined style={{ color: 'var(--scrollbar-hover)', fontSize }} />
    </Tooltip>
  );
}

export function SessionStatusCard({ card }: { card: LocalStatusCard }) {
  const { t } = useLocale();
  return (
    <div className="chat-status-card" role="status" aria-label={t('sessions.consoleSessionStatus')}>
      <div className="chat-status-head">
        <span className="chat-status-icon" aria-hidden="true">
          <InfoCircleOutlined />
        </span>
        <span>{t('sessions.approvalMergeStatus')}</span>
      </div>
      <div className="chat-status-grid">
        {card.rows.map((row) => (
          <div className="chat-status-row" key={row.label}>
            <span className="chat-status-label">{row.label}</span>
            <span className="chat-status-value">{row.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

// Placeholder for a session whose transcript hasn't arrived yet. Mirrors the real shapes — a
// right-aligned user bubble, then a full-width assistant block — so the pane reads as a
// conversation loading rather than as an empty one, and settles without a jarring reflow when
// the events land. Static: it is on screen for a few hundred ms, so no measuring or randomness.
function TranscriptSkeleton() {
  const { t } = useLocale();
  return (
    <div className="chat-skeleton" aria-busy="true" aria-label={t('sessions.consoleLoadingConversation')}>
      {[0, 1].map((i) => (
        <div key={i}>
          <div className="chat-skeleton-user">
            <span className="chat-skeleton-line" style={{ width: '58%' }} />
          </div>
          <div className="chat-skeleton-assistant">
            <span className="chat-skeleton-line" style={{ width: '92%' }} />
            <span className="chat-skeleton-line" style={{ width: '97%' }} />
            <span className="chat-skeleton-line" style={{ width: '74%' }} />
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * How long the wait this notice describes has been going, ticking once a second.
 *
 * Its own component so the second hand costs one leaf re-render rather than re-rendering the
 * whole workspace — and the transcript inside it — every second a session is starting.
 *
 * The elapsed time is the only thing on these notices that separates the ordinary case they were
 * written for (a cold start, a few seconds) from the one that made them useless (an engine
 * compacting a conversation it can no longer fit, which is minutes and can retry). Neither the
 * copy nor the spinner can: both read identically at 3s and at 30m.
 */
/** A clock that moves once a minute, for the waits counted in minutes. */
function useMinuteNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/**
 * The queued page of a session held by its runner's update (board 2 ②–③): why, with the turns it
 * waits for as links, and how long it has waited. Later and Update Now… go below the wait once they
 * do something (`actions`); until then nothing is drawn there.
 */
export function RunnerUpdatingQueued({
  gate,
  machine,
  onOpenSession,
  actions,
}: {
  gate: QueuedGate;
  machine?: string | null;
  onOpenSession: (id: string) => void;
  actions?: ReactNode;
}) {
  const { t } = useLocale();
  const now = useMinuteNow();
  const waited = runnerUpdatingWaited(gate, now, t);
  return (
    <>
      <div className="chat-queued-title">{runnerUpdatingTitle(gate, t)}</div>
      <div className="chat-queued-desc chat-runner-updating-desc">
        {runnerUpdatingDescription(gate, machine, t).map((part, i) =>
          typeof part === 'string' ? (
            <Fragment key={i}>{part}</Fragment>
          ) : (
            <a
              key={i}
              href={inAccount(`/sessions/${encodeId(part.id)}`)}
              onClick={(e) => {
                e.preventDefault();
                onOpenSession(part.id);
              }}
            >
              {part.title}
            </a>
          ),
        )}
      </div>
      {waited && <div className="chat-queued-waited">{waited}</div>}
      {actions}
    </>
  );
}

/**
 * The foot-row tag under a message the update holds (board 2 ⑤): `Queued · runner updating`, in the
 * meta voice, the reason dotted-underlined because a press opens why — the same words and the same
 * slot for Later and Update Now… as the queued page.
 */
export function RunnerUpdatingTag({
  gate,
  machine,
  actions,
  updateNow,
}: {
  gate: QueuedGate;
  machine?: string | null;
  /** Later ▾. */
  actions?: ReactNode;
  /** The runner, when it takes Update Now…: the press closes the popover and its confirmation opens outside it. */
  updateNow?: Runner;
}) {
  const { t } = useLocale();
  const now = useMinuteNow();
  const [open, setOpen] = useState(false);
  const reason = useRef<HTMLButtonElement>(null);
  const updateRunnerNow = useRunnerUpdateNow(updateNow, machine ?? '');
  const waited = runnerUpdatingWaited(gate, now, t);
  return (
    <span className="chat-runner-updating">
      {t('sessions.displayQueued')}
      <span className="chat-meta-sep">·</span>
      <Popover
        open={open}
        onOpenChange={setOpen}
        title={runnerUpdatingTitle(gate, t)}
        side="bottom"
        align="end"
        trigger={
          <button ref={reason} type="button" className="chat-runner-updating-reason">
            {runnerUpdatingTag(gate, t)}
          </button>
        }
      >
        <div className="runner-updating-pop">
          <p>
            {runnerUpdatingMessageText(gate, machine, t)}
            {waited && (
              <>
                <br />
                {waited}.
              </>
            )}
          </p>
          {(actions || updateNow) && (
            <div className="runner-update-actions">
              {actions}
              {updateNow && (
                <RunnerUpdateNowPress pending={updateRunnerNow.pending} onClick={() => { setOpen(false); updateRunnerNow.open(reason); }} />
              )}
            </div>
          )}
        </div>
      </Popover>
      {updateRunnerNow.confirmation}
    </span>
  );
}

/**
 * The foot-row tag under a message a full runner, run or batch holds (board queued-card-runner-full ②③):
 * `Queued · runner full`, drawn as RunnerUpdatingTag draws its tag (and in its classes), the popover
 * counting how the slots are taken and offering Run now where the server supports it.
 */
export function CapacityHeldTag({ gate, machine, runnerActive, runnerLimit, otherMachines, onRunNow, pending }: {
  gate: CapacityGate;
  machine?: string | null;
  runnerActive?: number;
  runnerLimit?: number;
  /** A new session's record of why no other machine in its workspace could take it. */
  otherMachines?: SkippedMachine[];
  onRunNow?: () => void;
  pending?: boolean;
}) {
  const { t } = useLocale();
  const now = useMinuteNow();
  const [open, setOpen] = useState(false);
  const waited = capacityHeldWaited(gate, now, t);
  const note = onRunNow ? runNowNote(gate, machine, runnerActive, runnerLimit, t) : null;
  if (!isCapacityHeld(gate)) return null;
  const pop = capacityHeldPop(gate, machine, t);
  return (
    <span className="chat-runner-updating">
      {t('sessions.displayQueued')}
      <span className="chat-meta-sep">·</span>
      <Popover
        open={open}
        onOpenChange={setOpen}
        title={capacityHeldTitle(gate, t)}
        side="bottom"
        align="end"
        trigger={
          <button type="button" className="chat-runner-updating-reason">
            {capacityHeldTag(gate, t)}
          </button>
        }
      >
        <div className="runner-updating-pop">
          <p className="capacity-held-headline">{pop.headline}</p>
          {pop.meter && <CapacityMeter meter={pop.meter} />}
          {pop.legend.length > 0 && (
            <p className="capacity-held-legend">
              <span><i className="is-turn" />{pop.legend[0]}</span>
              <span><i className="is-job" />{pop.legend[1]}</span>
            </p>
          )}
          <p className="capacity-held-when">
            {pop.when}
            {waited && ` ${waited}.`}
          </p>
          {otherMachines && <OtherMachines others={otherMachines} />}
          {note && (
            <div className="queued-run-now-action">
              <p className="queued-run-now-note">{note}</p>
              <Button variant="primary" size="small" loading={pending}
                disabled={gate.runNowAvailable !== true || !!gate.runNowRefusal} onClick={onRunNow}>
                {t('sessions.transcriptCapacityRunNow')}
              </Button>
            </div>
          )}
        </div>
      </Popover>
    </span>
  );
}

/**
 * The popover's slot meter (board runner-full-popover ④): one segment a slot — turns, then slots background jobs
 * hold, then any free — and a session over the limit adds a segment past it, in the warning colour. The legend
 * under it says the counts in words, so the meter itself is hidden from screen readers.
 */
function CapacityMeter({ meter }: { meter: SlotMeter }) {
  const used = meter.turns + meter.jobs;
  const segments = Array.from({ length: Math.max(used, meter.limit) }, (_, i) =>
    i >= meter.limit ? 'is-over' : i < meter.turns ? 'is-turn' : i < used ? 'is-job' : 'is-free');
  return (
    <div className="capacity-meter" aria-hidden="true">
      {segments.map((kind, i) => <span key={i} className={kind} />)}
    </div>
  );
}

/**
 * The list header's chip: `3 waiting`, every session here drawn with the waiting clock — queued for any reason, or
 * parked while its sandbox waits for room. It opens a line a reason, and, while a full runner holds some of them,
 * the slot count the runner-full popover draws (board queue-on-folder-and-workspace ②). Run now stays on each held
 * message, the one it starts.
 */
export function WaitingChip({ tally, gate, machine }: { tally: WaitingTally; gate: CapacityGate | null; machine?: string | null }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const count = waitingTotal(tally);
  if (count <= 0) return null;
  const pop = tally.capacityHeld > 0 ? capacityHeldPop(gate ?? { queuedReason: 'runner_at_capacity' }, machine, t) : null;
  return (
    <Popover
      open={open}
      onOpenChange={setOpen}
      title={t('sessions.transcriptCapacityWaitingTitle')}
      side="bottom"
      align="start"
      trigger={
        <button type="button" className="session-waiting-chip" aria-label={waitingChipHint(tally, t)}>
          <ClockCircleOutlined aria-hidden="true" />
          {waitingChipText(count, t)}
        </button>
      }
    >
      <div className="runner-updating-pop">
        {waitingChipLines(tally, t).map((line) => <p key={line} className="waiting-chip-line">{line}</p>)}
        {pop && (
          <div className="waiting-chip-runner">
            <p className="capacity-held-headline">{pop.headline}</p>
            {pop.meter && <CapacityMeter meter={pop.meter} />}
            {pop.legend.length > 0 && (
              <p className="capacity-held-legend">
                <span><i className="is-turn" />{pop.legend[0]}</span>
                <span><i className="is-job" />{pop.legend[1]}</span>
              </p>
            )}
            <p className="capacity-held-when">{t('sessions.transcriptCapacitySlotNote')}</p>
          </div>
        )}
      </div>
    </Popover>
  );
}

function RunningOverLimitFoot({ overflow }: { overflow: RunningOverLimit }) {
  const { t } = useLocale();
  return (
    <span className="chat-runner-updating">
      {t('sessions.displayRunning')}
      <Tooltip content={runningOverLimitHint(overflow, t)}>
        <span className="chat-over-limit" tabIndex={0}>{runningOverLimitTag(overflow, t)}</span>
      </Tooltip>
    </span>
  );
}

function WaitElapsed({ since }: { since?: string | null }) {
  const { t } = useLocale();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);
  const label = waitElapsedLabel(since, now);
  return label ? <span className="chat-wait-elapsed">{spanWords(label, t)}</span> : null;
}

/**
 * `</>` — the glyph the native composer's `+` menu gives Command (SF Symbols
 * `chevron.left.forwardslash.chevron.right`). `@ant-design/icons` v6 has no slash-bracket: its
 * `CodeOutlined` draws a terminal box, which is the glyph native Shell carries, so the two are not
 * interchangeable and this one is drawn here. 1em square, so it takes the size its row asks for.
 *
 * `className` is not decoration: the menu clones the icon with its own slot class, and a component
 * that drops it renders a glyph with no size and no gap — the one thing a menu glyph cannot be.
 */
function SlashCommandIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      data-glyph="slash-command"
      viewBox="0 0 20 20"
      width="1em"
      height="1em"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.5}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
    >
      <path d="M6.7 6.3 3.2 10l3.5 3.7M13.3 6.3 16.8 10l-3.5 3.7M11.3 4.2 8.7 15.8" />
    </svg>
  );
}

/**
 * What the send button turns into while a turn runs: a filled square, as native draws it
 * (`stop.circle.fill`). `BorderOutlined` is an outline, and inside a filled circle an outline reads
 * as an empty box rather than as Stop.
 */
function StopSquareIcon({ className }: { className?: string }) {
  return (
    <svg
      className={className}
      viewBox="0 0 12 12"
      width="0.8em"
      height="0.8em"
      fill="currentColor"
      aria-hidden="true"
      focusable="false"
    >
      <rect x="1" y="1" width="10" height="10" rx="2.4" />
    </svg>
  );
}

/**
 * Whether a row of the queue waits in the tray above the composer rather than at the transcript's
 * tail: the reader's own words (`returnsToComposer`) still on their way — queued for the next turn,
 * or a steer no runner has taken yet. A message whose delivery settled undelivered has an outcome,
 * and stays in the conversation with it.
 */
export function inPendingTray(turn: QueuedTurn): boolean {
  // A message held for its translation is drawn in the conversation, with its chip or its failure
  // (Settings › Translation, board frame 6) — not in the tray, which only waits for the engine.
  return turn.delivery == null && returnsToComposer(turn) && !heldForTranslation(turn.translation);
}

/** What a tray row shows of a message's attachments: this tab's previews, else the pictures' ids. */
function trayPictures(
  previews: readonly TurnImage[] | undefined,
  refs: readonly { id: string; mime?: string }[] | undefined,
): Pick<PendingTrayRow, 'previews' | 'imageIds' | 'files'> {
  const all = refs ?? [];
  const files = all.filter((r) => r.mime && !r.mime.startsWith('image/')).length;
  if (previews?.length) return { previews: [...previews], imageIds: [], files };
  return { previews: [], imageIds: all.filter((r) => !r.mime || r.mime.startsWith('image/')).map((r) => r.id), files };
}

/** How long Send is held before it offers to queue the message instead (a phone has no ⌥Enter). */
const QUEUE_OFFER_HOLD_MS = 450;

/** How long the composer's translation tag is held before opening Settings › Translation. */
const TRANSLATION_TAG_HOLD_MS = 450;

/**
 * The line under a message in the queued tail — the one thing that says which of the two kinds
 * the server filed it as, and where the way out of it is offered.
 *
 * The reader's own messages still on their way are not here: the tray above the composer holds
 * them, with their way back (`inPendingTray`). What this line is under is what Orbit queued — a turn
 * nobody typed, waiting for its own turn and still cancellable, or one on its way into the running
 * turn — and a message whose delivery settled. `placement` is the server receipt, never a local
 * guess.
 *
 * Once delivery has settled undelivered, both of those stop being true. Nothing read the message
 * and nothing will; the row is a durable statement about a boundary that has passed. So it is the
 * one state that needs the opposite of Cancel's caution: the text exists nowhere else, and with no
 * action offered the bubble is a dead end that outlives the conversation it failed under.
 *
 * A wake a watch queued leaves through the same door, but it was never anyone's to take back:
 * withdrawing it dead-letters the watch's delivery (WAKE_WITHDRAWN), so the session is not woken
 * and the watch does not send it again. The action says what it does, and the confirmation it asks
 * for says what follows — not this line, which sits under the wake's one-line event.
 */
export function QueuedTurnMeta({
  placement,
  delivery,
  deliveryCode,
  deliveryReason,
  wake,
  translationHeld,
  held,
  onSteer,
  steering,
  onCancel,
  onPutBack,
}: {
  placement: Extract<SessionTurnPlacement, 'steer' | 'queued'>;
  /** Held for its translation (Settings › Translation): the bubble's own foot says how it stands. */
  translationHeld?: boolean;
  delivery?: 'failed' | 'unconfirmed';
  deliveryCode?: string;
  deliveryReason?: string;
  /** The turn is a wake a watch queued (lib/watches `parseWatchWake`), not a message anyone typed. */
  wake?: boolean;
  /** What holds a turn waiting for its own turn, said in place of its label: `Queued · runner updating`
   *  (RunnerUpdatingTag) while its runner's update holds the session (board queued-card-runner-updating ②). */
  held?: ReactNode;
  /** Send this queued message into the turn running now (the guest page's Steer). */
  onSteer?: () => void;
  /** Steer was pressed and the server has not answered yet. */
  steering?: boolean;
  onCancel: () => void;
  onPutBack?: () => void;
}) {
  const { t } = useLocale();
  if (translationHeld) return null;
  const label = delivery === 'failed'
    ? t('sessions.trayStateNotDelivered')
    : delivery === 'unconfirmed'
      ? steerDeliveryState('unconfirmed', t).label
    : placement === 'steer' || steering
      ? steerDeliveryState(undefined, t).label
      : t('sessions.trayQueued');
  const why = delivery != null ? deliveryFailureExplanation(deliveryCode, deliveryReason, t) : undefined;
  return (
    <Tooltip content={deliveryReason} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="chat-queued-meta">
        {held && queuedTurnWaitsItsTurn({ placement, delivery }) ? held : (
          <span className={`chat-queued-tag${delivery != null ? ' chat-queued-tag-failed' : ''}`}>
            {label}
          </span>
        )}
        {why && <span className="chat-queued-why">{why}</span>}
        {delivery == null
          ? placement === 'queued' && !steering && (
              <>
                {onSteer && <a onClick={onSteer}>{t('sessions.traySteer')}</a>}
                <a onClick={onCancel}>{t(wake ? 'sessions.consoleWithdrawWake' : 'common.cancel')}</a>
              </>
            )
          : onPutBack && <a onClick={onPutBack}>{t('sessions.trayPutBack')}</a>}
      </span>
    </Tooltip>
  );
}

/** A queued-tail turn still waiting for its own turn — what a runner's update holds, and whose line
 *  says so (QueuedTurnMeta `held`). A steer and a settled delivery are not. */
export function queuedTurnWaitsItsTurn(turn: { placement: string; delivery?: string }): boolean {
  return turn.placement === 'queued' && turn.delivery == null;
}

/**
 * The message under the held tag (`lastUserEventSeq`) when it is still only accepted — drawn from the
 * active snapshot or this tab's send, with no runner's echo yet — and so still the reader's to cancel.
 * Never the session's opening prompt, which the server keeps (`cancelQueuedTurn`), nor one with no id yet.
 */
export function cancellableHeldTurn(
  events: ReadonlyArray<{ type: string; seq: number; turnId?: string | null }>,
  seq: number,
  accepted: readonly AcceptedUserTurn[],
): (AcceptedUserTurn & { turnId: string }) | null {
  const event = events.find((e) => e.seq === seq && e.type === 'user');
  if (!event?.turnId) return null;
  const turn = accepted.find((t) => t.turnId === event.turnId);
  return turn?.turnId && !turn.opening ? (turn as AcceptedUserTurn & { turnId: string }) : null;
}

/** The held tag under a message no runner has taken yet, with Cancel beside it. */
export function HeldFoot({ tag, onCancel }: { tag: ReactNode; onCancel: () => void }) {
  const { t } = useLocale();
  return (
    <span className="chat-held-foot">
      {tag}
      <span className="chat-meta-sep">·</span>
      <button type="button" className="chat-held-cancel" onClick={onCancel}>
        {t('common.cancel')}
      </button>
    </span>
  );
}

/** The seq of the last user message, or the head of the open turn when requested. */
export function lastUserEventSeq(
  events: ReadonlyArray<{ type: string; seq: number; payload?: unknown }>,
  openTurnOnly = false,
): number | null {
  for (let i = events.length - 1; i >= 0; i--) {
    const { type, seq, payload } = events[i];
    if (openTurnOnly && type === 'turn_end') return null;
    if (type !== 'user') continue;
    if (openTurnOnly && (payload as { steer?: boolean } | null | undefined)?.steer === true) continue;
    return seq;
  }
  return null;
}

/** A listing not read yet: no pages, one object, so the list's memos hold still meanwhile. */
const NO_LISTING_PAGES: readonly SessionListingPage[] = [];

// Remembers the session the user last had open per workspace (workspace id → session id), with the
// project column beside it, if any. Switching away to another workspace and back reopens that
// conversation instead of the workspace's most-recent one, and its column with it: the workspace's own
// address clears the column, so without this it came back closed. In-memory only (a full reload
// deep-links via the URL) and at module scope so it survives WorkspaceView remounts across runner switches.
const lastSessionByWorkspace = new Map<string, { sessionId: string; projectId: string | null }>();
// The approvals each workspace's list showed on the owner's last visit to it (lib/approvalLanding): one not among
// them came in after they left, and entering the workspace opens it. In-memory and at module scope, as above.
const seenApprovalsByWorkspace = new Map<string, ReadonlySet<string>>();

export function WorkspaceView({
  runner: routeRunner,
  managed: accountManaged = null,
  fleet = null,
}: {
  runner: Runner;
  /** The account's managed runner, used when the draft or session runs there. */
  managed?: ManagedRunner | null;
  fleet?: readonly Runner[] | null;
}) {
  const { t, segments, resolved } = useLocale();
  const folderWords = folderCopy(t);
  const projectWords = sessionProjectCopy(t);
  const pickedWords = pickedCopy(t);
  const linkStateWord = useCallback((row: any) => orbitLinkStateWord(row, t), [t]);
  // The confirmations this view asks, drawn by the holder at the foot of the view.
  const [confirm, confirmation] = useConfirm();
  const message = useToast();
  const qc = useQueryClient();
  const navigate = useNavigate();
  // A task opens over this conversation, not on its own page (lib/taskInPlace).
  const openTaskOverPage = useOpenTaskOverPage();
  const taskOverPage = useTaskOverPage();
  const closeTaskOverPage = useCloseTaskOverPage();
  const showTaskOverPage = useShowTaskOverPage();
  // Wide enough for the task to sit beside the conversation as a column (TaskOverPagePanel docks it then).
  const [splitEl, setSplitEl] = useState<HTMLDivElement | null>(null);
  const taskColumnRoomy = useTaskColumnFit(splitEl?.closest<HTMLElement>('.app-shell') ?? null);
  const [searchParams, setSearchParams] = useSearchParams();
  // How this console names its machine: Orbit Cloud for the account's managed runner (machineName).
  const managedRunnerId = useManagedRunnerId() ?? accountManaged?.status.runnerId ?? null;
  // Merge and Commit finish asynchronously on a runner heartbeat. Keep accepted operations by
  // session id so their result continues polling even if the user opens another conversation.
  const pendingOperationSeq = useRef(0);
  const [pendingSessionOperations, setPendingSessionOperations] = useState<
    Record<string, PendingSessionOperation>
  >({});
  // The signed-in user, for the account-synced defaults (Effort and — since the mode moved off
  // Workspace — the permission Mode a new session starts in). Cached/deduped with the nav footer.
  const me = useQuery(meQuery());
  const accountDefaultPermissionMode = me.data?.preferences?.defaultPermissionMode;
  // The account's Session recaps switch (Settings): on unless turned off, so a list row prefers the
  // server's recap until somebody opts out. Every row builder below reads it through `sessionLine`.
  const recapsEnabled = me.data?.preferences?.recaps !== false;
  // Configured providers (custom slugs borrowing a built-in runtime) merged into the composer's
  // model list + context-window sizing when the open session/workspace uses one. Cached/deduped
  // app-wide by React Query; empty until it loads (then the model pill's options fill in).
  const configuredProvidersQuery = useQuery(providersQuery());
  // The user's account pools, which that catalogue doesn't list: each is one more provider to pick
  // and run on, with the Claude CLI's own models (poolsAsProviders), and each session on one runs on
  // one of its accounts — the account the status bar names. The shared pools they are in come first,
  // drawn the same way with their keys as members (sharedPoolAsProviderPool): Codex, on a key.
  const accountPoolsQuery = useQuery(providerPoolsQuery());
  const sharedPools = useQuery(sharedPoolsQuery());
  const accountPools = useMemo(
    () => [...(sharedPools.data ?? []).map((p) => sharedPoolAsProviderPool(p)), ...(accountPoolsQuery.data ?? [])],
    [sharedPools.data, accountPoolsQuery.data],
  );
  const configuredProvidersLoaded =
    configuredProvidersQuery.data !== undefined && !accountPoolsQuery.isPending && !sharedPools.isPending;
  // The picked session lives in the URL (/sessions/:id, a base62 public id) so
  // it deep-links and survives a refresh; selecting a session = navigation.
  // Decode once here; everything downstream works with the raw session UUID.
  const selectedId = routeId(useMatch('/sessions/:id')?.params.id);
  const createdProjectsQ = useQuery({
    queryKey: ['created-project-approvals', selectedId],
    queryFn: () => listApprovals(selectedId!, 'ALLOWED', 'orbit_project_create'),
    meta: { entities: ['project', 'session'] },
    enabled: !!selectedId,
    refetchInterval: 5000,
  });
  // Below the mobile breakpoint the two panes stack one-at-a-time; a couple of layout
  // choices (the auto-open redirect, the in-pane back button) key off this.
  const isMobile = useIsMobile();
  const openMobileNav = useOpenMobileNav();
  const loc = useLocation();
  const projectDrawerNav = (loc.state as { projectDrawer?: boolean } | null)?.projectDrawer === true;
  // The project whose sessions the phone's bottom sheet shows over the conversation (owner 2026-11-11,
  // docs/mocks/project-sessions-column board 5), or null while it is closed. The sheet draws the same
  // page the column does, from the same reads, so while it is open it is the page's project.
  const [sheetProjectId, setSheetProjectId] = useState<string | null>(null);
  // A conversation's address names no list page, its project's included (owner 2026-11-25): there the
  // page is lib/conversationProjectPage's, and a list's own address keeps it as `?project=`.
  const conversationRoute = !!selectedId;
  const urlProject = searchParams.get('project');
  const urlProjectCompleted = searchParams.get('view') === 'completed';
  const storedProjectPage = useConversationProjectPage();
  const addressProjectId = routeId(conversationRoute ? storedProjectPage?.project : urlProject);
  useEffect(() => { setSheetProjectId(null); }, [selectedId, isMobile]);
  const openProjectId = (isMobile ? sheetProjectId : null) ?? addressProjectId;
  // Latest selectedId, readable from async callbacks (loadOlder) to bail if the user has
  // switched sessions since the request was issued — so a late page never lands in the wrong
  // transcript. Assigning during render is safe for a "current value" ref.
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  // The record a link opened the session at (`/sessions/<id>?at=<record>`, lib/transcriptDeepLink),
  // in its public spelling, or null.
  const recordAt = recordAtOf(searchParams);
  // The owner-item card a list/banner deep link should reveal after the open-items read and its
  // transcript insert have rendered. Kept separate from `at`, because an item is not a transcript
  // record and must not reseed the transcript window.
  const itemAt = itemAtOf(searchParams);
  // /workspaces/<id> names the workspace this console is scoped to: the picker is locked
  // to it and the session list is filtered to that workspace's conversations.
  // /workspaces/<id>/new is the "compose a new session" draft state (the splat is 'new').
  // Two patterns, one meaning: `agents` is the pre-rename URL people still have bookmarked.
  const workspacesMatch = useMatch('/workspaces/:id/*');
  const agentsMatch = useMatch('/agents/:id/*');
  const workspaceMatch = workspacesMatch ?? agentsMatch;
  const lockedWorkspaceId = routeId(workspaceMatch?.params.id);
  // A machine's own new session page (lib/machineSetup `machineDraftPath`): no workspace to name, so
  // none is locked, picked or sent, and what the page asks for instead is the setup card's. With
  // `?add=1` (from the sidebar Workspaces `+`), the same page adds another workspace on a machine
  // that already has one, keeping the sidebar visible (matching macOS `openNewWorkspace`).
  const machineDraft = !!useMatch('/runners/:id/new');
  const addsWorkspace = machineDraft && searchParams.get('add') === '1';
  const composingRoute = (workspaceMatch?.params['*'] ?? '') === 'new' || machineDraft;
  const workspacesQ = useQuery(workspacesQuery());
  const [pickedWorkspaceId, setWorkspaceId] = useState<string | undefined>(undefined);
  const workspaceId = lockedWorkspaceId ?? pickedWorkspaceId;
  const draftScope = machineDraft ? routeRunner.id : workspaceId;
  // Scope explicit choices to this draft so switching workspaces never pins the previous model or provider.
  const [draftPick, setDraftPick] = useState<{
    workspaceId?: string;
    engine: AgentProvider;
    provider: string;
    model?: string;
  } | null>(null);
  const draftHere = draftPick?.workspaceId === draftScope ? draftPick : null;
  const draftWorkspace = !selectedId && !machineDraft
    ? workspacesQ.data?.find(w => w.id === draftScope) : undefined;
  const placement = useComposerMachine(draftWorkspace, draftHere ?? {});
  const runner = fleet?.find(r => r.id === placement.runnerId) ?? routeRunner;
  const teamShared = placement.teamMachine.teamShared ?? runner.teamShared;
  const sharedRunnerId = teamShared ? runner.id : undefined;
  const sharedManaged = useTeamManagedRunner(sharedRunnerId);
  const managed = sharedRunnerId ? sharedManaged : managedRowOf(accountManaged, runner.id, t) ? accountManaged : null;
  const runnerShownName = machineName(runner, managedRunnerId, t);
  // The free-model trial (board free-model-trial/01): whether a new session's first message here is offered an
  // OpenCode free model, because the owner has no model connected. Asked on the new-session page only; with a
  // workspace, about that workspace too (its environment may carry a key).
  const [heldForTrial, setHeldForTrial] = useState<{ key: string; orbit: boolean; connecting: boolean } | null>(null);
  const trialEligibility = useQuery({
    ...freeModelTrialQuery(runner.id, workspaceId),
    // Once the draft's workspace is known: asked without one only where the machine has none yet.
    enabled: !teamShared && !selectedId && !machineDraft && (!!workspaceId || (workspacesQ.isSuccess && !workspacesQ.data.some((w) => workspaceUsesRunner(w, runner.id)))),
    // While the card shows the connect options, a key added in another tab or a sign-in is seen without a reload.
    refetchInterval: heldForTrial?.connecting ? 5_000 : false,
  });
  // Orbit's own models (docs/orbit-models-design.md §3) come before that trial. While the person has no model of their
  // own, a new session starts on them: after the card's Start free, or without it once they accepted the free credit.
  const orbitAvailable = teamShared || selectedId ? null : orbitModelsStart(trialEligibility.data?.orbitModels);
  // Another provider picked for this draft goes the way it does without them. A held message keeps the offer it waits on.
  const orbitWanted = heldForTrial ? heldForTrial.orbit : !draftHere || draftHere.provider === ORBIT_MODELS_PROVIDER;
  const orbitStart = orbitWanted ? orbitAvailable : null;
  const orbitOffer = orbitStart && !orbitStart.accepted ? orbitStart : null;
  const configuredProviders = useMemo(() => {
    const rows: ConfiguredProvider[] = [...(configuredProvidersQuery.data ?? []), ...poolsAsProviders(accountPools)];
    // GET /providers lists them only once the free credit is accepted.
    return orbitAvailable && !rows.some((row) => row.slug === orbitAvailable.row.slug) ? [...rows, orbitAvailable.row] : rows;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [configuredProvidersQuery.data, accountPools, trialEligibility.data?.orbitModels, !!orbitAvailable]);
  // A conversation opened from the session list stamps that on its history entry, and the phone's
  // ← reads it back: with the list one entry behind, going back can be a real back, so
  // list → conversation → ← leaves the history where it started instead of stacking a third entry.
  // Stamped only while the list is the screen being left (⌘N from an open conversation is not),
  // and absent on a deep-linked conversation — which has no entry behind it to return to.
  //
  // Both halves read the browser's own URL and history entry at the moment they are asked, not the
  // route this render closed over. <BrowserRouter> wraps every location update in a transition, so
  // useLocation() trails the real entry by a render: long enough for a stamp to be written from the
  // route we just left, and for the ← to misread the entry it is standing on.
  const stampFromList = (): { paneFromList: true } | undefined =>
    showsConversation(pagePath()) ? undefined : { paneFromList: true };
  const arrivedFromList = (): boolean =>
    (window.history.state?.usr as { paneFromList?: boolean } | null)?.paneFromList === true;
  // Where the project page draws the project's sessions page (owner 2026-11-11,
  // docs/mocks/project-sessions-column): at phone width it still takes the list's place; wider, the
  // list stays the workspace's and the page is a column at the conversation's right edge.
  const listProjectId = isMobile ? addressProjectId : null;
  const columnProjectId = isMobile ? null : openProjectId;
  // A project page a sidebar project row opened (`drawer`), wider than a phone: the conversation and
  // the project's column with no session list, the column being the list of the project's sessions
  // (owner 2026-12-16, docs/mocks/project-row-opens-coordinator).
  const projectRowPage = !!columnProjectId && !!storedProjectPage?.drawer
    && storedProjectPage.project === encodeId(columnProjectId);
  const projectView = listProjectId
    ? ((conversationRoute ? storedProjectPage?.completed : urlProjectCompleted) ? 'completed' : 'open') : null;
  // A list's address hands its project page on to the conversation opened from it. A link that still
  // names one on a conversation (an older link, the sidebar's) is read once, and the address drops it.
  useLayoutEffect(() => {
    const fromUrl = urlProject
      ? { project: urlProject, completed: urlProjectCompleted, ...(projectDrawerNav ? { drawer: true } : {}) }
      : null;
    if (!conversationRoute) {
      setConversationProjectPage(fromUrl);
      return;
    }
    if (fromUrl) setConversationProjectPage(fromUrl);
  }, [conversationRoute, urlProject, urlProjectCompleted, projectDrawerNav]);
  // The router drops a navigation made before its own effects run, so the address is put right in an
  // effect of its own.
  const urlNamesProjectPage = !!urlProject || searchParams.has('view');
  useEffect(() => {
    if (!conversationRoute || !urlNamesProjectPage) return;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('project');
      next.delete('view');
      return next;
    }, { replace: true });
  }, [conversationRoute, urlNamesProjectPage, setSearchParams]);
  // The project page shown in place: the address on a list, the store beside a conversation.
  const setProjectPage = (projectId: string | null, completed = false, replace = false): void => {
    if (conversationRoute) {
      const encoded = projectId ? encodeId(projectId) : null;
      const keepDrawer = encoded && conversationProjectPage()?.project === encoded && conversationProjectPage()?.drawer;
      setConversationProjectPage(encoded ? { project: encoded, completed, ...(keepDrawer ? { drawer: true } : {}) } : null);
      return;
    }
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      if (projectId) next.set('project', encodeId(projectId));
      else next.delete('project');
      if (projectId && completed) next.set('view', 'completed');
      else next.delete('view');
      return next;
    }, { replace });
  };
  // The project page a conversation about to open shows, wherever the console is now.
  const carryProjectPage = (projectId: string, drawer?: boolean): void => {
    const encoded = encodeId(projectId);
    const keepDrawer = drawer ?? (conversationProjectPage()?.project === encoded && conversationProjectPage()?.drawer);
    setConversationProjectPage({ project: encoded, completed: false, ...(keepDrawer ? { drawer: true } : {}) });
  };
  // Installed-PWA / standalone is the only mode where ⌘N actually reaches the page
  // (a normal tab hands it to the browser). Gate the on-button shortcut hint on it.
  const isStandalone = useMediaQuery('(display-mode: standalone)');
  // Touch devices have no hover, so a tap that shows a Tooltip never gets the mouseleave
  // that dismisses it — the bubble lingers on screen (e.g. an "Unpin" tip stuck after a
  // pin tap). Suppress these tooltips where hover is unavailable; every gated control
  // already labels itself.
  // The same reading decides how a menu opens a level down: on hover where the pointer can
  // hover, on a tap where it cannot (the composer model menu's `triggerSubMenuAction`).
  const canHover = useMediaQuery('(hover: hover)');
  const hoverTipOpen = canHover ? undefined : false;
  // Composer drafts are isolated per target — each session by its id, the new-session
  // compose under the 'new' key — so switching sessions never drags one composer's text
  // into another, and existing-session drafts survive reloads and surface on their list row.
  const draftKey = selectedId ?? 'new';
  const [savedSessionDrafts, setSavedSessionDrafts] = useState<Record<string, string>>(loadStoredSessionDrafts);
  const savedSessionDraftsRef = useRef(savedSessionDrafts);
  savedSessionDraftsRef.current = savedSessionDrafts;
  const [text, setText] = useState(() => (draftKey !== 'new' ? savedSessionDrafts[draftKey] ?? '' : ''));
  // The prompt optimizer's text, while it is what Use put in the box (D2): a send of exactly it goes with
  // the optimizer's own translation, or as written. Any other text is translated as usual.
  const [optimizedInsert, setOptimizedInsert] = useState<OptimizedInsert | null>(null);
  // `#`-references the user has picked in this draft: token → what it points at. Kept beside the
  // draft rather than in the URL or the server, because it only has to survive as long as the
  // text it annotates — a token the user edits stops matching and simply travels as prose.
  const [composerRefs, setComposerRefs] = useState<ReferenceMap>({});
  // Composer history cursor: -1 = editing the live draft; otherwise an index into the
  // session's stored history. `histDraft` stashes what was typed before recall started,
  // so stepping back past the newest entry restores it (shell-style).
  const [histIdx, setHistIdx] = useState(-1);
  const [histDraft, setHistDraft] = useState('');
  const drafts = useRef<Map<string, string>>(new Map());
  const prevDraftKey = useRef(draftKey);
  const [mode, setMode] = useState('Auto');
  // When this client last changed the live session's mode: while the change travels to the engine, the
  // Mode capsule says it is switching rather than showing a gap (lib/sessionPermissionMode).
  const [modePickedAt, setModePickedAt] = useState<{ sessionId: string; at: number } | null>(null);
  const [model, setModel] = useState(DEFAULT_MODEL);
  // Runtime catalogs and configured providers arrive asynchronously. Track whether the user has
  // touched Model within the current draft/session context so a late default can fill an untouched
  // picker without overwriting an explicit choice. Context changes deliberately reset dirty.
  const modelSeedState = useRef<ContextSeedState>({
    contextKey: '',
    dirty: false,
  });
  const modeSeedState = useRef<ContextSeedState>({
    contextKey: '',
    dirty: false,
  });
  const effortSeedState = useRef<ContextSeedState>({
    contextKey: '',
    dirty: false,
  });
  // Seeded from the account default by the effect below once `me` loads (mirrors how Model/Mode
  // seed via effects); '' = model default until then.
  const [effort, setEffort] = useState('');
  // Whether the draft (or the ended session about to be resumed) asks for Claude Code's fast
  // lane. No seed-state ref like the three above: those exist because a workspace or account
  // default can arrive late and clobber an untouched pick, and fast mode has neither — it is
  // per-session, and off is what a session that never asked for it runs with.
  const [fastMode, setFastMode] = useState(false);
  // Which product lifecycle slice of the session list to show.
  const [view, setView] = useState<SessionView>(storedSessionView);
  // Optional narrowing/sectioning of the list by tag, mirroring the iOS drawer's filter menu.
  // Both are view-local UI state (not persisted) — the same as the native list.
  const [tagFilter, setTagFilter] = useState<string | null>(null);
  const [groupByTag, setGroupByTag] = useState(false);
  // The Pinned and Needs you sections fold to their heading, as Notes' Pinned does (and as on iOS).
  // Unlike those two the fold is persisted, so a reload doesn't unfold it.
  const [foldedSections, setFoldedSections] = useState<ReadonlySet<string>>(
    () => new Set(Object.keys(FOLD_KEYS).filter((title) => localStorage.getItem(FOLD_KEYS[title]) === '1')),
  );
  const toggleFold = (title: string): void => {
    const next = new Set(foldedSections);
    if (next.has(title)) next.delete(title);
    else next.add(title);
    setFoldedSections(next);
    localStorage.setItem(FOLD_KEYS[title], next.has(title) ? '1' : '0');
  };
  const [menuOpenId, setMenuOpenId] = useState<string | null>(null); // session row whose action menu is open
  // Each session row's ⋯ by session id: where focus goes back to when a confirmation its menu opened closes.
  const rowKebabs = useRef(new Map<string, HTMLButtonElement>());
  // The session row whose Rename… field is open (RenameField), from its ⋯ or a held press.
  const [renamingId, setRenamingId] = useState<string | null>(null);
  // Touch swipe actions for session rows: on mobile the row's actions sit behind a swipe,
  // laid out like the iOS list (lib/sessionSwipe) — swipe right
  // for Complete / Move to Open + Pin, swipe left for Delete.
  const [swipeOpen, setSwipeOpen] = useState<{ id: string; side: SwipeSide } | null>(null); // row held open by a swipe
  // The row under a finger drag: its live offset (px; negative = leftward), and whether releasing
  // now would be a full swipe.
  const [swipeDrag, setSwipeDrag] = useState<{ id: string; dx: number; armed: boolean } | null>(null);
  // offset (the live position) lives on the ref so touchend reads it synchronously: React defers
  // continuous touchmove state, so swipeDrag state can be stale when discrete touchend fires.
  const swipeRef = useRef<{
    /** What releasing past the full-swipe mark runs: the row's first leading action. */
    fullSwipe: (() => void) | undefined;
    id: string;
    x: number;
    y: number;
    axis: '' | 'h' | 'v';
    offset: number;
    from: SwipeSide | null;
    geometry: SwipeGeometry;
  } | null>(null);
  const swipeClickGuard = useRef(false); // eat the click that trails a horizontal swipe
  // A press held on a phone's row opens that row's menu where the finger is, as iOS's
  // context menu does — the row's ⋯ is not drawn on a touch phone. Any move past the swipe's
  // deadzone cancels it, so a drag never opens it.
  const [pressMenu, setPressMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  const pressTimer = useRef<number | undefined>(undefined);
  // Set when a held press opened the menu, so the release cancels the click it would send — that
  // click would close the menu it just opened, or open the row.
  const pressHeld = useRef(false);
  const cancelPress = (): void => {
    window.clearTimeout(pressTimer.current);
    pressTimer.current = undefined;
  };
  const [shareOpen, setShareOpen] = useState(false); // share dialog for the open session
  const [followOpen, setFollowOpen] = useState(false); // ⋯ → Follow…: a new watch on the open session
  const [agentToolsOpen, setAgentToolsOpen] = useState(false); // the open session's Agent tools drawer
  const [settingsOpen, setSettingsOpen] = useState(false); // the open session's settings: a column, a sheet on a phone
  // Goes up each time ⋯ Rename… asks the settings' Name field for focus.
  const [settingsNameFocus, setSettingsNameFocus] = useState(0);
  useEffect(() => setSettingsOpen(false), [selectedId]); // it belongs to the session it was opened on
  // A row's Share action opens the share dialog for that row rather than for the open session.
  const [shareRow, setShareRow] = useState<any>(null);
  // The session the Move dialog is open for: a row's, or the open conversation's.
  const [moveTarget, setMoveTarget] = useState<(MoveDialogSession & {
    workspace?: { id: string; name: string };
  }) | null>(null);
  // New Folder… and Rename…'s inline name field (`id` null for a new folder), and the folder row
  // whose ⋯ menu is open — it keeps the row's hover look while it is.
  const [folderEdit, setFolderEdit] = useState<{
    id: string | null;
    draft: string;
    error: string | null;
    saving: boolean;
  } | null>(null);
  const [folderMenuOpenId, setFolderMenuOpenId] = useState<string | null>(null);
  // The folder page's ⋯, where focus goes back to when Delete Folder…'s confirmation closes.
  // The field's latest state for its handlers: a blur fired as Return or Esc unmounts the field
  // reads it closed and saves nothing, and a second Return can't race the first save.
  const folderEditRef = useRef(folderEdit);
  folderEditRef.current = folderEdit;
  const folderSaving = useRef(false);
  // A pick that opens a field of its own (Rename…, New Folder…, Find) opens it once its menu has handed focus back
  // to the menu's button: opened any sooner, the field can mount in the commit that removes the menu, whose focus
  // return then still lands on the button and blurs (so closes) the field — in WebKit, as P4.2 found for Rename. A
  // pick made before focus entered the menu leaves the button focused, so it is blurred first and the return is a
  // real move. Without a button that takes focus back (a folder row's ⋯, hidden as its menu closes; a held press's
  // point, gone with its menu) nothing comes back to race the field, and it opens on the next task.
  const afterMenu = (button: HTMLElement | null | undefined, action: () => void): void => {
    if (!button) {
      window.setTimeout(action, 0);
      return;
    }
    if (document.activeElement === button) button.blur();
    button.addEventListener('focus', action, { once: true });
  };
  // The list's scope menu's trigger, which New Folder… waits on (above).
  const scopeTrigger = useRef<HTMLSpanElement>(null);
  // Controlled because the tag items stay open after a choice; ordinary actions close it explicitly.
  const [headerMenuOpen, setHeaderMenuOpen] = useState(false);
  // The header ⋯'s Tags level, opened by itself when a tag chip in the subtitle is pressed.
  const [headerTagsOpen, setHeaderTagsOpen] = useState(false);
  // The header's ⋯, where focus goes back to when a confirmation its menu opened closes.
  const headerMore = useRef<HTMLButtonElement>(null);
  // React Query publishes isPending through a batched render; this synchronous lock closes the
  // small window where a second full-selection PUT could otherwise start before items disable.
  const tagSaveInFlight = useRef(false);
  // An armed reply: the next composer send carries what is typed to one card's business instead of
  // being an ordinary message, and the card that armed it stays until then. Five presses arm it — a
  // question's "Chat about this", a decline of one of Orbit's own asks, the confirmation card's
  // send-back, the settlement card's "Chat about this", the project settlement card's, and the
  // evidence card's — because all six want a sentence, and the composer is where a sentence is
  // typed. Null = normal send; `target` is the only thing that differs, and it is where the send
  // goes.
  //
  // `planChange` and `projectSettlement` are the two that go through no door at all. The other four
  // answer a call that is blocking on them; there the agent is idle and nothing is pending, so the
  // send is an ordinary turn with the facts it is about carried in front of it (`context`).
  // `coordinatorChat` is the exception and blocked-merge cards' "Chat about this"
  // (`lib/coordinatorChat`), and goes through no door either: what it carries is the card's facts,
  // for this conversation's coordinator to act on with the doors it has.
  const [replyTo, setReplyTo] = useState<{
    target:
      | { kind: 'approval'; id: string }
      | { kind: 'ownerConfirmation'; taskId: string; requestId: string }
      // `decidingSessionId`: the session the card it was armed from decides as, when that is not
      // this one (`evidenceDecidingSession`) — a dispatched task's card drawn in its run.
      | { kind: 'evidenceDecision'; taskId: string; evidenceRevision: string; decidingSessionId: string | null }
      | { kind: 'planChange'; projectId: string; criteriaDigest: string }
      | { kind: 'coordinatorChat'; projectId: string; about: ChatAbout }
      // A request this session filed for the owner (`OwnerRequestCard`), talked about rather than
      // answered: an ordinary turn with the request named in front, through no door.
      | { kind: 'ownerRequest'; requestId: string }
      // The main checkout's "Ask the agent" (`MainCheckout`): an ordinary turn with its prompt in
      // front, through no door. The prompt is a whole request, so a send with nothing typed goes too.
      | { kind: 'mainCheckout' };
    /** What the reply bar says it is about to answer, whole — built by whoever armed it. */
    banner: string;
    /** What the empty composer asks for while this is armed. */
    placeholder: string;
    /** Carried ahead of the typed message by a send that starts an ordinary turn. */
    context?: string;
    /** What ✦ Optimize is told the draft answers (`replyingTo`); absent, the banner and `context`. */
    about?: string;
  } | null>(null);
  const [localStatusCards, setLocalStatusCards] = useState<LocalStatusCard[]>([]);
  // Pictures and files staged in the composer, kept per draft target like the text (`drafts`), so
  // leaving a session and coming back finds them still staged. Uploads are scoped to the session
  // they were staged in, so a list never follows the reader into another session. setImages writes
  // the list of the target it was made for: an upload that finishes after the reader has moved on
  // still marks its own chip done rather than looking for it in the session now open.
  const [imagesByDraft, setImagesByDraft] = useState<Record<string, ComposerImage[]>>({});
  const images = imagesByDraft[draftKey] ?? NO_COMPOSER_IMAGES;
  const setImages = useCallback<Dispatch<SetStateAction<ComposerImage[]>>>(
    (next) =>
      setImagesByDraft((all) => {
        const current = all[draftKey] ?? NO_COMPOSER_IMAGES;
        const updated = typeof next === 'function' ? next(current) : next;
        return updated === current ? all : { ...all, [draftKey]: updated };
      }),
    [draftKey],
  );
  // One key per logical send, retained across an uncertain network/5xx result. A changed wire
  // payload mints another key; a verbatim retry lets the server return its committed receipt.
  const sendOperationRef = useRef<LogicalSendToken | null>(null);
  // Each pending bubble's send, by its key: what its Retry sends again and its Put back returns.
  const pendingSendsRef = useRef(new Map<string, ComposerSendVars>());
  // A new session's first message while it waits for its session: drawn on the new-session page in
  // the provider hero's place, as the conversation's first bubble, until the session opens.
  const [draftPending, setDraftPending] = useState<AcceptedUserTurn | null>(null);
  const resolveConflictOperationRef = useRef<LogicalSendToken | null>(null);
  const resolveCommitOperationRef = useRef<LogicalSendToken | null>(null);
  // Images already sent, keyed by their turnId. The runner echoes only the turn's text,
  // so these local previews are joined back into the user bubble (and the queued bubble)
  // to show the sent image in the transcript. Object URLs are revoked on session switch.
  const [turnImages, setTurnImages] = useState<Record<string, TurnImage[]>>({});
  // Render mirror of the stream's older edge (hasOlderNow), refreshed by measure() the way
  // setAtBottom is: it decides whether the top of the transcript offers the way back to the first
  // message.
  const [hasMoreOlder, setHasMoreOlder] = useState(false);
  // Whether the scroller has left its top: with the whole session loaded, the way back is still
  // offered to a reader scrolled up into it, and only the top itself has nothing to go back to.
  const [offTop, setOffTop] = useState(false);
  // The question the answer in view belongs to: the last turn the person typed above the viewport,
  // passing over any turn Orbit opened (the owner, 2026-11-14: a machine's message is never named).
  // The pill at the top offers it beside the way back to the beginning, once the reader has left the
  // tail (owner, 2026-11-25: it replaced the sticky "Your question" bar). One not loaded yet is looked
  // for a page at a time (MINE_SEARCH_PAGES) and shown only once found; those pages load without the
  // pill's loading state (`searchingMine`).
  const [lastMine, setLastMine] = useState<{ seq: string; text: string } | null>(null);
  const [searchingMine, setSearchingMine] = useState(false);
  const revealLastMine = (): void => {
    if (!lastMine) return;
    const card = scrollRef.current?.querySelector<HTMLElement>(`.chat-user[data-seq="${lastMine.seq}"]`);
    revealCard(card, 'start', false);
  };
  // The way back up while the reader is off the tail: the person's last message first, the way
  // back to the beginning beside it as an icon; with no message of theirs, the way back alone. The
  // header row draws it — centred in the row on a wide window, on a line of its own on a phone.
  const jumpUpPill = () => (lastMine && !atBottom ? (
    // The person's last message first, the way back to the beginning beside it as an icon.
    <span className="chat-older-pill chat-older-split">
      <Tooltip content={lastMine.text} truncatedOnly side="bottom">
        <button
          type="button"
          className="chat-older-mine"
          onClick={revealLastMine}
        >
          {lastMine.text}
        </button>
      </Tooltip>
      <Tooltip side="bottom" content={t('sessions.consoleJumpToBeginning')}>
        <button
          type="button"
          className="chat-jump-start chat-older-start"
          aria-label={t('sessions.consoleJumpToBeginning')}
          onClick={() => void jumpToStart()}
        >
          <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M6 11.5l6-6 6 6M6 18.5l6-6 6 6" />
          </svg>
        </button>
      </Tooltip>
    </span>
  ) : (
    <button type="button" className="chat-older-pill chat-jump-start" onClick={() => void jumpToStart()}>
      <ArrowUpOutlined /> {t('sessions.consoleJumpToBeginning')}
    </button>
  ));
  const mineSearchRef = useRef<{ session: string | null; pages: number }>({ session: null, pages: 0 });
  // Set while "Jump to the beginning" is walking the pages back, so each page it asks for is
  // stamped as one that wants the top (see prependAnchorRef).
  const jumpingToStartRef = useRef(false);
  // The record to bring into view and mark once its page has rendered; the tick re-asks when the page
  // is already on screen, where nothing else would re-render.
  const pendingRecordRef = useRef<{
    sessionId: string;
    seq: number | null;
    anchor?: TranscriptAroundAnchor;
  } | null>(null);
  const pendingAroundRevealRef = useRef<{ sessionId: string; reveal: () => boolean } | null>(null);
  const [recordTick, setRecordTick] = useState(0);
  const followedItemRef = useRef<string | null>(null);
  const aroundItemRequestedRef = useRef<string | null>(null);
  const aroundChatRequestedRef = useRef<string | null>(null);
  const liveMarkerBaselineRef = useRef<{
    sessionId: string | null;
    seededAtMs: number;
    baselineIds: Set<string> | null;
  }>({ sessionId: null, seededAtMs: 0, baselineIds: null });
  // Set by loadOlder just before it prepends a page; a layout effect reads it to compensate
  // scrollTop so the viewport stays put instead of jumping when older content grows above. `toTop`
  // marks a page fetched by the walk to the beginning, which wants the top rather than the
  // position it was at — carried on the anchor, not read off the walk's flag when the page lands,
  // because the last page commits after the walk has already finished.
  const prependAnchorRef = useRef<PrependAnchor | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<HTMLDivElement>(null); // the left session-list column, for arrow-key scrolling

  // Project pages and All mix Open and Completed; their rows use each session's lifecycle.
  const rowView = projectView ?? view;
  const sessionRowView = useCallback((session: SessionListItem, onPage = !!listProjectId): SessionView => onPage || rowView === 'all'
    ? sessionLifecycleStateOf(session).toLowerCase() as SessionView : rowView, [listProjectId, rowView]);
  // A row's touch: a sideways drag swipes its actions out, a held press opens its menu where the finger
  // is (SessionListRow). `swipe` is the row's own action set, which sizes the strip and names what a
  // full swipe runs.
  const onRowTouchStart = (e: ReactTouchEvent, id: string, swipe: SessionRowSwipe): void => {
    if (!isMobile) return;
    const t = e.touches[0];
    // Clear any guard left set by a prior swipe that fired no trailing click, so the next
    // genuine tap isn't swallowed.
    swipeClickGuard.current = false;
    const from = swipeOpen && swipeOpen.id === id ? swipeOpen.side : null;
    const rect = e.currentTarget.getBoundingClientRect();
    const geometry = actionGeometry(actionWidths(swipe), rect.width, swipe.fullSwipe);
    swipeRef.current = {
      fullSwipe: swipe.leading[0]?.run,
      id,
      x: t.clientX,
      y: t.clientY,
      axis: '',
      offset: restingOffset(from, geometry),
      from,
      geometry,
    };
    cancelPress();
    const at = { id, x: t.clientX - rect.left, y: t.clientY - rect.top };
    pressTimer.current = window.setTimeout(() => {
      pressTimer.current = undefined;
      const held = swipeRef.current;
      if (!held || held.id !== id || held.axis !== '') return;
      swipeRef.current = null; // the finger now holds a menu, not a swipe
      swipeClickGuard.current = true; // and a click its release still sends must not open the row
      pressHeld.current = true;
      setSwipeOpen(null);
      setMenuOpenId(null);
      setPressMenu(at);
    }, LONG_PRESS_MS);
  };
  const onRowTouchMove = (e: ReactTouchEvent): void => {
    const st = swipeRef.current;
    if (!st) return;
    const t = e.touches[0];
    const mx = t.clientX - st.x;
    const my = t.clientY - st.y;
    // Lock the axis once the finger clears a small deadzone; a vertical intent yields to the
    // list's own scroll and never drags the row.
    if (st.axis === '') {
      if (Math.abs(mx) < 8 && Math.abs(my) < 8) return;
      cancelPress();
      st.axis = Math.abs(mx) > Math.abs(my) ? 'h' : 'v';
      if (st.axis === 'h') {
        setSwipeOpen((cur) => (cur && cur.id !== st.id ? null : cur)); // starting a swipe shuts any other open row
      }
    }
    if (st.axis !== 'h') return;
    st.offset = dragOffset(st.from, mx, st.geometry); // synchronous truth for the touchend decision
    setSwipeDrag({ id: st.id, dx: st.offset, armed: isFullSwipe(st.offset, st.geometry) });
  };
  const onRowTouchEnd = (e?: ReactTouchEvent): void => {
    cancelPress();
    if (pressHeld.current) {
      pressHeld.current = false;
      e?.preventDefault();
    }
    const st = swipeRef.current;
    swipeRef.current = null;
    if (!st || st.axis !== 'h') {
      setSwipeDrag(null);
      return;
    }
    swipeClickGuard.current = true; // the trailing click (if any) must not navigate
    // Reading st.offset (a ref) avoids the stale swipeDrag state that React's deferred touchmove
    // updates would otherwise leave at touchend.
    const { open, fullSwipe } = settleSwipe(st.from, st.offset, st.geometry);
    setSwipeOpen(open ? { id: st.id, side: open } : null);
    setSwipeDrag(null);
    if (fullSwipe) st.fullSwipe?.();
  };
  // An OS-interrupted gesture (system swipe, incoming call) fires touchcancel, not touchend —
  // drop the drag and let the row settle back to its committed open/closed state.
  const onRowTouchCancel = (): void => {
    cancelPress();
    pressHeld.current = false;
    swipeRef.current = null;
    setSwipeDrag(null);
  };
  // The exception cards scrolled wholly above the viewport, by item id, and the owner request and schedule
  // cards, by their element id (`owner-request-<id>`, `schedule-card-<id>`), space-joined so an unchanged answer is no re-render:
  // which way the pinned line's press goes to reach one.
  const [openItemsAbove, setOpenItemsAbove] = useState('');
  // Smart auto-scroll: only keep pinned to the bottom when the user is already there, so
  // reading history (or jumping to the sticky prompt) isn't yanked back by streaming updates.
  const atBottomRef = useRef(true);
  // A bar-opened review stays at its preview until the reader navigates or sends again.
  const reviewPositionHeldRef = useRef(false);
  // Render mirror of atBottomRef: drives the floating "jump to bottom" button, which shows
  // while the user has scrolled up off the live tail (and while `stranded`). (The ref alone
  // can't re-render.)
  const [atBottom, setAtBottom] = useState(true);
  // The reader has left the live tail with more above: the way back up is offered (header or pill).
  const jumpUpOffered = !atBottom && (hasMoreOlder || offTop);
  // Pinned, but come to rest with the tail out of view: the button's other reason to show. The pin
  // lets go on a scroll UP alone (tailPinning.ts), so a tail that left the view any other way — the
  // last card opened under a reader at the bottom, a link card landing — still reads as at the
  // bottom. Decided by measure() once that has lasted STRANDED_AFTER_MS, on strandTimerRef, which
  // stays set until the tail is back in view or a content update restarts the wait.
  const [stranded, setStranded] = useState(false);
  const strandTimerRef = useRef<number | undefined>(undefined);
  // Last observed scroll geometry, so the scroll handler can tell a genuine user scroll-up from a
  // programmatic re-pin, a late scroll event fired after streaming grew the container, or the
  // scrollTop the browser clamps when content gets SHORTER (see tailPinning.ts).
  const lastSampleRef = useRef<TailScrollSample>(TAIL_SAMPLE_ZERO);
  // When the reader last had their own hand on the scroller (wheel, finger, scrollbar, arrow key).
  // The browser reports no scroll phase, so this is the evidence that a falling scrollTop is theirs.
  const readerInputAtRef = useRef(0);
  // The card the transcript was opened at — a waiting card, a card a chat was about, a linked record —
  // and where in the view it belongs. Placing it once was not enough: the rest of the first page, the
  // receipts read beside it, translations and images all land after it and push it out of view, with
  // nothing to bring it back (the tail pin only ever follows the bottom). So it is held: every
  // content change, row resize and image load puts it back (keepLanding), until the reader takes the
  // scroller, jumps to the bottom or opens another session, or nothing has moved it for
  // LANDING_QUIET_MS. While it is held the transcript is not pinned to its tail.
  const landingRef = useRef<{
    card: HTMLElement;
    /** How far the card is from where it belongs: what scrollTop has to move by. */
    delta: (view: DOMRect, card: DOMRect, root: HTMLElement) => number;
    timer: number;
  } | null>(null);
  const releaseLanding = useCallback((): void => {
    if (landingRef.current) window.clearTimeout(landingRef.current.timer);
    landingRef.current = null;
  }, []);
  const holdLanding = useCallback((card: HTMLElement, delta: (view: DOMRect, card: DOMRect, root: HTMLElement) => number): void => {
    releaseLanding();
    landingRef.current = { card, delta, timer: window.setTimeout(releaseLanding, LANDING_QUIET_MS) };
  }, [releaseLanding]);
  /** Put the held card back where it belongs; true while one is held. */
  const keepLanding = useCallback((): boolean => {
    const landing = landingRef.current;
    const root = scrollRef.current;
    if (!landing || !root) return false;
    if (!landing.card.isConnected) {
      releaseLanding();
      return false;
    }
    const delta = landing.delta(root.getBoundingClientRect(), landing.card.getBoundingClientRect(), root);
    if (Math.abs(delta) < 1) return true;
    const before = root.scrollTop;
    root.scrollTop += delta;
    // Only a correction that moved the view restarts the quiet wait: a card the scroller cannot bring
    // any closer (one near the end of the conversation) would otherwise be held for as long as
    // anything below it changes.
    if (root.scrollTop !== before) {
      window.clearTimeout(landing.timer);
      landing.timer = window.setTimeout(releaseLanding, LANDING_QUIET_MS);
    }
    return true;
  }, [releaseLanding]);
  // Snap back to the live tail; the scroll events it fires re-pin atBottomRef via measure().
  const scrollToBottom = useCallback(() => {
    releaseLanding();
    reviewPositionHeldRef.current = false;
    scrollRef.current?.scrollTo({ top: scrollRef.current.scrollHeight, behavior: 'smooth' });
  }, [releaseLanding]);
  // Called on send: re-pin to the live tail so a message fired while scrolled up snaps back to the
  // bottom (and stays pinned as the reply streams) instead of stranding the user in history. The
  // scroll goes to the current tail now for instant feedback; setting atBottomRef ensures the
  // content-change effect below re-pins once the new bubble lands. macOS/iOS parity: ConsoleModel's
  // localSendTick forces the same scroll on send.
  const pinToBottom = useCallback(() => {
    atBottomRef.current = true;
    setAtBottom(true);
    scrollToBottom();
  }, [scrollToBottom]);
  // Width of the left session column; drag the divider to resize, persisted to
  // localStorage so the choice survives a reload.
  const { width: colWidth, resizing: listResizing, handleProps: listHandle } = usePanelWidth({
    key: SESSION_COL_KEY, initial: SESSION_COL_DEFAULT, min: SESSION_COL_MIN, max: SESSION_COL_MAX, edge: 'right',
  });
  // The split's width, so the column can tell whether the conversation keeps 480px beside it. Unmeasured
  // (no layout yet), the window counts as wide enough.
  const splitWidth = useRowWidth(splitEl);
  const listWidth = projectRowPage ? 0 : colWidth;
  const projectColRoom = splitWidth === null ? Infinity : splitWidth - listWidth - 2 - PROJECT_COLUMN_MIN_CONVERSATION;
  const projectColMax = Math.max(PROJECT_COL_MAX_FLOOR, Math.floor(Math.min(projectColRoom, window.innerWidth / 2)));
  const { width: projectColWidth, resizing: projectResizing, handleProps: projectHandle } = usePanelWidth({
    key: PROJECT_COL_KEY, initial: SESSION_COL_DEFAULT, min: SESSION_COL_MIN, max: projectColMax, edge: 'left',
  });
  const { width: settingsColWidth, resizing: settingsResizing, handleProps: settingsHandle } = usePanelWidth({
    key: SETTINGS_COL_KEY, initial: SETTINGS_COL_DEFAULT, min: SETTINGS_COL_MIN, max: SESSION_COL_MAX, edge: 'left',
  });
  const [projectColumnFolded, setProjectColumnFolded] = useState<boolean>(() => localStorage.getItem(PROJECT_COLUMN_FOLDED_KEY) === '1');
  const projectColumnCrowds = useSideFit(splitWidth, {
    width: projectColWidth, keepMain: listWidth + 2 + PROJECT_COLUMN_MIN_CONVERSATION,
  }) === 'over';
  const settingsColumnCrowds = useSideFit(splitWidth, {
    width: settingsColWidth, keepMain: listWidth + 2 + SETTINGS_MIN_CONVERSATION,
  }) === 'over';
  // The widest an HTML file's column may be dragged while the conversation keeps its 360px beside it.
  const htmlColMax = splitWidth === null ? Infinity : splitWidth - listWidth - HTML_MIN_CONVERSATION - 2;
  const htmlColumnCrowds = useSideFit(splitWidth, {
    width: HTML_COL_MIN, keepMain: listWidth + 2 + HTML_MIN_CONVERSATION,
  }) === 'over';
  const htmlMax = htmlColumnCrowds ? Math.max(HTML_COL_MIN, (splitWidth ?? 0) - listWidth) : htmlColMax;
  const { width: htmlWidthShown, resizing: htmlResizing, handleProps: htmlHandle } = usePanelWidth({
    key: HTML_COL_KEY, initial: HTML_COL_DEFAULT, min: HTML_COL_MIN, max: Number.isFinite(htmlMax) ? htmlMax : window.innerWidth, edge: 'left',
  });
  // Unfolded on demand by the title bar's button while the window is too narrow: the column then lies
  // over the conversation's right edge instead of squeezing it, until it is folded or the window widens.
  const [projectColumnOnDemand, setProjectColumnOnDemand] = useState(false);
  // Closed along with a preview or a task that was drawn over it (their ✕ empties the whole slot). Not a hand
  // fold: it lasts only while this conversation stays open, so the column is back on switching away and back.
  const [projectColumnEvicted, setProjectColumnEvicted] = useState(false);
  useLayoutEffect(() => setProjectColumnEvicted(false), [selectedId]);
  const evictProjectColumn = (): void => {
    setProjectColumnEvicted(true);
    setProjectColumnOnDemand(false);
  };
  const foldProjectColumn = (folded: boolean): void => {
    setProjectColumnEvicted(false);
    setProjectColumnFolded(folded);
    setProjectColumnOnDemand(!folded && projectColumnCrowds);
    localStorage.setItem(PROJECT_COLUMN_FOLDED_KEY, folded ? '1' : '0');
  };

  // The list is scoped by `view`. Keep Completed (or All) loaded while one of its transcripts is
  // open; every other open session resolves from Open, where live sessions live.
  const effectiveView = projectView ?? (selectedId ? (view === 'completed' || view === 'all' ? view : 'open') : view);
  // The workspace whose conversation list this column is. The route names it on /workspaces/<id>;
  // a /sessions/<id> deep link doesn't, so it's latched from the open session once that
  // resolves (see the effect below) — the query itself is scoped by it, so it can't be
  // derived further down where the list it would depend on is built. On a reload of a session's
  // page the splash has already read that session (BootGate), so the list starts in its workspace:
  // starting from none, it read the runner's whole Open list first and this workspace's a frame later.
  const [scopeWorkspaceId, setScopeWorkspaceId] = useState<string | null>(() =>
    lockedWorkspaceId ?? qc.getQueryData(sessionQuery(selectedId).queryKey)?.workspace?.id ?? null);
  // How much of the list is loaded. One page on open; scrolling toward the end widens the
  // window (see loadMoreSessions), which re-keys the query to the larger page.
  const [sessionLimit, setSessionLimit] = useState(SESSION_PAGE_SIZE);
  // The owner's folders, and this workspace's (docs/session-folders-move-design.md §3, §7).
  const foldersQ = useQuery(sessionFoldersQuery());
  const workspaceFolders = useMemo(
    () => (foldersQ.data ?? []).filter((f) => f.workspaceId === scopeWorkspaceId),
    [foldersQ.data, scopeWorkspaceId],
  );
  // A list that shows folders or projects reads the server's listing a page at a time (`listingRead` below),
  // which groups it there: a folder's count and marks are the server's, and a folder's page is the same read
  // with the folder named. Narrowed to or grouped by a tag, the list is flat and keeps paging GET /sessions.
  const listByTag = !!tagFilter || groupByTag;
  // The page the list is on: an encoded folder id, or null for the
  // workspace's own list. A list's own address keeps it as `?folder=`, so a reload and Back keep the
  // page. A conversation's address does not (owner 2026-11-25): a copied `/sessions/<id>` has to
  // open the same way anywhere, so there the page is the console's own, and a conversation the page
  // does not list takes the list to where it is filed (the effect after `listedSessions`).
  const pageInUrl = !conversationRoute;
  const urlFolder = searchParams.get('folder');
  // A conversation opened with its row already read (a reload, which the splash read it for) starts on the page
  // this tab kept for it (lib/workspaceListFolder), or else the page it is filed on, where the effect after
  // `listedSessions` would take it a moment later: the list reads that page once, the read the splash warmed,
  // instead of the workspace's own list and then the page. Without a page kept for this tab, a folder open in
  // place on the workspace's list keeps the list, where its rows show the session (conversationListPage).
  const openedForPage = !urlFolder && !pageInUrl ? qc.getQueryData(sessionQuery(selectedId).queryKey) : undefined;
  const openedWorkspaceForPage = openedForPage?.workspace?.id ?? scopeWorkspaceId;
  const keptFolderEntry = !urlFolder && !pageInUrl
    ? keptConversationFolderEntry(selectedId, openedWorkspaceForPage)
    : null;
  const [conversationPage, setConversationPage] = useState<string | null>(() => {
    if (urlFolder || pageInUrl) return urlFolder;
    if (keptFolderEntry) return keptFolderEntry.folder;
    return openedForPage && placedByOwnFiling(openedForPage)
      ? conversationListPage(openedForPage, openedWorkspaceForPage)
      : null;
  });
  if (pageInUrl && conversationPage !== urlFolder) setConversationPage(urlFolder);
  const folderParam = pageInUrl ? urlFolder : conversationPage;
  const setListPage = (page: string | null, replace = false): void => {
    if (!pageInUrl) {
      setConversationPage(page);
      return;
    }
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        if (page) next.set('folder', page);
        else next.delete('folder');
        return next;
      },
      { replace },
    );
  };
  // An older link to a conversation still names the list's page: it was read above, and the address
  // drops it.
  useEffect(() => {
    if (pageInUrl || !urlFolder) return;
    setSearchParams((current) => {
      const next = new URLSearchParams(current);
      next.delete('folder');
      return next;
    }, { replace: true });
  }, [pageInUrl, urlFolder, setSearchParams]);
  // A folder's page, by its page alone: it reads the listing with the folder named, as long as no tag narrows
  // it; under a tag it pages the tag's list and shows the sessions filed in the folder.
  const onFolderPage = !listProjectId && !!folderParam;
  const foldersShown = listShowsFolders(effectiveView, listByTag) && workspaceFolders.length > 0;
  const projectScope = `${runner.id}:${scopeWorkspaceId}:${effectiveView}:${tagFilter ?? ''}`;
  const [membershipScope, setMembershipScope] = useState<string | null>(null);
  const projectsQ = useQuery({
    ...openProjectsQuery(),
    enabled: !!openProjectId || membershipScope === projectScope,
  });
  // A shared project's sessions are everybody's; a private one's, and every one in a personal account, the reader's
  // own. The rail lists only the reader's projects, so one it does not know is another member's, shared.
  const inTeam = useCurrentAccount()?.kind === 'TEAM';
  const projectWhose = (projectId: string | null): ListScope =>
    inTeam && projectId && projectsQ.data && projectsQ.data.find((p) => routeId(p.id) === routeId(projectId))?.visibility !== 'PRIVATE'
      ? 'team' : 'mine';
  const projectsShown = listShowsProjects(effectiveView, listByTag) &&
    ((projectsQ.data?.length ?? 0) > 0 || membershipScope === projectScope);
  // A workspace's list that shows folders or projects, and a folder's page, read `GET /sessions/listing` a
  // page at a time (docs/session-list-scale-design.md §3): the server groups it, so no read is the whole
  // Open list. Trash and a tag's list keep the flat `GET /sessions` read.
  const listingRead = !!scopeWorkspaceId && !listProjectId && !listByTag &&
    effectiveView !== 'trash' && (foldersShown || projectsShown || onFolderPage);
  const listingView: 'open' | 'completed' | 'all' = effectiveView === 'trash' ? 'open' : effectiveView;
  const listingFolderId = onFolderPage ? (routeId(folderParam) ?? null) : null;
  // One factory call drives both the list query and the optimistic-update key below, so
  // they can never drift apart; it's also the exact key the BootGate splash pre-warms.
  const workspaceAcrossMachines = workspacesQ.data?.some(w => w.id === scopeWorkspaceId && w.source === 'GITHUB');
  const listRunnerId = workspaceAcrossMachines ? null : runner.id;
  // The folders opened in place on this workspace's list (board session-folder-expand 02), kept on this device.
  // A phone opens none (readOpenFolders), so they are read again when the window crosses its width.
  const [openFolders, setOpenFolders] = useState<{ workspaceId: string | null; phone: boolean; ids: Set<string> }>(() => ({
    workspaceId: scopeWorkspaceId, phone: isMobile, ids: scopeWorkspaceId ? readOpenFolders(scopeWorkspaceId) : new Set(),
  }));
  if (openFolders.workspaceId !== scopeWorkspaceId || openFolders.phone !== isMobile) {
    setOpenFolders({ workspaceId: scopeWorkspaceId, phone: isMobile, ids: scopeWorkspaceId ? readOpenFolders(scopeWorkspaceId) : new Set() });
  }
  const setFolderOpen = (folderId: string, open: boolean): void => {
    if (!scopeWorkspaceId || openFolders.ids.has(folderId) === open) return;
    const ids = new Set(openFolders.ids);
    if (open) ids.add(folderId);
    else ids.delete(folderId);
    writeOpenFolders(scopeWorkspaceId, ids);
    setOpenFolders({ workspaceId: scopeWorkspaceId, phone: isMobile, ids });
    // Closed from its pinned header, deep in its rows: the list scrolls back so the folder's row stays in view.
    if (!open) requestAnimationFrame(() => [...(listRef.current?.querySelectorAll<HTMLElement>('.session-folder-row') ?? [])]
      .find((el) => el.dataset.folderId === folderId)?.scrollIntoView({ block: 'nearest' }));
  };
  // In a team, whose conversations the list shows.
  const [whose, setWhose] = useListScope('sessions');
  const sessionsOpts = sessionsQuery({
    runnerId: listRunnerId,
    workspaceId: scopeWorkspaceId,
    view: effectiveView,
    tagId: tagFilter,
    limit: sessionLimit,
    scope: whose,
  });
  const listingOpts = sessionListingQuery({
    runnerId: listRunnerId, workspaceId: scopeWorkspaceId, view: listingView, folderId: listingFolderId, scope: whose,
  });
  const sessionsKey = sessionsOpts.queryKey;
  // While the control-plane stream is connected it re-reads the list on every event that touches
  // it, so the poll is only the list budget's safety read; on any stream gap `controlLive` flips
  // false and the shared outage backoff takes over (lib/listBudget).
  const controlLive = useControlPlaneLive();
  // What a write made here re-reads the lists with: in the stream's coalescing window, which the
  // server's own event for the write joins (W5).
  const refreshSessionLists = useRefreshSessionLists();
  const runNowMut = useMutation({
    mutationFn: runQueuedSessionNow,
    onError: (error: Error) => message.error(t('sessions.transcriptCapacityRunNowFailed'), error.message),
    onSettled: (_data, _error, id) => {
      refreshSessionLists();
      return qc.invalidateQueries({ queryKey: ['session', id], exact: true });
    },
  });
  const startAnywayMut = useMutation({
    mutationFn: startSessionAnyway,
    onError: (error: Error) => message.error(t('projects.runnerStartAnywayFailed'), error.message),
    onSettled: (_data, _error, id) => {
      refreshSessionLists();
      return qc.invalidateQueries({ queryKey: ['session', id], exact: true });
    },
  });
  const flatSessionsQ = useQuery({
    ...sessionsOpts,
    enabled: !listProjectId && !listingRead,
    refetchInterval: listProjectId ? false : (query) => listPollMs(controlLive, query),
    // Widening the window re-keys the query, so hold the rows already on screen while the
    // larger page loads instead of blanking the list. Only within one scope (every key part
    // but the page size, the sixth): another scope's rows must never stand in for this one's, even for
    // a frame.
    placeholderData: (prev, prevQuery) => {
      const k = prevQuery?.queryKey;
      if (!k || k.length !== sessionsKey.length || sessionsKey.some((part, i) => i !== 5 && k[i] !== part)) return undefined;
      return prev;
    },
  });
  // The listing's pages, read as the flat list is: on the stream's hint for its workspace or the list
  // budget's safety read (queries.ts sessionListingQuery); the next page as the column nears its end.
  const listingQ = useInfiniteQuery({
    ...listingOpts,
    enabled: listingRead,
    refetchInterval: (query) => listPollMs(controlLive, query),
  });
  const listingSessions = useMemo(() => (listingQ.data ? listingRows(listingQ.data) : undefined), [listingQ.data]);
  // The rows the list holds, from whichever read it is: a listing's are its session entries and its projects'
  // coordinators.
  const sessionsQ = listingRead
    ? {
        data: listingSessions,
        isSuccess: listingQ.isSuccess,
        isPending: listingQ.isPending,
        isPlaceholderData: listingQ.isPlaceholderData,
        isFetching: listingQ.isFetching,
      }
    : flatSessionsQ;
  useEffect(() => {
    if (sessionsQ.data?.some((s) => s.projectMembership)) setMembershipScope(projectScope);
  }, [sessionsQ.data, projectScope]);
  // Capabilities include heartbeat-derived runner availability. Refresh both list and detail when
  // this runner crosses online/offline so a cached RUNNER_OFFLINE denial cannot outlive recovery.
  const previousRunnerAvailability = useRef({ id: runner.id, online: runner.online });
  useEffect(() => {
    const previous = previousRunnerAvailability.current;
    previousRunnerAvailability.current = { id: runner.id, online: runner.online };
    if (previous.id !== runner.id || previous.online === runner.online) return;
    qc.invalidateQueries({ queryKey: ['sessions'] });
    if (selectedId) qc.invalidateQueries({ queryKey: ['session', selectedId] });
  }, [runner.id, runner.online, selectedId, qc]);
  // A row saying "Under review" stops saying it when the review's window runs out, which nothing on
  // the server announces (contract §5 N5): the window is read, never swept. So the list reads again a
  // second after the earliest such row is due, rather than at the next event that happens by.
  const reviewDueAt = (sessionsQ.data ?? []).reduce<number | null>((earliest, row: any) => {
    const due = Date.parse(row?.confirmationUnderReview?.dueAt ?? '');
    return Number.isNaN(due) || (earliest !== null && earliest <= due) ? earliest : due;
  }, null);
  useEffect(() => {
    if (reviewDueAt === null) return;
    const wait = reviewDueAt + 1_000 - Date.now();
    if (wait > 2 ** 31 - 1) return;
    const timer = setTimeout(() => void qc.invalidateQueries({ queryKey: ['sessions'] }), Math.max(0, wait));
    return () => clearTimeout(timer);
  }, [qc, reviewDueAt]);
  // The owner's tag library, for the filter menu and the "Group by Tag" headings.
  const sessionTags = useQuery(sessionTagsQuery()).data ?? [];

  const sessions = useMemo(() => {
    // Scheduled task runs and schedule change conversations (§8.2) stay out of workspace session lists:
    // they are reached from Scheduled, notifications, or direct session links.
    const rows = (sessionsQ.data ?? []).filter((row) =>
      row.runSource !== 'SCHEDULE_CHANGE' && row.runSource !== 'SCHEDULE');
    // The Completed view is ordered by the server on completed_at (newest first) and
    // intentionally ignores pinning. The optimistic cache edits
    // (drop/rename/pin) only remove or patch rows in place — never reorder — and a real
    // Complete reconciles via refetch, so the server order holds. Trust it verbatim.
    if (effectiveView === 'completed') return rows;
    return rows.sort((a, b) => {
      // Pinned sessions float to the top of Open (and All); among themselves they keep time order. Trash ignores the pin.
      if (drawnAsOpen(effectiveView) && !!a.pinnedAt !== !!b.pinnedAt) return a.pinnedAt ? -1 : 1;
      // listedAt, never lastTurnAt: streamed activity must not move a row (contracts/session-list-order.fixtures.json).
      return compareListed(a, b);
    });
  }, [sessionsQ.data, effectiveView]);
  const selectedFromList = useMemo(
    () => sessions.find((s) => s.id === selectedId) ?? null,
    [sessions, selectedId],
  );
  // Detail of the open session, keyed the same as TasksSidePanel so React Query dedupes
  // the fetch. Its only job here is to resolve the session's workspace the instant it's opened:
  // a freshly created session isn't in the list query yet (so `selected` is null), but its
  // detail is primed synchronously in send.onSuccess, so this keeps `scopeWorkspaceId` stable
  // across the /workspaces/<id>/new → /sessions/<id> navigation. Without it the list briefly
  // un-scopes (shows every workspace's sessions) until the list refetch lands.
  const sessionDetailQ = useQuery({
    ...sessionQuery(selectedId),
    placeholderData: keepPreviousData,
    // Poll the detail when either side has a live update the runner pushes via heartbeat:
    // while the session is live, for the worktree status bar (isolation + uncommitted diff,
    // reported mid-turn) to appear without waiting for turn_end; and while a "merge to main"
    // or "commit" is pending, for the runner's outcome (≤1 heartbeat away) to land. Idle else.
    refetchInterval: (q) => {
      const detail = q.state.data;
      // Platform landing sessions have no conversation to refresh.
      if (detail?.id === selectedId && detail.sessionKind === 'LANDING') return false;
      if (
        detail?.id === selectedId &&
        (detail.mergeStatus === 'pending' || detail.commitStatus === 'pending')
      )
        return 3000;
      // A merge recovery's repair loop: from the repair session running, through it stopping, until the check the
      // server runs after it has answered. Then it goes quiet.
      if (detail && mergeRepairLoopLive(detail)) return 3000;
      // Its place in the line, and the hold's end, move without an event of this session's.
      if (detail?.id === selectedId && (detail.queuedMerge || detail.mergeHold)) return 10_000;
      // A deep-linked/Completed ENDING row may already be absent from the Open list. Keep polling
      // its own current detail until terminal instead of relying solely on selectedFromList. Every
      // `session.*` event about it re-reads it (useControlPlane), so while the stream is live this
      // is the list budget's safety read.
      return shouldPollSessionDetail(selectedId, detail, selectedFromList) ? listPollMs(controlLive, q, 5000) : false;
    },
  });
  const detailForSelected = sessionDetailQ.data?.id === selectedId ? sessionDetailQ.data : null;
  const chatBadge = sessionChatBadge(detailForSelected?.chatOrigin, detailForSelected?.chatPlace, t);
  // A wiki chat's full page draws the same cards as its panel (contract `chat.drafts.toolResult`, `chat.binding.read`).
  const wikiChatCards = useWikiChatSessionCards(
    selectedId ?? null,
    (detailForSelected as { wikiChatSpaceId?: string | null } | null)?.wikiChatSpaceId ?? null,
  );
  // The renderer is chosen by the DETAIL's answer, never by `kind` on a list row: a session row is
  // `kind: 'session'` there, and a landing's own flag is `sessionKind` (§2.9 LS6). A landing whose
  // row has not been inserted yet answers the same way through its pre-generated id (LS1), so the
  // page draws in both cases.
  const landingDetail = isLandingSessionDetail(detailForSelected) ? detailForSelected : null;
  // A landing is platform work with no transcript: it opens no event stream and reads no event
  // page (contract §2.9 LS1/LS6). The boolean, not the detail object, is what the stream effect
  // depends on — the detail is re-read on the page's own cadence, and the stream must not.
  const landingSession = landingDetail != null;
  const selectedFromDetail = useMemo(() => {
    const d = detailForSelected as any;
    // A freshly-created session primes only id/runner/workspace into this cache; keep the
    // existing "Starting..." placeholder until the real detail/list row supplies title/status.
    if (
      !d ||
      typeof d.title !== 'string' ||
      (typeof d.runState !== 'string' &&
        typeof d.sessionState !== 'string' &&
        typeof d.runStatus !== 'string' &&
        typeof d.status !== 'string')
    )
      return null;
    return {
      ...d,
      runningBgCount: Array.isArray(d.runningBgShells) ? d.runningBgShells.length : (d.runningBgCount ?? 0),
      // The detail payload carries the ids; the list carries the count. Same normalization for
      // both, so the glyph's motion cannot disagree with the tray's list of processes.
      runningBgJobCount: Array.isArray(d.runningBgJobs)
        ? d.runningBgJobs.length
        : (d.runningBgJobCount ?? 0),
      runningSubagentCount: Array.isArray(d.runningSubagents)
        ? d.runningSubagents.length
        : (d.runningSubagentCount ?? 0),
      pendingApprovals: d.pendingApprovals ?? 0,
    };
  }, [detailForSelected]);
  const selected = selectedFromList ?? selectedFromDetail;
  const selectedMissing = !!selectedId && !selected && sessionDetailQ.isError;
  // Detail is fresher and carries capabilities that compact list rows may omit. Merge nested
  // capabilities field-by-field so a partial rolling-upgrade payload cannot erase a list value.
  const selectedSession = selected
    ? {
        ...selected,
        ...(detailForSelected ?? {}),
        capabilities:
          selected.capabilities || detailForSelected?.capabilities
            ? { ...selected.capabilities, ...detailForSelected?.capabilities }
            : undefined,
      }
    : null;
  // The same merged row for the session list, one object while neither its list row nor its detail changes:
  // the list redraws the open conversation's row when that row changed, not on every render of this view.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- selectedSession is made of these two alone
  const listedSelection = useMemo(() => selectedSession, [selected, detailForSelected]);
  // What this conversation is waiting on, when a watch is what will bring it back: the same read the
  // Watching strip above the composer makes (one cache entry between them), so the header's word and
  // the strip under it cannot disagree about the same wait.
  const watchesForHeaderQ = useQuery(watchesQuery());
  const selectedWatchingWord = useMemo(
    () =>
      selectedId && Array.isArray(watchesForHeaderQ.data)
        ? watchingWord(watchesForHeaderQ.data as WatchView[], selectedId, t)
        : null,
    [watchesForHeaderQ.data, selectedId, t],
  );
  // The same read for every row of the list: what each session a watch will resume says about the
  // wait, so a row, the header and the strip cannot disagree about it either.
  const watchingBySession = useMemo(
    () => watchingSessions(Array.isArray(watchesForHeaderQ.data) ? (watchesForHeaderQ.data as WatchView[]) : [], t),
    [watchesForHeaderQ.data, t],
  );
  // The project this conversation coordinates, if any — see projectBackLink. Read the merged row
  // so a fresh detail can enrich (or correct) the compact list snapshot during rolling upgrades.
  const projectBack = projectBackLink(selectedSession);
  const selectedLifecycleState = selectedSession
    ? sessionLifecycleStateOf(
        selectedSession,
        { listView: selectedFromList && effectiveView !== 'all' ? effectiveView : undefined },
      )
    : null;
  const selectedTrashed = selectedLifecycleState === 'TRASH';
  // Session settings as a column (docs/mocks/session-settings-column): on a wide screen, in the project column's
  // slot, which it takes while it is open (one column at a time); on a phone a sheet instead.
  const slot = useRightSlot();
  const settingsActive = settingsOpen && !isMobile && !!selected && !selectedTrashed;
  // A task docked beside the conversation (TaskOverPagePanel) holds the same slot: the right side is one
  // column (docs/mocks/right-panel-stack), and the task's head leads back to the project column under it.
  // An HTML file a reply linked, opened from its chip (lib/htmlFilePanel), takes the same slot over whatever was
  // there; on a phone the chip opens a dialog instead, so nothing registers.
  const htmlFile = useOpenHtmlFile();
  const htmlActive = htmlFile != null && !isMobile && !!selectedId && !selectedTrashed;
  const [htmlExpanded, setHtmlExpanded] = useState(false);
  useEffect(() => (isMobile ? undefined : registerHtmlFilePanel()), [isMobile]);
  // It belongs to the conversation it was opened from.
  useEffect(() => { closeHtmlFile(); }, [selectedId]);
  useEffect(() => { if (!htmlFile) setHtmlExpanded(false); }, [htmlFile]);
  const [detailHost, setDetailHost] = useState<HTMLDivElement | null>(null);
  useSlotOccupant('settings', settingsActive, () => setSettingsOpen(false), t('sessions.consoleSessionSettings'), detailHost ?? undefined);
  useSlotOccupant('html', htmlActive, closeHtmlFile, t('common.preview'), detailHost ?? undefined);
  const htmlColumnExpanded = htmlActive && htmlExpanded && (slot.top?.id === 'html' || slot.below?.id === 'html');
  // Whether this session's own task is open beside (or over) it: the Task badge reads pressed then.
  const selectedTaskOpen =
    !!selected?.taskId && taskOverPage != null && routeId(taskOverPage) === routeId(selected.taskId);
  // A task's own run conversation opens its task beside it (docs/task-run-sidebar-design.md, D2 = B): while
  // the window has room for the column, nothing is open over the page or in the column's slot, and the
  // task was not closed in this conversation before (lib/taskRunSidebar). Below that width it stays closed
  // until asked for: the overlay would cover the conversation it was opened for. An open project column
  // stays: a run picked from it switches only the conversation (docs/mocks/project-column-member-switch).
  const ownRunSessionId: string | null = selected?.taskId && !selectedTrashed ? selected.id : null;
  const ownRunTaskId: string | null = ownRunSessionId ? selected!.taskId! : null;
  useLayoutEffect(() => {
    if (!ownRunSessionId || !ownRunTaskId || !taskColumnRoomy || settingsOpen || taskOverPage != null) return;
    if (slot.top) return;
    if (taskRunSidebarClosed(ownRunSessionId)) return;
    showTaskOverPage(encodeId(ownRunTaskId));
  }, [ownRunSessionId, ownRunTaskId, taskColumnRoomy, settingsOpen, taskOverPage, slot.top?.id, showTaskOverPage]);
  const selectedCompleted = selectedLifecycleState === 'COMPLETED';
  // Whether a public link opens this conversation right now: the detail's open link once it has
  // been read, the list row's flag until then. The Trash pauses a link, so a trashed one is not.
  const selectedShared =
    !selectedTrashed &&
    (detailForSelected ? detailForSelected.shareToken != null : (selected as any)?.shared === true);
  // Keep an observer on every locally accepted Merge/Commit until its runner reports a terminal
  // result. Unlike the selected-detail-only observer this survives switching conversations, and
  // the operation token prevents a stale query result from finishing a newer retry for the same
  // session. Pre-existing terminal statuses never toast: entries are added only after a click is
  // accepted by the API in the mutations below.
  const pendingOperations = useMemo(
    () => Object.values(pendingSessionOperations),
    [pendingSessionOperations],
  );
  const pendingOperationQueries = useQueries({
    queries: pendingOperations.map((operation) => ({
      ...sessionQuery(operation.id),
      refetchInterval: 3000,
    })),
  });
  const notifiedOperationTokens = useRef(new Set<number>());
  useEffect(() => {
    const finished: PendingSessionOperation[] = [];
    pendingOperations.forEach((operation, index) => {
      const query = pendingOperationQueries[index];
      // A deleted session has no result left to report. Likewise, a successful detail response
      // whose operation status was cleared means another action (for example Resume) superseded
      // the request. Stop observing both cases instead of polling an orphan forever; transient
      // fetch failures remain tracked and retry normally.
      if (query?.isError && query.error instanceof ApiError && query.error.status === 404) {
        finished.push(operation);
        return;
      }
      const d = query?.data;
      if (!d || d.id !== operation.id || notifiedOperationTokens.current.has(operation.token)) return;
      const status = operation.kind === 'merge' ? d.mergeStatus : d.commitStatus;
      if (!status) {
        if (query.isSuccess && query.fetchStatus === 'idle') finished.push(operation);
        return;
      }
      if (status === 'pending') return;

      notifiedOperationTokens.current.add(operation.token);
      finished.push(operation);
      if (operation.kind === 'merge') {
        const target = d.mergeTarget || operation.target || 'main';
        if (status === 'merged') {
          message.sessionNotice({
            sessionId: operation.id,
            sessionTitle: operation.title,
            event: 'merge-result',
            headline: d.mergeRecovery?.code === 'LOCAL_SYNC_PENDING' ? t('sessions.consoleMergedLocalPending', { target }) : t('sessions.consoleMergedInto', { target }),
            detail: d.mergeRecovery?.code === 'LOCAL_SYNC_PENDING' ? d.mergeError ?? t('sessions.consoleMergeSyncLocal') : undefined,
            tone: d.mergeRecovery?.code === 'LOCAL_SYNC_PENDING' ? 'warning' : 'success',
            icon: 'check',
          });
        } else if (status === 'pull_request') {
          // GitHub refused the push to the target because of its rules, so the runner opened a pull request:
          // the merge waits on it (design §4.6). Not a failure; the bar shows the pull request's state.
          const pr = d.mergePullRequest;
          message.sessionNotice({
            sessionId: operation.id,
            sessionTitle: operation.title,
            event: 'merge-result',
            headline: pr?.number != null ? t('sessions.consoleOpenedPrNumber', { number: String(pr.number), target }) : t('sessions.consoleOpenedPr', { target }),
            detail: pr ? pullRequestCard(pr, target, pr.workspaceId, t).detail : t('sessions.consolePrRequired', { target }),
            tone: 'neutral',
            icon: 'info',
          });
        } else if (status === 'conflict') {
          message.sessionNotice({
            sessionId: operation.id,
            sessionTitle: operation.title,
            event: 'merge-result',
            headline: t('sessions.consoleMergeFailed', { target }),
            detail: d.mergeError ?? t('sessions.consoleMergeAborted'),
            // The card opens the session, whose merge bar offers Resolve in session.
            tone: 'error',
          });
        } else {
          message.sessionNotice({
            sessionId: operation.id,
            sessionTitle: operation.title,
            event: 'merge-result',
            headline: t('sessions.consoleMergeFailed', { target }),
            detail: d.mergeError ?? t('sessions.consoleSeeStatusBar'),
            tone: 'error',
          });
        }
      } else if (status === 'committed') {
        message.sessionNotice({
          sessionId: operation.id,
          sessionTitle: operation.title,
          event: 'commit-result',
          headline: t('sessions.consoleChangesCommitted'),
          detail: runnerCommitLine(d.commitResultMessage),
          tone: 'success',
          icon: 'check',
        });
      } else if (status === 'nochange') {
        message.sessionNotice({
          sessionId: operation.id,
          sessionTitle: operation.title,
          event: 'commit-result',
          headline: t('sessions.consoleNothingToCommit'),
          detail: runnerCommitLine(d.commitResultMessage),
          tone: 'neutral',
          icon: 'info',
        });
      } else {
        message.sessionNotice({
          sessionId: operation.id,
          sessionTitle: operation.title,
          event: 'commit-result',
          headline: t('sessions.consoleCommitFailed'),
          // The runner's plain sentence when it gave one; git's words otherwise (commitFailureCopy).
          detail: commitFailureCopy(d.commitError, d.commitResultMessage, t).why,
          tone: 'error',
        });
      }
      void qc.invalidateQueries({ queryKey: ['sessions'] });
    });

    if (finished.length === 0) return;
    setPendingSessionOperations((current) => {
      const next = { ...current };
      finished.forEach((operation) => {
        if (next[operation.id]?.token === operation.token) delete next[operation.id];
      });
      return next;
    });
  }, [message, pendingOperationQueries, pendingOperations, qc, t]);
  const live = !!selectedSession && !selectedTrashed && isSessionLive(selectedSession);
  // The Recap card at the conversation's end steps aside for the rest of a visit once the
  // conversation starts a new turn: the reader is in the conversation now, and a card arriving under
  // each answer would push the answer up the screen. It is back the next time the session is opened
  // (the owner, 2026-10-22).
  const selectedRests = selectedSession ? restsForRecap(selectedSession) : true;
  const [recapAsideFor, setRecapAsideFor] = useState<string | null>(null);
  useEffect(() => {
    setRecapAsideFor(null);
  }, [selectedId]);
  useEffect(() => {
    if (selectedId && !selectedRests) setRecapAsideFor(selectedId);
  }, [selectedId, selectedRests]);
  // A recap this device hid with the card's × stays hidden in that conversation until the server
  // writes a newer one (the owner, 2026-11-01, docs/mocks/session-recap-display/06-hide); the list
  // row keeps it. Read from storage as the session opens; a hide in this view is held here too.
  const storedHiddenRecap = useMemo(() => (selectedId ? readHiddenRecap(selectedId) : null), [selectedId]);
  const [hiddenRecaps, setHiddenRecaps] = useState<Record<string, string>>({});
  const selectedRecapText = typeof selectedSession?.recapText === 'string' ? selectedSession.recapText.trim() : '';
  const selectedRecapKey = recapHideKey(selectedSession?.recapAt, selectedRecapText);
  const selectedRecap =
    selectedSession && recapsEnabled && !selectedTrashed && selectedRests && recapAsideFor !== selectedId
      && (selectedId ? hiddenRecaps[selectedId] ?? storedHiddenRecap : null) !== selectedRecapKey
      ? selectedRecapText
      : '';
  const hideSelectedRecap = () => {
    if (!selectedId) return;
    rememberHiddenRecap(selectedId, selectedRecapKey);
    setHiddenRecaps((hidden) => ({ ...hidden, [selectedId]: selectedRecapKey }));
  };
  // On older servers, infer resumability exactly as before. Newer servers know whether runner
  // context still exists and are authoritative — notably preventing a false-positive Resume.
  const legacyResumable =
    !!selectedSession &&
    !selectedTrashed &&
    !live &&
    !!selectedSession.startedAt &&
    !!runner.online;
  const selectedResumeBlockedReason = selectedSession
    ? sessionResumeBlockedReasonOf(selectedSession)
    : null;
  // A managed runner that is asleep or on its way up comes back by itself, so work for it is not
  // refused as offline: the server queues a message for it, and the resume of an ended session
  // too (SessionsService.resume). Sending is what wakes it.
  const autoCanQueue = placement.machines.length > 1 && !placement.override && !!placement.recommended;
  const runnerTakesWork = !!runner.online || !!managed?.display.acceptsWork || autoCanQueue;
  // The managed runner's shared state, for the column head's dot and the composer's asleep line.
  const managedHeadRow = managedRowOf(managed, runner.id, t);
  // While the account's managed runner is not up (Waking up…, Preparing, Asleep, …), queued sessions
  // read its shared state in place of "Runner offline".
  const managedOfflineLabel = managedHeadRow && managedHeadRow.kind !== 'available' ? managedHeadRow.label : null;
  const managedResumes = !!managed?.display.acceptsWork && selectedResumeBlockedReason === 'RUNNER_OFFLINE';
  const resumable = selectedSession
    ? sessionCapabilityOf(selectedSession, 'canResume', legacyResumable) || managedResumes
    : false;
  const selectedResumeBlockedCopy = sessionResumeBlockedMessage(selectedResumeBlockedReason);
  // A run can still look live/resumable in cached state while a Complete/end transition has
  // already denied its same-session endpoint. Never reinterpret that denial as a fresh run.
  const sameSessionSendBlocked =
    !!selectedSession &&
    (live || resumable) &&
    !managedResumes &&
    !sessionCapabilityOf(selectedSession, 'canSend', true);
  const sameSessionSendBlockedCopy = sessionSendBlockedMessage(selectedResumeBlockedReason);
  const selectedCanComplete = selectedSession
    ? sessionCapabilityOf(selectedSession, 'canComplete', selectedLifecycleState === 'OPEN')
    : false;
  const selectedCanRestore = selectedSession
    ? sessionCapabilityOf(
        selectedSession,
        'canRestore',
        selectedLifecycleState === 'COMPLETED' || selectedLifecycleState === 'TRASH',
      )
    : false;
  // The session list (always visible in the left column) is scoped to one workspace so
  // it reads as a conversation with that workspace. On /workspaces/<id> that's the locked
  // workspace; on a /sessions/<id> deep link the URL carries no workspace, so fall back to
  // the selected session's own workspace. Feeds the query above (hence the state), which is
  // why the client-side filter below stays: it covers the frame before the re-scoped
  // list lands, and the case where no workspace resolves at all.
  const resolvedWorkspaceId =
    lockedWorkspaceId ?? selected?.workspace?.id ?? detailForSelected?.workspace?.id ?? null;
  // Until the open session's detail answers, a workspace nothing names is not "no workspace": the scope
  // stays as it is. Narrowing to the workspace the session's row named swaps the list for one still
  // loading, so the row is gone for a moment. Widening again would find it again, and the two would
  // trade places without ever yielding to the reads that end this: React's update limit, on the page.
  const workspaceUnknown = !!selectedId && !resolvedWorkspaceId && !detailForSelected;
  useEffect(() => {
    if (!workspaceUnknown) setScopeWorkspaceId(resolvedWorkspaceId);
  }, [resolvedWorkspaceId, workspaceUnknown]);
  const visibleSessions = useMemo(() => {
    let list = resolvedWorkspaceId ? sessions.filter((s) => s.workspace?.id === resolvedWorkspaceId) : sessions;
    // The tag filter is the query's too; re-applying it here keeps arrow-nav, auto-select and
    // "open the next session after completing" stepping through exactly what's on screen even
    // in the frame before a just-changed filter's rows land.
    if (tagFilter) list = sessionsWithTag(list, tagFilter);
    return list;
  }, [sessions, resolvedWorkspaceId, tagFilter]);
  // Other workspaces may contain only workers. Read the project's words across workspaces,
  // keeping this view's activity and folder count scoped to its own members. From the list's first
  // frame, not a render later when `projectsShown` catches up: the landing waits on these reads.
  // The listing's pages, as long as they are the workspace's the route names: in the frame before the scope
  // catches up with a switch, the last workspace's must not stand in for this one's (the filter above, for a
  // flat list).
  const listingPages = listingRead
    ? (!resolvedWorkspaceId || resolvedWorkspaceId === scopeWorkspaceId ? listingQ.data?.pages ?? NO_LISTING_PAGES : NO_LISTING_PAGES)
    : null;
  // A listing's project entries are placed by this read too, a project with no coordinator included, which no
  // row of the list names. So are the projects in a folder open in place, whose rows this list draws too: the
  // folder's tally names them.
  const listingProjectIds = useMemo(() => [
    ...(listingPages ?? []).flatMap((page) =>
      page.entries.flatMap((entry) => entry.kind === 'project' ? [entry.projectId] : [])),
    ...(listingPages?.[0]?.folders ?? []).flatMap((tally) =>
      openFolders.ids.has(tally.folderId) ? tally.projectIds ?? [] : []),
  ], [listingPages, openFolders]);
  const projectData = useSessionProjectData({
    sessions: visibleSessions, view: effectiveView, enabled: listShowsProjects(effectiveView, listByTag) && !listProjectId,
    controlLive,
    projectIds: listingProjectIds,
  });
  const projectSessionsQ = useQuery({
    ...projectSessionsQuery({ projectId: openProjectId ?? '', view: 'open', priority: true, scope: projectWhose(openProjectId) }),
    enabled: !!openProjectId,
    refetchInterval: (query) => listPollMs(controlLive, query),
  });
  const completedProjectSessionsQ = useQuery({
    ...projectSessionsQuery({ projectId: openProjectId ?? '', view: 'completed', priority: true, scope: projectWhose(openProjectId) }),
    enabled: !!openProjectId,
    refetchInterval: (query) => listPollMs(controlLive, query),
  });
  const allProjectMembers = useMemo(() => [...new Map(
    [...(projectSessionsQ.data ?? []), ...(completedProjectSessionsQ.data ?? [])].map((s) => [s.id, s]),
  ).values()].sort((a, b) => (Date.parse(b.listedAt ?? b.createdAt ?? '') || 0) -
    (Date.parse(a.listedAt ?? a.createdAt ?? '') || 0)), [projectSessionsQ.data, completedProjectSessionsQ.data]);
  // A project's LANDING sessions are its subject's, not conversations: they are counted nowhere on
  // this page — not in "Project · N sessions", not in the running count, not among the status dots,
  // not in the timeline.
  const projectMembers = useMemo(
    () => allProjectMembers.filter((s) => s.sessionKind !== 'LANDING'),
    [allProjectMembers],
  );
  const pageCoordinator = projectMembers.find((s) => s.projectMembership?.role === 'COORDINATOR') ?? null;
  // The project of the open conversation, when it is the coordinator or a member of one: its title bar
  // carries the Project sessions button (owner 2026-11-11, boards 2-4). At phone width the button is
  // the bottom sheet's, not the column's.
  const titleBarProjectId = selectedSession?.projectMembership?.projectId ?? null;
  // The button's count is the column header's "Project · N sessions". Where the column shows another
  // project or none, the same two reads (one cache entry with the column's) count it.
  const titleBarOwnRead = !!titleBarProjectId && titleBarProjectId !== openProjectId;
  // Polled as the page polls its own two, so the button's spinner follows them while the page is shut.
  const titleBarOpenQ = useQuery({
    ...projectSessionsQuery({ projectId: titleBarProjectId ?? '', view: 'open', scope: projectWhose(titleBarProjectId) }),
    enabled: titleBarOwnRead,
    refetchInterval: (query) => listPollMs(controlLive, query),
  });
  const titleBarCompletedQ = useQuery({
    ...projectSessionsQuery({ projectId: titleBarProjectId ?? '', view: 'completed', scope: projectWhose(titleBarProjectId) }),
    enabled: titleBarOwnRead,
    refetchInterval: (query) => listPollMs(controlLive, query),
  });
  const titleBarSessionCount = !titleBarProjectId ? null
    : !titleBarOwnRead ? (projectSessionsQ.isSuccess || completedProjectSessionsQ.isSuccess ? projectMembers.length : null)
      : titleBarOpenQ.data || titleBarCompletedQ.data
        ? new Set([...(titleBarOpenQ.data ?? []), ...(titleBarCompletedQ.data ?? [])]
          .filter((s) => s.sessionKind !== 'LANDING').map((s) => s.id)).size
        : null;
  // The coordinator of the open member's project, which places the list where the project's row is (below). None
  // for the coordinator itself or a landing, which are no member conversation.
  const selectedRole = selectedSession?.projectMembership?.role ?? null;
  const headerCoordinator = titleBarProjectId && selectedRole && selectedRole !== 'COORDINATOR' && selectedRole !== 'LANDING'
    ? (titleBarOwnRead ? [...(titleBarOpenQ.data ?? []), ...(titleBarCompletedQ.data ?? [])] : allProjectMembers)
      .find((s) => s.projectMembership?.role === 'COORDINATOR') ?? null
    : null;
  // Whether the project reads that find it have answered, so "no coordinator" is an answer, not a wait.
  const headerCoordinatorRead = !titleBarProjectId || (titleBarOwnRead
    ? titleBarOpenQ.isSuccess && titleBarCompletedQ.isSuccess
    : projectSessionsQ.isSuccess && completedProjectSessionsQ.isSuccess);
  const pageMenuCoordinator = pageCoordinator;
  // OPEN only: the sidebar also lists a closed project while its landing runs, and a DONE project's page
  // reads its own document (`pageSettledDoc`) whatever the sidebar holds.
  const pageProject = projectsQ.data?.find((p) => p.id === openProjectId && p.status === 'OPEN');
  const pageProjectDetailsQ = useQuery({
    ...projectDetailsQuery(openProjectId ?? ''),
    // It is also what a DONE project's ending card is drawn from (`pageSettledDoc`): the Open-only
    // sidebar carries no row for it, so this page reads its own document either way.
    enabled: !!openProjectId && projectsQ.isSuccess && !pageProject,
    refetchInterval: PROJECT_SESSION_REFRESH_MS,
  });
  const pageTasksByStatus = pageProjectDetailsQ.data?.tasksByStatus;
  const pageTaskCounts = pageProject?.taskCounts ?? (pageTasksByStatus ? {
    done: pageTasksByStatus.DONE ?? 0,
    failed: pageTasksByStatus.FAILED ?? 0,
    total: Object.entries(pageTasksByStatus).reduce((total, [status, count]) => status === 'CANCELLED' ? total : total + count, 0),
  } : undefined);
  const pageProjectTitle = pageProject?.title ?? pageProjectDetailsQ.data?.title ?? projectMembers[0]?.projectMembership?.projectTitle ?? pageMenuCoordinator?.projectMembership?.projectTitle ?? t('sessions.projectProject');
  const pageRunningCount = projectMembers.filter((s) => statusGlyphMotion(s) === 'spinner').length;
  const pageStatus = pageProject?.status ?? pageProjectDetailsQ.data?.status ?? projectMembers[0]?.projectMembership?.projectStatus;
  // The project's ending where the page's progress card was (owner, 2026-10-10): a DONE project's
  // first card is its record — "This project is done · recorded by Orbit · 6 criteria · 5 on main
  // · 1 no code to land" — and never a progress card with nothing in it but the word Done. The
  // one place the card is drawn, since the owner's ruling of 2026-10-25 took it out of the
  // coordinator conversation; a read that carries no projection, or one without the unified
  // counts (an older server), keeps the progress card.
  const pageDetails = pageProjectDetailsQ.data as unknown as ProjectDoneDocument | undefined;
  const pageSettledDoc = pageDetails && pageStatus === 'DONE' && pageDetails.derivedDone != null
      && 'counts' in pageDetails.derivedDone
    ? pageDetails
    : null;
  const pageSessionsError = (projectSessionsQ.error ?? completedProjectSessionsQ.error) as Error | null;
  // A project nobody has started (docs/mocks/project-start-sessions-page): its progress line says so,
  // and the start's row sits under it — by the project page's own rule (`startPageRow`), read off the
  // sidebar's `startedAt` and the open items, also read for the latest Not yet answer.
  const pageStarted = pageProject ? projectStarted(pageProject) : null;
  const pageNotStarted = pageProject?.status === 'OPEN' && pageStarted === false;
  // Paused: the same card says how and since when, with Resume under it — the row's own line and call.
  const pagePaused = projectPauseLine(pageProject, Date.now(), t);
  const pageOpenItemsQ = useQuery({
    ...projectOpenItemsQuery(openProjectId ?? ''),
    enabled: !!openProjectId,
    refetchInterval: (query) => listPollMs(controlLive, query),
  });
  const pageStart = pageNotStarted
    ? startPageRow(pageStarted, pageOpenItemsQ.isError ? undefined : pageOpenItemsQ.data)
    : null;
  // The task sessions fixing their own failed landing (revision 42, §12.7; web a ③): their rows say so.
  const pageFixingSessions = useMemo(() => new Set(
    (pageOpenItemsQ.data?.withWorkSession ?? [])
      .filter((row) => heldByItsSession(row) && row.handling == null)
      .map((row) => routeId(row.workSession!.sessionId)),
  ), [pageOpenItemsQ.data]);
  // The folder page the list is on (`folderParam` above). Only a folder of this workspace, and only
  // where the list shows folders at all.
  // A tag filter or Group by Tag does not close the page: inside one folder they narrow and section its
  // sessions, with no folder rows for a session to be in twice (owner 2026-11-22,
  // docs/mocks/session-folder-page-filter). Trash still has no folders.
  const openFolder = useMemo(() => {
    const id = routeId(folderParam);
    return !listProjectId && listShowsFolders(effectiveView, false) && id
      ? (workspaceFolders.find((f) => f.id === id) ?? null) : null;
  }, [folderParam, effectiveView, workspaceFolders, listProjectId]);
  // The tag filter and Group by Tag belong to the page they were set on: entering a folder's page starts
  // with neither, and leaving it gives the workspace's list back its folders. Reset in the render that
  // changes the page, so no frame reads the new page with the old page's tag.
  const [tagScopePage, setTagScopePage] = useState(folderParam);
  if (tagScopePage !== folderParam) {
    setTagScopePage(folderParam);
    setTagFilter(null);
    setGroupByTag(false);
  }
  // ⌘K from a folder's page searches that folder first (SessionSearch's scope chip).
  useEffect(() => {
    setSessionSearchScope(openFolder ? { folderId: openFolder.id, name: openFolder.name } : null);
    return () => setSessionSearchScope(null);
  }, [openFolder]);
  // A folder page whose folder is gone — deleted here or on another client, or a link into another
  // workspace's — goes back to the list. Only once both the folders and the list's workspace are
  // known: before that a missing folder is one not loaded yet. Arriving from another workspace, the
  // list is that one's until the scope catches up with the route, and its folders are not these.
  useEffect(() => {
    if (listProjectId || !folderParam || openFolder || !foldersQ.isSuccess || !scopeWorkspaceId) return;
    if (scopeWorkspaceId !== resolvedWorkspaceId) return;
    if (!listShowsFolders(effectiveView, false)) return;
    setListPage(null, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setListPage is rebuilt each render
  }, [folderParam, openFolder, foldersQ.isSuccess, scopeWorkspaceId, resolvedWorkspaceId, effectiveView,
    listProjectId, pageInUrl]);
  // The folder page is kept for the workspace whose list it is, so the sidebar opens the workspace on
  // it again after a trip to another one (lib/workspaceListFolder). A project's sessions page over
  // the list leaves it as it was.
  useEffect(() => {
    if (resolvedWorkspaceId && !listProjectId) rememberListFolder(resolvedWorkspaceId, folderParam);
  }, [resolvedWorkspaceId, listProjectId, folderParam]);
  // The list split into its folder rows and the sessions in no folder — the ones the Pinned and
  // time sections below are made of. A folder's page lists the sessions filed in it instead.
  // This is the list's shape: which rows there are and where. It reads no watch, no clone frame and
  // not the open conversation's fresher detail, so a frame of any of them leaves it as it is; what a
  // row says about them is the row's own to work out when it is drawn (SessionEntryRow), and the
  // folder and project rows' live readings are `liveListing`'s below.
  // The list header's chip (board queue-on-folder-and-workspace): every session of this workspace drawn with the
  // waiting clock, counted by the server, and a held row's gate for the popover's slot count.
  // While a newly selected session's detail is still loading (for example one inside an expanded
  // folder, which is absent from the top-level listing), `resolvedWorkspaceId` is transiently null
  // while `scopeWorkspaceId` keeps the list on the current workspace. Keep the list's workspace
  // identity aligned with `scopeWorkspaceId` so project rows don't drop their coordinator/members
  // and flip out of Needs you mid-switch.
  const listWorkspaceId = resolvedWorkspaceId ?? scopeWorkspaceId;
  const waitingCountsQ = useQuery(workspaceSessionCountsQuery());
  const waitingHere = useMemo((): WaitingTally => {
    const counts = runner.online === false || !listWorkspaceId ? undefined
      : (waitingCountsQ.data ?? []).find((c) => routeId(c.workspaceId) === routeId(listWorkspaceId));
    const capacityHeld = counts?.capacityHeld ?? 0;
    // A control plane from before `queued` counted only the full runner's.
    return { capacityHeld, queued: counts?.queued ?? capacityHeld, sandboxQueued: counts?.sandboxQueued ?? 0 };
  }, [runner.online, listWorkspaceId, waitingCountsQ.data]);
  const waitingGate = useMemo(
    () => (visibleSessions.find((s) => heldByFullRunner(s as CapacityGate)) as CapacityGate | undefined) ?? null,
    [visibleSessions],
  );
  const waitingChip = <WaitingChip tally={waitingHere} gate={waitingGate} machine={runnerShownName} />;
  const listingOptions = useMemo(() => ({
    view: effectiveView,
    byTag: listByTag,
    folderId: openFolder?.id,
    coordinators: projectData.coordinators,
    workspaceId: listWorkspaceId,
    contentSessions: projectData.contentSessions,
    sessionCounts: projectData.sessionCounts,
    runnerOffline: runner.online === false,
    needsYou: sessionNeedsYou,
    waiting: (s: SessionListItem) => heldByFullRunner(s as CapacityGate),
    queued: (s: SessionListItem) => isSessionQueued(s),
    t,
  }), [effectiveView, listByTag, openFolder?.id, projectData.coordinators, listWorkspaceId, projectData.contentSessions,
    projectData.sessionCounts, runner.online, t]);
  const folderListing = useMemo(
    () => openFolder && listByTag
      // Narrowed or grouped by a tag, a folder's page is its sessions flat, as the workspace's list is
      // under a tag: no project rows, each session by the folder it is filed in.
      ? (() => {
          const inside = sessionsInFolder(visibleSessions, openFolder.id);
          return { folders: [], projects: [], sessions: inside,
            entries: inside.map((session): SessionProjectEntry<SessionListItem> => ({ ...session, kind: 'session' })) };
        })()
      // Read a page at a time, the list is the server's entries and folder tallies (lib/sessionListing).
      : listingPages
        ? sessionListingView(listingPages, workspaceFolders, projectsQ.data ?? [], {
            ...listingOptions,
            view: listingView,
            folderId: listingFolderId,
            motion: (s) => statusGlyphMotion(s),
            line: (s) => sessionLine(s, effectiveView !== 'trash', null, recapsEnabled, runnerShownName, managedOfflineLabel, t),
          })
      : sessionProjectListing(visibleSessions, workspaceFolders, projectsQ.data ?? [], {
      ...listingOptions,
      motion: (s) => statusGlyphMotion(s),
      line: (s) => sessionLine(s, effectiveView !== 'trash', null, recapsEnabled, runnerShownName, managedOfflineLabel, t),
    }),
    [openFolder, listByTag, listingPages, listingView, listingFolderId, visibleSessions, workspaceFolders, projectsQ.data,
      listingOptions, effectiveView, recapsEnabled, runnerShownName, managedOfflineLabel, t],
  );
  // The folder rows and project rows as they read now. A folder row's dots and a project row's line
  // speak for the sessions in them, watches, clone frames and the open conversation's detail included,
  // so these are worked out again on each of those — over the sessions filed in a folder or held by a
  // project alone, which are all these rows read. A row that reads as it did keeps its object, so a
  // frame redraws only the rows it changed.
  const cloneHeardVersion = useCloneHeardVersion();
  const filedSessions = useMemo(() => {
    const folders = new Set(workspaceFolders.map((f) => f.id));
    return visibleSessions.filter((s) => !!s.projectMembership || (!!s.folderId && folders.has(s.folderId)));
  }, [visibleSessions, workspaceFolders]);
  const liveRows = useRef<{ folders: Map<string, SessionFolderRow>; projects: Map<string, SessionProjectEntry<SessionListItem>> }>(
    { folders: new Map(), projects: new Map() });
  const liveListing = useMemo(() => {
    if (openFolder && listByTag) return { folders: [] as SessionFolderRow[], projects: new Map<string, SessionProjectEntry<SessionListItem>>() };
    const liveReadings = {
      motion: (s: SessionListItem) => statusGlyphMotion(s, sessionWatching(watchingBySession, s.id)?.word),
      line: (s: SessionListItem) => sessionLine(listedSelection?.id === s.id ? listedSelection : s,
        effectiveView !== 'trash', sessionWatching(watchingBySession, s.id), recapsEnabled, runnerShownName, managedOfflineLabel, t),
    };
    // Read a page at a time, a folder row reads the server's tallies, and a project row the members the list
    // knows of (lib/sessionListing).
    const listingLive = listingPages && { ...listingOptions, ...liveReadings, view: listingView, folderId: listingFolderId };
    const live = listingLive
      ? {
          folders: listingFolderRows(listingPages, workspaceFolders, listingLive),
          projects: listingProjectRows(listingPages, projectsQ.data ?? [], listingLive),
        }
      : sessionProjectListing(filedSessions, workspaceFolders, projectsQ.data ?? [], { ...listingOptions, ...liveReadings });
    const before = liveRows.current;
    const folders = live.folders.map((row) => {
      const prev = before.folders.get(row.folder.id);
      return prev && prev.folder === row.folder && prev.sessionCount === row.sessionCount && prev.needsYou === row.needsYou &&
        prev.running === row.running ? prev : row;
    });
    const projects = new Map(live.projects.map((row) => {
      const prev = before.projects.get(row.projectId);
      const next = { ...row, kind: 'project' as const };
      return [row.projectId, prev && sameProjectRow(prev, next) ? prev : next] as const;
    }));
    liveRows.current = { folders: new Map(folders.map((row) => [row.folder.id, row])), projects };
    return { folders, projects };
  }, [openFolder, listByTag, listingPages, listingView, listingFolderId, filedSessions, workspaceFolders, projectsQ.data,
    listingOptions, watchingBySession, listedSelection, effectiveView, recapsEnabled, runnerShownName, managedOfflineLabel, cloneHeardVersion, t]);
  // A project's entry is in the list only where its coordinator runs (owner 2026-11-07), so it stands
  // for the coordinator; one with no coordinator is passed over, as a folder row is.
  const listedSessions = useMemo(
    () => listProjectId ? projectMembers : folderListing.entries.flatMap((entry) => entry.kind === 'project'
      ? entry.coordinator ? [entry.coordinator] : [] : [entry]),
    [folderListing, listProjectId, projectMembers],
  );
  // A conversation the list's page does not show — a pasted link, a search pick, a notification — takes
  // the list to where it is filed: its folder's page, or the
  // workspace's own list. One opened from the page leaves the page as it is, and so does a member of a
  // project whose row the page shows: that row is the one selected for it. Decided once a conversation,
  // when its row and this workspace's list and folders are in.
  const placedSessionId = useRef<string | null>(keptFolderEntry ? selectedId : null);
  const placedWorkspaceId = useRef<string | null>(keptFolderEntry ? keptFolderEntry.workspaceId : null);
  // Its folder open in place on this list: the folder's rows, the read its open row makes (FolderPreviewRows), say
  // whether they show it, so the placing below waits for them — on a reload they are not in yet.
  const openHere = !folderParam && selectedSession?.folderId && openFolders.ids.has(selectedSession.folderId)
    ? selectedSession.folderId : null;
  const openHereQ = useInfiniteQuery({
    ...sessionListingQuery({ runnerId: listRunnerId, workspaceId: scopeWorkspaceId, view: listingView, folderId: openHere, scope: whose }),
    enabled: !!openHere && !!scopeWorkspaceId,
  });
  useEffect(() => {
    if (placedSessionId.current === selectedId && placedWorkspaceId.current &&
        resolvedWorkspaceId && placedWorkspaceId.current !== routeId(resolvedWorkspaceId)) {
      placedSessionId.current = null;
      placedWorkspaceId.current = null;
    }
    if (!selectedId || placedSessionId.current === selectedId || !selectedSession) return;
    if (!scopeWorkspaceId || scopeWorkspaceId !== resolvedWorkspaceId) return;
    if (!sessionsQ.isSuccess || sessionsQ.isPlaceholderData || !foldersQ.isSuccess) return;
    // A member is placed where its project's row is, the coordinator's place, once the project's reads say where.
    if (selectedRole && selectedRole !== 'COORDINATOR' && selectedRole !== 'LANDING' && headerCoordinator == null && !headerCoordinatorRead) return;
    if (openHere && !listProjectId && !openHereQ.isFetched) return;
    placedSessionId.current = selectedId;
    placedWorkspaceId.current = routeId(resolvedWorkspaceId);
    const keepHere = (page: string | null): void => {
      if (!listProjectId) rememberConversationFolderPage(selectedId, resolvedWorkspaceId, page);
    };
    if (listProjectId || listedSessions.some((s) => s.id === selectedId)) {
      keepHere(folderParam);
      return;
    }
    // Its folder is open in place on this list and has it read: the folder's rows show it (folderPreview keeps the
    // open one). One the folder's read doesn't hold is placed on the folder's page, as before.
    if (openHere && listingRows(openHereQ.data).some((s) => s.id === selectedId)) {
      keepHere(folderParam);
      return;
    }
    const memberOf = selectedSession.projectMembership?.projectId;
    if (memberOf && folderListing.entries.some((entry) => entry.kind === 'project' && entry.projectId === memberOf)) {
      keepHere(folderParam);
      return;
    }
    // The project's row stands for its coordinator, so a member opened from elsewhere (a link, a notification, a
    // task's runs) takes the list to the coordinator's page, where that row is selected for it. A coordinator in
    // another workspace has no row in this list: the member is placed where it is filed itself.
    const filed = headerCoordinator && headerCoordinator.workspaceId === scopeWorkspaceId ? headerCoordinator : selectedSession;
    const place = filedListPage(filed);
    keepHere(place);
    if (place !== folderParam) setConversationPage(place);
  }, [selectedId, selectedSession, scopeWorkspaceId, resolvedWorkspaceId, sessionsQ.isSuccess,
    sessionsQ.isPlaceholderData, foldersQ.isSuccess, listProjectId, listedSessions, folderListing, folderParam,
    selectedRole, headerCoordinator, headerCoordinatorRead, openHere, openHereQ.isFetched, openHereQ.data]);
  useEffect(() => {
    if (selectedId && resolvedWorkspaceId && !listProjectId &&
        placedSessionId.current === selectedId && placedWorkspaceId.current === routeId(resolvedWorkspaceId)) {
      rememberConversationFolderPage(selectedId, resolvedWorkspaceId, folderParam);
    }
  }, [selectedId, resolvedWorkspaceId, listProjectId, folderParam]);
  // The list's page on a list's own address (a workspace's list, its New session), so a reload keeps it.
  const folderSearch = openFolder ? `?folder=${encodeId(openFolder.id)}` : '';
  // The project's page on a list's own address (a phone's list): beside a conversation the console
  // keeps it instead (lib/conversationProjectPage).
  const projectSearch = openProjectId
    ? `?project=${encodeId(openProjectId)}${listProjectId && effectiveView === 'completed' ? '&view=completed' : ''}` : '';
  const listSearch = listProjectId
    ? `${projectSearch}${folderParam ? `&folder=${encodeURIComponent(folderParam)}` : ''}` : folderSearch;
  // The project each project row of the list stands for, by its coordinator alone.
  const listedCoordinatorProjects = useMemo(() => new Map(folderListing.entries.flatMap((entry) =>
    entry.kind === 'project' && entry.coordinator ? [[entry.coordinator.id, entry.projectId] as const] : [])), [folderListing]);
  // A conversation's address is the session alone. Wider than a phone an open column follows the
  // selection (owner 2026-11-11, board 3; 2026-11-13; the column effect below): a member of its project
  // keeps it, a project row's coordinator or another project's member switches it to that project, and
  // a session in no project closes it. With no column open, a project row's own click or the arrow keys
  // onto it (`stepSession`) open one.
  const sessionPath = useCallback((id: string, search = '') => `/sessions/${encodeId(id)}${search}`, []);
  const sessionItemPath = useCallback((session: { id: string; ownerItems?: Array<{ itemId?: string; since?: string }> }, search = '') => {
    const item = [...(session.ownerItems ?? [])]
      .filter((candidate) => candidate.itemId)
      .sort((a, b) => {
        const at = Date.parse(a.since ?? '');
        const bt = Date.parse(b.since ?? '');
        return (Number.isNaN(at) ? Number.MAX_SAFE_INTEGER : at)
          - (Number.isNaN(bt) ? Number.MAX_SAFE_INTEGER : bt);
      })[0];
    // A session waiting on the owner opens at that item's card.
    return item?.itemId
      ? `${sessionItemHref(session.id, item.itemId)}${search.replace(/^\?/, '&')}`
      : sessionPath(session.id, search);
  }, [sessionPath]);

  // Paging. The server answered with a full page, so there is probably more behind it; a short
  // answer means this scope is exhausted.
  // Nothing to list: no session, or, read a page at a time, no entry and no session in a folder either.
  const listEmpty = listingRead
    ? folderListing.entries.length === 0 && folderListing.folders.every((row) => row.sessionCount === 0)
    : visibleSessions.length === 0;
  // A listing says so itself: its last page's `next`.
  const hasMoreSessions = listingRead ? listingQ.hasNextPage
    : !listProjectId && (sessionsQ.data?.length ?? 0) >= sessionLimit;
  // The column has nothing to show yet for this scope (a switch to a workspace not in cache), or
  // is widening its window — `isPlaceholderData` is exactly that, since the guard above only
  // keeps rows within one scope. Neither is the ordinary background refresh, which must not
  // flash anything over rows that are already correct.
  const loadingProjectSessions = projectSessionsQ.isPending || completedProjectSessionsQ.isPending;
  const loadingSessions = listProjectId ? loadingProjectSessions : sessionsQ.isPending || sessionsQ.isPlaceholderData;
  const fetchNextListingPage = listingQ.fetchNextPage;
  const loadMoreSessions = useCallback(() => {
    if (!hasMoreSessions || sessionsQ.isFetching) return;
    if (listingRead) void fetchNextListingPage();
    else setSessionLimit((n) => n + SESSION_PAGE_SIZE);
  }, [hasMoreSessions, sessionsQ.isFetching, listingRead, fetchNextListingPage]);
  // A new scope starts at one page again: a window grown by scrolling deep into one workspace's
  // history must not make the next workspace (or view, or tag) fetch just as deep.
  useEffect(() => {
    setSessionLimit(SESSION_PAGE_SIZE);
  }, [runner.id, scopeWorkspaceId, effectiveView, tagFilter]);
  // The server pages what the column shows, but a frame where the client narrows further (an
  // workspace that hasn't resolved into the query yet) can hold too few visible rows to be
  // scrollable — and without a scroll there is nothing to trigger the next page. Top it up here.
  // A listing counts its entries (a project is one), and a folder's page under a tag the sessions filed in it,
  // which a page of the tag's list may hold few of.
  const shownCount = listingRead ? listingEntryCount(listingQ.data)
    : openFolder && listByTag ? folderListing.entries.length : visibleSessions.length;
  useEffect(() => {
    if (shownCount >= SESSION_PAGE_SIZE) return;
    loadMoreSessions();
  }, [shownCount, loadMoreSessions]);
  // Widen the window as the list nears its end, so scrolling reads as one continuous list. The column
  // mounts only the rows near the viewport (SessionListWindow), so it is the last row in view that says
  // how near the end the scroll is.
  const listWindowRef = useRef<SessionListWindowHandle>(null);
  const listItemCount = useRef(0);
  const onSessionListScroll = useCallback((last: number) => {
    if (listItemCount.current - 1 - last > SESSION_LOAD_MORE_ROWS) return;
    loadMoreSessions();
  }, [loadMoreSessions]);
  // Another workspace, view, page or tag starts at the top of its list: the column is the same element,
  // which would otherwise keep the last list's scroll.
  const listScope = `${scopeWorkspaceId}|${effectiveView}|${folderParam}|${listProjectId}|${tagFilter}|${groupByTag}`;
  useEffect(() => {
    listWindowRef.current?.scrollToOffset(0);
  }, [listScope]);

  // The list's sections. Recency by default (Pinned / Today / Yesterday / …), or one section per
  // tag when the user switches grouping — both from the pure groupers shared in shape with
  // OrbitKit's, over the already console-sorted list. Pinning only applies in Open, and
  // a "Pinned" section would fight an active tag filter, so it's suppressed there (as on iOS).
  // Note the Completed view is server-ordered by completed_at while bucketing reads last activity,
  // so its rows are grouped by when they last ran, not by when they moved — same as iOS.
  const workspaceSections = useMemo<ListSection[]>(
    () => groupByTag
      ? sessionTagSections(folderListing.entries).map((s) => ({
          key: s.tag?.id ?? '__untagged__',
          tag: s.tag,
          title: s.tag?.name ?? t('sessions.listUntagged'),
          sessions: s.sessions,
        }))
      : sessionTimeSections(folderListing.entries, sessionListSectionOptions(view, !!tagFilter)).map((s) => ({
          key: s.title,
          tag: null as SessionTagRef | null,
          ...s,
          // Folded, a section keeps its heading but none of its rows — on screen or in the order below.
          sessions: foldedSections.has(s.title) ? [] : s.sessions,
        })),
    [folderListing, groupByTag, view, tagFilter, foldedSections, t],
  );
  // The project's page, in the list on a phone or in the column beside the conversation: its
  // coordinator and the timeline of its other members.
  const projectSections = useMemo<ListSection[]>(
    () => {
      if (!openProjectId) return [];
      const coordinator = pageCoordinator ? [{ key: 'Coordinator', title: t('sessions.projectCoordinatorSection'), tag: null,
        sessions: [{ ...pageCoordinator, kind: 'session' as const }] }] : [];
      const timeline = sessionTimeSections(projectMembers.filter((s) => s.id !== pageCoordinator?.id), { pinnedFirst: false, attention: true })
        .map((s) => ({ key: s.title, title: s.title, tag: null,
          sessions: s.sessions.map((session) => ({ ...session, kind: 'session' as const })) }));
      return [...coordinator, ...timeline];
    },
    [openProjectId, pageCoordinator, projectMembers, t],
  );
  const sections = listProjectId ? projectSections : workspaceSections;
  // Rows picked with Shift-click (a run from the anchor) or ⌘/Ctrl-click (one row), to act on together
  // (docs/mocks/session-multi-select-trash). Only the workspace's own list, and never a project row: what is
  // picked is what `pickableIds` still shows, in its order, so a row that leaves the list leaves the pick.
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  const pickAnchor = useRef<string | null>(null);
  const pickableIds = useMemo(
    () => listProjectId ? [] : sections.flatMap((sec) => sec.sessions.flatMap((e) => (
      // A project's row picks its coordinator, the session behind it; one with none has nothing to pick.
      e.kind === 'project' ? (e.coordinator ? [e.coordinator.id] : []) : [e.id]))),
    [sections, listProjectId],
  );
  const pickedIds = useMemo(() => pickableIds.filter((id) => picked.has(id)), [pickableIds, picked]);
  const pickedSet = useMemo(() => new Set(pickedIds), [pickedIds]);
  const clearPicked = useCallback(() => {
    setPicked((prev) => (prev.size ? new Set() : prev));
  }, []);
  // Another view, workspace, folder or project page is another list: nothing stays picked across.
  useEffect(() => {
    clearPicked();
    pickAnchor.current = null;
  }, [effectiveView, scopeWorkspaceId, folderParam, listProjectId, clearPicked]);
  // What the session column draws, in its order, as one list the window mounts a part of
  // (SessionListWindow): the top block (a terminal's Needs you row, a project page's cards, the empty
  // note), the folder rows with an open name field in its place, then each
  // section's heading and rows.
  const folderEditId = folderEdit ? folderEdit.id : undefined;
  const listItems = useMemo<ColumnItem[]>(() => [
    { kind: 'top', key: 'top' },
    ...(!listProjectId && !openFolder && folderEditId === null
      ? [{ kind: 'folder-edit' as const, key: 'new-folder', folderId: null }] : []),
    ...(!listProjectId ? liveListing.folders.map((row): ColumnItem => folderEditId === row.folder.id
      ? { kind: 'folder-edit', key: `folder:${row.folder.id}`, folderId: row.folder.id }
      : { kind: 'folder', key: `folder:${row.folder.id}`, row }) : []),
    ...sectionItems(sections, !!listProjectId),
  ], [listProjectId, openFolder, folderEditId, liveListing.folders, sections]);
  listItemCount.current = listItems.length;
  // Beside a conversation of the project; never over a new session's draft.
  const showProjectColumn = !!columnProjectId && !!selectedId;
  // Folded by hand, the column hides and its project page stays, so the title bar's button brings it back.
  // Too narrow, it is folded by itself unless the button asked for it; that fold is not a hand fold, so
  // the column comes back once the window is wide enough.
  const projectColumnOpen = showProjectColumn && !projectColumnFolded && !projectColumnEvicted && (!projectColumnCrowds || projectColumnOnDemand);
  useEffect(() => {
    if (!projectColumnCrowds || !showProjectColumn) setProjectColumnOnDemand(false);
  }, [projectColumnCrowds, showProjectColumn]);
  // The title bar's Project sessions button spins while anything its page shows is active (owner
  // 2026-11-17, docs/mocks/project-sessions-button-running, option C). Its landing line and merge are
  // read here only while that page is shut: open, the page reads them itself (the same cache entries),
  // and these stop.
  const titleBarPageShown = !!titleBarProjectId && (isMobile ? sheetProjectId === titleBarProjectId
    : titleBarProjectId === columnProjectId && slot.top?.id === 'project');
  const titleBarReadsLine = !!titleBarProjectId && !selectedTrashed && !titleBarPageShown;
  const titleBarIntegrationQ = useProjectIntegration(titleBarProjectId ?? '', titleBarReadsLine);
  const titleBarPromotionQ = useQuery({
    ...projectPromotionQuery(titleBarProjectId ?? ''),
    enabled: titleBarReadsLine,
    refetchInterval: pollWhileInFlight(20_000, (query) => promotionInFlight(query.state.data)),
  });
  const titleBarActive = !!titleBarProjectId && projectSessionsButtonActive(
    titleBarOwnRead ? [...(titleBarOpenQ.data ?? []), ...(titleBarCompletedQ.data ?? [])] : allProjectMembers,
    (s) => statusGlyphMotion(s, sessionWatching(watchingBySession, s.id)?.word),
    titleBarIntegrationQ.data,
    titleBarPromotionQ.data,
  );
  const [slotHost, setSlotHost] = useState<HTMLDivElement | null>(null);
  useSlotOccupant('project', projectColumnOpen, evictProjectColumn, pageProjectTitle, slotHost ?? undefined);
  // Whether the address named the column's project together with, or after, the conversation now open
  // (a project row, a member's mark, a link), rather than the selection having moved on under a column
  // already open. Read by the effect below, so it is written first. It starts from what the console
  // mounted with: a page the tab kept (lib/conversationProjectPage) read back by a reload was not named
  // by the reader just now, and beside a conversation outside its project it closes instead of going
  // to the project's coordinator.
  const columnPrev = useRef<{ projectId: string | null; selectedId: string | null }>({ projectId: columnProjectId, selectedId });
  const columnEntered = useRef(false);
  useEffect(() => {
    const prev = columnPrev.current;
    columnPrev.current = { projectId: columnProjectId, selectedId };
    if (columnProjectId !== prev.projectId) columnEntered.current = !!columnProjectId;
    else if (selectedId !== prev.selectedId) columnEntered.current = false;
  }, [columnProjectId, selectedId]);
  // The column stands beside a conversation of its project. An address naming the project over no
  // session or another one's (a project row with no coordinator, a link) opens the coordinator, else the
  // project's latest member. A selection that moves to a session in no project closes the column, and
  // onto another project's coordinator or member switches it to that project (owner 2026-11-11, board 3;
  // 2026-11-13).
  useEffect(() => {
    if (!columnProjectId || composingRoute) return;
    if (!projectSessionsQ.isSuccess || !completedProjectSessionsQ.isSuccess) return;
    if (selectedId) {
      if (allProjectMembers.some((s) => s.id === selectedId)) return;
      if (!selectedSession && !selectedMissing) return;
      const membership = selectedSession?.projectMembership;
      if (membership?.projectId === columnProjectId) return;
      if (!columnEntered.current) {
        setProjectPage(membership?.projectId ?? null, false, true);
        return;
      }
    }
    const target = pageCoordinator ?? projectMembers[0];
    if (!target) {
      // A project row's page with no session to open is the project's own page, not an empty pane.
      if (projectRowPage && !selectedId) navigate(`/projects/${encodeId(columnProjectId)}`, { replace: true });
      return;
    }
    carryProjectPage(columnProjectId);
    navigate(sessionPath(target.id), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setProjectPage and carryProjectPage are rebuilt each render
  }, [columnProjectId, composingRoute, projectSessionsQ.isSuccess, completedProjectSessionsQ.isSuccess,
    selectedId, allProjectMembers, selectedSession, selectedMissing, pageCoordinator, projectMembers, navigate, sessionPath,
    projectRowPage]);
  // A drawer project row on a phone lands directly on the project's coordinator conversation
  // (matching iOS `openDrawerProject`, Android `projectDrawerRoot`, macOS and desktop web). If the
  // project has no coordinator, it stays on the project's sessions page.
  useEffect(() => {
    if (!isMobile || !listProjectId || selectedId || composingRoute) return;
    if (!storedProjectPage?.drawer && !projectDrawerNav) return;
    if (!pageCoordinator && (!projectSessionsQ.isSuccess || !completedProjectSessionsQ.isSuccess)) return;
    if (!pageCoordinator) return;
    carryProjectPage(listProjectId, true);
    navigate(sessionPath(pageCoordinator.id), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- carryProjectPage is rebuilt each render
  }, [isMobile, listProjectId, selectedId, composingRoute, storedProjectPage?.drawer, projectDrawerNav,
    pageCoordinator, projectSessionsQ.isSuccess, completedProjectSessionsQ.isSuccess, navigate, sessionPath]);
  // The open conversation promoted to its project's coordinator (project_create from this session)
  // opens that project's column beside it, unfolded even if it was folded by hand (owner 2026-11-30).
  // Only a change seen while the conversation stays open counts: opening an existing coordinator does not.
  const coordinatorPrev = useRef<{ sessionId: string | null; projectId: string | null | undefined }>({ sessionId: null, projectId: undefined });
  const selectedCoordinatedProjectId = !selectedSession ? undefined
    : selectedSession.projectMembership?.role === 'COORDINATOR' ? selectedSession.projectMembership.projectId : null;
  useEffect(() => {
    const prev = coordinatorPrev.current;
    coordinatorPrev.current = { sessionId: selectedId, projectId: selectedCoordinatedProjectId };
    if (isMobile || !selectedId || prev.sessionId !== selectedId) return;
    if (prev.projectId !== null || !selectedCoordinatedProjectId) return;
    foldProjectColumn(false);
    if (columnProjectId !== selectedCoordinatedProjectId) setProjectPage(selectedCoordinatedProjectId, false, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- foldProjectColumn and setProjectPage are rebuilt each render
  }, [selectedId, selectedCoordinatedProjectId, isMobile]);
  // Switching to a project's coordinator by any way that names no column (browser Back, a link in a
  // conversation) opens its column, as its row's click does; a hand fold still holds. The conversation the
  // console mounted on is left as its address says: a copied /sessions/<id> opens with no column.
  const mountedSelection = useRef(selectedId);
  useEffect(() => {
    if (mountedSelection.current === selectedId) return;
    mountedSelection.current = null;
    if (isMobile || !selectedId || columnProjectId || !selectedCoordinatedProjectId) return;
    setProjectPage(selectedCoordinatedProjectId, false, true);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- setProjectPage is rebuilt each render
  }, [selectedId, selectedCoordinatedProjectId, columnProjectId, isMobile]);

  // The rows in the order they're actually on screen. Sectioning can reorder relative to the
  // server sort — Completed arrives ordered by completion time but buckets by last activity,
  // and tag grouping regroups outright — so anything that moves the cursor by a row (Up/Down,
  // "open the next one after completing") has to walk this, not the pre-section list.
  // Each open folder's rows as drawn under it (FolderPreviewRows tells them), for ↑ / ↓.
  const folderSteps = useRef(new Map<string, SessionListItem[]>());
  const orderedSessions = useMemo(() => sections.flatMap((s) => s.sessions.flatMap((entry) =>
    entry.kind === 'project' ? entry.coordinator ? [entry.coordinator] : [] : [entry],
  )), [sections]);

  // Right-pane mode. A real session (/sessions/<id>) shows its conversation; with
  // none selected we're composing a new session — explicitly (/workspaces/<id>/new),
  // while browsing Completed/Trash (nothing openable there), or implicitly
  // when the Open list is empty (the first-run empty state).
  const composing =
    !selectedId &&
    (composingRoute || !drawnAsOpen(view) || (sessionsQ.isSuccess && listedSessions.length === 0));
  // The Projects CTA lands on the ordinary New Session route with one piece of transient framing:
  // this turn is meant to create a project. Keeping it in the URL makes refresh/back truthful and
  // lets dismissing it return to the byte-for-byte ordinary compose without a second screen/state.
  const projectIntent = composing && searchParams.get('intent') === 'project';
  const dismissProjectIntent = useCallback(() => {
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('intent');
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams]);
  // Start a new coordinator lands here too (board coordinator-replace-model ⑦): the ordinary New Session page,
  // framed as this project's next coordinator. Nothing is completed until Send, which replaces the coordinator
  // on what the draft picked, with the draft as its first instruction.
  const coordinatorIntentProjectId =
    composing && searchParams.get('intent') === 'coordinator' ? routeId(searchParams.get('coordinatorFor')) : null;
  const coordinatorIntentProject = useQuery({
    ...projectDetailsQuery(coordinatorIntentProjectId ?? ''),
    enabled: !!coordinatorIntentProjectId,
  });
  const coordinatorIntentStatus = useQuery({
    ...projectCoordinatorStatusQuery(coordinatorIntentProjectId ?? ''),
    enabled: !!coordinatorIntentProjectId,
  });
  // Which account the session is or will be in, and in a team who will see a new one: this person's own setting until
  // the composer's pill says otherwise. A project's next coordinator is seen by whoever sees the project.
  const account = useCurrentAccount();
  const severalAccounts = useSeveralAccounts();
  const viewsOnly = account?.kind === 'TEAM' && !roleAtLeast(account.role, 'MEMBER');
  const newWorkVisibility = useNewWorkVisibility();
  const [pickedVisibility, setPickedVisibility] = useState<Visibility | null>(null);
  useEffect(() => {
    if (!composing) setPickedVisibility(null);
  }, [composing]);
  const draftVisibility =
    composing && !machineDraft && !coordinatorIntentProjectId
      ? newWorkVisibility && (pickedVisibility ?? (searchParams.get('visibility') === 'team' ? 'TEAM' : newWorkVisibility))
      : null;
  const outgoingCoordinatorId = coordinatorIntentProjectId ? coordinatorIntentStatus.data?.coordination.sessionId ?? null : null;
  const outgoingCoordinator = useQuery({ ...sessionQuery(outgoingCoordinatorId), enabled: !!outgoingCoordinatorId });
  // What the outgoing one failed on (a quota, a sign-in): the draft does not open on it.
  const coordinatorBlocked = useMemo(
    () => (outgoingCoordinator.data?.lastTurnOutcome === 'FAILED' ? failedSuccessorModelOf(outgoingCoordinator.data, t) : null),
    [outgoingCoordinator.data, t],
  );
  const leaveCoordinatorIntent = useCallback(() => {
    if (coordinatorIntentProjectId) navigate(`/projects/${encodeId(coordinatorIntentProjectId)}`);
  }, [coordinatorIntentProjectId, navigate]);
  const coordinatorIntentTitle = coordinatorIntentProject.data?.title ?? null;
  const prefilledCoordinatorFor = useRef<string | null>(null);
  // A Fix with an agent message waiting while the New Session already holds a draft (docs/mocks/
  // provider-connect-fix-with-agent ④): offered above the composer rather than put over what was typed.
  const [pendingKeyFix, setPendingKeyFix] = useState<KeyFixHandoff | null>(null);
  // The report from Admin → User feedback the New Session draft carries (docs/mocks/guide-in-ask board 10).
  const [draftFeedback, setDraftFeedback] = useState<FeedbackAttachment | null>(null);

  // Remember the open session as this workspace's last-viewed one, so returning to the workspace
  // (a workspace-switch away and back, or clicking it in the sidebar) restores it below.
  // The column comes back with it only when the session is of the column's project. The sidebar's
  // project row opens the column beside any conversation for the moment before the column's effect
  // goes to the project's coordinator; kept, that column would bring the workspace back beside it,
  // and the column's effect would take the reader to the coordinator, out of the workspace, every time.
  const selectedProjectId = selected?.projectMembership?.projectId ?? null;
  useEffect(() => {
    const workspaceId = selected?.workspace?.id;
    if (selectedId && workspaceId) lastSessionByWorkspace.set(workspaceId, {
      sessionId: selectedId,
      projectId: columnProjectId && columnProjectId === selectedProjectId ? columnProjectId : null,
    });
  }, [selectedId, selected?.workspace?.id, columnProjectId, selectedProjectId]);

  // The remembered session when the list does not hold it as a row of its own: one filed in a folder, or past
  // the pages read. Its own read says whether it is still Open here. Not while the list is narrowed to a tag, and
  // not in the frame before the scope catches up with a switch, when it is the last workspace's.
  const remembered = scopeWorkspaceId && scopeWorkspaceId === resolvedWorkspaceId
    ? lastSessionByWorkspace.get(scopeWorkspaceId) : undefined;
  const rememberedUnlisted = !!remembered && !tagFilter && !listedSessions.some((s) => s.id === remembered.sessionId);
  const rememberedQ = useQuery({
    ...sessionQuery(remembered?.sessionId),
    enabled: rememberedUnlisted && !openProjectId && !isMobile && !selectedId && !composingRoute && drawnAsOpen(view),
  });
  const rememberedDetail = rememberedUnlisted && rememberedQ.data?.workspace?.id === scopeWorkspaceId
    && sessionLifecycleStateOf(rememberedQ.data) === 'OPEN' ? rememberedQ.data : null;

  // Default landing: opening /workspaces/<id> in Open (no session, not the /new draft)
  // opens a session so the right pane is never blank. Prefer the one the user last had open
  // for this workspace (remembered above) — reopening where they left off — and fall back to the
  // most recent when there's no memory (or it's since been completed/trashed out of view).
  // replace() keeps it out of history; Completed/Trash never auto-open.
  useEffect(() => {
    // On mobile the list is its own full screen — auto-opening would trap the back
    // button (it returns here, which would immediately redirect into a session again).
    if (openProjectId || isMobile || selectedId || composingRoute || !drawnAsOpen(view) || !sessionsQ.isSuccess)
      return;
    // Not on the list kept from before a read (another workspace's, a smaller page): an approval waiting here
    // may not be on it yet.
    if (sessionsQ.isPlaceholderData) return;
    // Not before the folders are known: the session opened is one the list shows, and until then a
    // session filed in a folder could be picked from under it. A server without folders answers
    // with an error, which is known too.
    if (foldersQ.isPending) return;
    // Nor before each project's coordinator is found: where it runs decides whether the project's members
    // here are rows of their own or held in its row (owner 2026-11-07).
    if (projectData.placing) return;
    // An approval that came in after the owner left opens first, a project's member with its column
    // beside it, at the approval's card (owner 2026-12-16).
    const arrived = scopeWorkspaceId
      ? newApprovalLanding(waitingSessions(folderListing.entries, sessionNeedsYou), seenApprovalsByWorkspace.get(scopeWorkspaceId))
      : null;
    if (arrived) {
      if (arrived.projectId) carryProjectPage(arrived.projectId);
      navigate(sessionItemPath(arrived.session), { replace: true });
      return;
    }
    if (rememberedUnlisted && rememberedQ.isFetching) return;
    const target = listedSessions.find((s) => s.id === remembered?.sessionId) ?? rememberedDetail ?? listedSessions[0];
    if (!target) return;
    // The address brought the list back on the page it was left on, so a session that page does not list
    // leaves it there (the placing effect after `listedSessions`).
    if (target === rememberedDetail) {
      placedSessionId.current = target.id;
      placedWorkspaceId.current = routeId(resolvedWorkspaceId);
      if (resolvedWorkspaceId) rememberConversationFolderPage(target.id, resolvedWorkspaceId, folderParam);
    }
    // The column it had beside it comes back with it; a project row's coordinator opens its column, as the
    // row's click and the arrow keys onto it do (owner 2026-11-14).
    const columnProject = (target.id === remembered?.sessionId ? remembered.projectId : null)
      ?? listedCoordinatorProjects.get(target.id);
    if (columnProject) carryProjectPage(columnProject);
    navigate(sessionItemPath(target), { replace: true });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- carryProjectPage is rebuilt each render
  }, [
    isMobile,
    openProjectId,
    selectedId,
    composingRoute,
    view,
    sessionsQ.isSuccess,
    sessionsQ.isPlaceholderData,
    foldersQ.isPending,
    projectData.placing,
    listedSessions,
    listedCoordinatorProjects,
    folderListing,
    scopeWorkspaceId,
    remembered,
    rememberedUnlisted,
    rememberedQ.isFetching,
    rememberedDetail,
    navigate,
    sessionItemPath,
  ]);

  // The approvals the list shows on this visit to the workspace, kept as it is left: the landing above reads
  // them on the next visit. Only a visit whose list was read replaces what an earlier one saw.
  const visitApprovals = useRef<{ workspaceId: string; keys: Set<string>; read: boolean } | null>(null);
  useEffect(() => {
    if (!scopeWorkspaceId) return;
    const visit = { workspaceId: scopeWorkspaceId, keys: new Set<string>(), read: false };
    visitApprovals.current = visit;
    return () => {
      if (visit.read) seenApprovalsByWorkspace.set(visit.workspaceId, visit.keys);
    };
  }, [scopeWorkspaceId]);
  useEffect(() => {
    const visit = visitApprovals.current;
    if (!visit || visit.workspaceId !== scopeWorkspaceId || scopeWorkspaceId !== resolvedWorkspaceId) return;
    if (!sessionsQ.isSuccess || sessionsQ.isPlaceholderData) return;
    visit.read = true;
    for (const { session } of waitingSessions(folderListing.entries, sessionNeedsYou))
      for (const key of approvalKeys(session)) visit.keys.add(key);
  }, [folderListing, scopeWorkspaceId, resolvedWorkspaceId, sessionsQ.isSuccess, sessionsQ.isPlaceholderData]);

  // The session ↑ / ↓ step from: the one a navigation's commit drew as open, then each one a key chose after
  // it. <BrowserRouter> commits a navigation in a transition, so a repeating key arrives before the render of
  // the step before it — and a commit can still be drawing an entry the browser has already left, which is not
  // read back. Nor is any render but a navigation's: it still draws the row the key left.
  const locationKey = loc.key;
  const stepFrom = useRef(selectedId);
  useLayoutEffect(() => {
    const entry = (window.history.state as { key?: string } | null)?.key;
    if (entry && entry !== locationKey) return;
    stepFrom.current = selectedId;
  }, [selectedId, locationKey]);

  // Step the open session up/down the visible list, for the window-level Up/Down handler
  // below. Returns false (a no-op) at the list ends, on an empty list, or on the trash
  // view with nothing open. With nothing selected, Down enters from the top, Up from
  // the bottom.
  // ↑ / ↓ go line by line (owner 2026-12-17): each folder row is a line, then the rows of an open folder as
  // drawn under it, then the list's sessions. On a folder row the step only moves keyboard focus there; on a
  // session it opens it, as before.
  const stepLines = (): Array<{ folder: string } | { session: SessionListItem; inFolder?: string }> => {
    const lines: Array<{ folder: string } | { session: SessionListItem; inFolder?: string }> = [];
    for (const item of listItemsNow.current) {
      if (item.kind !== 'folder') continue;
      const id = item.row.folder.id;
      lines.push({ folder: id });
      if (item.row.sessionCount > 0 && openFolders.ids.has(id)) {
        for (const session of folderSteps.current.get(id) ?? []) lines.push({ session, inFolder: id });
      }
    }
    for (const session of orderedSessions) lines.push({ session });
    return lines;
  };
  const focusedFolderRow = (): string | null => {
    const el = document.activeElement;
    return el instanceof HTMLElement && el.classList.contains('session-folder-row') ? el.dataset.folderId ?? null : null;
  };
  // Keyboard focus onto a folder's row, scrolled to by its item first when the window hasn't drawn it.
  const focusFolderRow = (folderId: string): void => {
    const find = () => [...(listRef.current?.querySelectorAll<HTMLElement>('.session-folder-row') ?? [])]
      .find((el) => el.dataset.folderId === folderId);
    const found = find();
    if (found) {
      found.focus({ preventScroll: true });
      found.scrollIntoView({ block: 'nearest' });
      return;
    }
    const index = listItemsNow.current.findIndex((item) => item.kind === 'folder' && item.row.folder.id === folderId);
    if (index < 0) return;
    listWindowRef.current?.scrollToIndex(index);
    requestAnimationFrame(() => find()?.focus({ preventScroll: true }));
  };
  const stepSession = (dir: 1 | -1): boolean => {
    const from = stepFrom.current;
    const onFolder = focusedFolderRow();
    if (!from && !onFolder && view === 'trash') return false;
    const lines = stepLines();
    if (lines.length === 0) return false;
    const cur = onFolder
      ? lines.findIndex((line) => 'folder' in line && line.folder === onFolder)
      : lines.findIndex((line) => 'session' in line && line.session.id === from);
    let next: number;
    if (cur === -1) next = dir === 1 ? 0 : lines.length - 1;
    else {
      next = cur + dir;
      if (next < 0 || next >= lines.length) return false; // stop at the ends
    }
    const line = lines[next];
    if ('folder' in line) {
      focusFolderRow(line.folder);
      return true;
    }
    const target = line.session;
    if (target.id === selectedId) {
      // Back onto the open one from a folder's row: only the focus moves.
      listRef.current?.querySelector<HTMLElement>('.session-row.active')?.focus({ preventScroll: true });
      return true;
    }
    // Wider than a phone, stepping onto a project row opens its column beside the coordinator, as
    // the row's click does, even with none open (owner 2026-11-14).
    const rowProjectId = isMobile ? undefined : listedCoordinatorProjects.get(target.id);
    if (rowProjectId) carryProjectPage(rowProjectId);
    stepFrom.current = target.id;
    navigate(sessionItemPath(target));
    return true;
  };
  // ← on a row inside an open folder closes the folder and puts the focus on its row; on a folder's row, ← and →
  // are the row's own (folderRowView).
  const collapseFromRow = (): boolean => {
    const from = stepFrom.current;
    if (!from || focusedFolderRow()) return false;
    const folderId = [...folderSteps.current].find(([id, sessions]) =>
      openFolders.ids.has(id) && sessions.some((s) => s.id === from))?.[0];
    if (!folderId) return false;
    setFolderOpen(folderId, false);
    focusFolderRow(folderId);
    return true;
  };

  // Up/Down arrows step through the session list (left column), switching the open
  // session like tabs. Skipped while typing in an input/textarea (so the composer and
  // Ant dropdowns keep their own arrows). The window listener is added once and calls
  // the handler of the last commit.
  const onArrowKey = useRef<(e: KeyboardEvent) => void>(() => {});
  useLayoutEffect(() => {
    onArrowKey.current = (e) => {
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp' && e.key !== 'ArrowLeft') return;
      if (menuOpenId || e.defaultPrevented) return;
      if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return;
      const el = document.activeElement;
      if (
        el instanceof HTMLElement &&
        (el.isContentEditable || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA')
      )
        return;
      if (e.key === 'ArrowLeft') {
        // Only from the list, or with focus nowhere in particular: elsewhere ← is the page's own.
        if ((el === document.body || (el instanceof Node && !!listRef.current?.contains(el))) && collapseFromRow()) e.preventDefault();
        return;
      }
      if (stepSession(e.key === 'ArrowDown' ? 1 : -1)) e.preventDefault();
    };
  });
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => onArrowKey.current(e);
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Keep the highlighted row in view when arrowing through a long list, and keyboard focus on it when
  // focus was on a row: ↑ / ↓ from a focused row carry the focus with the selection. The column mounts
  // only the rows near the viewport, so a row further off is scrolled to by its item first, and found
  // once the window has drawn it.
  const listItemsNow = useRef(listItems);
  listItemsNow.current = listItems;
  // A row's focus still on its way to the open one: a key repeating faster than the window draws takes the
  // next step after the row the focus was on has gone, and before the one it was headed for has it.
  const focusOwed = useRef(false);
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const focused = document.activeElement;
    const rowFocused = (focused instanceof HTMLElement && list.contains(focused) &&
      (focused.classList.contains('session-row') || focused.classList.contains('session-folder-row')))
      || (focusOwed.current && focused === document.body);
    focusOwed.current = false;
    const reveal = (): boolean => {
      const active = list.querySelector<HTMLElement>('.session-row.active');
      if (!active) return false;
      active.scrollIntoView({ block: 'nearest' });
      if (rowFocused && document.activeElement !== active) active.focus({ preventScroll: true });
      return true;
    };
    if (reveal() || !selectedId) return;
    const holds = (entry: SessionProjectEntry<SessionListItem>): boolean => entry.id === selectedId ||
      (entry.kind === 'project' && (entry.coordinator?.id === selectedId || entry.members.some((m) => m.id === selectedId)));
    const index = listItemsNow.current.findIndex((item) => item.kind === 'entry' ? holds(item.entry)
      : item.kind === 'coordinator' && item.section.sessions.some(holds));
    if (index < 0) return;
    focusOwed.current = rowFocused;
    listWindowRef.current?.scrollToIndex(index);
    let frame = 0;
    let tries = 0;
    const retry = (): void => {
      if (reveal() || (tries += 1) > 10) {
        focusOwed.current = false;
        return;
      }
      frame = requestAnimationFrame(retry);
    };
    frame = requestAnimationFrame(retry);
    return () => cancelAnimationFrame(frame);
  }, [selectedId]);

  // Workspaces belonging to this machine runner — each is a project dir + coding tool.
  // Picking one tells the server where (which dir) to run a new session.
  const workspacesForRunner = useMemo(
    () => (workspacesQ.data ?? []).filter((a) => workspaceUsesRunner(a, runner.id)),
    [workspacesQ.data, runner.id],
  );
  // The setup card's page: either this machine has no workspace yet (`bareMachine`) or the user
  // clicked Workspaces `+` to add another workspace on it (`addsWorkspace`).
  const bareMachine = machineDraft && workspacesQ.isSuccess && workspacesForRunner.length === 0;
  const setupCardPage = bareMachine || addsWorkspace;
  const managedSetup = managedSetupState(runner.id, managed?.status);
  // While the card is up its machine is read every few seconds, and more often while it is still connecting:
  // its first heartbeat is what opens the folder step (lib/machineSetup SETUP_POLL_MS).
  const machineConnecting = setupCardPage && isConnecting(runner);
  const setupRunners = useQuery({
    ...runnersQuery(),
    enabled: setupCardPage,
    refetchInterval: machineConnecting ? SETUP_CONNECTING_POLL_MS : SETUP_POLL_MS,
  });
  const lockedWorkspace = useMemo(
    () => (lockedWorkspaceId ? (workspacesForRunner.find((a) => a.id === lockedWorkspaceId) ?? null) : null),
    [workspacesForRunner, lockedWorkspaceId],
  );
  // The workspace picked for a NEW session. An existing session keeps its owning workspace separately.
  const pickedWorkspace = useMemo(
    () => workspacesForRunner.find((a) => a.id === workspaceId) ?? null,
    [workspacesForRunner, workspaceId],
  );
  // When scoped to a specific workspace (/workspaces/<id>) lock the pick to it; otherwise
  // default to the runner's first workspace, keeping a valid pick across runner switches.
  useEffect(() => {
    if (lockedWorkspaceId) {
      setWorkspaceId(lockedWorkspaceId);
      return;
    }
    setWorkspaceId((prev) =>
      prev && workspacesForRunner.some((a) => a.id === prev) ? prev : workspacesForRunner[0]?.id,
    );
  }, [workspacesForRunner, lockedWorkspaceId]);

  // What a NEW session would run: an explicit pick, else what this project last ran on — the engine
  // and the provider of its most recent interactive session, derived server-side (apiserver
  // workspaces/workspace-provider.ts): a workspace holds neither of its own. `provider` is the
  // deprecated alias of `lastProvider`, still served for older native builds.
  const lastWorkspaceProvider =
    pickedWorkspace?.lastProvider ?? pickedWorkspace?.provider ?? (bareMachine ? (managedSetup && managed && firstSessionProvider(managed.status)) || firstEngineOn(runner.engines) : 'claude');
  const lastWorkspaceEngine = sessionEngineOf(pickedWorkspace?.lastEngine, lastWorkspaceProvider, configuredProviders);
  const rememberedEngine: AgentProvider = draftHere?.engine ?? (orbitStart ? AgentProvider.OPENCODE : lastWorkspaceEngine);
  const rememberedProvider: string = draftHere?.provider ?? orbitStart?.row.slug ?? lastWorkspaceProvider;
  // Everything that could run a session on this machine, by engine — with the health this runner
  // reported, since the session runs there — and under each engine the credentials it runs on. The
  // New Session hero offers the engines; the composer's Provider menu offers the credentials of the
  // session's engine.
  const providerWorkspace = selected
    ? (workspacesQ.data ?? []).find((workspace) => workspace.id === selected.workspace?.id)
    : pickedWorkspace;
  const antigravityKeyAvailable = providerWorkspace
    ? providerWorkspace.antigravityKeyAvailableByRunner?.[runner.id] === true
    : runner.antigravity?.envKeyAvailable === true;
  const choiceSources = useMemo<ChoiceSources>(
    () => ({
      configured: configuredProviders,
      teamShared,
      modelCatalog: runner.modelCatalog,
      runtimeDefaultModels: runner.runtimeDefaultModels,
      engineHealth: runner.engines,
      pools: accountPools,
      planUsage: runner.planUsage,
      antigravity: runner.antigravity,
      antigravityKeyAvailable,
      dshRunner: runner,
      fleet,
      region: runner.region,
      t,
    }),
    [configuredProviders, teamShared, runner, accountPools, antigravityKeyAvailable, fleet, t],
  );
  // The New Session hero's engines, each landing on the draft's pick when it is that engine's, else on
  // what this workspace last ran there. The current one is the pick's own engine on the pick's own
  // provider — drawn as it is even when that provider is no longer on offer (a key since removed).
  const draftEngines = useMemo(
    () =>
      blockEngineChoices(
        engineChoices(choiceSources, [
          { engine: rememberedEngine, provider: rememberedProvider },
          { engine: lastWorkspaceEngine, provider: lastWorkspaceProvider },
        ]),
        coordinatorBlocked,
      ),
    [choiceSources, rememberedEngine, rememberedProvider, lastWorkspaceEngine, lastWorkspaceProvider, coordinatorBlocked],
  );
  const rememberedDraftEngine = useMemo(
    () => blockEngineChoices([currentEngineChoice(rememberedEngine, rememberedProvider, draftEngines, choiceSources)], coordinatorBlocked)[0],
    [rememberedEngine, rememberedProvider, draftEngines, choiceSources, coordinatorBlocked],
  );
  // Nobody picked in this draft and what the workspace last ran on can't run on this machine (the
  // runner's Claude region, a sign-in gone, a CLI missing): the draft lands on what can, and the hero
  // says why (draftFallback; board docs/mocks/new-session-usable-default). An explicit pick is never
  // moved.
  const fallback = useMemo(
    () => (draftHere ? null : draftFallback(rememberedDraftEngine, draftEngines, runner.engines)),
    [draftHere, rememberedDraftEngine, draftEngines, runner.engines],
  );
  const pickedEngine: AgentProvider = fallback?.engine ?? rememberedEngine;
  const pickedProvider: string = fallback?.provider ?? rememberedProvider;
  // The Codex, Claude, Antigravity or Kimi account picked for the draft on the New Session hero, scoped to
  // its workspace like the provider pick. Without one a new session starts where Automatic or its
  // workspace says.
  const [draftAccountPick, setDraftAccountPick] = useState<{
    workspaceId?: string;
    runnerId: string;
    engine: string;
    account: string;
  } | null>(null);
  const draftPickHere = draftAccountPick?.runnerId === runner.id && draftAccountPick.workspaceId === draftScope ? draftAccountPick : null;
  const draftCodexAccount = draftPickHere?.engine === 'codex' ? draftPickHere.account : null;
  const draftClaudeAccount = draftPickHere?.engine === 'claude' ? draftPickHere.account : null;
  const draftAntigravityAccount = draftPickHere?.engine === 'antigravity' ? draftPickHere.account : null;
  const draftKimiAccount = draftPickHere?.engine === 'kimi' ? draftPickHere.account : null;
  const draftCursorAccount = draftPickHere?.engine === 'cursor' ? draftPickHere.account : null;
  /** The draft's pick for one engine's account. */
  const draftAccountOf = (engine: AccountEngine): string | null =>
    draftPickHere?.engine === engine ? draftPickHere.account : null;

  // A provider switch made on an ENDED session, scoped to that session for the same reason the
  // draft pick is scoped to its workspace. There is nothing to PATCH while a session is ended, so
  // this rides along with the resume that revives it — the same route Model/Mode/Effort take.
  const [endedProviderPick, setEndedProviderPick] = useState<{
    sessionId: string;
    provider: string;
    /** The account of the engine `provider` moves it onto, picked under it in the Provider menu. */
    account?: string;
  } | null>(null);
  // Gated on `live` rather than cleared: once the resume lands the session is live and carries
  // the new provider itself, so the pick simply stops applying — and a later switch through the
  // live pill can't be shadowed by this stale one.
  const pendingResumeProvider =
    selected && !live && endedProviderPick?.sessionId === selected.id
      ? endedProviderPick?.provider
      : null;
  const pendingResumeAccount = pendingResumeProvider ? (endedProviderPick?.account ?? null) : null;
  // The engine a session runs on is the one it recorded, and it never changes — whichever provider
  // the session is moved to. A row an older replica wrote is placed by its provider (sessionEngineOf).
  const selectedEngine: AgentProvider = sessionEngineOf(
    selected?.engine ?? detailForSelected?.engine,
    selected?.provider ?? detailForSelected?.provider,
    configuredProviders,
  );
  // The session's own provider and model, with an OpenCode session an older client started on a key
  // read as that key and its bare model (sessionPick, contract §3.3).
  const selectedPick = sessionPick(
    selectedEngine,
    selected?.provider ?? detailForSelected?.provider ?? 'claude',
    selected?.model,
  );
  // The engine and provider this composer talks to: the session's — with an ended session's pending
  // pick, which only ever moves it to another credential of the same engine — else the draft's.
  // Declared here (not next to their other consumers) because the `/` autocomplete memo below needs
  // them.
  const shownEngine: AgentProvider = selected ? selectedEngine : pickedEngine;
  const shownProvider: string = selected ? (pendingResumeProvider ?? selectedPick.provider) : pickedProvider;
  // A key with no model of its own (docs/mocks/provider-key-no-models): the composer names no model for
  // it — not the engine's default, which the key's endpoint does not serve — says so under the
  // composer, and sends nothing on it until one is added. DeepSeek Harness and Cursor CLI list their
  // own catalogues whatever the key's list says.
  const shownNoModelsKey =
    shownEngine !== AgentProvider.DSH && shownEngine !== AgentProvider.CURSOR
      ? noModelsKey(shownProvider, configuredProviders)
      : undefined;
  const shownProviderCapabilitiesResolved = providerIdentityResolved(
    shownProvider,
    configuredProvidersLoaded,
  );
  // Codex has no slash registry: its app-server takes the prompt verbatim (no expansion of
  // `~/.codex/prompts`, nothing in the protocol for it), so `/anything` is plain text there.
  // Claude's commands and skills are meaningless in that session — don't offer them, and
  // don't gate sending on them. `/status` is ours and stays. Read off the engine, never the
  // provider's slug: a key on Codex's protocol runs on Codex all the same.
  const codexComposer = !supportsRunnerSlashAssets(shownEngine);
  // The selected session's permission mode as the SERVER resolves it: its own stored mode, else
  // the owner's account default, else Auto (common/permission-mode.ts). Reading the session row
  // alone would show one fixed mode for every session that never stored one — and since the pills
  // are authoritative on send, resuming one would then WRITE that mode over what the account
  // actually asked for. The mode is deliberately NOT a workspace field: a checkout wants Plan for
  // a risky migration and Auto for a test fix, so the posture belongs to the run.
  const effectivePermissionMode: string =
    selected?.permissionMode ?? accountDefaultPermissionMode ?? 'auto';
  const selectedWorkspaceFromList = workspacesForRunner.find((a) => a.id === selected?.workspace?.id);
  // Which workspace this console is about: the open session's, else the one a new session would use.
  // Its heartbeat-reported checkout drives the "this machine is wedged" notice above the bar.
  const consoleWorkspaceId: string | undefined = selected?.workspace?.id ?? workspaceId;
  const consoleWorkspaceRepoHealth =
    (workspacesForRunner.find((a) => a.id === consoleWorkspaceId)?.repoHealth as
      | { root: string; state: string; paths?: string[]; branch?: string }
      | null
      | undefined) ?? null;
  const effectiveSelectedModel = effectiveSessionModel(
    shownEngine,
    shownProvider,
    selectedPick.model,
    detailForSelected?.workspace?.model ?? selected?.workspace?.model ?? selectedWorkspaceFromList?.model,
    runner.modelCatalog,
    configuredProviders,
    runner.runtimeDefaultModels,
  );
  const effectiveSelectedEffort = effectiveSessionEffort(
    selected?.effort,
    detailForSelected?.workspace?.effort ?? selected?.workspace?.effort ?? selectedWorkspaceFromList?.effort,
  );

  // Same fallback chain as the permission mode above: a session that never stored a model of its
  // own runs the owning workspace's model, so the picker must show that — not the provider default.
  // A pin the runtime has retired drops out of the chain (livePinnedModel), so a session left on
  // last generation's model seeds the current default instead of an id that is no longer offered.
  const selectedModelDefault = selected
    ? livePinnedModel(
        selectedPick.model,
        shownEngine,
        shownProvider,
        runner.modelCatalog,
        configuredProviders,
        runner.runtimeDefaultModels,
      ) ??
      livePinnedModel(
        detailForSelected?.workspace?.model ??
          workspacesForRunner.find((a) => a.id === selected.workspace?.id)?.model,
        shownEngine,
        shownProvider,
        runner.modelCatalog,
        configuredProviders,
        runner.runtimeDefaultModels,
      ) ??
      defaultModelFor(
        shownEngine,
        shownProvider,
        runner.modelCatalog,
        configuredProviders,
        runner.runtimeDefaultModels,
      )
    : null;

  // Seed Effort from a non-live (resumable) session's stored config. The live/ended suffix gives
  // an ended session a fresh context after its final turn, while the dirty guard keeps later async
  // data from clobbering an effort explicitly picked for that resume.
  useEffect(() => {
    if (!selected || live) return;
    const contextKey = `session:${selected.id}:ended`;
    const decision = decideContextSeed(effortSeedState.current, contextKey, true);
    effortSeedState.current = decision.state;
    if (!decision.apply) return;
    const owningWorkspace = workspacesForRunner.find((a) => a.id === selected.workspace?.id);
    // By the session's engine, on the model it runs: Harness's levels are its catalogue row's own.
    setEffort(
      normalizeEffortFor(
        selectedEngine,
        selectedPick.provider,
        selected.effort ?? detailForSelected?.workspace?.effort ?? owningWorkspace?.effort ?? '',
        effectiveSelectedModel,
        runner.modelCatalog,
        configuredProviders,
      ),
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, live]);

  // The same seeding for Fast mode, without the seed-state ref the three pills above need: the
  // value is on the session row itself, so there is no late-arriving workspace or account default
  // that could come back and overwrite a pick made for this resume.
  useEffect(() => {
    if (!selected || live) return;
    setFastMode(selected.fastMode === true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected?.id, live]);

  const pickedModelDefault = pickedWorkspace || bareMachine
    ? draftHere?.model ?? newSessionModelFor(
        pickedEngine,
        pickedProvider,
        { engine: lastWorkspaceEngine, provider: lastWorkspaceProvider, model: pickedWorkspace?.lastModel },
        runner.modelCatalog,
        configuredProviders,
        runner.runtimeDefaultModels,
      )
    : null;

  const currentDraftEngine = useMemo(
    () =>
      fallback ? currentEngineChoice(pickedEngine, pickedProvider, draftEngines, choiceSources) : rememberedDraftEngine,
    [fallback, pickedEngine, pickedProvider, draftEngines, choiceSources, rememberedDraftEngine],
  );
  // Nothing on this machine can run the draft and nobody picked anything else: sending would only be
  // refused, so the send waits while the hero says why (board frame ④).
  const draftCantRun = !selected && !machineDraft && !draftHere && !fallback && !!rememberedDraftEngine.unavailable;
  const newAccount = useNewAccount(composing && bareMachine && !addsWorkspace);
  const machineWelcome = newAccount && bareMachine && !addsWorkspace;
  // The credentials the composer's engine runs on here — the Provider menu's rows — and how any one
  // provider of it reads, listed or not (a key since removed, the legacy built-in `dsh`).
  const shownEngineProviders = useMemo(
    () => draftEngines.find((engine) => engine.slug === shownEngine)?.providers ?? [],
    [draftEngines, shownEngine],
  );
  const shownProviderChoice = (provider: string): ProviderChoice =>
    currentProviderChoice(shownEngine, provider, shownEngineProviders, choiceSources);
  // What a switch just changed. Shown under the summary and cleared on a timer: the model move
  // is a silent side effect otherwise, and so is the write-back that remembers the pick.
  const [providerSwitchNote, setProviderSwitchNote] = useState<string | null>(null);
  const providerNoteTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (providerNoteTimer.current) clearTimeout(providerNoteTimer.current); }, []);
  // A refusal about who holds this session's task, kept BESIDE the send it refused so that
  // answering it re-sends exactly that message rather than whatever the composer holds by then.
  // Null while nothing is in the way, which is almost always.
  const [runConflict, setRunConflict] = useState<
    { conflict: TaskRunConflict; vars: ComposerSendVars } | null
  >(null);
  // Whether a run of this session's task is going right now — the thing that decides whether a
  // provider pick can land on this turn or only on the next one. A HINT, and deliberately read
  // off rows this view already holds rather than by asking: it changes what the composer SAYS,
  // never what it does. What a pick is allowed to do is the server's answer to the send, which is
  // where a stale read here turns into the confirmation below rather than into a wrong outcome.
  const taskRunIsGoing = useMemo(() => {
    if (live) return true;
    const taskId = selectedSession?.taskId ?? null;
    if (!taskId) return false;
    return sessions.some((s: any) => s.id !== selectedId && s.taskId === taskId && isSessionBusy(s));
  }, [live, selectedSession?.taskId, selectedId, sessions]);
  // What the pick on an ended session will actually do, and when. It replaces a four-second
  // `Model → X`, which named the change but not its timing — and the timing is the question,
  // because a run keeps its provider for its whole life.
  // Said by the credentials' own names: the engine stays, only the credential moves.
  const composerProviderNote = pendingResumeProvider
    ? providerSwitchNoteFor({
        from: selected ? providerNameOn(shownEngine, shownProviderChoice(selectedPick.provider)) : null,
        to: providerNameOn(shownEngine, shownProviderChoice(pendingResumeProvider)),
        liveRun: taskRunIsGoing,
      }, t)
    : null;
  // Where a routed message landed. Kept as state rather than a toast because it survives the
  // navigation that follows it: the reader arrives in the other run already knowing why.
  const [handedOverTo, setHandedOverTo] = useState<string | null>(null);
  // The draft's engine, on a credential it runs on: the hero picks the engine (landing where it
  // says), the Provider menu a credential of the draft's engine. The pick binds this session and
  // nothing else. Later sessions follow it only because the default is read back from what this
  // project last ran — no config is being rewritten.
  const pickDraft = (engine: AgentProvider, provider: string): void => {
    setDraftPick({ workspaceId: draftScope, engine, provider });
    const picked = draftEngines.find((row) => row.slug === engine)?.providers.find((c) => c.slug === provider);
    setProviderSwitchNote(picked ? t('sessions.consoleModelSwitched', { model: picked.modelLabel }) : null);
    if (providerNoteTimer.current) clearTimeout(providerNoteTimer.current);
    providerNoteTimer.current = setTimeout(() => setProviderSwitchNote(null), 4000);
  };
  // The setup card's Use an API key (rule 5): with a key or pool that can run here, that is the draft's
  // credential, this engine's first; with none yet, the keys are where one is connected.
  const pickApiKey = (): void => {
    const keyed = [
      ...draftEngines.filter((row) => row.slug === pickedEngine),
      ...draftEngines.filter((row) => row.slug !== pickedEngine),
    ].flatMap((row) =>
      row.providers
        .filter((choice) => (choice.kind === 'key' || choice.kind === 'pool') && !choice.unavailable && !choice.noModels)
        .map((choice) => ({ engine: row.slug, provider: choice.slug })),
    );
    if (keyed[0]) pickDraft(keyed[0].engine, keyed[0].provider);
    else navigate('/settings/providers');
  };
  // An account row under the draft engine's own sign-in: that sign-in, on that account — or on
  // Automatic (`null`). Like the provider, it binds the session being drafted and rewrites no
  // workspace setting.
  const pickDraftAccount = (engine: AccountEngine, account: string | null): void => {
    if (pickedProvider !== engine) pickDraft(engine as AgentProvider, engine);
    setDraftAccountPick(account === null ? null : { workspaceId: draftScope, runnerId: runner.id, engine, account });
  };

  // The engine and provider are the draft's seed context: picking a different one has to re-seed
  // Model (the model space is the pair's) and re-clamp Mode, which is exactly what a context change
  // does — including resetting `dirty`, so a model chosen for the old pair never carries into the
  // new one's namespace.
  const modelContextKey = selectedId
    ? `session:${selectedId}`
    : `draft:${runner.id}:${workspaceId ?? 'none'}:${placement.override?.id ?? 'auto'}:${pickedEngine}:${pickedProvider}`;
  const effortContextKey = selectedId
    ? `session:${selectedId}:${live ? 'live' : 'ended'}`
    : modelContextKey;
  const modelSeed = selectedId ? (!live ? selectedModelDefault : null) : pickedModelDefault;

  // A late Runtime catalog/configured-provider response may refine the seed for an untouched
  // picker. Once the user chooses any model, ignore seed changes until the Workspace/Session context
  // changes. Dirty is explicit rather than inferred from value equality: choosing the same value
  // is still an intentional choice.
  // '' is a seed too — OpenCode's (and agy's) "pick for yourself" — so only null waits.
  useEffect(() => {
    const ready = modelSeed !== null && modelSeed !== undefined;
    const decision = decideContextSeed(modelSeedState.current, modelContextKey, ready);
    modelSeedState.current = decision.state;
    if (decision.apply && ready) setModel(modelSeed);
  }, [modelContextKey, modelSeed]);

  // A new session defaults to Auto — the app-level default (DEFAULT_PERMISSION_MODE) — rather
  // than inheriting the picked workspace's stored mode, which still governs task-launched runs
  // server-side. Auto stays the pick on a model that has no Auto: the server starts such a session
  // in Default and keeps the intent, and the capsule says so (docs/mocks/permission-mode-actual, C1).
  // Only a mode the engine refuses outright is replaced (clampPermissionModeForEngine).
  const pickedModeSeed = PERMISSION_TO_MODE[clampPermissionModeForEngine('auto', pickedEngine)] ?? 'Default';
  const modeSeed = selectedId
    ? !live && selected
      ? PERMISSION_TO_MODE[
          shownProviderCapabilitiesResolved
            ? clampPermissionModeForEngine(effectivePermissionMode, shownEngine)
            : effectivePermissionMode
        ] ?? 'Default'
      : null
    : pickedModeSeed;

  // Mode follows the same context/dirty invariant as Model. This matters when a configured
  // provider resolves after the draft first renders: an engine that refuses the mode needs its
  // fallback, but that late result must not replace a Mode the user already picked.
  useEffect(() => {
    const decision = decideContextSeed(modeSeedState.current, modelContextKey, !!modeSeed);
    modeSeedState.current = decision.state;
    if (decision.apply && modeSeed) setMode(modeSeed);
  }, [modelContextKey, modeSeed]);

  // Model and Mode have independent dirty guards. If the engine is refined by a late resolution
  // after the user explicitly chose a mode it refuses, correctness still wins: never keep an
  // invalid pair merely because Mode is dirty. Auto on a model with no Auto is not invalid: the
  // server runs it as Default and keeps the intent (docs/mocks/permission-mode-actual).
  //
  // Not in the commit a new context arrives in: that commit still holds the previous context's
  // model and mode, the seeds above having only queued this one's. Judged on those, a stopped Claude
  // session opened after a Codex one read Codex's model, lost Auto, and its Continue stored Default
  // (seen on orbitd.io, 2026-11-23). The seeds are clamped already, and the next commit runs this
  // check again on this context's own values.
  const clampContextKey = useRef<string | null>(null);
  useEffect(() => {
    if (clampContextKey.current !== modelContextKey) {
      clampContextKey.current = modelContextKey;
      return;
    }
    if (!live && shownProviderCapabilitiesResolved && !permissionModeSupported(MODE_TO_PERMISSION[mode], shownEngine)) {
      // Default, except where the engine has none: Cursor CLI starts in Accept Edits (D6).
      setMode(PERMISSION_TO_MODE[fallbackPermissionMode(shownEngine)] ?? 'Default');
    }
  }, [live, mode, modelContextKey, shownEngine, shownProviderCapabilitiesResolved]);

  // A fresh interactive session starts from the account's last-picked effort. Older workspaces can
  // still carry the per-workspace default that preceded that preference, so use it only when the
  // account has never picked an effort. `??` preserves an explicit account Default (''). Reacts to
  // `me` loading so an untouched pill fills once preferences arrive; the dirty guard preserves a
  // choice made before that request finishes.
  useEffect(() => {
    if (selectedId) return;
    const seed = newSessionEffortFor(
      pickedEngine,
      pickedProvider,
      me.data?.preferences?.defaultEffort,
      pickedWorkspace?.effort,
      pickedModelDefault,
      runner.modelCatalog,
      configuredProviders,
    );
    const decision = decideContextSeed(effortSeedState.current, effortContextKey, true);
    effortSeedState.current = decision.state;
    if (decision.apply) setEffort(seed);
  }, [
    selectedId,
    effortContextKey,
    pickedEngine,
    pickedProvider,
    pickedModelDefault,
    pickedWorkspace?.effort,
    me.data?.preferences?.defaultEffort,
    runner.modelCatalog,
    configuredProviders,
  ]);

  // Slot accounting is turn-based: only RUNNING occupies maxConcurrent. A warm or
  // cold AWAITING_INPUT session remains open for replies without blocking another turn.
  // Slots are a whole-runner budget, and this list holds one workspace's page of it, so the
  // runner's own server-side count is the number; the list is only a fallback for a
  // payload that predates it.
  const slotUsage = useMemo(
    () => runnerSlotUsage(sessions, runner.maxConcurrent),
    [sessions, runner.maxConcurrent],
  );
  const activeSlots =
    typeof runner.activeSessions === 'number' ? runner.activeSessions : slotUsage.active;
  // The gate comes from the selected session's own row: only the server can tell whether the
  // runner, this run, or the batch is what is holding it.
  // Held by its GitHub workspace's clone: the waiting card says what is cloning and how far (board clone-progress-wait-card ②).
  const cloneWait = useCloneWait(
    (selectedSession ?? selected)?.queuedReason === 'WORKSPACE_CLONING' ? selectedId : null,
    detailForSelected?.workspace,
  );
  const slotWaitDescription = pendingSlotDescription(
    activeSlots,
    runner.maxConcurrent,
    (selectedSession ?? selected) as QueuedGate | null,
    runnerShownName, t,
  );
  const selectedStartingSession = selectedSession ?? selected;
  const selectedIsQueued = selected
    ? sessionRunStateOf(selectedStartingSession) === 'QUEUED'
    : false;
  const antigravityQueueRepair = selectedIsQueued && selectedEngine === AgentProvider.ANTIGRAVITY
    ? antigravityRepair(selectedStartingSession?.error ?? '')
    : null;
  const dshQueueRepair = selectedIsQueued && selectedEngine === AgentProvider.DSH
    ? dshRepair(selectedStartingSession?.error ?? '')
    : null;
  const queuedNoticeScope = selectedId
    ? `${selectedId}:${selectedStartingSession?.lastTurnAt ?? ''}`
    : null;
  const delayedQueuedNotice = useDelayedFlag(
    selectedIsQueued && selectedStartingSession?.queuedReason == null,
    QUEUED_NOTICE_DELAY_MS,
    queuedNoticeScope,
  );
  const waitError = selectedStartingSession?.queuedReason === 'runner_offline' ? 'session.waiting-to-resume' : undefined;
  const showQueuedNotice =
    selectedIsQueued && queuedNoticeVisible(selectedStartingSession, delayedQueuedNotice);
  // When this workspace's managed runner is not up, ManagedRunnerNotice (or the asleep composer line)
  // already explains why a `runner_offline` queued session waits — suppress the generic "Runner offline"
  // banner so waking up and offline are never shown together.
  const managedOfflineHold =
    selectedStartingSession?.queuedReason === 'runner_offline' && !!managed && managed.display.kind !== 'available';
  // Held by its runner's update: the page and the message foot row explain it (board 2).
  const runnerUpdatingGate: QueuedGate | null =
    selectedIsQueued && isRunnerUpdating(selectedStartingSession)
      ? (selectedStartingSession as QueuedGate)
      : null;
  // Held by a full runner, run or batch: each waiting message says so (board queued-card-runner-full).
  // So is a claim the full runner keeps waiting for its slot (slotWaitGate): the same wait, the same tag.
  const capacityGate: CapacityGate | null =
    selectedIsQueued && isCapacityHeld(selectedStartingSession)
      ? (selectedStartingSession as CapacityGate)
      : slotWaitGate(selectedStartingSession);
  // A new session that waits on a full machine because no other could take it: which, and why the others could not
  // (board workspace-overflow-reasons ②). Only before its first start; it never moves after that.
  const placementStory = useMemo(() => machinePlacementStory(detailForSelected), [detailForSelected]);
  const waitedStory = placementStory?.kind === 'waited' && capacityGate && !detailForSelected?.startedAt
    ? placementStory : null;
  const selectedIsStarting = selected ? sessionIsStarting(selectedStartingSession) : false;
  // Starting or compacting — see waitingNoticeFor. Its `since` is the clock the notice counts from.
  // Not while a card is waiting on the owner: a turn held behind one (the hooks trust card) has not started for
  // that reason, and the card says so itself, as the session's row already does.
  const selectedHeldByCard = ((selectedStartingSession as { pendingApprovals?: number } | null)?.pendingApprovals ?? 0) > 0;
  const selectedWaiting = selected && !selectedHeldByCard ? waitingNoticeFor(selectedStartingSession) : null;
  // A normal cold start is only a few seconds. Preserve its honest state everywhere else, but
  // keep this explanatory transcript notice out of the common fast path so sending a message does
  // not immediately make a large banner flash below it. Scoped per run (waitingNoticeScope), so
  // neither a 30s compaction keepalive nor a wait turning into a compaction hides it again.
  const showStartingNotice = useDelayedFlag(
    selectedWaiting !== null,
    STARTING_NOTICE_DELAY_MS,
    waitingNoticeScope(selectedId, selectedStartingSession),
  );
  // The engine that would have executed THIS session: its own, which no provider pick changes.
  const selectedRuntime = selectedEngine;
  // The key the session runs on, as the cards about a key its vendor rejected name it (board 8): the
  // session's own — the credential that failed, never a pick held for the next turn.
  const selectedKeyRow = configuredProviders.find((p) => p.slug === selectedPick.provider);
  const selectedKeyName = selected && selectedKeyRow ? keyName(selectedKeyRow) : undefined;
  // Whether this run never became one, and why — see RunNeverStartedCard. Read off the MERGED row,
  // because the SOURCE columns only ride the detail payload. Deliberately outside the delayed-notice
  // machinery above: this is a fact, not a wait that might still end, so it is not held back the ten
  // seconds those notices are.
  const neverStarted = useMemo(
    () =>
      selected && !selectedTrashed && !selectedMissing
        ? runNeverStarted({
            session: selectedSession as NeverStartedSession,
            runtime: selectedRuntime,
            keyName: selectedKeyName,
            runnerName: runnerShownName,
            region: runner.region ?? null,
            clone: detailForSelected?.workspace?.cloneState
              ? {
                  repository: githubRepositoryOf(detailForSelected.workspace.repoUrl),
                  error: detailForSelected.workspace.cloneError ?? null,
                }
              : null,
          }, t, resolved)
        : null,
    [
      t,
      resolved,
      selected,
      selectedSession,
      detailForSelected?.workspace,
      selectedTrashed,
      selectedMissing,
      selectedRuntime,
      selectedKeyName,
      runnerShownName,
      runner.region,
    ],
  );
  // Held for the region (docs/claude-region-check-contract.md §10–§11): nothing is working on its
  // message, so the transcript keeps no working clock over it.
  const selectedRegionHeld = !!selected && !selectedTrashed && claudeRegionHeld(selectedSession ?? selected);
  // The region card's Check again, and its Use another provider: the composer's model menu opened on
  // its Provider level (board 02 C), so both are held here rather than inside the menu.
  const regionCheck = useClaudeRegionCheckAgain(runner);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);
  // Connect a model (board free-model-trial/04 ③): opened by the Orbit Cloud banner, the No model chip and the free
  // models' menu link.
  const [connectModelOpen, setConnectModelOpen] = useState(false);
  const [providerMenuOpen, setProviderMenuOpen] = useState(false);
  // On the next tick: opened inside the card's own click, the menu would take that click for one
  // outside it and close again.
  const openProviderMenu = (): void => {
    setTimeout(() => {
      setModelMenuOpen(true);
      setProviderMenuOpen(true);
    }, 0);
  };
  // The polled status the stream falls back on for idleness, should its turn_end be missed.
  const runStatus = selectedSession ? sessionRunStatusOf(selectedSession) : undefined;
  // A terminal run has no turn in flight either, and it may have reached that state
  // without a turn_end — so this is the recovery path when the `final` event was the one
  // that got missed. Deliberately the live/terminal split, not "anything but RUNNING":
  // a QUEUED session has nothing running yet, but the next message still has to queue
  // behind the turn it is waiting for.
  const runTerminal = !!selectedSession && isSessionTerminal(selectedSession);
  // The open session's conversation: its event window, the live stream that extends it, and what
  // that stream keeps beside it (lib/useSessionStream). This view's scroll state hears where a
  // linked record is and when older events are about to go in above the reader.
  const stream = useSessionStream({
    sessionId: selectedId,
    landingSession,
    recordAt,
    live,
    runStatus,
    runTerminal,
    revealRecord: (sessionId, seq, anchor) => {
      // The reader came for this record, not the latest message: nothing may pin to the bottom.
      atBottomRef.current = false;
      setAtBottom(false);
      pendingRecordRef.current = { sessionId, seq, anchor };
      setRecordTick((n) => n + 1);
    },
    forgetRecord: () => {
      pendingRecordRef.current = null;
      pendingAroundRevealRef.current = null;
    },
    beforePrepend: () => {
      const el = scrollRef.current;
      if (el) {
        prependAnchorRef.current = capturePrependAnchor(el, jumpingToStartRef.current);
      }
    },
    readerAtTail: () => atBottomRef.current,
  });
  const {
    events,
    markers: streamMarkers = [],
    markersSupported = false,
    eventsSessionId,
    transcriptEvents,
    visibleQueuedTurns,
    seeding,
    settling,
    detached,
    loadingOlder,
    loadingNewer,
    streamingText,
    streamingThink,
    liveToolOutputs: scopedLiveToolOutputs,
    liveTaskProgress: scopedLiveTaskProgress,
    approvals,
    setApprovals,
    idle,
    setIdle,
    queued,
    setQueued,
    acceptedUserTurns,
    setAcceptedUserTurns,
    serverBgShells,
    loadOlder,
    loadNewer,
    hasOlderNow,
    oldestSeqNow,
    detachedNow,
    backToLatest: streamBackToLatest,
    openAround: streamOpenAround,
    refreshTailMarkers,
  } = stream;
  const jumpToTimelineTarget = useCallback(
    (aroundTarget: string, reveal: () => boolean) => {
      if (!selectedId) return;
      atBottomRef.current = false;
      setAtBottom(false);
      pendingAroundRevealRef.current = { sessionId: selectedId, reveal };
      streamOpenAround(aroundTarget);
      setRecordTick((n) => n + 1);
    },
    [selectedId, streamOpenAround],
  );
  // The top pill: what is loading above, or the way back up once the reader has left the tail. It is
  // drawn in the header row — centred in it on a wide window, on a line of its own on a phone.
  // A page that lands within LOADING_OLDER_SHOW_AFTER_MS says nothing: only a slow one is announced.
  // Once said, it stays for LOADING_OLDER_MIN_SHOWN_MS, so a page landing just after is no flash.
  const [loadingOlderShown, setLoadingOlderShown] = useState(false);
  const loadingOlderShownAtRef = useRef(0);
  useEffect(() => {
    if (loadingOlder) {
      if (loadingOlderShown) return undefined;
      const timer = window.setTimeout(() => {
        loadingOlderShownAtRef.current = Date.now();
        setLoadingOlderShown(true);
      }, LOADING_OLDER_SHOW_AFTER_MS);
      return () => window.clearTimeout(timer);
    }
    if (!loadingOlderShown) return undefined;
    const left = LOADING_OLDER_MIN_SHOWN_MS - (Date.now() - loadingOlderShownAtRef.current);
    const timer = window.setTimeout(() => setLoadingOlderShown(false), Math.max(0, left));
    return () => window.clearTimeout(timer);
  }, [loadingOlder, loadingOlderShown]);
  // Whether anything waits on the reader: the strip's line reports it. While it does, the capsule
  // leads with it and drops the person's last message; the way to the top stays.
  const [decisionWaiting, setDecisionWaiting] = useState(false);
  const topPillShown = decisionWaiting || loadingOlderShown || jumpUpOffered;
  const jumpStartIcon = (
    <Tooltip side="bottom" content={t('sessions.consoleJumpToBeginning')}>
      <button
        type="button"
        className="chat-jump-start chat-older-start"
        aria-label={t('sessions.consoleJumpToBeginning')}
        onClick={() => void jumpToStart()}
      >
        <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
          <path d="M6 11.5l6-6 6 6M6 18.5l6-6 6 6" />
        </svg>
      </button>
    </Tooltip>
  );
  // The top capsule. The strip's line is always its first child, mounted whether or not anything
  // waits, so it can say when something does: a pill of its own then, and otherwise a wrapper that
  // draws nothing around the pill it holds.
  const topPill = (line: ReactNode) => (
    <span className={decisionWaiting ? 'chat-older-pill chat-older-split' : 'chat-older-group'}>
      {line}
      {decisionWaiting
        ? (jumpUpOffered ? jumpStartIcon : null)
        : loadingOlderShown && !searchingMine
          ? <span className="chat-older-pill">{t('sessions.consoleLoadingEarlier')}</span>
          : jumpUpOffered ? jumpUpPill() : null}
    </span>
  );
  const capsuleMounted = !!selectedId && !composing && !selectedTrashed;
  const headerJumpShown = !isMobile && capsuleMounted && topPillShown;
  // The session's SubAgent runs, read once for the transcript's blocks and the composer band's Agents line.
  const [subagentStopBump, setSubagentStopBump] = useState(0);
  const subagentRuns = useSubagentRuns(
    selectedId ?? '',
    transcriptEvents,
    stream.subagentRefreshTick + subagentStopBump,
  );
  const onStopSubagent = useCallback(
    (runId: string) => {
      if (!selectedId) return;
      void stopSubagentRun(selectedId, runId)
        .catch(() => undefined)
        .finally(() => setSubagentStopBump((n) => n + 1));
    },
    [selectedId],
  );
  // Settings › Translation (@orbit/shared translation.ts): what a translated conversation can do —
  // retry a held message's translation or send it as written (1A), retry a reply's (2A) — and whether
  // the account translates now, which greys a streaming reply. The queue is refetched on the stream's
  // `queued_turns_changed` either way; the answer is written into the row so the chip moves at once.
  // Declared further down (it needs the composer); the failed message's Cancel reads it when pressed.
  const restoreUndeliveredRef = useRef<typeof restoreUndelivered>(null);
  const translationActions = useSessionTranslation({
    sessionId: selectedId ?? null,
    me: me.data,
    queued,
    setQueued,
    onRestoreUndelivered: (text, files) => restoreUndeliveredRef.current?.(text, files),
  });
  // Walk the pages back until the session's first message is loaded, then sit at the top.
  //
  // Scrolling up alone can't get there: each page lands with the reader's position anchored
  // (below), which puts them a page BELOW the top again, so the start recedes once per page and a
  // long session's first message is unreachable in practice. This is that loop, made explicit —
  // and bounded, so it can't become an unattended full-history download.
  const jumpToStart = useCallback(async (): Promise<void> => {
    if (jumpingToStartRef.current) return;
    const session = selectedIdRef.current;
    jumpingToStartRef.current = true;
    // Leaving the tail is the whole point, so say so before the first page lands: a transcript
    // still counting itself pinned re-scrolls to the bottom on every content change, which would
    // undo each page of this walk as it arrives.
    atBottomRef.current = false;
    setAtBottom(false);
    try {
      for (let page = 0; page < JUMP_TO_START_PAGES && hasOlderNow(); page++) {
        if (!(await loadOlder())) break; // that was the end of it (or the session was switched)
      }
    } finally {
      jumpingToStartRef.current = false;
    }
    // Each page the walk pulled in lands pinned to the top (the anchor branch below); this catches
    // the case where the walk ended without one — nothing more to load, or the cap was hit. Not
    // when the reader has moved on to another session, whose transcript this is now.
    if (selectedIdRef.current === session) scrollRef.current?.scrollTo({ top: 0 });
  }, [loadOlder, hasOlderNow]);
  // Recompute, on scroll and after content changes: are we at the bottom, and which top-level
  // user bubble (if any) has scrolled above the viewport top (= the prompt to surface)?
  const measure = useCallback(() => {
    const el = scrollRef.current;
    if (!el) {
      setLastMine(null);
      return;
    }
    const top = el.scrollTop;
    // Pin to the bottom while at (or near) it; un-pin only when the READER scrolls up. Both the
    // reasoning behind that and the clients' copy of the rule live in tailPinning.ts.
    const sample = sampleTail(el);
    atBottomRef.current = !reviewPositionHeldRef.current && !landingRef.current && pinnedToTail(
      atBottomRef.current,
      lastSampleRef.current,
      sample,
      performance.now() - readerInputAtRef.current < READER_INPUT_GRACE_MS,
    );
    lastSampleRef.current = sample;
    // A window opened at a record is never at the live tail, whatever its scroll says: its bottom is a
    // gap, so nothing may pin there — and near it the next newer page comes in.
    if (detachedNow()) {
      atBottomRef.current = false;
      if (el.scrollHeight - top - el.clientHeight < LOAD_OLDER_AT) loadNewer();
    }
    // Whether the tail is out of view, whatever put it there, with the pin's own slack — so the
    // button and the follow agree on where the end is. Only a pinned transcript is decided here (one
    // the reader scrolled up shows the button already); the tail back in view ends it at once.
    if (!atBottomRef.current || sample.bottomGap <= NEAR_BOTTOM) {
      window.clearTimeout(strandTimerRef.current);
      strandTimerRef.current = undefined;
      setStranded(false);
    } else if (strandTimerRef.current === undefined) {
      strandTimerRef.current = window.setTimeout(() => setStranded(true), STRANDED_AFTER_MS);
    }
    setAtBottom(atBottomRef.current); // React bails out when unchanged, so no per-scroll re-render
    setHasMoreOlder(hasOlderNow()); // same bail-out; drives the way back to the start
    setOffTop(top > 0);
    // Near the top with older history still on the server → pull in the next page.
    if (top < LOAD_OLDER_AT) loadOlder();
    const topY = el.getBoundingClientRect().top;
    setOpenItemsAbove(
      [
        ...Array.from(el.querySelectorAll<HTMLElement>('[data-open-item], .owner-request-card, .sched-card[id]')),
        ...Array.from(el.querySelectorAll<HTMLElement>('[data-owner-item-id]')),
        ...Array.from(el.querySelectorAll<HTMLElement>('[data-crossing-batch]')),
      ]
        .filter((card) => card.getBoundingClientRect().bottom <= topY + 1)
        .map(
          (card) =>
            card.getAttribute('data-open-item')
            ?? card.getAttribute('data-owner-item-id')
            ?? card.getAttribute('data-crossing-batch')
            ?? card.id,
        )
        .join(' '),
    );
    // A turn the control plane queued is scanned too — it is where the answer under it starts — but
    // nobody typed it, so the question is the person's last turn before it (`data-orbit-round` marks
    // its card). Its queued twin in the tail is skipped like any queued turn: it hasn't been asked yet.
    // A watch's wake, a background job's news or a wakeup coming due is not one: it is a line inside
    // the answer the agent is still giving (WatchWakeCard, BackgroundWakeCard).
    const bubbles = Array.from(
      el.querySelectorAll<HTMLElement>('.chat-user:not(.chat-queued), [data-orbit-round]:not(.is-queued)'),
    ).filter((b) => !b.closest('.chat-subagent')); // ignore prompts nested in a sub-workspace transcript
    let at = -1;
    for (const b of bubbles) {
      if (b.getBoundingClientRect().bottom <= topY + 1) at++;
      else break;
    }
    let mine: HTMLElement | null = null;
    for (let i = at; i >= 0 && !mine; i--) if (!bubbles[i].hasAttribute('data-orbit-round')) mine = bubbles[i];
    // Not loaded yet: once the reader has left the tail, the next older page comes in (one at a time,
    // capped per session), and measure runs again when it lands.
    const search = mineSearchRef.current;
    if (search.session !== selectedIdRef.current) {
      search.session = selectedIdRef.current;
      search.pages = 0;
    }
    if (!mine && !atBottomRef.current && hasOlderNow() && search.pages < MINE_SEARCH_PAGES) {
      search.pages++;
      setSearchingMine(true);
      void loadOlder().finally(() => setSearchingMine(false));
    }
    // Only the bubble's rendered markdown — the bubble also holds attachment thumbnails whose hover
    // mask ("Preview") and file chips are in the DOM regardless of visibility, and a raw textContent
    // would splice those labels in front of the question.
    const mineSeq = mine?.getAttribute('data-seq');
    const mineText = mine?.querySelector('.md')?.textContent || '';
    setLastMine((prev) => {
      if (!mineSeq) return null;
      return prev?.seq === mineSeq && prev.text === mineText ? prev : { seq: mineSeq, text: mineText };
    });
  }, [loadOlder, loadNewer, hasOlderNow, detachedNow]);
  // The same button in a window opened at a record: the latest message is past the gap, so the window
  // is traded for the tail (the stream's backToLatest), and the record leaves the URL — a reload now
  // opens at the latest message, which is where the reader went.
  const backToLatest = useCallback(() => {
    releaseLanding();
    reviewPositionHeldRef.current = false;
    pendingAroundRevealRef.current = null;
    atBottomRef.current = true;
    setAtBottom(true);
    streamBackToLatest();
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete(RECORD_PARAM);
        return next;
      },
      { replace: true },
    );
  }, [setSearchParams, streamBackToLatest, releaseLanding]);
  // The event each of those rows is drawn from (`queuedTurnEvent`): the one its echo will be. Only
  // the rows the tray does not hold (`inPendingTray`): what Orbit queued, and a message whose
  // delivery settled undelivered, which is part of the conversation's record.
  // The message a runner update holds: the last one the reader sent, whose foot row says why
  // (board 2 ⑤). None while the session is not held by an update.
  const queuedTailEvents = useMemo(
    () =>
      visibleQueuedTurns
        // A SubAgent's end turn waits on its card instead (`subagentQueuedWakes`): the tail draws nothing for it.
        // So does a background job's news (`jobQueuedWakes`, JobCard).
        .filter(
          (turn) =>
            !inPendingTray(turn) &&
            // An owner request's ending waits on the request's card (`resolutionTurns`), unless it settled undelivered.
            !(turn.delivery == null && resolutionTurnRequestId(turn.content)) &&
            !queuedSubagentWake(turn)?.alone &&
            !(!turn.sessionMessage && queuedJobWake(turn.content)?.alone),
        )
        .map((turn) => ({ turn, event: queuedTurnEvent(turn) })),
    [visibleQueuedTurns],
  );
  // The tag says it on each turn of the queued tail the update holds — what is actually waiting
  // (board queued-card-runner-updating ②⑤) — and falls back to that last message only where the
  // tail holds none.
  // Keep Free / disk pressure holds, with the press that starts the session regardless.
  const startAnywayAction = selectedId && !selectedTrashed && isStartAnywayHeld(selectedSession ?? selected) ? (
    <div className="queued-start-anyway">
      <Button size="small" loading={startAnywayMut.isPending && startAnywayMut.variables === selectedId}
        onClick={() => startAnywayMut.mutate(selectedId)}>
        {t('projects.runnerStartAnyway')}
      </Button>
    </div>
  ) : null;
  const queuedHeldTag = runnerUpdatingGate ? (
    <RunnerUpdatingTag
      gate={runnerUpdatingGate}
      machine={runnerShownName}
      actions={isRunnerStopping(runnerUpdatingGate) ? undefined : <RunnerUpdateLaterMenu runnerId={runner.id} />}
      updateNow={!isRunnerStopping(runnerUpdatingGate) && runnerTakesUpdateNow(runner) ? runner : undefined}
    />
  ) : capacityGate ? (
    // A full runner, run or batch, said in the same places by the same rules (board queued-card-runner-full ②④).
    <CapacityHeldTag
      gate={capacityGate}
      machine={runnerShownName}
      runnerActive={activeSlots}
      runnerLimit={runner.maxConcurrent}
      otherMachines={waitedStory?.others}
      onRunNow={selectedId && !selectedTrashed ? () => runNowMut.mutate(selectedId) : undefined}
      pending={runNowMut.isPending && runNowMut.variables === selectedId}
    />
  ) : null;
  // The reader's own waiting messages sit in the tray, which carries the tag itself; only where nothing
  // anywhere is waiting does it fall back to the last message they sent. The message whose turn the hold
  // keeps from starting (no turn_end after it) keeps the tag — and its Run now — whatever waits behind it.
  const tailHeld = !!queuedHeldTag && visibleQueuedTurns.some((turn) => queuedTurnWaitsItsTurn(turn));
  const footSeq = queuedHeldTag ? lastUserEventSeq(transcriptEvents, tailHeld) : null;
  // That message, while no runner has taken it yet, can still be taken back: Cancel beside the tag,
  // as a queued row has, and its words return to the composer.
  const heldTurn = footSeq !== null ? cancellableHeldTurn(transcriptEvents, footSeq, acceptedUserTurns) : null;
  const cancelAcceptedTurn = async (turn: AcceptedUserTurn & { turnId: string }): Promise<void> => {
    if (!selectedId) return;
    try {
      await cancelQueuedTurn(selectedId, turn.turnId);
    } catch {
      message.info(t('sessions.trayAlreadyProcessingWeb'));
      return;
    }
    setAcceptedUserTurns((current) => current.filter((t) => t.key !== turn.key));
    restoreUndelivered?.(turn.translation?.original ?? turn.text, turn.attachments);
    refreshSessionLists();
  };
  // Any other message accepted for the next turn whose echo has not come is as much the reader's to take
  // back (the server refuses once a runner has it): its bubble offers Cancel with its copy and time.
  // Never on a terminal session (e.g. a failed un-echoed turn shown above RunNeverStartedCard).
  const acceptedTurnCancels = selectedTrashed || runTerminal
    ? null
    : new Map(
        acceptedUserTurns.flatMap((turn) =>
          turn.turnId && !turn.opening && !turn.pending
            ? [[turn.turnId, () => void cancelAcceptedTurn(turn as AcceptedUserTurn & { turnId: string })] as const]
            : [],
        ),
      );
  const queuedFoot: { seq: number; tag: ReactNode } | null =
    footSeq !== null
      ? {
          seq: footSeq,
          tag: heldTurn
            ? <HeldFoot tag={queuedHeldTag} onCancel={() => void cancelAcceptedTurn(heldTurn)} />
            : queuedHeldTag,
        }
      : null;
  const overflow: RunningOverLimit | null | undefined = selectedSession?.runningOverLimit;
  const overflowSeq = overflow && !selectedTrashed && sessionRunStateOf(selectedSession) === 'RUNNING'
    ? lastUserEventSeq(transcriptEvents, true)
    : null;
  // Its runner stopped cleanly while the turn ran: the turn's foot says so in place of a running turn (§15.18).
  const selectedRunnerStopped = !!selectedSession && !selectedTrashed && sessionRunnerStopped(selectedSession);
  const stoppedSeq = selectedRunnerStopped ? lastUserEventSeq(transcriptEvents) : null;
  const turnFoot = stoppedSeq !== null
    ? { seq: stoppedSeq, tag: <span className="chat-runner-updating">{runnerStoppedLine(t)}</span> }
    : overflow && overflowSeq !== null
    ? { seq: overflowSeq, tag: <RunningOverLimitFoot overflow={overflow} />, running: true }
    : queuedFoot;
  // What stands in for an empty transcript — exactly one of these, so the loading skeleton can't
  // stack on top of the centered "waiting for a slot" pane. See lib/transcriptPaint.
  const placeholder = transcriptPlaceholder({
    hasSession: !!selected,
    trashed: selectedTrashed,
    runState: selected ? sessionRunStateOf(selectedSession ?? selected) : null,
    starting: selectedIsStarting,
    live: selected ? isSessionLive(selectedSession ?? selected) : false,
    eventCount: transcriptEvents.length,
    seeding,
    streaming: !!streamingText || !!streamingThink,
  });

  // On a target switch, stash the outgoing draft under its key and restore the incoming
  // one (empty if none), resetting history recall. While staying on a target, keep its
  // draft map and localStorage in sync so the session list reflects live edits immediately.
  useEffect(() => {
    if (prevDraftKey.current !== draftKey) {
      const outgoing = prevDraftKey.current;
      drafts.current.set(outgoing, text);
      if (outgoing !== 'new') {
        saveStoredSessionDraft(outgoing, text);
        setSavedSessionDrafts((prev) => syncSessionDraftMap(prev, outgoing, text));
      }
      const incoming =
        drafts.current.get(draftKey) ??
        (draftKey !== 'new' ? savedSessionDraftsRef.current[draftKey] : undefined) ??
        '';
      prevDraftKey.current = draftKey;
      setText(incoming);
      setHistIdx(-1);
      setHistDraft('');
      return;
    }
    drafts.current.set(draftKey, text);
    if (draftKey !== 'new') {
      saveStoredSessionDraft(draftKey, text);
      setSavedSessionDrafts((prev) => syncSessionDraftMap(prev, draftKey, text));
    }
  }, [draftKey, text]);

  // Start a new coordinator's draft opens ready to send: the project referenced as a `#` pick would put it, and an
  // instruction to take over, so picking the model and pressing Enter is enough. Once per project, never over
  // something already typed, and after the target switch above: that effect restores the draft it switched to, and
  // run before it in the same commit (arriving from a session) it would put the empty draft back over this one.
  useEffect(() => {
    if (!coordinatorIntentProjectId || !coordinatorIntentTitle || draftKey !== 'new') return;
    if (prefilledCoordinatorFor.current === coordinatorIntentProjectId) return;
    prefilledCoordinatorFor.current = coordinatorIntentProjectId;
    setText((draft) => (draft.trim() ? draft : coordinatorTakeOverPrompt(coordinatorIntentTitle)));
    setComposerRefs((refs) => ({ ...refs, [coordinatorIntentTitle]: { kind: 'project', id: coordinatorIntentProjectId } }));
    // The caret in the composer, after the prefill, so Enter sends it once the model is picked.
    setTimeout(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.setSelectionRange(ta.value.length, ta.value.length);
    }, 0);
  }, [coordinatorIntentProjectId, coordinatorIntentTitle, draftKey]);

  // Fix with an agent (docs/mocks/provider-connect-fix-with-agent ②④): the message the connect page left
  // for this tab fills an empty New Session draft once, and is gone from storage when it does, so a reload
  // does not put it back. Over a draft already typed it waits in a bar to be used or dismissed. Runs after
  // the target switch above, for the same reason as the coordinator's prefill.
  useEffect(() => {
    if (draftKey !== 'new') return;
    const handoff = readKeyFixHandoff();
    if (!handoff) return;
    if ((drafts.current.get('new') ?? '').trim()) {
      setPendingKeyFix(handoff);
      return;
    }
    clearKeyFixHandoff();
    setText(handoff.text);
    setDraftFeedback(handoff.feedback ?? null);
    setTimeout(() => taRef.current?.focus(), 0);
  }, [draftKey]);

  // What this view keeps beside the conversation belongs to the session it was kept for: reset it
  // when the selection changes, in the same commit as the stream's own reset (useSessionStream).
  useEffect(() => {
    setReplyTo(null);
    setLocalStatusCards([]);
    setLastMine(null);
    // Staged attachments stay with their own draft (`imagesByDraft`); the sent-image previews
    // are this session's object URLs — drop and revoke them.
    setTurnImages((prev) => {
      Object.values(prev).forEach((refs) => refs.forEach((r) => URL.revokeObjectURL(r.url)));
      return {};
    });
    atBottomRef.current = true; // a freshly opened/switched session starts pinned to the latest
    reviewPositionHeldRef.current = false;
    releaseLanding(); // a card held in place belongs to the session it was opened at
    lastSampleRef.current = TAIL_SAMPLE_ZERO;
    setAtBottom(true); // hide the jump-to-bottom button until the new session reports otherwise
    window.clearTimeout(strandTimerRef.current); // nor is it stranded off a tail not yet drawn
    strandTimerRef.current = undefined;
    setStranded(false);
    // Reset the scroll half of tail-first lazy loading for the session being opened.
    prependAnchorRef.current = null;
    jumpingToStartRef.current = false; // a walk to the start belongs to the session it was run on
    setHasMoreOlder(false); // measure() re-reads it once this session's window is established
    pendingRecordRef.current = null;
    pendingAroundRevealRef.current = null;
    aroundItemRequestedRef.current = null;
    aroundChatRequestedRef.current = null;
    liveMarkerBaselineRef.current = {
      sessionId: selectedId,
      seededAtMs: Date.now(),
      baselineIds: null,
    };
    setWaitingReveal((pending) => (pending === selectedId ? pending : null));
  }, [selectedId, landingSession, releaseLanding]);

  // Tail-first prepend: after loadOlder grows older content above the viewport, restore the
  // scroll position so what the user was reading stays put instead of jumping down. Runs before
  // paint (layout effect), and before the at-bottom follow below (a passive effect) — which
  // no-ops here anyway since prepending only happens while scrolled up (atBottomRef false).
  useLayoutEffect(() => {
    const anchor = prependAnchorRef.current;
    if (!anchor) return;
    prependAnchorRef.current = null;
    const el = scrollRef.current;
    if (!el) return;
    // A page the walk to the beginning asked for has no position to hold; otherwise anchor to the
    // first visible message node's `getBoundingClientRect().top` so head/tail height changes never
    // yank the reader downward.
    restorePrependAnchor(el, anchor);
  }, [events]);

  useEffect(() => {
    setHasMoreOlder(hasOlderNow());
  }, [events, loadingOlder, seeding, hasOlderNow]);

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    if (atBottomRef.current) el.scrollTo({ top: el.scrollHeight });
    // A content update restarts the wait for a stranded tail (see `stranded`): the follow just above
    // closes the gap the new rows opened, and a gap read before it landed must not count.
    window.clearTimeout(strandTimerRef.current);
    strandTimerRef.current = undefined;
    measure(); // content grew — the in-view prompt may have just scrolled off the top
  }, [
    transcriptEvents,
    streamingText,
    streamingThink,
    scopedLiveToolOutputs,
    approvals,
    visibleQueuedTurns,
    localStatusCards,
    measure,
  ]);

  // Track at-bottom + which prompt to surface as the user scrolls.
  useEffect(() => {
    const el = scrollRef.current;
    if (!el) return;
    const onScroll = (): void => measure();
    el.addEventListener('scroll', onScroll, { passive: true });
    // The reader's own hand on the scroller — a wheel, a finger, the scrollbar, an arrow key.
    // Without it a scrollTop that falls because a reasoning row folded is indistinguishable from
    // one that falls because they dragged up, and the transcript stops following the live reply
    // (tailPinning.ts). `pointerdown` is what catches a scrollbar drag, which fires none of the rest.
    const onReaderInput = (): void => {
      releaseLanding(); // the reader has taken the scroller: the card they were opened at is theirs to leave
      reviewPositionHeldRef.current = false;
      readerInputAtRef.current = performance.now();
    };
    const onReviewRevealed = (): void => {
      reviewPositionHeldRef.current = true;
      atBottomRef.current = false;
      setAtBottom(false);
    };
    el.addEventListener(REVIEW_CARD_REVEALED, onReviewRevealed);
    const readerEvents = ['wheel', 'touchmove', 'pointerdown', 'keydown'] as const;
    for (const type of readerEvents) el.addEventListener(type, onReaderInput, { passive: true });
    // The events-driven pin above only re-scrolls when the transcript's *content* changes, so
    // it misses growth the container itself causes. On mobile the conversation pane is
    // display:none until a session is opened, so the open-time scroll runs against a
    // zero-height box and never lands at the tail; and the composer's worktree status bar
    // loads in async, shrinking the scroll area after the fact. Re-pin to the tail on any such
    // resize while the user is still at the bottom.
    const ro = new ResizeObserver(() => {
      if (keepLanding()) return;
      if (atBottomRef.current) el.scrollTo({ top: el.scrollHeight });
    });
    ro.observe(el);
    // Content growing INSIDE the scroller — the last card opened under a reader at the bottom, a link
    // card landing — neither resizes nor scrolls it, so the tail could leave the view with nothing
    // re-measuring. Its rows are watched for that, to measure only: whether to follow stays the
    // content-change effect's call, and following here would pull an opened card out from under the
    // reader.
    // A row that grew above a held card (a translation, an opened fold) moved it: put it back first.
    const rows = new ResizeObserver(() => {
      keepLanding();
      measure();
    });
    for (const row of el.children) rows.observe(row);
    const rowsAddedOrGone = new MutationObserver((records) => {
      for (const record of records) {
        for (const row of record.addedNodes) if (row instanceof Element) rows.observe(row);
        for (const row of record.removedNodes) if (row instanceof Element) rows.unobserve(row);
      }
    });
    rowsAddedOrGone.observe(el, { childList: true });
    // Screenshots load after their <img> lays out at zero height, so the content grows *below*
    // the tail without an events change. `load` doesn't bubble but fires in the capture phase,
    // so one listener on the scroller catches every image and re-pins.
    const onLoad = (e: Event): void => {
      if (keepLanding()) return;
      if (atBottomRef.current && e.target instanceof HTMLImageElement)
        el.scrollTo({ top: el.scrollHeight });
    };
    el.addEventListener('load', onLoad, { capture: true });
    // A fetched picture announces itself as it takes its size, before that frame is painted.
    const onMediaSized = (): void => {
      if (keepLanding()) return;
      if (atBottomRef.current) el.scrollTo({ top: el.scrollHeight });
    };
    window.addEventListener(TRANSCRIPT_MEDIA_SIZED, onMediaSized);
    return () => {
      window.removeEventListener(TRANSCRIPT_MEDIA_SIZED, onMediaSized);
      el.removeEventListener('scroll', onScroll);
      el.removeEventListener(REVIEW_CARD_REVEALED, onReviewRevealed);
      for (const type of readerEvents) el.removeEventListener(type, onReaderInput);
      el.removeEventListener('load', onLoad, { capture: true });
      ro.disconnect();
      rows.disconnect();
      rowsAddedOrGone.disconnect();
    };
  }, [selectedId, measure, keepLanding, releaseLanding]);

  /**
   * Which approvals in hand are still questions somebody can answer.
   *
   * `SessionsService.listApprovals` already drops a dead card on two committed facts and no clock
   * (`stillBeingAsked`), but that filter is only reachable by a fetch — and this component fetches
   * approvals exactly twice: when a session is opened, and after one is answered. The card a person
   * sees mid-turn came neither way. It arrived as an `approval_request` frame and went straight
   * into `approvals`, and when the engine abandons the call it publishes no `approval_resolved` and
   * writes nothing anywhere, so nothing takes it back out again: it stays on screen and stays
   * pressable, and the answer reaches nobody because the poll loop that would have consumed it died
   * with the turn (`docs/completion-input-routing.md` §A2 D1). Nothing polls it back to the truth.
   *
   * So the same facts are recomputed here, from rows this component already holds. Which facts
   * depends on the card's reader, exactly as on the server: an in-turn card is answerable while
   * the session is still generating and the call it was raised for has no result yet, and a card
   * that names a runner-hosted job (`backgroundJobId`, migration 0291) is answerable while that
   * process is up — the job outlives the turn, which is why the server offers such a card on a
   * PARKED conversation and this predicate has to agree with it rather than take the card down
   * with the turn. The failure direction is the server's — a card is taken out of the answerable
   * set on evidence that it is over, never on the absence of evidence — so a session row that has
   * not arrived yet, a session row with no shell list on it (the list payload carries the count
   * and not the ids), and an old runtime's approval with no tool_use id to pair, all stay
   * answerable. Not a clock: elapsed time is not a committed fact (`coordinator-wake.ts` §0).
   */
  const settledToolUseIds = useMemo(() => {
    const ids = new Set<string>();
    for (const ev of transcriptEvents) {
      if (ev.type !== 'tool_result') continue;
      const id = (ev.payload as { toolUseId?: unknown } | undefined)?.toolUseId;
      if (typeof id === 'string') ids.add(id);
    }
    return ids;
  }, [transcriptEvents]);
  const turnStillGenerating =
    !selectedSession || isGenerating(selectedSession, sessionRunStateOf(selectedSession));
  // The live processes this session reported, or null when the row in hand says nothing about them
  // (the list carries the count, never the ids) — which is not evidence that a job is gone.
  const liveBackgroundJobIds = Array.isArray(selectedSession?.runningBgShells)
    ? new Set(selectedSession.runningBgShells)
    : null;
  const readByLiveJob = (a: ApprovalInfo): boolean =>
    !!a.backgroundJobId && (liveBackgroundJobIds === null || liveBackgroundJobIds.has(a.backgroundJobId));
  // A SubAgent's card is read by its child engine, which outlives the parent's turn (docs/subagent-design.md
  // §5.3): a question while the session still has a SubAgent running (or the row does not say) and the child's
  // call has no result.
  const subagentsStillRunning = (selectedSession?.runningSubagentCount ?? 1) > 0;
  const answerableApprovalIds = new Set(
    approvals
      .filter((a) =>
        // A card of a session this one created is read there, whatever this one is doing; the server lists it only
        // while it can be answered.
        a.childSession ? true : a.subagentRunId
          ? (turnStillGenerating || subagentsStillRunning) && !(a.toolUseId && settledToolUseIds.has(a.toolUseId))
          : readByLiveJob(a) ||
            (turnStillGenerating && !(a.toolUseId && settledToolUseIds.has(a.toolUseId))),
      )
      .map((a) => a.id),
  );
  // Each SubAgent card's delegate call, by card: the description its grey line names, and the block that says
  // what it is waiting for.
  const subagentCards = useMemo(() => {
    const cards = new Map<string, { call: string | null; description: string }>();
    for (const a of approvals) {
      if (!a.subagentRunId) continue;
      const call = delegateCallOfApproval(a, transcriptEvents);
      cards.set(a.id, { call, description: delegateDescription(call, transcriptEvents) });
    }
    return cards;
  }, [approvals, transcriptEvents]);
  // In a team, the piece of work this conversation goes by: the project it coordinates or its task is in, its task, or,
  // for one opened for nothing else, itself. A run of a schedule goes by a schedule this row does not name.
  const sessionWork = useMemo<WorkRef | null>(() => {
    const s = selectedSession;
    if (!s?.visibility) return null;
    const { visibility, requestedById, responsibleId, handedOverToOwners } = s;
    const access = { visibility, requestedById, responsibleId, handedOverToOwners };
    const projectId = s.projectId ?? (s.taskId ? s.projectMembership?.projectId : null);
    if (projectId) return { ...access, kind: 'project', id: projectId, title: s.projectTitle ?? s.projectMembership?.projectTitle ?? '' };
    if (s.taskId) return { ...access, kind: 'task', id: s.taskId, title: s.taskTitle ?? s.title ?? '' };
    return { ...access, kind: 'session', id: s.id, title: s.title ?? '' };
  }, [selectedSession]);
  const sessionDecider = useDeciderOf(sessionWork);
  const answerableKey = [...answerableApprovalIds].join(',');
  const subagentWaiting = useMemo(() => {
    const waiting = new Map<string, string>();
    for (const a of approvals) {
      const call = subagentCards.get(a.id)?.call;
      if (call && answerableApprovalIds.has(a.id) && !waiting.has(call)) waiting.set(call, approvalAction(a.toolName, a.input));
    }
    return waiting;
    // answerableApprovalIds is rebuilt every render; its contents are the key.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [approvals, subagentCards, answerableKey]);
  // Questions submit only through their button, so they must not hold Enter against a later create.
  const activeApprovalId = approvals.find(
    (a) => a.toolName !== 'AskUserQuestion' && answerableApprovalIds.has(a.id) && answersToMe(a),
  )?.id;
  // The same read the pinned strip and the evidence card are drawn from — the same query key, so
  // this shares their cached read and adds no request.
  const pendingDecisions = useQuery({
    ...pendingDecisionsQuery(selectedId ?? ''),
    enabled: Boolean(selectedId) && !selectedTrashed,
  });

  // What this project's owner has answered about its ruler, drawn into the transcript at the moment
  // each was decided (`CriteriaDecisionReceipt` below) — the criteria half of the receipts, on the
  // same query key the delivered card is drawn from, so it costs no request. A reload used to take
  // a decided proposal out of the conversation altogether: no card (a settled question is not a
  // question) and no receipt (that was state in the page that pressed).
  const coordinatedProjectId = selectedSession?.projectId ?? null;
  const criteriaDecisions = useQuery({
    ...pendingCriteriaDecisionsQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && !selectedTrashed,
  });
  // Where the answers pressed in this window were sent: the door hands the reply to the window that
  // pressed and to nobody else. Keyed by intent, which names exactly one project, so a press from
  // one conversation can never be read as one from another.
  const [criteriaReplies, setCriteriaReplies] = useState<
    Record<string, CriteriaDecisionReply | null>
  >({});

  // The confirmation somebody signed for this project's criteria, for the record of it
  // (`AcceptanceConfirmationReceipt` below) — the fourth receipt, on the same query key the
  // settlement card asks its question from, so a press there draws the record here with no second
  // request. Distinct from the card: WHETHER the question is still open is the card's business and
  // is asked of the same read (`SessionAcceptanceConfirmationCard`).
  const acceptanceConfirmation = useQuery({
    ...acceptanceConfirmationQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && !selectedTrashed,
  });

  // The candidate on offer, read HERE as well as inside the strip's card below, for the one state
  // the strip does not keep: a candidate a check blocked has a moment, and where that moment falls
  // is a fact about this conversation's own events (`transcriptEvents`), which only this view
  // holds. Same query key as the card's own read, so the two share one request. Polled, because a
  // blocked candidate is still moving — somebody is resolving it — and the card drawn from it says
  // who and for how long. A merge check ending announces nothing on the stream, so while one runs
  // the candidate keeps its cadence; otherwise it follows the stream (lib/listBudget).
  const currentPromotion = useQuery({
    ...projectPromotionQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && !selectedTrashed,
    refetchInterval: pollWhileInFlight(20_000, (query) => promotionInFlight(query.state.data)),
  });

  // The merges this project has already made, for the record each one leaves where it happened
  // (`ProjectPromotionReceipt` below). NOT the read the strip's card is drawn from: that one is the
  // candidate on offer, and it moves on to the next one — a receipt drawn from it would describe a
  // different merge every time the branch was offered again, which is exactly what the card at the
  // bottom of this pane used to do. Polled with the card while a merge is in flight, because a
  // conversation that is open is where somebody watches their own merge land.
  const mergeInFlight = promotionInFlight(currentPromotion.data);
  const mergedPromotions = useQuery({
    ...projectMergedPromotionsQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && !selectedTrashed,
    refetchInterval: pollWhileInFlight(20_000, () => mergeInFlight),
  });

  // What this project still owes somebody, for the exceptions drawn into the transcript at the
  // moment each happened (`exceptionCardRows` below, `ItemAsCard`). The same read the project page
  // and the coordinator's other cards use, and polled with the merges above: a conversation that is
  // open is where somebody watches their own exception arrive and clear.
  const openItems = useQuery({
    ...projectOpenItemsQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && !selectedTrashed,
    refetchInterval: streamPoll(20_000),
  });

  // Live Agent-First Landing candidate for Coordinator chat: used for the unanchored live tail
  // fallback when a candidate was submitted via CLI/REST or lives >30 turns up in unloaded
  // scrollback, and deduplicated against candidate IDs (and catchUpFromId ancestors) claimed by
  // mounted `landing_submit_candidate` tool calls.
  const coordinatedActiveLandings = useQuery({
    ...projectActiveLandingsQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && !selectedTrashed,
    refetchIntervalInBackground: false,
    refetchInterval: (q) => activeLandingsPollInterval(
      (projectsQ.data ?? []).find((p) => p.id === coordinatedProjectId)?.integration,
      q.state.data,
    ),
  });
  const [claimedLineageIds, setClaimedLineageIds] = useState<ReadonlySet<string>>(() => new Set());
  useEffect(() => {
    setClaimedLineageIds(new Set());
  }, [selectedId]);
  const handleClaimLandingCandidate = useCallback((candidateId: string) => {
    setClaimedLineageIds((prev) => (prev.has(candidateId) ? prev : new Set([...prev, candidateId])));
  }, []);
  const mountedCandidateIds = useMemo(
    () => mountedLandingCandidateIds(transcriptEvents),
    [transcriptEvents],
  );
  const liveActiveCandidate = useMemo(() => {
    if (!coordinatedProjectId || selectedTrashed) return null;
    const fromActive = (coordinatedActiveLandings.data?.candidates ?? []).find(
      (candidate) => !isCandidateTerminal(candidate.state),
    );
    if (fromActive) return fromActive;
    const awaiting = openItems.data?.awaitingLandingCandidate ?? null;
    return awaiting && !isCandidateTerminal(awaiting.state) ? awaiting : null;
  }, [
    coordinatedProjectId,
    selectedTrashed,
    coordinatedActiveLandings.data,
    openItems.data?.awaitingLandingCandidate,
  ]);
  const unanchoredLiveCandidate = useMemo(() => {
    if (!liveActiveCandidate) return null;
    return isActiveCandidateClaimed(liveActiveCandidate, mountedCandidateIds, claimedLineageIds)
      ? null
      : liveActiveCandidate;
  }, [liveActiveCandidate, mountedCandidateIds, claimedLineageIds]);
  const coordinatedHasSealedLandingPolicy =
    coordinatedActiveLandings.data?.landingPolicy?.confirmedAt != null;

  // Which of those rows the pinned strip lists: the ones the evidence card below is drawn for, by
  // the card's own filter over the same read, the project this session coordinates and this
  // session itself (a dispatched task's card names the one conversation it is drawn in). The strip
  // counts and points at those and no others; a row this conversation draws no card for is counted
  // by the conversation that draws it.
  const decisionCards = new Set(
    evidenceDecisionCardRows(
      pendingDecisions.data ?? null,
      selectedSession?.projectId ?? null,
      selectedId,
    ).map(decisionRowKey),
  );

  // The confirmation of the OWNER_CONFIRMED task this session runs, through the key the card below
  // and the task panel read too, so this adds no request. It says whether a run of THIS session is
  // waiting on its owner — the card is drawn and the pinned line points at it — and which decisions
  // answered this session's runs, for their receipts.
  const selectedTaskId: string | null = selectedSession?.taskId ?? null;
  const ownerConfirmation = useQuery({
    ...ownerConfirmationQuery(selectedTaskId ?? ''),
    enabled: Boolean(selectedTaskId) && !selectedTrashed,
  });
  const ownerWaiting = ownerConfirmationWaitingIn(ownerConfirmation.data, selectedId);
  // The send-back the composer completes. It presses the same door the card's own confirm
  // presses, and re-reads the same views after it; it lives here rather than in the card because
  // the press that finishes it happens at the composer, after the card armed it.
  const ownerDecision = useMutation({
    mutationFn: (press: { taskId: string; requestId: string; decision: 'SEND_BACK'; note: string; sendAsWritten?: boolean }) =>
      sendOwnerDecision(press.taskId, press.requestId, press.decision, press.note, undefined, press.sendAsWritten),
    // Said as staleness when that is what the door's code means, for the reason the card gives: a
    // reader told only "it failed" has been told the button is broken. A note the server could not
    // translate is said above the composer instead, with Retry and Send as written (RefusedSendBack).
    onError: (error: Error) => {
      if (answerRefusedUntranslated(error)) return;
      const refusal = ownerDecisionRefusal(error, t);
      message.error(t('sessions.consoleSendBackFailed'), refusal.stale ? refusal.title : error.message);
    },
    onSettled: (_data, _error, press) => refreshOwnerConfirmationViews(qc, press.taskId),
  });
  // The send-back the composer completes from the evidence card's "Chat about this": it presses the
  // same door the card's own confirm presses, from the same session — the door checks that
  // the deciding session is independent of the submission, so it is the session the card is drawn
  // in and not the browser that answers. It re-reads the queue after it, which is where the receipt
  // for this decision comes from. It lives here rather than in the card because the press that
  // finishes it happens at the composer, after the card armed it.
  const evidenceDecision = useMutation({
    mutationFn: (press: {
      sessionId: string;
      decidingSessionId: string;
      taskId: string;
      evidenceRevision: string;
      note: string;
      sendAsWritten?: boolean;
    }) => sendEvidenceDecision(press, press.decidingSessionId, 'SEND_BACK', press.note, press.sendAsWritten),
    // Said as staleness when that is what the door's code means, for the reason the card gives: a
    // reader told only "it failed" has been told the button is broken.
    onError: (error: Error) => {
      if (answerRefusedUntranslated(error)) return;
      const refusal = evidenceDecisionRefusal(error, t);
      message.error(t('sessions.consoleSendBackFailed'), refusal.stale ? refusal.title : error.message);
    },
    onSettled: (_data, _error, press) =>
      qc.invalidateQueries({ queryKey: pendingDecisionsQuery(press.sessionId).queryKey }),
  });
  // A run ending its turn moves this session's row, not the task, so no task event re-reads the
  // confirmation. Re-read it when the row moves, and the card arrives with the report rather than
  // on the card's next poll.
  // The row's review status is in it too: a reviewer that ends, answers or runs out of time moves
  // this row and nothing about the task (contract §5 N5), and the card has to follow the row.
  const selectedRunMoment = `${selectedSession?.runState ?? ''}|${selectedSession?.lastTurnAt ?? ''}|${
    selectedSession?.confirmationUnderReview?.requestId ?? ''}`;
  useEffect(() => {
    if (!selectedTaskId) return;
    void qc.invalidateQueries({ queryKey: ownerConfirmationQuery(selectedTaskId).queryKey });
  }, [qc, selectedTaskId, selectedRunMoment]);

  // When this conversation was created: a record stamped before it is not drawn in it (handoff v2
  // §4), so a new coordinator starts clean rather than with the project's whole history at its head.
  // Open items take no part in this — an open question asked before it still needs an answer.
  const conversationCreatedAt = selectedSession?.createdAt ?? null;
  // The project this conversation coordinates, for the owner's DONE record drawn below at the moment
  // it was recorded. The same key the settlement card reads, so it is one request between them.
  const settlementCoordinator = selectedSession?.projectMembership?.role === undefined
    || selectedSession?.projectMembership?.role === 'COORDINATOR';
  const coordinatedDocument = useQuery({
    ...projectDetailsQuery(coordinatedProjectId ?? ''),
    enabled: Boolean(coordinatedProjectId) && settlementCoordinator && !selectedTrashed,
  });
  // When a `CONFIRMATION` project-start turn is present in this conversation (echoed or queued),
  // its `ProjectStartedCard` folds in the confirmed criteria itself, so we don't draw a second
  // `Decision recorded` start receipt beside it. Later re-confirmations (`startedWith == null`)
  // and conversations without that start turn still draw `AcceptanceConfirmationReceipt`.
  const startHandedOver = useMemo(
    () =>
      coordinatedProjectId
        ? startConfirmationHandedOver(
            transcriptEvents,
            selectedTrashed ? [] : queuedTailEvents.map(({ turn }) => turn),
            coordinatedProjectId,
          )
        : false,
    [coordinatedProjectId, transcriptEvents, queuedTailEvents, selectedTrashed],
  );
  const startConfirmation = useMemo(() => {
    const confirmation = acceptanceConfirmation.data?.confirmation;
    return coordinatedProjectId && confirmation?.startedWith
      ? { projectId: coordinatedProjectId, confirmation }
      : null;
  }, [coordinatedProjectId, acceptanceConfirmation.data]);

  const windowHasMoreOlder = typeof hasOlderNow === 'function' ? hasOlderNow() : false;
  const timelinePlacement = useMemo(
    () =>
      createTimelinePlacementSource({
        markers: streamMarkers,
        markersSupported,
        hasMoreOlder: windowHasMoreOlder,
        detached,
        conversationCreatedAt,
        fallbackEvents: transcriptEvents,
      }),
    [streamMarkers, markersSupported, hasMoreOlder, windowHasMoreOlder, detached, conversationCreatedAt, transcriptEvents],
  );

  // The decisions this conversation has recorded, drawn into the transcript at the server-projected
  // `page.markers` `afterSeq` for each (`EvidenceDecisionReceipt`, `CriteriaDecisionReceipt`,
  // `OwnerDecisionReceipt`, `AcceptanceConfirmationReceipt`), while hydrating mutable state from
  // the control-plane doors. Memoized because `Transcript` is: a fresh array on every render would
  // rebuild the whole conversation with it.
  const decisionReceipts = useMemo(
    () => [
      ...criteriaDecisionReceiptRows(criteriaDecisions.data, timelinePlacement, criteriaReplies, conversationCreatedAt)
        .map((row) => ({
          anchor: row.placement,
          moment: row.settled.decidedAt,
          key: `criteria-receipt:${row.settled.intentId}`,
          element: <CriteriaDecisionReceipt settled={row.settled} reply={row.reply} />,
        })),
      ...(pendingDecisions.data?.decided ?? []).flatMap((decided) => {
        const anchor = placeTimelineMarker(
          timelinePlacement,
          'evidence_decision_receipt',
          `${decided.taskId}@${decided.evidenceRevision}`,
          { at: decided.decidedAt, historical: true },
        );
        return anchor === null
          ? []
          : [{
              anchor,
              moment: decided.decidedAt,
              key: `evidence-receipt:${decisionRowKey(decided)}`,
              element: <EvidenceDecisionReceipt decided={decided} />,
            }];
      }),
      ...ownerDecisionReceiptsIn(ownerConfirmation.data, selectedId).flatMap((decided) => {
        const anchor = placeTimelineMarker(
          timelinePlacement,
          'owner_decision_receipt',
          decided.id,
          { at: decided.decidedAt, historical: true },
        );
        const view = ownerConfirmation.data;
        return anchor === null || !view
          ? []
          : [{
              anchor,
              moment: decided.decidedAt,
              key: `owner-decision-receipt:${decided.id}`,
              element: (
                <OwnerDecisionReceipt
                  view={view}
                  decided={decided}
                  // Offered where the review that came in later found problems, once the task has
                  // settled — the task panel's own Reopen task (contract §9 L4).
                  reopen={<OwnerConfirmationReopen taskId={view.taskId} projectId={view.projectId} status={view.status} />}
                />
              ),
            }];
      }),
      // A report its reviewer sent back to the run: the card it was is drawn as the record it
      // became, at the moment it was sent back (contract §8 B6).
      ...reviewerReturnsIn(ownerConfirmation.data, selectedId).flatMap((returned) => {
        const at = returned.review.returned?.recordedAt;
        const anchor = at
          ? placeTimelineMarker(timelinePlacement, 'reviewer_return', returned.requestId, { at, historical: true })
          : null;
        return anchor === null || !at || !ownerConfirmation.data
          ? []
          : [{
              anchor,
              moment: at,
              key: `owner-confirmation-returned:${returned.requestId}`,
              element: <ReviewerReturnRecord view={ownerConfirmation.data} returned={returned} />,
            }];
      }),
      // The set somebody signed for this project, placed by its server-projected marker. This one is
      // the settlement card's record and not its question: held by the card, it sat at the BOTTOM of
      // the pane for the life of the project — under every later message, in conversations started
      // long after, and after the project was done — which is where the questions that are open NOW
      // belong.
      ...[acceptanceConfirmation.data?.confirmation].flatMap((confirmation) => {
        if (!confirmation) return [];
        if (confirmation.startedWith && startHandedOver) return [];
        const anchor = placeAcceptanceConfirmationMarker(
          timelinePlacement,
          confirmation.confirmedAt,
          conversationCreatedAt,
        );
        return anchor === null
          ? []
          : [{
              anchor,
              moment: confirmation.confirmedAt,
              key: `acceptance-receipt:${confirmation.confirmedAt}`,
              element: (
                <AcceptanceConfirmationReceipt confirmation={confirmation} />
              ),
            }];
      }),
      // The owner's DONE, placed by its server-projected `project_done_receipt` marker.
      ...[coordinatedDocument.data as { status?: string; doneBy?: string | null; doneAt?: string | null } | undefined].flatMap((doc) => {
        if (!coordinatedProjectId || doc?.status !== 'DONE' || doc.doneBy !== 'OWNER' || !doc.doneAt) return [];
        const anchor = placeTimelineMarker(
          timelinePlacement,
          'project_done_receipt',
          coordinatedProjectId,
          { at: doc.doneAt, historical: true },
        );
        return anchor === null
          ? []
          : [{
              anchor,
              moment: doc.doneAt,
              key: `project-done-receipt:${coordinatedProjectId}`,
              element: <SessionProjectSettlementCard placement="record" projectId={coordinatedProjectId} />,
            }];
      }),
      // And the merges this project has made, each placed by its server-projected `promotion_receipt`
      // marker. The strip draws only the candidate that is asking NOW (`drawRecords={false}` below).
      ...(mergedPromotions.data ?? []).flatMap((promotion) => {
        // A candidate with no `merged` is not a record: no moment, so nothing to place.
        const mergedAt = promotionRecordMoment(promotion);
        if (mergedAt === null) return [];
        const anchor = placeTimelineMarker(
          timelinePlacement,
          'promotion_receipt',
          promotion.promotionId,
          { at: mergedAt, historical: true },
        );
        return anchor === null
          ? []
          : [{
              anchor,
              moment: mergedAt,
              key: `promotion-receipt:${promotion.promotionId}`,
              element: <ProjectPromotionReceipt promotion={promotion} asLine />,
            }];
      }),
    ],
    [
      acceptanceConfirmation.data,
      conversationCreatedAt,
      coordinatedDocument.data,
      coordinatedProjectId,
      criteriaDecisions.data,
      criteriaReplies,
      mergedPromotions.data,
      pendingDecisions.data,
      ownerConfirmation.data,
      selectedId,
      startHandedOver,
      timelinePlacement,
    ],
  );

  // "Chat about this" on the exception cards and the blocked-merge card (`lib/coordinatorChat`): the
  // next send is an ordinary turn to this conversation, with the card's facts — the project, the
  // item, what failed and where its handling stands — carried in front of the reader's sentence. It
  // presses no door: the coordinator reads it and acts with the doors it has, and the card's own
  // presses stay where they were.
  const chatProjectTitle = selectedSession?.projectTitle ?? null;
  // The project's main branch, which an item's re-check of the merge into main names: the open-items
  // read its rows come from carries it.
  const chatMain = mainBranchName(openItems.data?.mainBranch);
  // The card's facts as they read at `now`: at the press, for the bar, and again at the send.
  const coordinatorChatContext = useCallback(
    (subject: CoordinatorChatSubject, projectId: string, now: number): string =>
      subject.kind === 'item'
        ? openItemChatContext({ projectTitle: chatProjectTitle, projectId, row: subject.row, now, main: chatMain })
        : promotionChatContext({
            projectTitle: chatProjectTitle,
            projectId,
            promotion: subject.promotion,
            item: subject.item,
            now,
          }),
    [chatMain, chatProjectTitle],
  );
  const startCoordinatorChat = useCallback(
    (subject: CoordinatorChatSubject) => {
      if (!coordinatedProjectId) return;
      setReplyTo({
        target: { kind: 'coordinatorChat', projectId: coordinatedProjectId, about: chatAboutOf(subject) },
        banner:
          subject.kind === 'item'
            ? openItemChatBanner(subject.row)
            : promotionChatBanner(subject.promotion),
        placeholder: COORDINATOR_CHAT_PLACEHOLDER,
        context: coordinatorChatContext(subject, coordinatedProjectId, Date.now()),
      });
      setTimeout(() => taRef.current?.focus(), 0);
    },
    [coordinatedProjectId, coordinatorChatContext],
  );
  // The press itself, as the cards drawn in this conversation make it: armed here when this IS the
  // project's coordinator conversation — the one the read names for the item — and otherwise taken
  // to that one (an earlier coordinator of the same project, say, still draws the project's cards),
  // which arms its own composer on arrival.
  const chatAboutThis = useCallback(
    (subject: CoordinatorChatSubject) => {
      const item = subject.kind === 'item' ? subject.row : subject.item;
      const coordinator = item ? itemChat(item).sessionId : null;
      if (coordinator && routeId(coordinator) !== selectedId) {
        navigate(coordinatorChatPath(coordinator, subject));
        return;
      }
      startCoordinatorChat(subject);
    },
    [navigate, selectedId, startCoordinatorChat],
  );

  // The project's main branch, which a card's rerun of a merge check names: the two promotion reads
  // above carry it — the candidate on offer, else the newest merge.
  const coordinatedMain = mainBranchName(
    currentPromotion.data?.upstreamRef ?? mergedPromotions.data?.[0]?.upstreamRef,
  );

  // The owner’s exceptions, drawn into the transcript at the moment each
  // became the owner's (`exceptionCardRows`) instead of as a block under it — where a card that
  // happened thirty-four minutes ago sat under the newest message saying `waiting 34m`, which is
  // two different stories about when it happened. The moment is the item's own (`escalatedAt`, else
  // `waitingSince`), read off the same fields the card's heading counts its wait from, and placed by
  // the same rule the records above are (`decisionReceiptAnchor`); both native clients do the same
  // (`DeliveryAnchor.exception`), so no end can disagree about where one exception goes.
  //
  // `dataUpdatedAt` is in the deps because the cards count their wait from NOW: an element built
  // once and kept would freeze "waiting 2h" at the moment it was built, and react-query's structural
  // sharing means an unchanged poll leaves `data` the same object. A poll that changed nothing still
  // moves `dataUpdatedAt`, which is exactly the tick these labels need.
  const exceptionCards = useMemo(
    () =>
      exceptionCardRows(openItems.data, timelinePlacement, conversationCreatedAt).flatMap(({ row, anchor }) => {
        if (anchor === null || !coordinatedProjectId) return [];
        return [{
          anchor,
          moment: row.escalatedAt ?? row.waitingSince,
          live: isOwnerExceptionCard(row),
          key: `open-item:${row.itemId}`,
          needsReader: true,
          element: (
            <ItemAsCard
              projectId={coordinatedProjectId}
              row={row}
              now={Date.now()}
              currentPromotionId={currentPromotion.data?.promotionId ?? null}
              onChat={chatAboutThis}
              main={coordinatedMain} />
          ),
        }];
      }),
    [
      chatAboutThis,
      conversationCreatedAt,
      coordinatedMain,
      coordinatedProjectId,
      currentPromotion.data?.promotionId,
      openItems.data,
      openItems.dataUpdatedAt,
      timelinePlacement,
    ],
  );

  // Which of those cards the owner answers by pressing — an exception that became theirs, the pause
  // only they can lift — for the pinned line to point at: drawn among the messages rather than at the
  // foot, one of these that scrolled away (or lies in an earlier unloaded page) still has `DecisionRail`
  // pointing at it, opening via `?around=open_item:<itemId>` when pressed outside the loaded window.
  const ownerExceptionRows = useMemo(
    () =>
      coordinatedProjectId
        ? [
            ...ownerExceptionRowsOf(openItems.data).filter((row) => isOwnerExceptionCard(row)),
            // Synthesized Agent-First `AWAITING_OWNER` landing candidate rows from `openItems.needsYou`,
            // wired to DecisionRail so pressing Review/Approve scrolls straight to `[data-owner-item-id]`.
            ...(openItems.data?.needsYou ?? []).filter(
              (row) => row.kind === 'PROMOTION_APPROVAL' && Boolean(row.landingCandidateId) && !row.outcome,
            ),
          ]
        : [],
    [coordinatedProjectId, openItems.data],
  );
  // Which side of the reader each sits on is measured on scroll, and a card can arrive or go on its
  // read's own clock without the conversation moving — so a change in which cards there are is a
  // reason to measure again.
  const ownerExceptionIds = ownerExceptionRows.map((row) => row.itemId).join(' ');
  useEffect(() => {
    measure();
  }, [ownerExceptionIds, measure]);

  // The candidate a check blocked, drawn at the moment it was blocked instead of at the bottom of
  // this pane — where it sat, under every later message, for as long as the block stood, and in a
  // conversation started long afterwards; the owner's report, 2026-09-24 (`promotionRecordMoment`
  // is the rule, and the strip that used to hold it now draws only what is asking or under way).
  //
  // A BLOCKED candidate is still LIVE — the row says who is on it and for how long — so unlike the
  // records above this element is rebuilt on every poll, which is why `dataUpdatedAt` is in the
  // deps (`exceptionCards` carries the same note). Its `project` is null because the blocked card
  // draws no row off the project document: what it says is read from the candidate and the item.
  const blockedPromotionCard = useMemo(() => {
    const current = currentPromotion.data;
    if (!coordinatedProjectId || !current || current.state !== 'BLOCKED') return [];
    // Null for a stamp this build cannot read, which the strip then keeps drawing (the rule and the
    // fallback are both `promotionRecordMoment`'s).
    const blockedAt = promotionRecordMoment(current);
    if (blockedAt === null) return [];
    const anchor = placeTimelineMarker(
      timelinePlacement,
      'promotion_blocked',
      current.promotionId,
      { at: blockedAt, historical: true },
    );
    if (anchor === null) return [];
    return [{
      anchor,
      moment: blockedAt,
      key: `promotion-blocked:${current.promotionId}`,
      needsReader: true,
      element: (
        <ProjectPromotionCard
          projectId={coordinatedProjectId}
          promotion={current}
          item={promotionItem(openItems.data, current.promotionId)}
          project={null}
          now={Date.now()}
          onChat={chatAboutThis}
          asLine
        />
      ),
    }];
  }, [
    chatAboutThis,
    coordinatedProjectId,
    currentPromotion.data,
    currentPromotion.dataUpdatedAt,
    openItems.data,
    timelinePlacement,
  ]);

  // The coordinator's questions that have ended — answered, here or at another end, or withdrawn —
  // each drawn as the record it became at the moment it ended (§5.2 R10, R12), placed by the rule
  // every record above is (`decisionReceiptAnchor`). The question's own card, below the transcript,
  // goes when the read drops it from `needsYou`, in the same poll that brings the record. The
  // native clients do the same (`CoordinatorQuestions.receipts`).
  //
  // Except an answer a turn of this conversation hands to the coordinator: that turn draws the
  // question's card itself, where the coordinator was told (OwnerAnswerLine, from the records below),
  // so the card is drawn once — not again at the moment it was answered.
  const answeredQuestions = useMemo(
    () => new Map((openItems.data?.closedQuestions ?? []).map((record) => [answeredItemKey(record.itemId), record])),
    [openItems.data],
  );
  const handedOver = useMemo(
    () => answersHandedOver(transcriptEvents, selectedTrashed ? [] : queuedTailEvents.map(({ turn }) => turn)),
    [transcriptEvents, queuedTailEvents, selectedTrashed],
  );
  const questionRecords = useMemo(
    () =>
      coordinatedProjectId
        ? closedQuestionRows(openItems.data, timelinePlacement, conversationCreatedAt)
            .filter(({ record }) => !handedOver.has(answeredItemKey(record.itemId)))
            .map(({ record, placement }) => ({
              anchor: placement,
              moment: record.resolvedAt,
              key: `question-record:${record.itemId}`,
              element: <AnsweredQuestionCard record={record} />,
            }))
        : [],
    [conversationCreatedAt, coordinatedProjectId, openItems.data, timelinePlacement, handedOver],
  );

  // What this session has asked the owner to do, where it asked. Its Chat about this arms the
  // composer: the next send is an ordinary turn to this session with the request named in front of
  // it, and the card stays, its own buttons still the ways out.
  const startOwnerRequestChat = useCallback((request: OwnerRequest): void => {
    setReplyTo({
      target: { kind: 'ownerRequest', requestId: request.id },
      banner: OWNER_REQUEST_CHAT_PREFIX + request.title,
      placeholder: OWNER_REQUEST_CHAT_PLACEHOLDER,
      context: ownerRequestChatContext(request),
    });
    setTimeout(() => taRef.current?.focus(), 0);
  }, []);
  // The main checkout's "Ask the agent" arms the composer the same way: its prompt rides in front of
  // whatever is typed, and its card keeps its own buttons.
  const startMainCheckoutAsk = useCallback((ask: MainCheckoutAsk): void => {
    setReplyTo({
      target: { kind: 'mainCheckout' },
      banner: ask.banner,
      placeholder: mainCheckoutAskPlaceholder(t),
      context: ask.prompt,
    });
    setTimeout(() => taRef.current?.focus(), 0);
  }, [t]);
  const ownerRequestCards = useSessionOwnerRequestInserts(
    selectedTrashed ? null : selectedId,
    timelinePlacement,
    startOwnerRequestChat,
  );
  // The same requests still waiting on their cards, for the pinned strip to point at.
  const ownerRequestPointers = useSessionOwnerRequestPointers(selectedTrashed ? null : selectedId);

  // A scheduled task's run: its schedule and run (crumb, strip, report), and the cards and change lines a session put
  // up, each where it happened (docs/mocks/scheduled-tasks/web/02-board.png).
  const isScheduleRun = detailForSelected?.runSource === 'SCHEDULE';
  // One read of the conversation's schedule cards serves the cards, the change records and a run's strip and report.
  const scheduleCards = useSessionScheduleCards(selectedTrashed ? null : selectedId);
  const scheduleRun = useScheduleRunOfSession(isScheduleRun && !selectedTrashed ? selectedId : null, scheduleCards);
  const scheduleInserts = useSessionScheduleInserts(
    selectedTrashed ? null : selectedId,
    scheduleCards,
    timelinePlacement,
    scheduleRun,
    { runner: runnerShownName, engine: ENGINE_CLI_NAMES[selectedEngine] },
  );
  // A run that did not get under way in this session (board scheduled-run-not-started ②③④, owner's B1): its card
  // says what happened to the run and holds the doors, in place of the composer and the notes about this session.
  const scheduleRunCard = Boolean(scheduleRun?.card);

  // Cross-project requests into the project this conversation coordinates, one decision card per
  // batch, drawn where the batch was first asked (board docs/mocks/handoff-in-chat). The batches
  // still waiting are counted by the pinned strip beside the criteria proposals.
  const crossingCards = useCrossingDecisionCards(
    selectedTrashed ? null : selectedId,
    selectedTrashed ? null : coordinatedProjectId,
    timelinePlacement,
    taskMoveSignal(selectedSession as { taskMoves?: Array<{ handoffIds?: string[] }> } | null),
    conversationCreatedAt,
  );

  // The mode this session's engine is actually running in, as the server recorded it, and how it came to be:
  // each change drawn where it happened, with who or what made it (docs/mocks/permission-mode-actual, B1).
  // Only a live session runs in one; an ended one's capsule shows the mode its next start runs in, so no line
  // of it is the reason for a gap.
  // The runner's newest correction event loaded says it too, with the line it carries: no later read is waited for.
  const liveModeEvent = useMemo(() => liveRecordedMode(transcriptEvents), [transcriptEvents]);
  const recordedPermissionMode = live
    ? newerRecordedMode(selected as RecordedMode | null, detailForSelected, liveModeEvent)
    : null;
  // A pick of this tab on its way to the engine: none of its lines is drawn as the claim behind a gap. The capsule
  // draws again when its window ends (useModeCapsule), and these lines with it.
  const modePickPending = ownerPickPending(modePickedAt?.sessionId === selectedId ? modePickedAt.at : null, Date.now());
  // The detail's newest changes, and the older ones projected directly from `page.markers` (with
  // `/permission-mode-changes` retained only as a fallback when talking to an older server).
  const permissionModeChanges = usePermissionModeChangeHistory(selectedTrashed ? null : selectedId, detailForSelected, {
    oldestEventTs: transcriptEvents[0]?.ts,
    reachesStart: transcriptEvents.length > 0 && !hasOlderNow(),
    markers: streamMarkers,
    markersSupported,
  });
  // A correction Claude refused is a system event of the conversation, not a mode change: read off the events loaded.
  const permissionModeRefusals = useMemo(() => modeCorrectionRefusals(transcriptEvents), [transcriptEvents]);
  // The list row learns of a new mode before the detail, whose changes the lines are read from: read it again.
  const rowModeAt = (selected as RecordedMode | null)?.actualPermissionModeAt ?? null;
  const detailModeAt = detailForSelected?.actualPermissionModeAt ?? null;
  const detailLoaded = !!detailForSelected;
  useEffect(() => {
    if (!selectedId || !detailLoaded || !rowModeAt) return;
    if (Date.parse(detailModeAt ?? '') >= Date.parse(rowModeAt)) return;
    void qc.invalidateQueries({ queryKey: ['session', selectedId], exact: true });
  }, [qc, selectedId, detailLoaded, rowModeAt, detailModeAt]);
  const lineModelLabel =
    (shownProviderCapabilitiesResolved
      ? modelOptionsFor(shownEngine, shownProvider, runner.modelCatalog, configuredProviders).find(
          (option) => option.value === effectiveSelectedModel,
        )?.label
      : undefined) ?? (shownEngine === AgentProvider.CLAUDE ? claudeModelName(effectiveSelectedModel) : effectiveSelectedModel);
  const lineModelHasAuto =
    !shownProviderCapabilitiesResolved ||
    supportsAuto(effectiveSelectedModel, shownEngine, shownProvider, configuredProviders, runner.modelCatalog);
  const permissionModeInserts = useMemo(
    () =>
      !selectedId || selectedTrashed || !permissionModeChanges
        ? []
        : modeChangeInserts(
            permissionModeChanges,
            {
              intent: effectivePermissionMode,
              actual: recordedPermissionMode,
              engine: shownEngine,
              modelHasAuto: lineModelHasAuto,
              modelLabel: lineModelLabel,
              runsAsRoot: runner.runsAsRoot,
              scheduled: isScheduleRun,
              refusals: permissionModeRefusals,
              pickPending: modePickPending,
            },
            timelinePlacement,
            { t, segments },
          ),
    [
      t,
      segments,
      effectivePermissionMode,
      modePickPending,
      permissionModeRefusals,
      isScheduleRun,
      lineModelHasAuto,
      lineModelLabel,
      permissionModeChanges,
      recordedPermissionMode,
      runner.runsAsRoot,
      selectedId,
      selectedTrashed,
      shownEngine,
      timelinePlacement,
    ],
  );

  // A session whose opening message names no feedback report may still have been started from one, before messages did.
  const openingMessage = hasMoreOlder ? undefined : transcriptEvents.find((event) => event.type === 'user');
  const openingNamesNoReport = !!openingMessage && !JSON.stringify(openingMessage.payload).includes('](orbit-feedback:');
  // A new session that started on a later machine because the first was full: one quiet line under its first
  // message (board workspace-overflow-reasons ③). Only once that message is loaded.
  const movedStory = placementStory?.kind === 'moved' ? placementStory : null;
  const firstUserSeq = movedStory && !hasMoreOlder ? transcriptEvents.find((event) => event.type === 'user')?.seq : undefined;
  const movedInserts = useMemo(
    () => movedStory && firstUserSeq !== undefined && selectedSession?.createdAt
      ? [{
          anchor: firstUserSeq,
          moment: selectedSession.createdAt,
          key: `moved-machine:${selectedId}`,
          element: <MovedMachineLine story={movedStory} machine={runnerShownName} />,
        }]
      : [],
    [movedStory, firstUserSeq, selectedSession?.createdAt, selectedId, runnerShownName],
  );
  // One array for the transcript, memoized: a fresh array on every render would rebuild the whole
  // conversation with it (`Transcript` memoizes on this prop).
  const transcriptInserts = useMemo(
    () => [...movedInserts, ...decisionReceipts, ...questionRecords, ...ownerRequestCards, ...scheduleInserts, ...crossingCards.inserts, ...blockedPromotionCard, ...exceptionCards, ...permissionModeInserts],
    [movedInserts, decisionReceipts, questionRecords, ownerRequestCards, scheduleInserts, crossingCards.inserts, blockedPromotionCard, exceptionCards, permissionModeInserts],
  );

  // Follow `/sessions/<id>?item=<itemId>` once the open-item insert has been rendered, or open the
  // detached window around `open_item:<itemId>` when the item sits in an unloaded earlier page.
  useEffect(() => {
    if (!selectedId || !itemAt) {
      followedItemRef.current = null;
      aroundItemRequestedRef.current = null;
      return;
    }
    const key = `${selectedId} ${itemAt}`;
    if (followedItemRef.current === key) return;
    const revealLocal = () =>
      revealOwnerItemCard(itemAt, scrollRef.current ?? document) || revealQuestionCard(itemAt);
    const frame = requestAnimationFrame(() => {
      if (revealLocal()) {
        followedItemRef.current = key;
        return;
      }
      if (
        seeding
        || eventsSessionId !== selectedId
        || !(windowHasMoreOlder || detached)
        || aroundItemRequestedRef.current === key
      ) {
        return;
      }
      const isOpenQuestion = (openItems.data?.needsYou ?? []).some(
        (row) => row.itemId === itemAt && row.kind === 'COORDINATOR_QUESTION',
      );
      if (isOpenQuestion) return;
      const matchingException = ownerExceptionRows.find((row) => row.itemId === itemAt);
      const matchingOwnerReq = ownerRequestPointers.find((req) => req.id === itemAt);
      const matchingScheduleCard = scheduleCards?.cards.find((card) => card.id === itemAt);
      const knownInDoors = Boolean(
        matchingException
        || matchingOwnerReq
        || matchingScheduleCard
        || (openItems.data?.settled ?? []).some((row) => row.itemId === itemAt)
        || (openItems.data?.needsYou ?? []).some((row) => row.itemId === itemAt),
      );
      if (!knownInDoors && (Boolean(coordinatedProjectId) && openItems.isLoading)) {
        return;
      }
      aroundItemRequestedRef.current = key;
      const aroundTarget = matchingException
        ? exceptionAroundTarget(matchingException)
        : matchingOwnerReq
          ? canonicalTimelineMarkerId('owner_request', matchingOwnerReq.id)
          : matchingScheduleCard
            ? canonicalTimelineMarkerId('schedule_card', matchingScheduleCard.id)
            : canonicalTimelineMarkerId('open_item', itemAt);
      jumpToTimelineTarget(aroundTarget, () => {
        const ok = revealLocal();
        if (ok) followedItemRef.current = key;
        return ok;
      });
    });
    return () => cancelAnimationFrame(frame);
  }, [
    selectedId,
    itemAt,
    transcriptInserts,
    ownerExceptionIds,
    seeding,
    eventsSessionId,
    windowHasMoreOlder,
    detached,
    openItems.data,
    openItems.isLoading,
    coordinatedProjectId,
    ownerExceptionRows,
    ownerRequestPointers,
    scheduleCards,
    jumpToTimelineTarget,
  ]);

  // Whether the settlement card below is on screen and still a question, as the card reports it:
  // delivered and put down are the card's own state, so the strip is told rather than left to work
  // out a second answer. Kept with the conversation it was reported in, because this view outlives
  // navigation and the conversation just left must not answer for the next one.
  const [openSettlementIn, setOpenSettlementIn] = useState<{
    sessionId: string;
    question: SettlementQuestion;
  } | null>(null);
  const reportSettlementQuestion = useCallback(
    (question: SettlementQuestion | null) => {
      if (!selectedId) return;
      setOpenSettlementIn((current) =>
        question
          ? { sessionId: selectedId, question }
          : current?.sessionId === selectedId ? null : current,
      );
    },
    [selectedId],
  );
  // Arriving from the project page's "Review" on a request to start (`?intent=start-project`): once
  // this conversation's start card is on screen it is scrolled to and marked, as the pinned strip's
  // press does, and the intent goes, so a refresh does not scroll there again.
  const startIntent = Boolean(selectedId) && searchParams.get('intent') === START_PROJECT_INTENT;
  const startCardShown = openSettlementIn?.sessionId === selectedId && openSettlementIn?.question === 'START';
  useEffect(() => {
    if (!startIntent || !startCardShown || !revealSettlementCard()) return;
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('intent');
        return next;
      },
      { replace: true },
    );
  }, [startIntent, startCardShown, setSearchParams]);
  // Arriving from a "Chat about this" pressed outside this conversation (`?intent=chat-about` with
  // the item or the candidate, `coordinatorChatPath`): once this conversation has read what the
  // chat is about, its composer is armed exactly as the card's own press would arm it, the card is
  // brought into view, and the intent goes, so a refresh does not arm it again. A subject that has
  // left the read since the press — or a candidate no longer blocked — is said rather than armed
  // about (`chatSubjectIn`).
  const chatIntent = selectedId ? chatIntentOf(searchParams) : null;
  const chatIntentItem = chatIntent && 'itemId' in chatIntent ? chatIntent.itemId : null;
  const chatIntentPromotion = chatIntent && 'promotionId' in chatIntent ? chatIntent.promotionId : null;
  // Where an arrival's chat is about, until its card is on screen to be brought into view: the cards
  // are drawn at moments of the transcript (`exceptionCardRows`), which lands after the reads do.
  const [chatReveal, setChatReveal] = useState<{ sessionId: string; about: ChatAbout } | null>(
    null,
  );
  // A session opened from a project row whose line says it is waiting on you (owner 2026-11-14,
  // docs/mocks/project-row-opens-waiting): it opens at the TOP of its waiting card rather than at
  // the transcript's end, once. Any other way of opening a session leaves this null.
  const [waitingReveal, setWaitingReveal] = useState<string | null>(null);
  useEffect(() => {
    if (!chatIntentItem && !chatIntentPromotion) return;
    const read = openItems.data;
    if (!read) return;
    // `undefined` is a read on its way; `null` is a project with no candidate on offer.
    if (chatIntentPromotion && currentPromotion.data === undefined) return;
    const subject = chatSubjectIn(
      chatIntentItem ? { itemId: chatIntentItem } : { promotionId: chatIntentPromotion! },
      read,
      currentPromotion.data,
    );
    setSearchParams(
      (current) => {
        const next = new URLSearchParams(current);
        next.delete('intent');
        next.delete('item');
        next.delete('promotion');
        return next;
      },
      { replace: true },
    );
    if (!subject) {
      message.info(CHAT_SUBJECT_GONE);
      return;
    }
    startCoordinatorChat(subject);
    if (selectedId) setChatReveal({ sessionId: selectedId, about: chatAboutOf(subject) });
  }, [
    chatIntentItem,
    chatIntentPromotion,
    currentPromotion.data,
    message,
    openItems.data,
    selectedId,
    setSearchParams,
    startCoordinatorChat,
  ]);
  // The arrival's card, once it is drawn and the transcript under it has landed. The card sits above
  // the newest message, and a transcript still pinned to its tail follows every row that lands —
  // which carried the reader straight back down past it — so the pin is let go first, as a reader
  // scrolling up to it would. The jump is instant: a smooth one is still near the tail when the
  // first scroll is measured, which pins the transcript again, and the next resize (the reply bar
  // this arrival just armed) snaps it back down.
  useEffect(() => {
    if (!chatReveal || chatReveal.sessionId !== selectedId || seeding) return;
    const { about } = chatReveal;
    const card = 'itemId' in about
      ? document.querySelector<HTMLElement>(`[data-open-item="${about.itemId}"]`)
        ?? document.getElementById(`question-${about.itemId}`)
      : document.getElementById(`promotion-${about.promotionId}`);
    if (!card) {
      const aroundKey = `${selectedId} ${'itemId' in about ? `item:${about.itemId}` : `promotion:${about.promotionId}`}`;
      const doorsReady = 'itemId' in about
        ? Boolean(openItems.data)
        : currentPromotion.data !== undefined;
      if (
        doorsReady
        && eventsSessionId === selectedId
        && (windowHasMoreOlder || detached)
        && aroundChatRequestedRef.current !== aroundKey
      ) {
        aroundChatRequestedRef.current = aroundKey;
        streamOpenAround(
          'itemId' in about
            ? canonicalTimelineMarkerId('open_item', about.itemId)
            : canonicalTimelineMarkerId('promotion_blocked', about.promotionId),
        );
      }
      return;
    }
    atBottomRef.current = false;
    setAtBottom(false);
    if (card.dataset.openItem !== undefined) revealOpenItemCard(card.dataset.openItem, document, 'auto');
    else card.scrollIntoView?.({ block: 'center' });
    // Centred, as it was revealed, and held there while the rest of the conversation lands.
    holdLanding(card, (view, box, scroller) => box.top - view.top - (scroller.clientHeight - box.height) / 2);
    setChatReveal(null);
  }, [
    chatReveal,
    currentPromotion.data,
    detached,
    eventsSessionId,
    openItems.data,
    seeding,
    selectedId,
    streamOpenAround,
    transcriptEvents,
    transcriptInserts,
    windowHasMoreOlder,
    holdLanding,
  ]);
  // The waiting card a project row opened this session for: its header and title brought to the top
  // of the transcript, below the pinned bar, with the tail pin let go first as above. A card not drawn
  // yet (its read still on the way) leaves the request standing for the next render.
  useEffect(() => {
    if (!waitingReveal || waitingReveal !== selectedId || seeding || eventsSessionId !== selectedId) return;
    const root = scrollRef.current;
    const card = root?.querySelector<HTMLElement>(WAITING_CARD_SELECTOR);
    // Not before this session's own transcript is drawn under it, in a pane that has its size.
    const view = root?.getBoundingClientRect();
    if (!root || !card || !view?.height) return;
    setWaitingReveal(null);
    atBottomRef.current = false;
    setAtBottom(false);
    holdLanding(card, (view, box) => box.top - view.top - WAITING_CARD_GAP);
    keepLanding();
  }, [waitingReveal, selectedId, seeding, eventsSessionId, transcriptEvents, transcriptInserts, approvals, holdLanding, keepLanding]);
  // A request to open at a waiting card that never found one lapses rather than standing.
  useEffect(() => {
    if (!waitingReveal) return;
    const lapse = window.setTimeout(() => setWaitingReveal(null), WAITING_REVEAL_EXPIRES_MS);
    return () => window.clearTimeout(lapse);
  }, [waitingReveal]);
  // Content that lands while a card is held — the rest of the first page, a receipt, a page of older
  // events — is put back before the browser paints, so the card does not visibly jump and return.
  // A reader at the tail is put back too: a receipt whose moment is older than every loaded row is
  // drawn at the head of the window (decisionReceiptAnchor's `head`), and the scroller does not
  // anchor (overflow-anchor: none), so that insert would carry the reader back up into old history
  // with the newest message below the fold and the jump button as the only way down. On a reload
  // the cached transcript is pinned before the decisions read lands, so nothing else re-follows it.
  useLayoutEffect(() => {
    if (keepLanding()) return;
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTo({ top: el.scrollHeight });
  }, [transcriptEvents, transcriptInserts, approvals, keepLanding]);
  // The start card's "View tasks": the tasks this conversation filed are the strip above the
  // composer, so it is opened there rather than navigating away from the card being read. The same
  // read the strip is drawn from says whether there is one; without it the card links to the
  // project instead.
  const [createdTasksOpenRequest, setCreatedTasksOpenRequest] = useState(0);
  const viewCreatedTasks = useCallback(() => setCreatedTasksOpenRequest((n) => n + 1), []);
  const createdTasks = useQuery({
    ...sessionCreatedTasksQuery(selectedId ?? ''),
    enabled: Boolean(selectedId) && !selectedTrashed,
  });

  // A cold open shows its conversation once, whole (useRevealHeld): its rows are laid out hidden
  // behind the skeleton until the window has settled and what draws around it has come — every card
  // a first read is still coming for (the Tasks strip, schedule cards, a coordinator's open items,
  // landing and decision cards), the strips above the composer, and the pictures in its rows.
  const firstReadsInFlight = useFirstReadsInFlight();
  const loadsInFlight = useLoadsInFlight();

  // Complete a `DecisionRail` or `?item=` `?around=` jump as soon as the target card mounts, or
  // bring a linked record/marker (`?at=`) into view and flash it once its row has rendered.
  useEffect(() => {
    if (pendingAroundRevealRef.current && pendingAroundRevealRef.current.sessionId === selectedId) {
      if (pendingAroundRevealRef.current.reveal()) {
        pendingAroundRevealRef.current = null;
        pendingRecordRef.current = null;
        return;
      }
      if (firstReadsInFlight) return;
    }
    const pending = pendingRecordRef.current;
    const root = scrollRef.current;
    if (!pending || !root || pending.sessionId !== selectedId) return;
    let row: HTMLElement | null = null;
    if (pending.anchor?.kind === 'marker' && pending.anchor.id) {
      const escaped = typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(pending.anchor.id)
        : pending.anchor.id;
      row = root.querySelector<HTMLElement>(`[data-timeline-marker="${escaped}"]`);
      const parsed = row ? null : parseTimelineMarkerId(pending.anchor.id);
      if (parsed) {
        switch (parsed.kind) {
          case 'open_item':
            row = findOwnerItemCard(parsed.refId, root);
            break;
          case 'owner_request':
            row = document.getElementById(`owner-request-${parsed.refId}`);
            break;
          case 'schedule_card':
            row = document.getElementById(`schedule-card-${parsed.refId}`);
            break;
          case 'crossing_batch':
            row = document.getElementById(parsed.refId)
              ?? root.querySelector<HTMLElement>(`[data-crossing-batch="${parsed.refId}"]`);
            break;
          case 'promotion_blocked':
            row = document.getElementById(`promotion-${parsed.refId}`);
            break;
          case 'promotion_receipt':
            row = document.getElementById(`promotion-receipt-${parsed.refId}`);
            break;
          case 'closed_question':
            row = document.getElementById(`question-record-${parsed.refId}`);
            break;
          case 'permission_mode_change':
            row = root.querySelector<HTMLElement>(`[data-mode-change="seq-${parsed.refId}"]`);
            break;
          case 'permission_mode_refusal':
            row = root.querySelector<HTMLElement>(`[data-mode-change="refused|${parsed.refId}"]`);
            break;
          default:
            row = null;
            break;
        }
        if (!row && firstReadsInFlight) return;
      }
    }
    if (!row && pending.seq !== null) {
      row = elementForSeq(root, pending.seq);
    }
    if (!row && pending.anchor?.afterSeq === 'head') {
      row = root.firstElementChild as HTMLElement | null;
    }
    if (!row) return;
    pendingRecordRef.current = null;
    pendingAroundRevealRef.current = null;
    // Held where it lands (landingRef): the rows still arriving around it must not carry it off.
    holdLanding(row, (view, box, scroller) => recordScrollDelta(
      { top: view.top, height: scroller.clientHeight },
      { top: box.top, height: box.height },
    ));
    keepLanding();
    // Restarted, not just added, so a second link to the same row marks it again.
    row.classList.remove('record-flash');
    void row.offsetWidth;
    row.classList.add('record-flash');
    window.setTimeout(() => row.classList.remove('record-flash'), RECORD_FLASH_MS);
  }, [transcriptEvents, transcriptInserts, recordTick, selectedId, firstReadsInFlight, holdLanding, keepLanding]);

  // When a live control-plane door update introduces a timeline marker inside the currently loaded
  // tail window that is not yet in `streamMarkers`, refresh tail `page.markers` once per signature
  // so post-open mutations receive their server `afterSeq` without client-side timestamp joins.
  useEffect(() => {
    if (
      !selectedId
      || selectedTrashed
      || seeding
      || eventsSessionId !== selectedId
      || !markersSupported
      || detached
    ) {
      return;
    }
    if (liveMarkerBaselineRef.current.sessionId !== selectedId) {
      liveMarkerBaselineRef.current = {
        sessionId: selectedId,
        seededAtMs: Date.now(),
        baselineIds: null,
      };
    }
    if (liveMarkerBaselineRef.current.baselineIds === null) {
      if (firstReadsInFlight) return;
      liveMarkerBaselineRef.current.baselineIds = new Set(timelinePlacement.missingTailMarkers.keys());
      liveMarkerBaselineRef.current.seededAtMs = Date.now();
    }
    const sig = missingLiveTailMarkersSignature(
      timelinePlacement,
      liveMarkerBaselineRef.current.baselineIds,
      liveMarkerBaselineRef.current.seededAtMs,
    );
    if (sig) refreshTailMarkers(sig);
  });
  const transcriptLanded = !!selectedId && eventsSessionId === selectedId && !seeding;
  // The strips docked above the composer appear together, and in the same frame as the conversation
  // however it was opened: drawn after it, they took their height from a conversation already read.
  const stripsSessionId = selectedId && !selectedTrashed ? selectedId : null;
  const stripsHeld = useStripsHeld({
    sessionId: stripsSessionId,
    reads: stripsSessionId
      ? [
          sessionQuery(stripsSessionId).queryKey,
          watchesQuery().queryKey,
          sessionBackgroundQuery(stripsSessionId).queryKey,
          sessionCreatedTasksQuery(stripsSessionId).queryKey,
          sessionSandboxesKey(stripsSessionId),
          // The decisions bar, and a coordinator's strip of what its project is waiting on.
          pendingDecisionsQuery(stripsSessionId).queryKey,
          ...(coordinatedProjectId
            ? [projectOpenItemsQuery(coordinatedProjectId).queryKey, pendingCriteriaDecisionsQuery(coordinatedProjectId).queryKey]
            : []),
        ]
      : [],
    ready: !!stripsSessionId && subagentRunsKnown(stripsSessionId),
  });
  const coldHeld = useRevealHeld({
    sessionId: selectedId ?? null,
    seeding: !!selectedId && eventsSessionId === selectedId && seeding,
    landed: transcriptLanded,
    eligible: transcriptEvents.length > 0 && !recordAt && !chatReveal && !waitingReveal,
    pending: settling || stripsHeld || firstReadsInFlight || loadsInFlight,
  });
  const waitsForStrips = useWaitsForStrips({
    sessionId: selectedId ?? null,
    landed: transcriptLanded,
    hasRows: transcriptEvents.length > 0,
    stripsHeld,
  });
  const revealHeld = coldHeld || waitsForStrips;
  const stripsHidden = stripsHeld || revealHeld || (!!stripsSessionId && seeding);
  // They take their height from the conversation: put it back where it stood in the same commit.
  useLayoutEffect(() => {
    if (keepLanding()) return;
    const el = scrollRef.current;
    if (el && atBottomRef.current) el.scrollTo({ top: el.scrollHeight });
  }, [stripsHidden, keepLanding]);
  // A reload on this session holds the boot splash until its messages (or its empty state) are drawn.
  useReportChatOnScreen(transcriptLanded && !revealHeld);
  // What a watch's wake line calls the targets it names (WatchWakeCard), by either spelling of their
  // ids: the title the watch itself carries for each target, else the row this conversation's Tasks
  // card holds for it. Both reads are already on this page for the strips above the composer.
  const wakeTargetName = useCallback(
    (watchId: string, target: { kind: string; id: string }): string | undefined => {
      const watches = Array.isArray(watchesForHeaderQ.data) ? (watchesForHeaderQ.data as WatchView[]) : [];
      const watched = watches
        .find((w) => sameResourceId(w.id, watchId))
        ?.targets.find((t) => sameResourceId(t.targetResourceId, target.id));
      if (watched?.targetTitle) return watched.targetTitle;
      if (target.kind !== 'TASK') return undefined;
      return createdTasks.data?.items.find((row) => sameResourceId(row.id, target.id))?.title;
    },
    [watchesForHeaderQ.data, createdTasks.data],
  );

  // What places a folded Orbit turn under its task in the transcript (OrbitExchangeFold): which
  // task a session runs, from the rows this page already holds, and which tasks a task waits on,
  // from the project's dependency graph — read only once a group of folded turns is opened in a
  // conversation that belongs to a project, and shared with the project page's read.
  const [exchangeTreeWanted, setExchangeTreeWanted] = useState(false);
  const exchangeGraph = useQuery({
    ...projectDependencyGraphQuery(coordinatedProjectId ?? ''),
    enabled: exchangeTreeWanted && Boolean(coordinatedProjectId) && !selectedTrashed,
  });
  const wantExchangeTree = useCallback(() => setExchangeTreeWanted(true), []);
  const exchangeTree = useMemo<ExchangeTree>(() => {
    const graph = upstreamFromGraph(exchangeGraph.data);
    const taskBySession = new Map<string, { id: string; title?: string }>();
    for (const row of sessionsQ.data ?? []) {
      if (typeof row.taskId === 'string' && row.taskId) {
        taskBySession.set(exchangeIdKey(row.id), { id: row.taskId, title: graph.taskTitle(row.taskId) });
      }
    }
    return {
      lookup: {
        taskOfSession: (sessionId) => taskBySession.get(exchangeIdKey(sessionId)) ?? null,
        upstreamOf: graph.upstreamOf,
        taskTitle: graph.taskTitle,
      },
      want: wantExchangeTree,
    };
  }, [exchangeGraph.data, sessionsQ.data, wantExchangeTree]);

  // Allow/deny a pending tool-permission request; optimistically drop it (the
  // approval_resolved SSE also removes it), re-fetching to resync on failure.
  const { decide, untranslated: untranslatedDecisions } = useApprovalDecisions(selectedId, setApprovals);

  // If the question the composer is replying to gets answered another way (the user picks an
  // option, an SSE approval_resolved arrives, or the confirmation is settled on a phone), drop the
  // reply context so the chip can't dangle over a question that's already gone.
  useEffect(() => {
    if (!replyTo) return;
    if (replyTo.target.kind === 'approval') {
      const id = replyTo.target.id;
      if (!approvals.some((a) => a.id === id)) setReplyTo(null);
      return;
    }
    // Nothing answers a plan change another way: no call is pending on it, so there is no question
    // that can go out from under the reader mid-sentence. It stays armed until it is sent or the
    // chip is dismissed. A chat about an item or a blocked merge is the same: a sentence about one
    // that has since moved is still one the coordinator can act on (the native ends keep theirs too).
    // A request talked about is the same: the session that filed it can still read a sentence about
    // it after it was answered on another device.
    if (
      replyTo.target.kind === 'planChange'
      || replyTo.target.kind === 'coordinatorChat'
      || replyTo.target.kind === 'ownerRequest'
      || replyTo.target.kind === 'mainCheckout'
    ) return;
    // An evidence version: the row leaving the pending read is what says it was answered elsewhere
    // or displaced by a newer revision — the two refusals the door gives. Read off the same queue
    // the card is drawn from, and only once that read has come back, for the reason below. A
    // reply stays armed only while its question remains in the read.
    if (replyTo.target.kind === 'evidenceDecision') {
      const read = pendingDecisions.data;
      if (!read) return;
      const address = decisionRowKey(replyTo.target);
      const still = evidenceDecisionCardRows(read, selectedSession?.projectId ?? null, selectedId)
        .some((row) => decisionRowKey(row) === address);
      if (!still) setReplyTo(null);
      return;
    }
    // The same rule read from the other door — but only once the read has actually come back. A
    // read in flight is "this browser cannot say yet", and disarming on it would throw away a
    // reason somebody is in the middle of typing.
    const view = ownerConfirmation.data;
    if (!view) return;
    const { requestId } = replyTo.target;
    const answered = view.decisions.some((d) => d.requestId === requestId);
    if (answered || ownerWaiting?.requestId !== requestId) setReplyTo(null);
  }, [
    approvals,
    replyTo,
    ownerConfirmation.data,
    ownerWaiting,
    pendingDecisions.data,
    selectedSession?.projectId,
  ]);

  const send = useMutation({
    mutationFn: async (
      vars: ComposerSendVars,
    ): Promise<{
      id: string;
      turnId?: string;
      queuedItem?: QueuedTurn;
      created?: boolean;
      revived?: boolean;
      assignedRunnerId?: string | null;
      /** Where the message actually landed, when the server routed it to the run that holds this
       *  session's task (`docs/session-message-routing-contract.md` §2.1). */
      routedToSessionId?: string;
      /** The provider this create actually sent, for the remember-on-the-workspace write-back. */
      provider?: string;
      /** The explicitly picked permission mode, for the same write-back. */
      permissionMode?: string;
      /** The workspace this create made, when it made one. */
      madeWorkspaceId?: string;
      clientTurnId: string;
    }> => {
      const { content, images: imgs, shell } = vars;
      // Undefined: the server places the message (a `!` command always waits for the next turn).
      const intent: SessionTurnIntent | undefined = shell ? 'NEXT_TURN' : vars.intent;
      if (selectedTrashed)
        throw new Error(t('sessions.consoleRestoreBeforeSending'));
      if (selectedMissing) throw new Error(t('sessions.consoleSessionNotFound'));
      if (selected && live && sameSessionSendBlocked)
        throw new Error(sameSessionSendBlockedCopy);
      // Only fully-uploaded images carry an id to reference; onSend blocks while any is
      // still uploading, so this is the complete set. A re-send hands its ids in directly: its
      // files are already on the server and were never staged in this composer.
      const attachmentIds = [
        ...(vars.attachmentIds ?? []),
        ...imgs.map((im) => im.id).filter((x): x is string => !!x),
      ];
      const refById = new Map((vars.attachmentRefs ?? []).map((ref) => [ref.id, ref]));
      const queuedAttachments = [
        ...imgs.flatMap((im) => (im.id ? [{ id: im.id, mimeType: im.mime, ...(im.name ? { name: im.name } : {}) }] : [])),
        ...(vars.attachmentIds ?? []).map((id) => {
          const ref = refById.get(id);
          return { id, mimeType: ref?.mime ?? '', ...(ref?.name ? { name: ref.name } : {}) };
        }),
      ];
      // A pending bubble carries its own key, so its Retry is the same send to the server.
      const operation = vars.clientTurnId
        ? { fingerprint: '', clientTurnId: vars.clientTurnId }
        : logicalSendToken(sendOperationRef.current, {
        sessionId: selected?.id ?? null,
        content,
        attachmentIds: [...attachmentIds].sort(),
        kind: shell ? 'shell' : 'message',
        intent,
        model: vars.model ?? model,
        permissionMode: MODE_TO_PERMISSION[mode],
        effort,
        provider: pendingResumeProvider ?? pickedProvider,
      });
      if (!vars.clientTurnId) sendOperationRef.current = operation;
      // A pending bubble waits SEND_ANSWER_TIMEOUT_MS for the answer, then says Not sent; the request
      // is ended rather than left holding one of the browser's few connections to this server.
      const deadline = vars.pendingKey ? answerDeadline() : null;
      const signal = deadline?.signal;
      try {
        // Continue a live session; revive an ended-but-resumable one (same row, claude
        // --resumes its context); otherwise (no selection, or unresumable) start fresh.
        // New-draft uploads are unscoped and can follow CREATE. Uploads made while viewing an
        // existing session belong to that session, so a terminal CREATE fallback blocks below
        // and keeps the chips visible instead of passing invalid attachment ids or dropping them.
        if (selected && live) {
          if (vars.model) await updateSessionConfig(selected.id, { model: vars.model });
          const res = await sendTurn(
            selected.id,
            content,
            attachmentIds,
            shell ? 'shell' : undefined,
            intent,
            operation.clientTurnId,
            vars.optimized,
            signal,
          );
          // The server decides this under the same Session row lock as enqueue/claim. Missing
          // placement is a protocol error; local idle state is never used to infer delivery.
          const placement = turnPlacementOf(res);
          // The optimistic row carries the refs this send referenced, so withdrawing it before the
          // server snapshot comes round (which is authoritative, and does carry them) still hands the
          // files back to the composer. A re-send knows only the ids it was given; the snapshot fills
          // in what each one is a moment later.
          const queuedItem =
            placement === 'accepted' && !res.translation
              ? undefined
              : {
                  turnId: res.turnId,
                  content,
                  shell,
                  // Held for its translation: on the queue, whatever its place will be once delivered.
                  placement: res.translation ? ('queued' as const) : (placement as 'queued' | 'steer'),
                  ...(res.targetTurnId ? { targetTurnId: res.targetTurnId } : {}),
                  ...(queuedAttachments.length ? { attachments: queuedAttachments } : {}),
                  ...(res.translation ? { translation: res.translation } : {}),
                };
          return { id: selected.id, turnId: res.turnId, queuedItem, clientTurnId: operation.clientTurnId };
        }
        if (selected && !live) {
          // Capabilities can change with heartbeat/context cleanup, so never POST /resume from a
          // cached terminal decision (positive or negative). Re-read detail immediately; if another
          // client already made it live, honor fresh canSend, if its context is now available resume
          // it, and only then fall back to a fresh run.
          const fresh = await getSession(selected.id, signal);
          qc.setQueryData(sessionQuery(selected.id).queryKey, fresh);
          const freshReason = sessionResumeBlockedReasonOf(fresh);
          const freshLegacyResumable = !!fresh.startedAt && !!runner.online;
          const disposition =
            !!managed?.display.acceptsWork && freshReason === 'RUNNER_OFFLINE'
              ? 'RESUME'
              : sessionSendDispositionOf(fresh, freshLegacyResumable);
          if (disposition === 'BLOCK')
            throw new Error(
              sessionSendBlockedMessage(
                sessionLifecycleStateOf(fresh) === 'TRASH' ? 'TRASHED' : freshReason,
              ),
            );
          if (disposition === 'SEND') {
            if (vars.model) await updateSessionConfig(selected.id, { model: vars.model });
            const res = await sendTurn(
              selected.id,
              content,
              attachmentIds,
              shell ? 'shell' : undefined,
              intent,
              operation.clientTurnId,
              vars.optimized,
              signal,
            );
            const placement = turnPlacementOf(res);
            const queuedItem =
              placement === 'accepted' && !res.translation
                ? undefined
                : {
                    turnId: res.turnId,
                    content,
                    shell,
                    placement: res.translation ? ('queued' as const) : (placement as 'queued' | 'steer'),
                    ...(res.targetTurnId ? { targetTurnId: res.targetTurnId } : {}),
                    ...(queuedAttachments.length ? { attachments: queuedAttachments } : {}),
                    ...(res.translation ? { translation: res.translation } : {}),
                  };
            return { id: selected.id, turnId: res.turnId, queuedItem, clientTurnId: operation.clientTurnId };
          }
          if (disposition === 'RESUME') {
            // The pills were seeded from this session's stored config, so an untouched
            // send keeps it and an edited Mode/Model/Effort/Provider is re-applied on resume.
            // A `!cmd` revives via a shell turn: claude --resumes (context restored) and the
            // runner runs the command, buffering its output for the next message.
            const provider =
              pendingResumeProvider ??
              fresh.provider ??
              selected.provider ??
              detailForSelected?.provider ??
              'claude';
            // By the session's own engine, which the resume keeps whatever provider it carries.
            const wireEffort = normalizeEffortFor(
              selectedEngine,
              provider,
              effort,
              vars.model ?? model,
              runner.modelCatalog,
              configuredProviders,
            );
            const res = await resumeSession(
              selected.id,
              content,
              // Keep '' so choosing Default explicitly clears a stale stored variant.
              {
                model: vars.model ?? model,
                permissionMode: MODE_TO_PERMISSION[mode],
                effort: wireEffort,
                fastMode,
                ...(pendingResumeProvider ? { provider: pendingResumeProvider } : {}),
                ...(pendingResumeAccount ? { account: pendingResumeAccount } : {}),
              },
              attachmentIds,
              shell ? 'shell' : undefined,
              operation.clientTurnId,
              vars.stopSessionId,
              vars.optimized,
              signal,
            );
            // The task moved on to another run and the server delivered this there. Nothing was
            // placed on THIS row, so there is no placement to honour and no bubble to paint here —
            // onSuccess follows the message instead.
            const routedToSessionId = routedToSession(res);
            if (routedToSessionId)
              return { id: selected.id, routedToSessionId, clientTurnId: operation.clientTurnId };
            // A genuinely terminal revive is accepted. If another client revived the row between
            // the capability read and this request, /resume routes through live createTurn and its
            // row-locked placement preserves a real queued/steer state here.
            const placement = turnPlacementOf(res);
            const queuedItem =
              placement === 'accepted' && !res.translation
                ? undefined
                : {
                    turnId: res.turnId,
                    content,
                    shell,
                    placement: res.translation ? ('queued' as const) : (placement as 'queued' | 'steer'),
                    ...(queuedAttachments.length ? { attachments: queuedAttachments } : {}),
                    ...(res.translation ? { translation: res.translation } : {}),
                  };
            return {
              id: selected.id,
              turnId: res.turnId,
              queuedItem,
              revived: true,
              clientTurnId: operation.clientTurnId,
            };
          }
          // Try continues THIS conversation; a new session would not be that.
          if (vars.model) throw new Error(sessionSendBlockedMessage(freshReason));
          if (attachmentIds.length > 0)
            throw new Error(scopedAttachmentCreateBlockedMessage(attachmentIds.length));
          // Fall through to createInteractiveSession: terminal non-resumable sessions keep the
          // established "start a new session" behavior instead of sending an invalid resume.
        }
        const provider = pickedProvider;
        // By the engine the session will run on. Harness levels are opaque catalogue values, so they are
        // checked against the model's own row.
        const wireEffort =
          pickedEngine === AgentProvider.DSH
            ? normalizeEffortFor(pickedEngine, provider, effort, model, runner.modelCatalog, configuredProviders)
            : normalizeEffortFor(pickedEngine, provider, effort);
        const providerResolved = providerIdentityResolved(
          provider,
          configuredProvidersLoaded,
        );
        const modelWasEdited =
          modelSeedState.current.contextKey === modelContextKey && modelSeedState.current.dirty;
        const modeWasEdited =
          modeSeedState.current.contextKey === modelContextKey && modeSeedState.current.dirty;
        // Never turn an unresolved custom-provider slug into an explicit Claude model. If provider
        // discovery is still pending/failed, omit the untouched override and let the server resolve
        // the configured provider's own default. Once resolved, derive from the current seed rather
        // than waiting for the post-render state effect to catch up.
        const createModel =
          providerResolved || selected?.model
            ? modelWasEdited
              ? model
              : (selected ? selectedModelDefault : pickedModelDefault) ?? model
            : undefined;
        const createPermissionMode = selected
          ? MODE_TO_PERMISSION[mode]
          : modeWasEdited
            ? MODE_TO_PERMISSION[mode]
            : providerResolved
              ? MODE_TO_PERMISSION[pickedModeSeed ?? mode]
              : undefined;
        // The free-model card's press: OpenCode's own provider on the pinned free model, nothing else of the draft's
        // engine (its account, its effort). The server checks the owner is still offered it, and records the consent
        // with the session in one transaction.
        if (vars.freeTrial) {
          const created = await createInteractiveSession({
            prompt: content,
            ...(placement.override && { assignedRunnerId: placement.override.runnerId }),
            workspaceId,
            engine: AgentProvider.OPENCODE,
            provider: AgentProvider.OPENCODE,
            model: vars.freeTrial.model,
            freeTrial: true,
            ...(vars.freeTrial.consent ? { freeTrialConsent: true } : {}),
            permissionMode: createPermissionMode,
            attachmentIds,
            ...(openFolder && openFolder.workspaceId === workspaceId ? { folderId: openFolder.id } : {}),
            ...(vars.visibility ? { visibility: vars.visibility } : {}),
            ...vars.optimized,
            ...(vars.clientRequestId ? { clientRequestId: vars.clientRequestId } : {}),
          }, signal);
          return { id: created.id, assignedRunnerId: created.assignedRunnerId, created: true, clientTurnId: operation.clientTurnId };
        }
        // Named rather than left to the server's default: the workspace list may still say what came before the credit.
        if (vars.orbitModel) {
          const created = await createInteractiveSession({
            prompt: content,
            ...(placement.override && { assignedRunnerId: placement.override.runnerId }),
            workspaceId,
            engine: AgentProvider.OPENCODE,
            provider: ORBIT_MODELS_PROVIDER,
            model: vars.orbitModel,
            permissionMode: createPermissionMode,
            attachmentIds,
            ...(openFolder && openFolder.workspaceId === workspaceId ? { folderId: openFolder.id } : {}),
            ...(vars.visibility ? { visibility: vars.visibility } : {}),
            ...vars.optimized,
            ...(vars.clientRequestId ? { clientRequestId: vars.clientRequestId } : {}),
          }, signal);
          return { id: created.id, assignedRunnerId: created.assignedRunnerId, created: true, clientTurnId: operation.clientTurnId };
        }
        // The draft is this project's next coordinator: the server completes the current one, moves the
        // project's pointer and starts the new one on what was picked, with the draft after its opening.
        if (coordinatorIntentProjectId) {
          const result = await replaceProjectCoordinator(
            coordinatorIntentProjectId,
            workspaceId,
            { engine: pickedEngine, provider: pickedProvider, model: createModel ?? null, effort: wireEffort || null },
            content,
          );
          return { id: result.sessionId, created: true, clientTurnId: operation.clientTurnId };
        }
        const created = await createInteractiveSession({
          prompt: content,
          ...(placement.override && { assignedRunnerId: placement.override.runnerId }),
          workspaceId,
          // Only an explicit pick travels, and it is the pair — the engine the hero picked and the
          // credential of it (docs/provider-engine-contract.md §3.2). Leaving both off keeps the
          // server's inherit-from-workspace path, which re-checks that pair as it starts the session.
          // A fallback travels too: the workspace's pair is the one that can't run here. A sign-in the
          // free-model card just made work is the pair the held message runs on.
          ...(vars.signedInEngine
            ? { engine: vars.signedInEngine, provider: vars.signedInEngine }
            : draftHere || fallback ? { engine: pickedEngine, provider: pickedProvider } : {}),
          // The draft's model is Orbit's while it is offered, which that sign-in does not run.
          model: vars.signedInEngine && orbitStart ? undefined : createModel,
          permissionMode: createPermissionMode,
          // Send even '' (Default) explicitly: the composer already seeds the pill from the workspace's
          // default, so the pill is authoritative — an explicit Default must stick, not fall back to
          // the workspace's effort server-side (session.effort ?? workspace.effort). Task runs omit it, so
          // those still inherit the workspace default.
          effort: wireEffort,
          // Only when it is on. Off is the server's default and the engine's, so saying it is the
          // one way this could disagree with either of them later.
          ...(fastMode ? { fastMode: true } : {}),
          // Only an explicit pick, as with the provider: none is Automatic, or the workspace's account.
          ...(draftCodexAccount && pickedProvider === 'codex' ? { codexAccount: draftCodexAccount } : {}),
          ...(draftClaudeAccount && pickedProvider === 'claude' ? { claudeAccount: draftClaudeAccount } : {}),
          ...(draftAntigravityAccount && pickedProvider === 'antigravity'
            ? { antigravityAccount: draftAntigravityAccount }
            : {}),
          ...(draftKimiAccount && pickedProvider === 'kimi' ? { kimiAccount: draftKimiAccount } : {}),
          ...(draftCursorAccount && pickedProvider === 'cursor' ? { cursorAccount: draftCursorAccount } : {}),
          attachmentIds,
          // A `!cmd` draft seeds the session's first turn as a shell command, not a message.
          shell,
          // Composed on a folder's page: the session starts in that folder.
          ...(openFolder && openFolder.workspaceId === workspaceId ? { folderId: openFolder.id } : {}),
          ...(vars.visibility ? { visibility: vars.visibility } : {}),
          ...vars.optimized,
          ...(vars.clientRequestId ? { clientRequestId: vars.clientRequestId } : {}),
        }, signal);
        // Only an *edited* Mode is worth remembering on the workspace: the untouched seed is the Auto
        // default, possibly clamped for this provider (Auto -> Default on a model that can't run
        // it), and writing that back would erase the workspace's real stored mode.
        return {
          id: created.id,
          assignedRunnerId: created.assignedRunnerId,
          created: true,
          permissionMode: modeWasEdited ? MODE_TO_PERMISSION[mode] : undefined,
          clientTurnId: operation.clientTurnId,
        };
      } catch (e) {
        // The fetch rejects with the abort's reason, or a bare AbortError while reading the body.
        if (signal?.aborted && isSendNotAnswered(e)) throw new SendNotAnsweredError();
        throw e;
      } finally {
        deadline?.done();
      }
    },
    onSuccess: (
      { id, turnId, queuedItem, created, revived, assignedRunnerId, permissionMode: sentMode, clientTurnId, routedToSessionId },
      vars,
    ) => {
      if (sendOperationRef.current?.clientTurnId === clientTurnId) {
        sendOperationRef.current = null;
      }
      // Taken: the pending bubble gives way to what the server made of it — the accepted bubble
      // painted below, the queue, or the run it was routed to. Its words left the box at the press,
      // so nothing below empties the box over what was typed since.
      const pending = !!vars.pendingKey;
      if (vars.pendingKey) {
        pendingSendsRef.current.delete(vars.pendingKey);
        setAcceptedUserTurns((current) => dropPendingSend(current, vars.pendingKey as string));
        setDraftPending((turn) => (turn?.key === vars.pendingKey ? null : turn));
      }
      // Work for a managed runner that is not up asks it to wake: show that now, not at the next poll.
      // Up is the managed status's own READY: a runner that has just gone to sleep still reads online
      // until its last heartbeat goes stale, while its status already says it sleeps.
      if (managed && managed.display.kind !== 'available') {
        qc.invalidateQueries({ queryKey: sharedRunnerId ? teamManagedRunnerQuery(sharedRunnerId).queryKey : managedRunnerStatusQuery().queryKey });
      }
      // Accepting the free-model trial records account consent on the server; refresh eligibility so a
      // subsequent draft while the runner is still preparing goes straight onto the trial without re-prompting.
      if (vars.freeTrial?.consent) {
        void qc.invalidateQueries({ queryKey: ['free-model-trial', runner.id] });
      }
      pushHistory(id, vars.shell ? `!${vars.content}` : vars.content); // record under the resolved session id, new sessions included
      // Delivered, to the run that has this task rather than to the one it was typed in. Nothing
      // about this row changed, so none of the optimistic painting below applies — the bubble is
      // in the other session. Say where it went, clear the composer (it WAS sent), and take the
      // reader there, which is the half the old 409 never did.
      if (routedToSessionId) {
        setRunConflict(null);
        setHandedOverTo(routedToSessionId);
        if (!pending) {
          setText((draft) => composerDraftAfterSend(draft, true));
          setComposerRefs({});
          setImages([]);
        }
        setView((current) => (current === 'all' ? current : 'open'));
        refreshSessionLists();
        navigate(`/sessions/${encodeId(routedToSessionId)}`);
        return;
      }
      // Started from a user's report (Admin → User feedback): recorded there.
      if (created && vars.feedback) {
        addUserFeedbackSession(vars.feedback.id, id)
          .then(() => qc.invalidateQueries({ queryKey: USER_FEEDBACK_KEY }))
          .catch((error: Error) => message.error(t('sessions.consoleFeedbackLinkError'), error.message));
      }
      // For a freshly created session, prime its detail cache so the sidebar resolves
      // its workspace row synchronously. Otherwise activeWorkspaceId (TasksSidePanel) falls
      // back to keepPreviousData — the previously open session's workspace — and the
      // highlight blips to that workspace until this session's fetch lands. Mirrors
      // getSession's shape; the background refetch fills in the rest.
      if (created) {
        if (workspaceId && openFolder && openFolder.workspaceId === workspaceId) {
          rememberConversationFolderPage(id, workspaceId, encodeId(openFolder.id));
        }
        qc.setQueryData(sessionQuery(id).queryKey, {
          id,
          assignedRunnerId: assignedRunnerId ?? null,
          workspace: workspaceId ? { id: workspaceId } : null,
          ...(openFolder && openFolder.workspaceId === workspaceId ? { folderId: openFolder.id } : {}),
          ...(vars.freeTrial
            ? {
                engine: AgentProvider.OPENCODE,
                provider: AgentProvider.OPENCODE,
                model: vars.freeTrial.model,
                freeTrial: true,
              }
            : {}),
          ...(vars.orbitModel
            ? { engine: AgentProvider.OPENCODE, provider: ORBIT_MODELS_PROVIDER, model: vars.orbitModel }
            : {}),
        });
      }
      // The provider pick is deliberately not written back — see DRAFT_PROVIDER_PREFIX. The session
      // carries its own binding, and the workspace's default keeps meaning "what this project starts
      // on", including for the runs nobody is watching.
      //
      // The Mode pick is different: without a write-back it lived on that one session only, and
      // a task-launched run inherits the ACCOUNT default server-side, so an edited pick is written
      // back there — one place, not one per checkout, which is the point of the move off Workspace.
      // Best-effort: a failed PATCH costs a remembered default, never a wrong dispatch. Plan and Default stay on
      // this session (pickBecomesAccountDefault).
      if (created && sentMode && sentMode !== accountDefaultPermissionMode && pickBecomesAccountDefault(sentMode)) {
        qc.setQueryData<any>(meQuery().queryKey, (old: any) =>
          old ? { ...old, preferences: { ...old.preferences, defaultPermissionMode: sentMode } } : old,
        );
        void api('/users/me/preferences', {
          method: 'PATCH',
          body: { defaultPermissionMode: sentMode },
        })
          .then(() => qc.invalidateQueries({ queryKey: meQuery().queryKey }))
          .catch(() => {});
      }
      navigate(sessionPath(id));
      if (!vars.held && !pending) {
        setText((draft) => composerDraftAfterSend(draft, true));
        setComposerRefs({});
      }
      // Hand the sent image previews to the transcript, keyed by turnId, so they show in
      // the user bubble immediately (the runner echoes the text + attachment refs). Only
      // inline images have a local object URL; files render from the durable ref echo. The
      // URLs move here as-is — setImages([]) below drops the chips without revoking them.
      const previews = vars.images.filter((im) => im.previewUrl);
      if (turnId && previews.length) {
        const refs: TurnImage[] = previews.map((im) => ({ url: im.previewUrl as string, mime: im.mime }));
        setTurnImages((m) => ({ ...m, [turnId]: refs }));
      } else if (created && previews.length) {
        // The create path has no turnId to key local previews on (the runner seeds the
        // first turn), so free these object URLs — the seeded turn's `user` event carries
        // the attachment refs and the transcript fetches them back for display.
        previews.forEach((im) => im.previewUrl && URL.revokeObjectURL(im.previewUrl));
      }
      if (!vars.held && !pending) setImages([]);
      setView((current) => (current === 'all' ? current : 'open')); // a new/continued session lives in Open, which All lists too
      if (queuedItem) {
        if (revived) {
          setAcceptedUserTurns((current) =>
            current.filter((turn) => !(turn.sessionId === id && turn.source === 'activeSnapshot')),
          );
        }
        setQueued((current) => mergeQueuedTurn(current, queuedItem));
      } else {
        setIdle(false); // a turn is now starting
        // Shell sends settle into a Bash card rather than a user bubble. Ordinary accepted sends
        // paint immediately and are replaced, by turn id (or the new session's first user event),
        // as soon as the runner's durable transcript event arrives.
        if (!vars.shell && (turnId || created)) {
          const key = turnId ?? `initial:${id}`;
          setAcceptedUserTurns((current) =>
            [
              ...current.filter(
                (turn) => turn.key !== key && !(revived && turn.sessionId === id && turn.source === 'activeSnapshot'),
              ),
              {
                key,
                sessionId: id,
                source: 'local' as const,
                turnId,
                text: vars.content,
                acceptedAt: new Date().toISOString(),
                attachments: pendingAttachmentsOf(vars),
              },
            ].slice(-32),
          );
        } else if (revived) {
          setAcceptedUserTurns((current) =>
            current.filter((turn) => !(turn.sessionId === id && turn.source === 'activeSnapshot')),
          );
        }
      }
      refreshSessionLists();
      // Reviving moves the row from Completed to Open server-side (see SessionsService.resume),
      // so refetch the detail too — otherwise the header ⋮ keeps offering Move to Open for a
      // session that's already back in Open.
      qc.invalidateQueries({ queryKey: ['session', id] });
    },
    onError: (e: Error, vars) => {
      // A CURRENT_WORK refusal placed nothing and needs no decision: the message becomes the
      // ordinary next turn it would have been had it been typed a moment later. This is the
      // synchronous half of a fallback the delivery path already performs on its own — a steer
      // the runner can prove never reached the engine is re-filed as a NEXT_TURN message on the
      // same row — so the two ways of missing the turn now read the same to whoever sent one.
      //
      // Terminates: the retry carries NEXT_TURN, which the server never answers with this code.
      if (isCurrentWorkUnavailable(e) && vars.intent === 'CURRENT_WORK') {
        // A different send on the wire (another intent), so a pending bubble's key is minted anew.
        const next = vars.pendingKey ? { ...vars, intent: 'NEXT_TURN' as const, clientTurnId: compatibleUuid() } : { ...vars, intent: 'NEXT_TURN' as const };
        if (vars.pendingKey) pendingSendsRef.current.set(vars.pendingKey, next);
        // In a team it may be somebody else's turn, which only they steer: said, since the sender asked for this one.
        if (e instanceof ApiError && e.body?.reason === 'ANOTHER_MEMBERS_TURN') message.info('Queued for the next turn', ANOTHER_MEMBERS_TURN);
        send.mutate(next);
        return;
      }
      // Compact, from the Context popover: no composer holds it, so the toast is where it fails.
      if (vars.held) {
        message.error(t(vars.model ? 'sessions.consoleNextModelFailed' : 'sessions.consoleCompactFailed'), e.message);
        return;
      }
      const conflict = readTaskRunConflict(e, t);
      if (vars.pendingKey) {
        const key = vars.pendingKey;
        if (conflict) {
          // The refusal has its own card, which offers the send again: the bubble steps aside and its
          // words go back into the box, as they stood before there were pending bubbles.
          pendingSendsRef.current.delete(key);
          setAcceptedUserTurns((current) => dropPendingSend(current, key));
          setDraftPending((turn) => (turn?.key === key ? null : turn));
          restoreUndelivered?.(vars.content, pendingAttachmentsOf(vars));
          setHandedOverTo(null);
          // Its answer resends from the box, as any conflict's does, under the same key on the wire.
          setRunConflict({ conflict, vars: { ...vars, pendingKey: undefined } });
          return;
        }
        // Anything else is said on the bubble, which offers Retry and Put back; no toast.
        setAcceptedUserTurns((current) => markNotSent(current, key, e.message));
        setDraftPending((turn) => (turn?.key === key ? markNotSent([turn], key, e.message)[0] : turn));
        return;
      }
      setText((draft) => composerDraftAfterSend(draft, false));
      // One of the refusals about who holds this task. They arrive structured — a stable code, the
      // run in the way, whether it is letting go — and `message.error(e.message)` is exactly the
      // line that threw that away and put the server's English on screen. Anything this build has
      // no reading for still goes to the toast below, server's words and all.
      if (conflict) {
        setHandedOverTo(null);
        setRunConflict({ conflict, vars });
        return;
      }
      message.error(t('sessions.consoleSendFailed'), e.message);
    },
  });
  const sendMutateForConflict = send.mutate;
  // How many times this message has been held for a holder that was letting go. A ref and not
  // state because it must survive the resend it causes: each resend produces its own refusal, and
  // a counter reset by that would never reach its own bound.
  const endingResendsRef = useRef(0);
  // A holder that is letting go frees the task on its own, so this waits instead of asking. The
  // resend carries the same `clientTurnId` — `logicalSendToken` mints one per distinct payload and
  // this payload is unchanged — so a delivery that in fact landed is not duplicated by it.
  useEffect(() => {
    if (runConflict?.conflict.kind !== 'ENDING') {
      endingResendsRef.current = 0;
      return;
    }
    // Whatever is holding that engine is no longer the shutdown this was waiting for. Stop, and
    // say the true thing — rather than a request every two seconds for as long as the tab is open.
    if (endingResendsRef.current >= TASK_RUN_RESEND_MAX_ATTEMPTS) {
      setRunConflict((current) =>
        current && current.conflict.kind === 'ENDING'
          ? { ...current, conflict: stillHeldAfterWaiting(current.conflict, t) }
          : current,
      );
      return;
    }
    const vars = runConflict.vars;
    const timer = setTimeout(() => {
      endingResendsRef.current += 1;
      setRunConflict(null);
      sendMutateForConflict(vars);
    }, runConflict.conflict.resendAfterMs ?? TASK_RUN_RESEND_AFTER_MS);
    return () => clearTimeout(timer);
  }, [runConflict, sendMutateForConflict, t]);
  // A conflict is about ONE send in ONE session; carrying it to the next session would ask the
  // reader to answer a question about a run they are no longer looking at.
  useEffect(() => {
    setRunConflict(null);
    // …except the one that says where a message WENT: following it is what changes the selection,
    // so clearing on that change would take the explanation away at the moment it is arrived at.
    setHandedOverTo((to) => (to && to === selectedId ? to : null));
  }, [selectedId]);
  const clearTaskPin = useMutation({
    mutationFn: (taskId: string) =>
      api(`/tasks/${taskId}`, { method: 'PATCH', body: { provider: null, model: null } }),
    onSuccess: () => {
      setRunConflict(null);
      void qc.invalidateQueries({ queryKey: ['tasks'] });
    },
    onError: (e: Error) => message.error(t('sessions.consoleClearPinFailed'), e.message),
  });
  /**
   * The reader's answer to whichever question the conflict asked.
   *
   * `STOP_AND_CONTINUE` is the only path that stops a run, and it re-sends the SAME message with
   * the confirmation the server asked for — never a flag remembered from a previous answer, and
   * never a value derived from some other refusal that happened to name a session.
   */
  const answerRunConflict = (action: TaskRunConflictAction): void => {
    if (!runConflict) return;
    if (action.kind === 'KEEP_RUNNING') {
      setRunConflict(null);
      return;
    }
    if (action.kind === 'CLEAR_PIN') {
      if (runConflict.conflict.taskId) clearTaskPin.mutate(runConflict.conflict.taskId);
      return;
    }
    if (action.kind === 'STOP_AND_CONTINUE') {
      const stopSessionId = stopSessionIdFor(runConflict.conflict, true);
      if (!stopSessionId) return;
      const vars = runConflict.vars;
      setRunConflict(null);
      sendMutateForConflict({ ...vars, stopSessionId });
    }
  };
  // A Stop the server took and the engine has not answered yet (lib/stopAnswer): the newest event when it
  // was pressed, so the answer is the first settling event past it.
  const [stopAwaiting, setStopAwaiting] = useState<{ sessionId: string; afterSeq: number } | null>(null);
  const control = useMutation({
    // The composer's Stop. It ends the session's background work along with the turn — the dev
    // server or build the stopped turn left running is what the person pointing at Stop can still
    // see running — and it is the ONLY caller that asks for that: every other interrupt keeps a
    // plain interrupt's semantics (nothing killed; the engine and its conversation stay).
    // It waits SEND_ANSWER_TIMEOUT_MS for the server, as a send does, then ends the request and says so:
    // a Stop nobody answered must not look like a Stop that is still on its way (lib/pendingSend).
    mutationFn: async (id: string) => {
      const deadline = answerDeadline();
      try {
        return await stopSession(id, deadline.signal);
      } catch (e) {
        if (deadline.signal.aborted && isSendNotAnswered(e)) throw new Error(STOP_NOT_ANSWERED);
        throw e;
      } finally {
        deadline.done();
      }
    },
    onSuccess: (_d, id) => {
      const seen = eventsSessionId === id ? events : [];
      setStopAwaiting({ sessionId: id, afterSeq: seen.length > 0 ? seen[seen.length - 1].seq : -1 });
      // Interrupt drops queued follow-ups server-side. Rather than silently lose what the
      // user typed, fold their queued text back into the composer so it can be edited and
      // resent — the composer is guaranteed empty here (showStop only offers Stop with an
      // empty composer), so this never clobbers an in-progress draft. Their attachments come
      // back the same way: the messages are already being merged into one draft, so the files
      // they were sent with are staged together under it.
      // Only what somebody typed: a wake, a delivery or an acceptance round was never theirs.
      const theirs = visibleQueuedTurns.filter(returnsToComposer);
      const restored = theirs
        .map((q) => {
          const body = q.content.trim();
          return body && q.shell ? `!${body}` : body; // a `!cmd` comes back as one
        })
        .filter(Boolean)
        .join('\n\n');
      if (restored) setText(restored);
      stageRestored(theirs.flatMap((q) => q.attachments ?? []));
      setQueued([]);
      refreshSessionLists();
    },
    onError: (e: Error) => message.error(t('sessions.consoleStopFailed'), e.message),
  });
  // Withdraw a wake a watch queued. Nobody typed it, so unlike a message nothing folds back into the
  // composer — and it is gone for good: the server dead-letters the watch's delivery (WAKE_WITHDRAWN)
  // and the watch never sends it again. That is why this one asks first, where Cancel does not.
  const withdrawWake = (turnId: string): void => {
    const sessionId = selectedId;
    if (!sessionId) return;
    void confirm({
      title: t('sessions.consoleWithdrawWakeTitle'),
      description: t('sessions.consoleWithdrawWakeDetail'),
      confirmText: t('sessions.consoleWithdrawWake'),
      danger: true,
      cancelText: t('sessions.consoleKeepQueued'),
      onConfirm: async () => {
        setQueued((q) => q.filter((x) => x.turnId !== turnId));
        try {
          await cancelQueuedTurn(sessionId, turnId);
        } catch {
          message.info(t('sessions.consoleWakeProcessing'));
        }
      },
    });
  };
  // Lifecycle actions happen immediately and offer Undo; Complete also ends a live run.
  const refreshProjectSession = (id: string, knownProjectId?: string): void => {
    const projectId = knownProjectId ?? projectMembers.find((s) => s.id === id)?.projectMembership?.projectId ??
      visibleSessions.find((s) => s.id === id)?.projectMembership?.projectId ??
      projectData.coordinators.find((s) => s.id === id)?.projectMembership?.projectId;
    if (projectId) void qc.invalidateQueries({ queryKey: ['project-sessions', projectId] });
  };
  const restoreMut = useMutation({
    mutationFn: (session: SessionToastTarget & { notify: boolean }) => restoreSession(session.id),
    onSuccess: (_d, session) => {
      setView((current) => (current === 'all' ? current : 'open'));
      refreshProjectSession(session.id, session.projectId);
      refreshSessionLists();
      qc.invalidateQueries({ queryKey: ['session', session.id] });
      if (session.notify) {
        message.sessionNotice({
          sessionId: session.id,
          sessionTitle: session.title,
          event: 'restore',
          headline: t('sessions.listMovedToOpen'),
          tone: 'info',
          icon: 'undo',
        });
      }
    },
    onError: (e: Error, session) =>
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'restore-error',
        headline: t('sessions.listMoveToOpenFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  const requestRestore = useCallback(
    (session: any): void => {
      const source = selectedSession?.id === session.id ? selectedSession : session;
      if (!sessionCapabilityOf(source, 'canRestore', true)) {
        message.info(t('sessions.consoleCannotOpenNow'));
        return;
      }
      restoreMut.mutate({ id: session.id, title: session.title, projectId: source.projectMembership?.projectId, notify: true });
    },
    [message, restoreMut, selectedSession, t],
  );
  const showUndo = (session: SessionToastTarget, action: 'complete' | 'trash'): void => {
    message.sessionAction({
      sessionId: session.id,
      sessionTitle: session.title,
      action,
      onUndo: () => restoreMut.mutate({ ...session, notify: false }),
    });
  };
  const folderListingEntries = (folderId: string, pages: readonly SessionListingPage[]) =>
    sessionListingView(pages, workspaceFolders, projectsQ.data ?? [], {
      ...listingOptions,
      view: listingView,
      folderId,
      // Read as `liveListing` reads the page's own rows, so a project says the same here and on the folder's page.
      motion: (s) => statusGlyphMotion(s, sessionWatching(watchingBySession, s.id)?.word),
      line: (s) => sessionLine(listedSelection?.id === s.id ? listedSelection : s,
        effectiveView !== 'trash', sessionWatching(watchingBySession, s.id), recapsEnabled, runnerShownName, managedOfflineLabel, t),
    }).entries;
  // A row currently shown inside an inline-expanded folder on the workspace list.
  const inOpenFolder = (id: string): SessionListItem | undefined => {
    for (const [folderId, sessions] of folderSteps.current) {
      if (!openFolders.ids.has(folderId)) continue;
      const found = sessions.find((s) => s.id === id);
      if (found) return found;
    }
    return undefined;
  };
  // A project row on the list, or inside a folder expanded on it: those rows are the folder's own
  // listing, which `folderListing` does not hold.
  const findProjectRow = (match: (project: SessionProjectRow<SessionListItem>) => boolean): SessionProjectRow<SessionListItem> | undefined => {
    const listed = folderListing.projects.find(match);
    if (listed) return listed;
    for (const folderId of openFolders.ids) {
      const cached = qc.getQueryData(
        sessionListingQuery({ runnerId: listRunnerId, workspaceId: scopeWorkspaceId, view: listingView, folderId }).queryKey,
      );
      if (!cached?.pages.length) continue;
      for (const entry of folderListingEntries(folderId, cached.pages)) {
        if (entry.kind === 'project' && match(entry)) return entry;
      }
    }
    return undefined;
  };
  // When `id` belongs to an inline-expanded folder on the workspace list, return that folder's
  // sessions in preview order (needs-you first, then listing order — including loaded rows past
  // the preview cap so completing the last previewed row advances to the row sliding into view).
  const openFolderSessionsOf = (id: string): SessionListItem[] | null => {
    if (openFolder) return null;
    const fromSteps = [...folderSteps.current.entries()]
      .find(([folderId, sessions]) => openFolders.ids.has(folderId) && sessions.some((s) => s.id === id))?.[0];
    const folderId = fromSteps ?? (
      selectedSession?.id === id && selectedSession.folderId && openFolders.ids.has(selectedSession.folderId)
        ? selectedSession.folderId
        : null
    );
    if (!folderId) return null;
    const cached = qc.getQueryData(
      sessionListingQuery({ runnerId: listRunnerId, workspaceId: scopeWorkspaceId, view: listingView, folderId, scope: whose }).queryKey,
    );
    if (cached?.pages.length) {
      const ordered = folderPreviewOrder(
        folderListingEntries(folderId, cached.pages),
        (e) => (e.kind === 'project' ? e.needsYou : sessionNeedsYou(e)),
      );
      const sessions = ordered.flatMap((e): SessionListItem[] =>
        e.kind === 'project' ? (e.coordinator ? [e.coordinator] : []) : [e],
      );
      if (sessions.some((s) => s.id === id)) return sessions;
    }
    return folderSteps.current.get(folderId) ?? null;
  };
  // Completing/trashing the Open session drops it from the Open list. Keep the
  // selection at the same row: step to the next session down (or the previous one
  // when we just completed the last row) so the cursor stays put instead of jumping
  // to the top of the list. Inside an inline-expanded folder, stay inside that folder
  // until no sessions remain there, then step to the nearest visible session in the list.
  // With nothing left to land on, fall back to the workspace's
  // list (same move as the tab switcher) — that re-scopes the left column (a null
  // `selected` would collapse `scopeWorkspaceId` and leak every workspace's sessions) and
  // shows its empty/compose state. A non-open row leaves the conversation untouched.
  const leaveIfOpen = (id: string): void => {
    if (id !== selectedId) return;
    // Left for good: the landing must not reopen it from a read made before it went.
    if (scopeWorkspaceId) lastSessionByWorkspace.delete(scopeWorkspaceId);
    const inFolder = openFolderSessionsOf(id);
    if (inFolder) {
      const fIdx = inFolder.findIndex((s) => s.id === id);
      const nextInFolder = fIdx >= 0 ? (inFolder[fIdx + 1] ?? inFolder[fIdx - 1]) : null;
      if (nextInFolder) {
        navigate(sessionPath(nextInFolder.id));
        return;
      }
      const visible = stepLines().flatMap((line) => ('session' in line ? [line.session] : []));
      const vIdx = visible.findIndex((s) => s.id === id);
      const nextVisible = vIdx >= 0 ? (visible[vIdx + 1] ?? visible[vIdx - 1]) : (orderedSessions[0] ?? null);
      if (nextVisible) {
        navigate(sessionPath(nextVisible.id));
        return;
      }
    } else {
      const idx = orderedSessions.findIndex((s) => s.id === id);
      const next = idx >= 0 ? (orderedSessions[idx + 1] ?? orderedSessions[idx - 1]) : null;
      if (next) {
        navigate(sessionPath(next.id));
        return;
      }
    }
    const a = scopeWorkspaceId ?? workspacesForRunner[0]?.id;
    navigate(a ? `/workspaces/${encodeId(a)}${listSearch}` : `/settings/machines/${encodeId(runner.id)}${listSearch}`);
  };
  // After leaveIfOpen re-scopes to the workspace, the auto-open effect picks that workspace's
  // next session — but it reads the cached list, which still holds the row we just
  // completed/trashed until the refetch lands. Drop it now so auto-open can't re-select
  // the removed session (which would null out `selected`, collapse the workspace scope, and
  // leak every workspace's sessions into the list). The invalidate below still reconciles.
  // A list read already out was asked before the write, and its answer still holds the row: left
  // to land, it draws the row again until the next read takes it away. The stream's reads do not
  // cancel one another (useControlPlane's `refresh`), so cancel those here, after the drop: a
  // cancel restores the cache as it stood, and that now includes the drop. The refresh the caller
  // asks for next reads the lists again.
  const dropFromLists = (id: string, projectId?: string): void => {
    qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, (old) =>
      Array.isArray(old) ? old.filter((s) => s.id !== id) : old,
    );
    patchListings(qc, (row) => (row.id === id ? null : row));
    void qc.cancelQueries({ queryKey: ['sessions'], fetchStatus: 'fetching' });
    qc.setQueriesData<any[]>({ queryKey: ['project-sessions'] }, (old) =>
      Array.isArray(old) ? old.filter((s) => s.id !== id) : old,
    );
    refreshProjectSession(id, projectId);
  };
  const completeMut = useMutation({
    mutationFn: (session: SessionToastTarget & { withdrawPendingQuestions?: boolean }) =>
      (session.withdrawPendingQuestions
        ? completeSession(session.id, { withdrawPendingQuestions: true })
        : completeSession(session.id)),
    onSuccess: (_d, session) => {
      // All lists Completed too: the row stays where it is and reads Completed once the list is read again.
      if (effectiveView !== 'all') {
        leaveIfOpen(session.id);
        dropFromLists(session.id, session.projectId);
      }
      refreshSessionLists();
      showUndo(session, 'complete');
    },
    onError: (e: Error, session) =>
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'complete-error',
        headline: t('sessions.listCompleteFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  // Complete on a finished project's row (design §4.3, §3.6): the server moves its coordinator and
  // every member still in Open, in any workspace, to Completed in one call.
  const completeProjectMut = useMutation({
    mutationFn: ({ projectId }: { projectId: string; memberIds: string[] }) => completeProjectSessions(projectId),
    onSuccess: (_d, { projectId, memberIds }) => {
      if (effectiveView !== 'all') {
        if (selectedId && memberIds.includes(selectedId)) leaveIfOpen(selectedId);
        memberIds.forEach((id) => dropFromLists(id, projectId));
        dropProjectFromListings(qc, projectId);
      }
      qc.invalidateQueries({ queryKey: ['sessions'] });
    },
    onError: (e: Error) => message.error(t('sessions.listCompleteProjectFailed'), e.message),
  });
  // Pause / Resume on a project's row (design §4.3, §6): the project page's own calls. A pause offers
  // Undo, which is Resume; a limit resume approves spending again without raising the limit.
  const projectPauseMut = useMutation({
    mutationFn: ({ projectId, door, pause }: { projectId: string; door: 'pause' | 'resume'; pause?: ProjectRowPause | null; running?: number }) =>
      door === 'pause' ? moveProject(projectId, 'pause')
        : pause?.kind === 'fuse' ? resumeFuse(projectId, pause.episodeId) : moveProject(projectId, 'resume'),
    onSuccess: (_d, { projectId, door, pause, running }) => {
      if (door === 'pause') {
        showToast({
          message: projectWords.pausedTitle,
          detail: projectWords.pausedStill(running ?? 0),
          tone: 'neutral',
          key: `project-pause-${projectId}`,
          action: {
            label: projectWords.undo,
            ariaLabel: t('sessions.projectUndoDescription'),
            onClick: () => projectPauseMut.mutate({ projectId, door: 'resume', pause: { kind: 'owner' } }),
          },
        });
      } else if (pause?.kind === 'fuse') {
        showToast({
          message: projectWords.resumedTitle,
          detail: projectWords.resumedLimitNote,
          tone: 'success',
          key: `project-pause-${projectId}`,
          action: {
            label: t('sessions.consoleProjectPage'),
            ariaLabel: t('sessions.consoleProjectPageLimit'),
            onClick: () => navigate(`/projects/${encodeId(projectId)}`, { state: returnHereState() }),
          },
        });
      }
    },
    onError: (e: Error, { door }) => {
      const api = e as { status?: number; code?: string };
      message.error(
        projectWords.refusedTitle(door),
        projectWords.refusedReason(door, api.status, api.code, e.message),
      );
    },
    onSettled: () => { void qc.invalidateQueries({ queryKey: ['projects', 'sidebar'] }); },
  });
  const requestComplete = useCallback(
    (session: any): void => {
      const source = selectedSession?.id === session.id ? selectedSession : session;
      if (!sessionCapabilityOf(source, 'canComplete', true)) {
        message.info(t('sessions.consoleCannotCompleteNow'));
        return;
      }
      const target = { id: session.id, title: session.title, projectId: source.projectMembership?.projectId };
      // A question still waiting on the owner would bring the session straight back to Open; completing it anyway is
      // the owner's to confirm, and then those questions end unanswered. Read from the cards' own list.
      const waiting = questionsCompleteEnds(
        qc.getQueryData(ownerRequestsQuery('open').queryKey)?.requests ?? [],
        session.id,
        Date.now(),
      ).length;
      if (waiting === 0) {
        completeMut.mutate(target);
        return;
      }
      const words = completeWithQuestionsCopy(t);
      void confirm({
        title: words.title(waiting),
        description: words.description(waiting),
        confirmText: words.confirm,
        cancelText: words.cancel,
        onConfirm: () => completeMut.mutate({ ...target, withdrawPendingQuestions: true }),
      });
    },
    [completeMut, confirm, message, qc, selectedSession, t],
  );
  // An open row menu owns the shortcut, including when its Complete action cannot run.
  // Otherwise ⌘/Ctrl+D completes the selected session, even while the composer is focused.
  // Never let a disabled/missing menu action fall through and complete a different session.
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (menuOpenId && e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        // Restore focus before the controlled dropdown begins its exit animation.
        listRef.current?.querySelector<HTMLButtonElement>('.session-row.menu-open .session-kebab')?.focus();
        setMenuOpenId(null);
        return;
      }
      if (e.key.toLowerCase() !== 'd' || e.shiftKey || e.altKey || e.isComposing) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      if (e.repeat) {
        e.preventDefault();
        return;
      }
      // A finished project's row completes as its menu's Complete does: the coordinator and the
      // members still open, together. Its menu is keyed by the project's id, not a session's.
      const completeFinishedProject = (project: SessionProjectRow<SessionListItem> | undefined): boolean => {
        if (!project || projectStateAction(project, effectiveView) !== 'complete') return false;
        completeProjectMut.mutate({ projectId: project.projectId, memberIds: project.members.map((m: any) => m.id) });
        return true;
      };
      if (menuOpenId) {
        e.preventDefault();
        e.stopPropagation();
        const project = findProjectRow((p) => p.id === menuOpenId);
        if (project) {
          if (completeFinishedProject(project)) setMenuOpenId(null);
          return;
        }
        const row = orderedSessions.find((s) => s.id === menuOpenId) ?? inOpenFolder(menuOpenId);
        const source = selectedSession?.id === menuOpenId ? selectedSession : row;
        const sourceView = source ? sessionRowView(source) : rowView;
        if (
          !row || sourceView !== 'open' || !source ||
          !isCompleteShortcutEligible(source, sessionLifecycleStateOf(source, { listView: sourceView }))
        ) return;
        setMenuOpenId(null);
        requestComplete(row);
        return;
      }
      // The coordinator stands for its project's row, which may stay in Open after the coordinator
      // itself is completed, while members are still open.
      const coordinated = selectedSession?.projectMembership?.role === 'COORDINATOR'
        ? findProjectRow((p) => p.coordinator?.id === selectedSession.id)
        : undefined;
      if (coordinated && projectStateAction(coordinated, effectiveView) === 'complete') {
        e.preventDefault();
        setHeaderMenuOpen(false);
        completeFinishedProject(coordinated);
        return;
      }
      if (
        !selected ||
        !isCompleteShortcutEligible(selectedSession, selectedLifecycleState)
      )
        return;
      e.preventDefault();
      setHeaderMenuOpen(false);
      requestComplete(selected);
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [menuOpenId, orderedSessions, openFolders, rowView, sessionRowView, selected, selectedSession, selectedLifecycleState, requestComplete,
    folderListing.projects, effectiveView, completeProjectMut]);
  useEffect(() => {
    if (menuOpenId && !orderedSessions.some((s) => s.id === menuOpenId) &&
      !inOpenFolder(menuOpenId) &&
      !findProjectRow((p) => p.id === menuOpenId) &&
      !(projectColumnOpen && projectMembers.some((s) => s.id === menuOpenId))) setMenuOpenId(null);
  }, [menuOpenId, orderedSessions, openFolders, folderListing.projects, projectColumnOpen, projectMembers]);
  const deleteMut = useMutation({
    mutationFn: (session: SessionToastTarget) => deleteSession(session.id),
    onSuccess: (_d, session) => {
      leaveIfOpen(session.id);
      dropFromLists(session.id, session.projectId);
      refreshSessionLists();
      showUndo(session, 'trash');
    },
    onError: (e: Error, session) =>
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'trash-error',
        headline: t('sessions.listMoveToTrashFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  // Trash pauses a public link rather than ending it (docs/share-links-design.md §3). That is worth
  // saying before the move: whoever has the link loses it now, and has it again if the session is
  // restored. A session nobody shared moves straight to Trash, with its Undo, as before.
  const requestTrash = (session: any, returnFocus?: RefObject<HTMLElement | null>): void => {
    const target = { id: session.id, title: session.title, projectId: session.projectMembership?.projectId };
    const shared = session.id === selectedId ? selectedShared : session.shared === true;
    if (!shared) {
      deleteMut.mutate(target);
      return;
    }
    void confirm({
      title: t('sessions.consoleTrashTitle'),
      description: t('sessions.consoleTrashShared'),
      confirmText: t('sessions.listMoveToTrash'),
      danger: true,
      cancelText: t('common.cancel'),
      onConfirm: () => deleteMut.mutate(target),
      returnFocus,
    });
  };
  // Download HTML, from the session's own menu: the whole transcript through the owner's routes
  // (lib/sessionExport), fetched only when asked — the module carries the app's stylesheet.
  const [downloadingHtml, setDownloadingHtml] = useState(false);
  const downloadHtml = async (session: any): Promise<void> => {
    if (downloadingHtml) return;
    setDownloadingHtml(true);
    try {
      const { downloadSessionHtml } = await import('../lib/sessionExport');
      await downloadSessionHtml({
        id: session.id,
        title: session.title,
        // The file's header names the state: with the facts, the state word and the marks (lib/sessionDisplay).
        status: sessionDisplayText(session) ?? sessionRunStateOf(session),
        createdAt: session.createdAt,
        startedAt: session.startedAt,
        lastTurnAt: session.lastTurnAt,
        workspace: { name: session.workspace?.name ?? null },
      });
    } catch (e) {
      message.error(t('sessions.consoleDownloadFailed'), (e as Error).message);
    } finally {
      setDownloadingHtml(false);
    }
  };
  // Copy link: the signed-in address, for the owner's own use — never the public one (§8).
  const copySessionLink = (session: any): void => {
    void copyText(appUrl(`/sessions/${encodeId(session.id)}`)).then((ok) =>
      ok ? message.success(t('settings.sharedLinksLinkCopied')) : message.error(t('settings.sharedLinksCopyFailed')),
    );
  };
  // Permanent delete (from Trash): unlike deleteMut there's no undo — the row and all its
  // data are gone — so it's always gated behind confirmPurge's modal.
  const purgeMut = useMutation({
    mutationFn: (session: SessionToastTarget) => purgeSession(session.id),
    onSuccess: (_d, session) => {
      drafts.current.delete(session.id);
      clearStoredSessionDraft(session.id);
      setSavedSessionDrafts((prev) => syncSessionDraftMap(prev, session.id, ''));
      leaveIfOpen(session.id);
      dropFromLists(session.id);
      refreshSessionLists();
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'purge',
        headline: t('sessions.consolePurged'),
        tone: 'danger',
        icon: 'trash',
      });
    },
    onError: (e: Error, session) =>
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'purge-error',
        headline: t('sessions.consolePurgeFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  const confirmPurge = (session: SessionToastTarget, returnFocus?: RefObject<HTMLElement | null>): void => {
    void confirm({
      title: t('sessions.listDeletePermanentlyTitle'),
      description: t('sessions.consolePurgeDetail'),
      confirmText: t('sessions.consoleDeletePermanently'),
      danger: true,
      cancelText: t('common.cancel'),
      onConfirm: () => purgeMut.mutate(session),
      returnFocus,
    });
  };
  // ── Picked rows and Empty Trash (docs/mocks/session-multi-select-trash) ─────────────────────────
  // Each picked row goes through the route one row's action uses, side by side; the rows leave the list
  // at once, and one toast reports them all. A row whose request failed comes back with the next read.
  const pickedRows = (): any[] => pickedIds.map((id) => orderedSessions.find((s: any) => s.id === id)).filter(Boolean);
  // In All the picked rows can be in either lifecycle: Complete takes the Open ones, Move to Open the Completed ones.
  const pickedIn = (state: 'OPEN' | 'COMPLETED'): any[] => pickedRows().filter((s: any) =>
    effectiveView !== 'all' || sessionLifecycleStateOf(s.id === selectedSession?.id ? selectedSession : s) === state);
  // Complete and Move to Open keep their rows in All, which lists both: only the picking ends.
  const leavePicked = (ids: readonly string[], stays = false): void => {
    if (stays) {
      clearPicked();
      return;
    }
    // The open conversation among them: on to the nearest row that stays, as leaveIfOpen does for one.
    if (selectedId && ids.includes(selectedId)) {
      if (scopeWorkspaceId) lastSessionByWorkspace.delete(scopeWorkspaceId);
      const idx = orderedSessions.findIndex((s: any) => s.id === selectedId);
      const stays = (s: any) => !ids.includes(s.id);
      const next = orderedSessions.slice(idx + 1).find(stays) ?? orderedSessions.slice(0, Math.max(idx, 0)).reverse().find(stays);
      const a = scopeWorkspaceId ?? workspacesForRunner[0]?.id;
      navigate(next ? sessionPath(next.id)
        : a ? `/workspaces/${encodeId(a)}${listSearch}` : `/settings/machines/${encodeId(runner.id)}${listSearch}`);
    }
    for (const id of ids) dropFromLists(id);
    clearPicked();
  };
  const settlePicked = async (
    rows: any[],
    run: (id: string) => Promise<unknown>,
  ): Promise<{ done: any[]; failed: number; error: string | null }> => {
    const results = await Promise.allSettled(rows.map((s) => run(s.id)));
    refreshSessionLists();
    const failure = results.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    return {
      done: rows.filter((_, i) => results[i].status === 'fulfilled'),
      failed: results.length - results.filter((r) => r.status === 'fulfilled').length,
      error: failure ? (failure.reason as Error)?.message ?? null : null,
    };
  };
  const trashPicked = (): void => {
    const rows = pickedRows();
    if (!rows.length) return;
    const go = async (): Promise<void> => {
      leavePicked(rows.map((s) => s.id));
      const { done, failed, error } = await settlePicked(rows, deleteSession);
      if (failed) message.error(t('sessions.consoleTrashSomeFailed', { failed: String(failed), total: String(rows.length) }), error);
      if (!done.length) return;
      message.sessionsNotice({
        event: 'trash',
        headline: t('sessions.consoleTrashedCount', { count: done.length }),
        icon: 'trash',
        action: {
          label: t('common.undo'),
          ariaLabel: t('sessions.consoleUndoTrashCount', { count: done.length }),
          onClick: () => {
            void Promise.allSettled(done.map((s) => restoreSession(s.id))).then(() => refreshSessionLists());
          },
        },
      });
    };
    // As for one row (requestTrash): Trash pauses a public link, which is said before the move.
    const shared = rows.filter((s) => (s.id === selectedId ? selectedShared : s.shared === true)).length;
    if (!shared) {
      void go();
      return;
    }
    void confirm({
      title: t('sessions.consoleTrashCountTitle', { count: rows.length }),
      description: t('sessions.consoleTrashCountShared', { count: shared }),
      confirmText: t('sessions.listMoveToTrash'),
      danger: true,
      cancelText: t('common.cancel'),
      onConfirm: () => void go(),
    });
  };
  // Complete, Gmail's Archive: the everyday way to clear several rows, with one Undo for them all. A row that
  // can't be completed stays picked out of it; questions still waiting on the owner are said once, as for one row.
  const completePicked = (): void => {
    const all = pickedIn('OPEN');
    const rows = all.filter((s) => sessionCapabilityOf(s.id === selectedSession?.id ? selectedSession : s, 'canComplete', true));
    if (all.length > rows.length) message.info(pickedWords.cannotComplete(all.length - rows.length));
    if (!rows.length) return;
    const requests = qc.getQueryData(ownerRequestsQuery('open').queryKey)?.requests ?? [];
    const asking = new Set(rows.filter((s) => questionsCompleteEnds(requests, s.id, Date.now()).length > 0).map((s) => s.id));
    const go = async (): Promise<void> => {
      leavePicked(rows.map((s) => s.id), effectiveView === 'all');
      const { done, failed, error } = await settlePicked(rows, (id) =>
        completeSession(id, asking.has(id) ? { withdrawPendingQuestions: true } : {}));
      if (failed) message.error(t('sessions.consoleCompleteSomeFailed', { failed: String(failed), total: String(rows.length) }), error);
      if (!done.length) return;
      message.sessionsNotice({
        event: 'complete',
        headline: t('sessions.consoleCompletedCount', { count: done.length }),
        tone: 'success',
        icon: 'check',
        action: {
          label: t('common.undo'),
          ariaLabel: t('sessions.consoleUndoCompleteCount', { count: done.length }),
          onClick: () => {
            void Promise.allSettled(done.map((s) => restoreSession(s.id))).then(() => refreshSessionLists());
          },
        },
      });
    };
    if (!asking.size) {
      void go();
      return;
    }
    void confirm({
      title: pickedWords.questionsTitle(asking.size),
      description: pickedWords.questionsBody,
      confirmText: completeWithQuestionsCopy(t).confirm,
      cancelText: t('common.cancel'),
      onConfirm: () => void go(),
    });
  };
  const restorePicked = async (): Promise<void> => {
    const rows = pickedIn('COMPLETED');
    if (!rows.length) return;
    leavePicked(rows.map((s) => s.id), effectiveView === 'all');
    const { done, failed, error } = await settlePicked(rows, restoreSession);
    if (failed) message.error(t('sessions.consoleOpenSomeFailed', { failed: String(failed), total: String(rows.length) }), error);
    if (done.length) message.sessionsNotice({ event: 'restore', headline: t('sessions.consoleOpenedCount', { count: done.length }), tone: 'success', icon: 'check' });
  };
  const purgePicked = (): void => {
    const rows = pickedRows();
    if (!rows.length) return;
    void confirm({
      title: pickedWords.purgeTitle(rows.length),
      description: pickedWords.purgeBody(rows.length),
      confirmText: t('sessions.consoleDeletePermanently'),
      danger: true,
      cancelText: t('common.cancel'),
      onConfirm: async () => {
        leavePicked(rows.map((s) => s.id));
        const { done, failed, error } = await settlePicked(rows, purgeSession);
        if (failed) message.error(t('sessions.consolePurgeSomeFailed', { failed: String(failed), total: String(rows.length) }), error);
        if (done.length) message.sessionsNotice({ event: 'purge', headline: t('sessions.consolePurgedCount', { count: done.length }), tone: 'danger', icon: 'trash' });
      },
    });
  };
  const pickedHas = (state: 'OPEN' | 'COMPLETED'): boolean => pickedIn(state).length > 0;
  const runPicked = (action: PickedAction): void => {
    setMenuOpenId(null);
    if (action === 'complete') completePicked();
    else if (action === 'delete') trashPicked();
    else if (action === 'restore') void restorePicked();
    else purgePicked();
  };
  // Empty Trash: everything this workspace's Trash lists, gone for good, in one request
  // (DELETE /sessions/trash). The rows leave at once; the server may take a while over many.
  const emptyTrash = (): void => {
    const workspaceId = scopeWorkspaceId;
    if (!workspaceId) return;
    const workspace = workspacesForRunner.find((a) => a.id === workspaceId);
    void confirm({
      title: pickedWords.emptyTitle,
      description: pickedWords.emptyBody(workspace?.name ?? null, hasMoreSessions ? null : listedSessions.length),
      confirmText: t('sessions.listEmptyTrash'),
      danger: true,
      cancelText: t('common.cancel'),
      onConfirm: async () => {
        leavePicked(pickableIds);
        try {
          const { purged } = await emptySessionTrash(workspaceId);
          message.sessionsNotice({ event: 'empty-trash', headline: t('sessions.consoleTrashEmptied'), detail: t('sessions.consolePurgedCount', { count: purged }), tone: 'danger', icon: 'trash' });
        } catch (e) {
          message.error(t('sessions.consoleEmptyTrashFailed'), (e as Error).message);
        } finally {
          refreshSessionLists();
        }
      },
    });
  };
  // Esc lets go of the picked rows; Delete or Backspace runs the bar's red button on them.
  useEffect(() => {
    if (!pickedIds.length) return;
    const onKey = (e: KeyboardEvent): void => {
      const t = e.target as HTMLElement | null;
      if (t && (t.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName))) return;
      if (e.key === 'Escape') {
        e.preventDefault();
        clearPicked();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault();
        runPicked(effectiveView === 'trash' ? 'purge' : 'delete');
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  // The settings' Name field (or Rename… on a row's ⋯) renames. Optimistically patch the title into
  // every cached session list (the header reads `selected.title` off that list, not the detail
  // query) — a project's sessions page included, where a row can be renamed too — so the new name
  // shows instantly; reconcile or roll back on settle.
  const renameMut = useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => renameSession(id, title),
    onMutate: ({ id, title }) => {
      const patch = (old: any[] | undefined) =>
        Array.isArray(old) ? old.map((s) => (s.id === id ? { ...s, title } : s)) : old;
      qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, patch);
      qc.setQueriesData<any[]>({ queryKey: ['project-sessions'] }, patch);
      patchListings(qc, (row) => (row.id === id ? { ...row, title } : row));
    },
    onError: (e: Error) => message.error(t('sessions.listRenameFailed'), e.message),
    onSettled: () => {
      refreshSessionLists();
      void qc.invalidateQueries({ queryKey: ['project-sessions'] });
    },
  });
  // Pin/unpin a session to the top of the list. Optimistically flip pinnedAt in every cached
  // list (mirrors renameMut) so the row jumps immediately; reconcile on settle.
  const pinMut = useMutation({
    mutationFn: ({ id, pin }: { id: string; pin: boolean; projectId?: string }) =>
      pin ? pinSession(id) : unpinSession(id),
    onMutate: ({ id, pin, projectId }) => {
      const patch = (old: any[] | undefined) =>
        Array.isArray(old)
          ? old.map((s) =>
              s.id === id ? { ...s, pinnedAt: pin ? new Date().toISOString() : null } : s,
            )
          : old;
      qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, patch);
      if (projectId) qc.setQueriesData<any[]>({ queryKey: ['project-sessions', projectId] }, patch);
      patchListings(qc, (row) => (row.id === id ? { ...row, pinnedAt: pin ? new Date().toISOString() : null } : row));
    },
    onError: (e: Error, { pin }) =>
      message.error(t(pin ? 'sessions.consolePinFailed' : 'sessions.consoleUnpinFailed'), e.message),
    onSettled: (_data, _error, { projectId }) => {
      refreshSessionLists();
      if (projectId) void qc.invalidateQueries({ queryKey: ['project-sessions', projectId] });
    },
  });
  // A tapped swipe button (or a full swipe) runs the same request as the row's menu
  // action; the row settles closed either way.
  // `returnFocus`: the ⋯ the action was picked from, which a confirmation it opens hands focus back to.
  const runSwipeAction = (action: SwipeAction, s: any, returnFocus?: RefObject<HTMLElement | null>): void => {
    setSwipeOpen(null);
    if (action === 'complete') requestComplete(s);
    else if (action === 'restore') requestRestore(s);
    else if (action === 'pin') pinMut.mutate({ id: s.id, pin: !s.pinnedAt, projectId: s.projectMembership?.projectId });
    else if (action === 'share') setShareRow(s);
    else if (action === 'move') openMove(s);
    else if (action === 'delete') requestTrash(s, returnFocus);
    else confirmPurge({ id: s.id, title: s.title }, returnFocus);
  };
  // Apply the menu's complete selection in one write. Optimistically patch every list scope so the
  // checkmarks, row dots and tag grouping move immediately; the server response restores its order.
  const setTagsMut = useMutation({
    mutationFn: ({ id, tagIds }: { id: string; tagIds: string[] }) => setSessionTags(id, tagIds),
    onMutate: ({ id, tagIds }) => {
      const previousLists = qc.getQueriesData<any[]>({ queryKey: ['sessions'] });
      const previousDetail = qc.getQueryData<any>(['session', id]);
      const tags = sessionTags.filter((t) => tagIds.includes(t.id));
      qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, (old) =>
        Array.isArray(old) ? old.map((s) => (s.id === id ? { ...s, tags } : s)) : old,
      );
      patchListings(qc, (row) => (row.id === id ? { ...row, tags } : row));
      qc.setQueryData<any>(['session', id], (old: any) => (old ? { ...old, tags } : old));
      return { previousLists, previousDetail };
    },
    onSuccess: (tags, { id }) => {
      qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, (old) =>
        Array.isArray(old) ? old.map((s) => (s.id === id ? { ...s, tags } : s)) : old,
      );
      patchListings(qc, (row) => (row.id === id ? { ...row, tags } : row));
      qc.setQueryData<any>(['session', id], (old: any) => (old ? { ...old, tags } : old));
    },
    onError: (e: Error, { id }, context) => {
      context?.previousLists.forEach(([key, value]) => qc.setQueryData(key, value));
      if (context?.previousDetail !== undefined) {
        qc.setQueryData(['session', id], context.previousDetail);
      }
      message.error(t('sessions.consoleTagsFailed'), e.message);
    },
    onSettled: (_data, _error, { id }) => {
      tagSaveInFlight.current = false;
      refreshSessionLists();
      void qc.invalidateQueries({ queryKey: ['session', id], exact: true });
    },
  });
  // The header ⋯'s Tags level (docs/mocks/session-header-menu). `toggleTag` is declared further down;
  // the level only calls it on a press, after this render.
  const headerTagIds = ((selected?.tags ?? []) as SessionTagRef[]).map((t) => t.id);
  const headerTagLevel = useSessionTagLevel({
    library: sessionTags,
    selectedIds: headerTagIds,
    saving: setTagsMut.isPending,
    onToggle: (id) => toggleTag(id),
    onCreated: (tag) => {
      void qc.invalidateQueries({ queryKey: ['session-tags'] });
      if (!selected || tagSaveInFlight.current) return;
      tagSaveInFlight.current = true;
      rememberSessionTag(tag.id);
      setTagsMut.mutate({ id: selected.id, tagIds: [...headerTagIds, tag.id] });
    },
  });
  // Initialize git… on a folder that is not a repository: flip autoInitGit so the runner `git
  // init`s the workDir when the workspace's next session starts. Refetching workspaces settles
  // the notice: every session of the workspace has had its answer.
  const enableIsoMut = useMutation({
    mutationFn: (workspaceId: string) => enableWorkspaceIsolation(workspaceId),
    onSuccess: (_data, workspaceId) => {
      message.success(
        t('sessions.consoleSharedFolderGitQueued'),
        workspacesForRunner.find((a) => a.id === workspaceId)?.workDir ?? undefined,
      );
      void qc.invalidateQueries({ queryKey: workspacesQuery().queryKey });
    },
    onError: (e: Error) => message.error(t('sessions.consoleSharedFolderGitFailed'), e.message),
  });
  const askEnableIsolation = (workspaceId: string) => {
    const ws = workspacesForRunner.find((a) => a.id === workspaceId);
    void confirm({
      title: t('sessions.consoleSharedFolderConfirmTitle'),
      width: 460,
      description: <InitializeGitSteps path={ws?.workDir} workspace={ws?.name} />,
      confirmText: t('sessions.consoleSharedFolderConfirm'),
      // Swallow a rejected enable (onError already toasts) so the confirmation closes cleanly
      // instead of holding its own copy of the error.
      onConfirm: () => enableIsoMut.mutateAsync(workspaceId).catch(() => {}),
    });
  };
  // The notice's ✕ on a folder that is not a repository: keep it as a plain folder by turning the
  // workspace's isolation off, which is what its sessions already do. Undo turns it back on.
  const keepSharedMut = useMutation({
    mutationFn: ({ workspaceId, on }: { workspaceId: string; on: boolean }) => setWorkspaceWorktree(workspaceId, on),
    onSuccess: (_data, { workspaceId, on }) => {
      void qc.invalidateQueries({ queryKey: workspacesQuery().queryKey });
      if (on) return;
      const ws = workspacesForRunner.find((a) => a.id === workspaceId);
      showToast({
        message: ws?.name
          ? t('sessions.consoleSharedFolderIsolationOff', { workspace: ws.name })
          : t('sessions.consoleSharedFolderIsolationOffHere'),
        detail: t('sessions.consoleSharedFolderIsolationOffDetail'),
        tone: 'neutral',
        key: `keep-shared-${workspaceId}`,
        action: {
          label: t('common.undo'),
          ariaLabel: t('sessions.consoleSharedFolderUndoLabel'),
          onClick: () => keepSharedMut.mutate({ workspaceId, on: true }),
        },
      });
    },
    onError: (e: Error, { on }) =>
      message.error(t(on ? 'sessions.consoleSharedFolderOnFailed' : 'sessions.consoleSharedFolderOffFailed'), e.message),
  });
  // Repair the machine's shared checkout when the runner reports it stuck mid-merge (which blocks
  // every session's merge there). Async like the others: the runner does it on its next heartbeat,
  // and refetching workspaces is what clears the warning, since repoHealth rides that payload.
  const repoCleanupMut = useMutation({
    mutationFn: (workspaceId: string) => cleanUpWorkspaceRepo(workspaceId),
    onSuccess: () => {
      message.success(t(REPO_CLEANUP_QUEUED));
      void qc.invalidateQueries({ queryKey: workspacesQuery().queryKey });
    },
    onError: (e: Error) => message.error(t('sessions.consoleCleanupFailed'), e.message),
  });
  const askCleanUpRepo = (workspaceId: string, root: string) => {
    const cleanup = repoCleanupConfirm(root, t);
    void confirm({
      title: cleanup.title,
      description: cleanup.content,
      confirmText: cleanup.okText,
      onConfirm: () => repoCleanupMut.mutateAsync(workspaceId).catch(() => {}),
    });
  };
  // Merge this session's worktree branch into main on the runner that ran it. Async: the
  // runner merges on its next heartbeat and the outcome lands on sessionDetail.mergeStatus
  // (the status bar polls while pending). Invalidate detail so 'pending' shows immediately.
  const mergeMut = useMutation({
    mutationFn: (vars: SessionToastTarget & { target?: string; recoveryAction?: MergeRecoveryAction; previewId?: string }) =>
      mergeSessionToMain(vars.id, vars.target, vars.recoveryAction, vars.previewId),
    onSuccess: (answer, vars) => {
      // A landing holds the branch, so nothing runs yet: the session reads its place in the line.
      if (answer?.outcome === 'QUEUED_BEHIND_HOLD') {
        void qc.invalidateQueries({ queryKey: ['session', vars.id] });
        return;
      }
      qc.setQueryData<any>(['session', vars.id], (old: any) =>
        old
          ? { ...old, mergeStatus: 'pending', mergeTarget: vars.target ?? old.mergeTarget, mergeError: null }
          : old,
      );
      if (vars.recoveryAction === 'preview') {
        void qc.invalidateQueries({ queryKey: ['session', vars.id] });
        return;
      }
      const token = ++pendingOperationSeq.current;
      setPendingSessionOperations((current) => ({
        ...current,
        [vars.id]: { ...vars, token, kind: 'merge' },
      }));
      void qc.invalidateQueries({ queryKey: ['session', vars.id] });
    },
    onError: (e: Error, vars) =>
      message.sessionNotice({
        sessionId: vars.id,
        sessionTitle: vars.title,
        event: 'merge-request-error',
        headline: vars.target ? t('sessions.consoleMergeStartFailedInto', { target: vars.target }) : t('sessions.consoleMergeStartFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  const repairRecoveryMut = useMutation({
    mutationFn: (preparePr: boolean) => {
      if (!selectedId || !detailForSelected?.mergeRecovery) throw new Error(t('sessions.consoleNoRepairContext'));
      return createMergeRepairSession(selectedId, preparePr);
    },
    onSuccess: (session) => {
      // The server hands the next step to the repair session already attached when it can go on (S2).
      const continued = !!selectedId
        && qc.getQueryData<SessionDetail>(['session', selectedId])?.mergeRepairSession?.id === session.id;
      if (selectedId) {
        qc.setQueryData<any>(['session', selectedId], (old: any) =>
          old ? { ...old, mergeRepairSession: session } : old,
        );
        void qc.invalidateQueries({ queryKey: ['session', selectedId], exact: true });
      }
      message.sessionNotice({ sessionId: session.id, sessionTitle: session.title ?? t('sessions.consoleMergeRepair'), event: 'merge-repair',
        headline: t(continued ? 'sessions.consoleRepairHanded' : 'sessions.consoleRepairStarted'),
        detail: t('sessions.consoleRepairOpening'), tone: 'info' });
      navigate(`/sessions/${encodeId(session.id)}`);
      refreshSessionLists();
    },
    onError: (e: Error) => message.error(t('sessions.consoleRepairFailed'), e.message),
  });
  // Resolve a merge conflict in-session: revive the session so its own workspace rebases the branch
  // onto the target that conflicted and fixes the conflicts (it has the context for its own
  // changes); the rebase bakes the resolution into the branch's commits, so the runner's rebase
  // merge then fast-forwards cleanly. resume() clears the stale mergeStatus, so the bar offers
  // "Merge to <target>" again once the workspace finishes.
  const resolveMut = useMutation({
    mutationFn: (vars: SessionToastTarget & { branch: string; target: string }) => {
      const content =
        'Rebase this branch onto the latest ' +
          vars.target +
          ' and resolve any conflicts.\n\n' +
          "You're in this session's isolated git worktree, checked out on " +
          vars.branch +
          '. Run git rebase ' +
          vars.target +
          ' — it may stop on conflicts. For each, resolve every conflict' +
          ' using your knowledge of the changes made on this branch, git add the resolved' +
          ' files, then git rebase --continue, repeating until the rebase completes. Do not' +
          ' push. Once the rebase finishes, the branch can be merged into ' +
          vars.target +
          ' cleanly from the status bar above the composer.';
      const operation = resolveConflictLogicalSendToken(resolveConflictOperationRef.current, {
        sessionId: vars.id,
        branch: vars.branch,
        target: vars.target,
        content,
      });
      resolveConflictOperationRef.current = operation;
      return resumeSession(
        vars.id,
        content,
        undefined,
        undefined,
        undefined,
        operation.clientTurnId,
      );
    },
    onSuccess: (_d, vars) => {
      resolveConflictOperationRef.current = null;
      message.sessionNotice({
        sessionId: vars.id,
        sessionTitle: vars.title,
        event: 'resolve-conflict',
        headline: t('sessions.consoleConflictStarted'),
        tone: 'info',
        icon: 'sync',
      });
      void qc.invalidateQueries({ queryKey: ['session', vars.id] });
      refreshSessionLists();
    },
    onError: (e: Error, vars) =>
      message.sessionNotice({
        sessionId: vars.id,
        sessionTitle: vars.title,
        event: 'resolve-conflict-error',
        headline: t('sessions.consoleConflictFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  // Hand a failed commit to the session: its own agent can see what refused the commit (a held
  // index.lock, most often), clear it and commit — what the runner will not do unasked. resume()
  // clears the settled commit error, so the bar offers Commit afresh while the agent works.
  const resolveCommitMut = useMutation({
    mutationFn: (vars: SessionToastTarget & { branch: string; why: string }) => {
      const content = resolveCommitPrompt(vars.branch, vars.why);
      const operation = logicalSendToken(resolveCommitOperationRef.current, {
        operation: 'resolve-commit',
        sessionId: vars.id,
        branch: vars.branch,
        content,
      });
      resolveCommitOperationRef.current = operation;
      return resumeSession(vars.id, content, undefined, undefined, undefined, operation.clientTurnId);
    },
    onSuccess: (_d, vars) => {
      resolveCommitOperationRef.current = null;
      message.sessionNotice({
        sessionId: vars.id,
        sessionTitle: vars.title,
        event: 'resolve-commit',
        headline: t('sessions.consoleCommitHanded'),
        tone: 'info',
        icon: 'sync',
      });
      void qc.invalidateQueries({ queryKey: ['session', vars.id] });
      refreshSessionLists();
    },
    onError: (e: Error, vars) =>
      message.sessionNotice({
        sessionId: vars.id,
        sessionTitle: vars.title,
        event: 'resolve-commit-error',
        headline: t('sessions.consoleCommitHandFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  // Commit a live session's uncommitted worktree changes onto its branch. Like merge it runs
  // on the runner (heartbeat round-trip) and the outcome lands on commitStatus/worktreeDirty;
  // committing is safe/local so it fires directly (no confirm). Invalidate detail so 'pending'
  // shows immediately and the poll above picks up the runner's outcome.
  const commitMut = useMutation({
    mutationFn: (session: SessionToastTarget) => commitSession(session.id),
    onSuccess: (_d, session) => {
      qc.setQueryData<any>(['session', session.id], (old: any) =>
        old ? { ...old, commitStatus: 'pending', commitError: null } : old,
      );
      const token = ++pendingOperationSeq.current;
      setPendingSessionOperations((current) => ({
        ...current,
        [session.id]: { ...session, token, kind: 'commit' },
      }));
      void qc.invalidateQueries({ queryKey: ['session', session.id] });
    },
    onError: (e: Error, session) =>
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'commit-request-error',
        headline: t('sessions.consoleCommitStartFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  // Adopt the worktree's actual HEAD branch (after an in-worktree `git checkout -b`) as the
  // session's tracked branch, so Merge/diff act on the real work instead of a stale "In main".
  // Pure server-side re-point; invalidate detail so the bar re-derives (divergence clears).
  const adoptMut = useMutation({
    mutationFn: (session: SessionToastTarget) => adoptSessionBranch(session.id),
    onSuccess: (res, session) => {
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'adopt-branch',
        headline: t('sessions.consoleNowTracking', { branch: res.branch }),
        tone: 'info',
        icon: 'branch',
      });
      void qc.invalidateQueries({ queryKey: ['session', session.id] });
    },
    onError: (e: Error, session) =>
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'adopt-branch-error',
        headline: t('sessions.consoleTrackFailed'),
        detail: e.message,
        tone: 'error',
      }),
  });
  // Close a failed merge's strip (its ✕). Cleared in the cache at once so the strip goes as it is
  // pressed; the server clears the stored failure, and a refusal puts the strip back.
  const dismissMergeMut = useMutation({
    mutationFn: (session: SessionToastTarget) => dismissMergeFailure(session.id),
    onMutate: (session) => {
      const previousDetail = qc.getQueryData<any>(['session', session.id]);
      qc.setQueryData<any>(['session', session.id], (old: any) =>
        old ? { ...old, mergeStatus: null, mergeError: null } : old,
      );
      return { previousDetail };
    },
    onError: (e: Error, session, context) => {
      if (context?.previousDetail !== undefined) qc.setQueryData(['session', session.id], context.previousDetail);
      message.sessionNotice({
        sessionId: session.id,
        sessionTitle: session.title,
        event: 'dismiss-merge-failure-error',
        headline: t('sessions.consoleDismissMergeFailed'),
        detail: e.message,
        tone: 'error',
      });
    },
    onSettled: (_data, _error, session) => {
      void qc.invalidateQueries({ queryKey: ['session', session.id], exact: true });
    },
  });
  // Change a LIVE session's model / mode / effort / fast mode / provider, mid-turn included.
  // Optimistically patch the cached session so the pill updates instantly: its list row, and its detail, which is
  // all the console draws from when the loaded list does not hold the session. Server-side the runner
  // tells the running engine, or re-spawns claude --resume with the new flag when it is a provider
  // or fast mode (or a runtime with no control channel). Revert + surface the error on failure.
  // Keyed on effectiveView to match the (view-scoped) sessions query that renders the list.
  const configMut = useMutation({
    mutationFn: (cfg: {
      model?: string;
      permissionMode?: string;
      effort?: string;
      fastMode?: boolean;
      provider?: string;
      account?: string;
    }) => updateSessionConfig(selected!.id, cfg),
    onMutate: async (cfg) => {
      if (cfg.permissionMode !== undefined) setModePickedAt({ sessionId: selected!.id, at: Date.now() });
      await qc.cancelQueries({ queryKey: sessionsKey });
      const prev = qc.getQueryData<any[]>(sessionsKey);
      qc.setQueryData<any[]>(sessionsKey, (old) =>
        (old ?? []).map((s) => (s.id === selected!.id ? { ...s, ...cfg } : s)),
      );
      // The listing the column reads, when it is read a page at a time.
      const listingKey = listingOpts.queryKey;
      const prevListing = qc.getQueryData(listingKey);
      if (prevListing) {
        await qc.cancelQueries({ queryKey: listingKey });
        qc.setQueryData(listingKey, patchListingRows(prevListing, (row) =>
          (row.id === selected!.id ? { ...row, ...cfg } as typeof row : row)) as typeof prevListing);
      }
      const detailKey = ['session', selected!.id];
      await qc.cancelQueries({ queryKey: detailKey, exact: true });
      const prevDetail = qc.getQueryData<any>(detailKey);
      qc.setQueryData<any>(detailKey, (old: any) => (old ? { ...old, ...cfg } : old));
      return { prev, prevListing, listingKey, prevDetail, detailKey };
    },
    onError: (e: Error, cfg, ctx) => {
      if (ctx?.prev) qc.setQueryData(sessionsKey, ctx.prev);
      if (ctx?.prevListing) qc.setQueryData(ctx.listingKey, ctx.prevListing);
      if (ctx?.prevDetail) qc.setQueryData(ctx.detailKey, ctx.prevDetail);
      // Named by what was picked: a provider switch carries the model, mode and effort that follow
      // it, and a model switch its mode and effort.
      message.error(
        t(cfg.provider !== undefined
          ? 'sessions.consoleProviderFailed'
          : cfg.model !== undefined
            ? 'sessions.consoleModelFailed'
            : cfg.permissionMode !== undefined
              ? 'sessions.consoleModeFailed'
              : cfg.effort !== undefined
                ? 'sessions.consoleEffortFailed'
                : 'sessions.consoleSpeedFailed'),
        e.message,
      );
    },
    onSettled: (_data, _error, _cfg, ctx) => {
      refreshSessionLists();
      if (ctx) void qc.invalidateQueries({ queryKey: ctx.detailKey, exact: true });
    },
  });
  // Move a session to another of its runner's accounts, or back onto Automatic (switchAccount). The
  // gauge, its popover and the menu read the session's detail, so that is re-read with the list.
  const accountMut = useMutation({
    mutationFn: ({ id, account }: { id: string; account: string }) => switchSessionAccount(id, account),
    onError: (e: Error) => {
      message.error(t('sessions.consoleAccountFailed'), e.message);
    },
    onSettled: (_result, _error, vars) => {
      refreshSessionLists();
      void qc.invalidateQueries({ queryKey: ['session', vars.id] });
    },
  });

  // Attach images to a live/resumable session (scoped to its id) or while composing a new
  // one (uploaded unscoped, then scoped to the session the send creates). The bytes wait on the
  // control plane until the runner reads the message, so attaching asks what sending asks: a runner
  // that takes work, which an asleep managed runner does (it wakes for the send). The `+` menu still
  // offers both items, and picking into a state where this is false reports why instead of dropping the file.
  const canAttach =
    runnerTakesWork &&
    !selectedTrashed &&
    !sameSessionSendBlocked &&
    (selected ? live || resumable : composing);
  const { addImage, stageRestored, removeImage } = useComposerImages(canAttach, selected?.id, setImages);
  // A send waits for every staged upload to finish (so all ids are known), and goes out
  // with whatever images are ready plus the text. Either text or an image is enough.
  const uploading = images.some((im) => im.status === 'uploading');
  const readyImages = images.filter((im) => im.status === 'done' && im.id);

  function showLocalStatus(): void {
    const planRow = shownPlanUsage
      ? bindingPlanUsageRow(currentPlanUsageRows(modelPlanUsage(shownPlanUsage, shownModel)))
      : undefined;
    const rows = localStatusRows({
      surface: 'Web',
      runnerName: runnerShownName,
      runnerOnline: runner.online,
      activeSessions: runner.activeSessions,
      maxConcurrent: runner.maxConcurrent,
      sessionTitle: selected?.title ?? (selectedMissing ? t('sessions.consoleSessionNotFound') : null),
      sessionStatus: selectedSession
        ? statusLabel(selectedSession, selectedWatchingWord, runnerShownName, managedOfflineLabel, t)
        : selectedMissing
          ? t('sessions.consoleNotFoundWord')
          : null,
      workspaceName: shownWorkspaceName,
      engine: ENGINE_CLI_NAMES[shownEngine],
      provider: providerNameOn(shownEngine, shownProviderChoice(shownProvider)),
      model: shownModel,
      // The capsule's own words, so `/status` and the composer cannot disagree about the mode running.
      permissionMode: shownModeCapsule.label,
      effort: shownEffort,
      // The pill's own answer, so `/status` and the composer row cannot disagree: usable says
      // there is a lane, shown says this session is in it.
      fastMode: fastModeUsable && shownFastMode,
      contextTokens,
      contextWindow:
        shownEngine === AgentProvider.OPENCODE && shownModel === ''
          ? undefined
          : (reportedContextWindow ??
            contextWindowFor(shownModel, runner.modelCatalog, configuredProviders, shownProvider)),
      planUsageLabel: planRow?.label,
      planUsagePercent: planRow?.percent,
    });
    pinToBottom();
    setLocalStatusCards((prev) => [
      ...prev.slice(-4),
      { id: `status-${Date.now()}-${Math.random().toString(36).slice(2)}`, rows },
    ]);
  }

  const selectedRunStatus = selected ? sessionRunStatusOf(selectedSession ?? selected) : null;
  const selectedNumTurns = Number(
    (selectedSession as { numTurns?: number } | undefined)?.numTurns
      ?? (selected as { numTurns?: number } | undefined)?.numTurns
      ?? 0,
  );
  const defaultSendIntent = defaultSessionTurnIntent({
    live: !!selected && !!live,
    status: selectedRunStatus,
    numTurns: selectedNumTurns,
    nextTurnQueued: visibleQueuedTurns.some((turn) => turn.placement === 'queued' && turn.delivery == null),
  });

  // The setup card's Create workspace (owner 2026-11-16): the workspace alone, in the folder and under the
  // name the card was given. The list then says the machine has one, and the console moves on to its new
  // session page (WorkspaceConsole), with the engine and credential picked here as its draft's.
  const createWorkspace = useMutation({
    mutationFn: ({ folder, name, runnerIds }: { runnerIds: string[]; folder: PickedFolder; name: string; history: HistoryChoice | null }) =>
      api<{ id: string }>('/workspaces', {
        method: 'POST',
        body: workspaceCreateBody(folder, name, runnerIds),
      }),
    onSuccess: async (made, { history, runnerIds }) => {
      if (history) void startHistoryImport(made.id, history.history, history.mode, message, refreshSessionLists);
      if (draftHere && runnerIds[0] === runner.id) setDraftPick({ ...draftHere, workspaceId: made.id });
      await qc.invalidateQueries({ queryKey: ['workspaces'] });
      // For a bare machine, WorkspaceConsole moves on to the first workspace once the list updates;
      // when adding another workspace (`?add=1`), navigate straight to the new workspace's draft.
      if (addsWorkspace || runnerIds[0] !== runner.id) navigate(`/workspaces/${encodeId(made.id)}/new`);
    },
  });
  const resetCreateWorkspace = createWorkspace.reset;
  useEffect(() => {
    resetCreateWorkspace();
  }, [runner.id, resetCreateWorkspace]);

  // Refresh trial eligibility whenever the runner's reported engines change (including the first heartbeat on a
  // Preparing managed runner, whether or not OpenCode is installed) or its managed lifecycle state transitions.
  const trialRefreshKey = `${
    runner.engines == null
      ? 'unreported'
      : runner.engines
          .map(
            (e) =>
              `${e.engine}:${e.installed ? 1 : 0}:${e.auth ?? ''}:${e.installationError ?? ''}:${(e.accounts ?? []).map((a) => a.auth ?? '').join('/')}`,
          )
          .join('|')
  }#${managed?.status.managementState ?? ''}#${managed?.status.reason?.code ?? ''}`;
  const prevTrialRefreshKey = useRef(trialRefreshKey);
  useEffect(() => {
    if (prevTrialRefreshKey.current !== trialRefreshKey) {
      prevTrialRefreshKey.current = trialRefreshKey;
      void qc.invalidateQueries({ queryKey: ['free-model-trial', runner.id] });
    }
  }, [trialRefreshKey, qc, runner.id]);
  const trialOffer = !teamShared && !selectedId && !orbitStart && trialEligibility.data?.eligible ? trialModelOf(trialEligibility.data) : null;
  // No model of the owner's, and this machine cannot run OpenCode's free ones either (Orbit Cloud while the trial is
  // off, or no working OpenCode): the menu offers none of them, and the chip says No model (board free-model-trial/04 ②).
  // While a brand-new managed runner has not reported its engines yet, OPENCODE_NOT_INSTALLED only means it is still
  // preparing; once its first heartbeat arrives, trialEligibility refreshes above.
  const freeModelsCantRun =
    !teamShared && !selectedId &&
    FREE_MODELS_CANT_RUN.has(trialEligibility.data?.reason ?? '') &&
    !(trialEligibility.data?.reason === 'OPENCODE_NOT_INSTALLED' && !!managed && !runner.engines);
  // The card's own sign-ins: the login CLIs this machine has installed.
  const trialSignInEngines = installedLogins(runner.engines);
  const releasedHeldRef = useRef<string | null>(null);
  // The held first message goes, as it was typed: on the trial (the card's press), on the engine a sign-in from
  // the card made work, or — a model connected some other way — as any first message goes.
  const releaseHeld = (extra: Pick<ComposerSendVars, 'freeTrial' | 'orbitModel' | 'signedInEngine'>): void => {
    const held = heldForTrial && pendingSendsRef.current.get(heldForTrial.key);
    // Once for each held message: Start free answers later than its press, and a fresh eligibility read may come first.
    if (!heldForTrial || !held || send.isPending || releasedHeldRef.current === heldForTrial.key) return;
    releasedHeldRef.current = heldForTrial.key;
    const next = { ...held, ...extra };
    pendingSendsRef.current.set(heldForTrial.key, next);
    setHeldForTrial(null);
    setDraftPending((turn) =>
      turn?.key === heldForTrial.key ? { ...turn, pending: { state: 'sending', afterSeq: 0 } } : turn,
    );
    send.mutate(next);
  };
  const heldEligibility = heldForTrial && !selectedId ? trialEligibility.data : undefined;
  useEffect(() => {
    if (!heldEligibility) return;
    // Start free pressed in another tab: the message goes on Orbit's model.
    if (orbitStart?.accepted) releaseHeld({ orbitModel: orbitStart.model.value });
    // Connected while the message waited (a key, a sign-in elsewhere): the card is no longer the question.
    else if (!orbitStart && !heldEligibility.eligible) releaseHeld({});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [heldEligibility]);

  // Start free: the acceptance gives the credit, then the held message goes. One that fails leaves it held, under the card.
  const startOnOrbitModel = async (model: string): Promise<void> => {
    await acceptOrbitModelsCredit();
    // Another conversation was opened meanwhile: the message waits, and goes when this page is back.
    if (!selectedIdRef.current) releaseHeld({ orbitModel: model });
    for (const queryKey of [['free-model-trial'], providersQuery().queryKey, workspacesQuery().queryKey]) {
      void qc.invalidateQueries({ queryKey });
    }
  };

  // A machine's own page sends nothing: with no workspace it is the setup card's, which makes one, and
  // with one it is on its way to that workspace's page.
  const sendFromComposer = (sent: ComposerSendVars): void => {
    if (machineDraft) return;
    const vars: ComposerSendVars = {
      ...sent,
      ...(!selected && draftVisibility ? { visibility: draftVisibility } : {}),
      ...(!selected && !sent.shell && !sent.held && draftFeedback
        ? {
            content: withFeedbackReference(sent.content, draftFeedback),
            attachmentIds: draftFeedback.images.map((image) => image.id),
            attachmentRefs: draftFeedback.images,
            feedback: { ...draftFeedback, words: sent.content },
          }
        : {}),
    };
    // A message leaves the box now and waits as its own bubble (lib/pendingSend): in the transcript of
    // a session that exists, or — a new session's first message — on the new-session page, keyed so
    // its Retry opens no second session. A `!cmd` settles into a Bash card rather than a bubble, so
    // it keeps the box.
    if (!selected && !vars.shell && !vars.held) {
      const clientRequestId = compatibleUuid();
      const key = `pending:${clientRequestId}`;
      // No model connected and the trial offered: an account that accepted it once goes straight onto it; one
      // that has not holds the message under the card ('Not sent yet'), which sends it.
      // First run's Use a free model for now, pressed in this browser, is the card's press made ahead (board
      // guide-in-ask/05 part 4): the message goes on the trial and carries the acceptance.
      const trial = trialOffer && trialEligibility.data
        ? { model: trialOffer.id, consented: trialEligibility.data.consented, chosen: readModelStepChoice(me.data?.id) === 'free' }
        : null;
      const pendingVars: ComposerSendVars = {
        ...vars,
        clientRequestId,
        pendingKey: key,
        ...(trial?.consented ? { freeTrial: { model: trial.model, consent: false } } : {}),
        ...(trial && !trial.consented && trial.chosen ? { freeTrial: { model: trial.model, consent: true } } : {}),
        // Accepted once: straight onto Orbit's model, unless another provider was picked for this draft.
        ...(orbitStart?.accepted && pickedProvider === orbitStart.row.slug
          ? { orbitModel: orbitModel(model)?.value ?? orbitStart.model.value }
          : {}),
      };
      const holds = !!orbitOffer || (!!trial && !trial.consented && !trial.chosen);
      pendingSendsRef.current.set(key, pendingVars);
      setDraftPending({
        key,
        sessionId: '',
        source: 'local',
        text: vars.content,
        acceptedAt: new Date().toISOString(),
        attachments: pendingAttachmentsOf(vars),
        pending: { state: holds ? 'held' : 'sending', afterSeq: 0 },
      });
      setText('');
      setComposerRefs({});
      setImages([]);
      setDraftFeedback(null);
      if (holds) setHeldForTrial({ key, orbit: !!orbitOffer, connecting: false });
      else send.mutate(pendingVars);
      return;
    }
    if (selected && !vars.shell && !vars.held) {
      const clientTurnId = compatibleUuid();
      const key = `pending:${clientTurnId}`;
      const pendingVars = { ...vars, clientTurnId, pendingKey: key };
      pendingSendsRef.current.set(key, pendingVars);
      setAcceptedUserTurns((current) =>
        withPendingSend(current, {
          key,
          sessionId: selected.id,
          source: 'local',
          text: vars.content,
          acceptedAt: new Date().toISOString(),
          attachments: pendingAttachmentsOf(vars),
          pending: { state: 'sending', afterSeq: newestSeq(transcriptEvents) },
        }),
      );
      setText('');
      setComposerRefs({});
      setImages([]);
      send.mutate(pendingVars);
      return;
    }
    send.mutate(vars);
  };
  // A `Not sent` bubble's two ways on. Retry is the same send again — the same key on the wire, so a
  // send that did arrive is answered with its turn instead of being taken twice. One send at a time,
  // as from the composer (decision Ⓐ): a press while another is on its way waits for it.
  const retryPendingSend = (key: string): void => {
    const vars = pendingSendsRef.current.get(key);
    if (!vars || send.isPending) return;
    setDraftPending((turn) =>
      turn?.key === key && turn.pending ? { ...turn, pending: { state: 'sending', afterSeq: 0 } } : turn,
    );
    setAcceptedUserTurns((current) =>
      current.map((turn) =>
        turn.key === key && turn.pending
          ? { ...turn, pending: { state: 'sending', afterSeq: turn.pending.afterSeq } }
          : turn,
      ),
    );
    send.mutate(vars);
  };
  const putBackPendingSend = (key: string): void => {
    const vars = pendingSendsRef.current.get(key);
    if (!vars) return;
    pendingSendsRef.current.delete(key);
    setAcceptedUserTurns((current) => dropPendingSend(current, key));
    setDraftPending((turn) => (turn?.key === key ? null : turn));
    if (vars.feedback) {
      const { words, ...report } = vars.feedback;
      setDraftFeedback(report);
      restoreUndelivered?.(words, pendingAttachmentsOf({ ...vars, attachmentIds: [] }));
      return;
    }
    restoreUndelivered?.(vars.content, pendingAttachmentsOf(vars));
  };
  // The first message's bubble, as the one event of the conversation it opens.
  const draftPendingEvents = useMemo(
    () => (draftPending ? [acceptedUserTurnEvent(draftPending, 1) as RunEvent] : []),
    [draftPending],
  );
  const pendingSendActions = useRef({ retry: retryPendingSend, putBack: putBackPendingSend });
  pendingSendActions.current = { retry: retryPendingSend, putBack: putBackPendingSend };
  const pendingSend = useMemo(
    () => ({
      retry: (key: string) => pendingSendActions.current.retry(key),
      putBack: (key: string) => pendingSendActions.current.putBack(key),
    }),
    [],
  );

  const onSend = (intentOverride?: SessionTurnIntent): void => {
    // Only "queue for next turn" (⌥Enter, a held Send) names an intent: otherwise the server places
    // the message — into the running turn, behind what waits, or into the turn that is starting.
    const intent = intentOverride;
    const c = text.trim();
    if (send.isPending) return;
    const commandName = slashCommandName(c);
    // Enter reaches here without the Send button's canSend: a key with no model sends nothing either way.
    if (shownNoModelsKey && !(commandName !== null && isLocalSlashCommand(commandName))) return;
    if (commandName !== null) {
      if (isLocalSlashCommand(commandName)) {
        showLocalStatus();
        setText('');
        setHistIdx(-1);
        return;
      }
      if (!replyTo && !codexComposer) {
        if (!commandName) {
          message.error(t('sessions.consolePickSlashCommand'));
          return;
        }
        // The catalog is advisory, never a gate. It's empty on a runner that hasn't
        // reported one (pre-0.1.77, freshly enrolled, or one whose CLI slash registry is
        // still unlearned — it only fills in after a session boots), and even a populated
        // one can't see a command living in a worktree the scan skips. Rejecting the send
        // there dropped the command outright: it never reached the queue, and the user was
        // left with a toast instead of a message. An unknown name costs a pass-through at
        // most — the CLI answers "Unknown command: /x" in zero turns — so warn and send.
        const catalogKnown = slashItems.some((it) => it.type !== 'local');
        const knownRunnerCommand = slashItems.some((it) => it.type !== 'local' && it.name === commandName);
        if (catalogKnown && !knownRunnerCommand) {
          message.info(t('sessions.consoleUnknownCommand', { command: commandName }));
        }
      }
    }
    if (sameSessionSendBlocked) {
      message.info(sameSessionSendBlockedCopy);
      return;
    }
    if (uploading) return;
    // Replying to a pending AskUserQuestion: resolve it with the text as a deny+message
    // (claude reads it as feedback and continues) instead of a fresh turn. The deny channel
    // is text-only — a blocking question can only be answered with text — so attached images
    // can't ride it; deliver them as the immediately-following turn via the normal image path
    // (send.mutate, whose onSuccess also clears the staged chips). An image-only reply still
    // needs a text resolution, hence the stand-in message.
    if (replyTo) {
      // A send-back reaches the owner-confirmation door, not the approval channel, and the door
      // refuses one carrying no note — so unlike a question reply, an image alone cannot stand in
      // for the reason. Nothing is sent and the bar stays armed.
      if (replyTo.target.kind === 'ownerConfirmation') {
        if (!c) return;
        const { taskId, requestId } = replyTo.target;
        pinToBottom();
        setReplyTo(null);
        setText('');
        setComposerRefs({});
        setHistIdx(-1);
        ownerDecision.mutate({ taskId, requestId, decision: 'SEND_BACK', note: c });
        return;
      }
      // A send-back reaches the evidence decision door, and that door refuses one carrying no note
      // — so, as with the confirmation card, an image alone cannot stand in for the reason. Nothing
      // is sent and the bar stays armed.
      if (replyTo.target.kind === 'evidenceDecision') {
        if (!c || !selectedId) return;
        const { taskId, evidenceRevision, decidingSessionId } = replyTo.target;
        pinToBottom();
        setReplyTo(null);
        setText('');
        setComposerRefs({});
        setHistIdx(-1);
        evidenceDecision.mutate({
          sessionId: selectedId,
          decidingSessionId: decidingSessionId ?? selectedId,
          taskId,
          evidenceRevision,
          note: c,
        });
        return;
      }
      // Talking about a plan before it is started reaches no door either: it is an ordinary turn at
      // an idle agent, with the facts the card is drawn from carried in front of the message
      // because nothing in the session holds them. The card that armed it is untouched: its own
      // primary action is still the other way out. A request talked about is the same turn, with
      // the request named in front instead of a plan. A request may ask for a screenshot, and no
      // door waits on a note, so an image alone goes there too; a plan change still needs words.
      if (
        replyTo.target.kind === 'planChange'
        || replyTo.target.kind === 'ownerRequest'
        || replyTo.target.kind === 'mainCheckout'
      ) {
        if (!c && (replyTo.target.kind === 'planChange' || (replyTo.target.kind === 'ownerRequest' && readyImages.length === 0))) return;
        pinToBottom();
        const carried = replyTo.context;
        setReplyTo(null);
        setText('');
        setComposerRefs({});
        setHistIdx(-1);
        const typed = c ? materializeReferences(c, composerRefs) : '';
        send.mutate({
          content: [carried, typed].filter(Boolean).join('\n\n'),
          images: readyImages,
          intent,
        });
        return;
      }
      // Chatting about an exception or a blocked merge (`lib/coordinatorChat`) is the same kind of
      // ordinary turn — to the coordinator, with the card's facts in front of the sentence — and
      // reaches no door either: a rerun, a merge or a close stays the press it was on the card. No
      // door waits on a note, so an image alone goes too. The facts go as they stand at the send,
      // not at the press — the item may have been handed back, rerun or handled while the sentence
      // was typed (§4.7) — and a subject that has left the reads since goes as it read then, saying so.
      if (replyTo.target.kind === 'coordinatorChat') {
        if (!c && readyImages.length === 0) return;
        const { projectId, about } = replyTo.target;
        const live = chatSubjectIn(about, openItems.data, currentPromotion.data);
        const carried = live
          ? coordinatorChatContext(live, projectId, Date.now())
          : replyTo.context
            ? `${CHAT_FACTS_AS_ARMED}\n\n${replyTo.context}`
            : undefined;
        pinToBottom();
        setReplyTo(null);
        setText('');
        setComposerRefs({});
        setHistIdx(-1);
        const typed = c ? materializeReferences(c, composerRefs) : '';
        send.mutate({
          content: [carried, typed].filter(Boolean).join('\n\n'),
          images: readyImages,
          intent,
        });
        return;
      }
      const imgs = readyImages;
      if (!c && imgs.length === 0) return;
      pinToBottom();
      void decide(replyTo.target.id, 'deny', undefined, c || '(see attached image)');
      setReplyTo(null);
      setText('');
      setComposerRefs({});
      if (imgs.length > 0) {
        setHistIdx(-1);
        send.mutate({ content: '', images: imgs, intent });
      }
      return;
    }
    if (!c && readyImages.length === 0 && !(composing && draftFeedback)) return;
    pinToBottom();
    setHistIdx(-1);
    // `!cmd` runs a raw shell command on the runner (bypassing claude): on a live session,
    // as the first turn of a brand-new draft (no selection), or as the revive turn of an
    // ended-but-resumable session — the server seeds it as a shell turn and the runner runs
    // it once it claims the session (a resume --resumes claude first, so its context is back
    // before the command runs). Its output echoes to the transcript and feeds claude as
    // context on the next message. A bare `!` is a no-op; images are ignored. A terminal
    // session is capability-checked in the mutation; without resumable context it starts fresh.
    if (c.startsWith('!')) {
      const cmd = c.slice(1).trim();
      if (cmd) sendFromComposer({ content: cmd, images: [], shell: true, intent: 'NEXT_TURN' });
      else setText('');
      return;
    }
    // D2: still exactly what the optimizer put in the box, so it needs no translator.
    const optimized = optimizedInsert !== null && c === optimizedInsert.text.trim() ? optimizedSendOf(optimizedInsert) : undefined;
    setOptimizedInsert(null);
    sendFromComposer({
      content: materializeReferences(c, composerRefs),
      images: readyImages,
      intent,
      ...(optimized ? { optimized } : {}),
    });
  };
  // Open the new-session draft for this workspace. A /sessions/<id> URL carries no
  // workspace, so resolve it from the open session (scopeWorkspaceId), then the first workspace.
  const goNew = (): void => {
    const a = scopeWorkspaceId ?? workspacesForRunner[0]?.id;
    // On a folder's page the draft is for that folder: the session it starts is filed there.
    navigateWithPaneSlide('push', () =>
      navigate(a ? `/workspaces/${encodeId(a)}/new${folderSearch}` : machineDraftPath(runner.id), {
        state: stampFromList(),
      }),
    );
    // No setText here: the per-target switch effect restores the saved 'new' draft, and
    // blanking would instead clobber the *outgoing* session's draft (text hasn't moved yet).
    // Drop the caret into the composer so the task can be typed straight away — both the
    // "New session" click and the ⌘N shortcut funnel through here. Deferred a tick so the
    // switch effect has swapped in the 'new' draft before focus lands.
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // ⌘/Ctrl+N opens the new-session draft — the keyboard twin of the "New session" button,
  // and the web mirror of the macOS client's ⌘N. Like ⌘D it fires even while the composer
  // is focused. Heads-up: most desktop browsers reserve ⌘N for "New Window" and won't let
  // the page override it, so preventDefault is best-effort (works in standalone/PWA).
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (e.key.toLowerCase() !== 'n' || e.shiftKey || e.altKey) return;
      if (!(e.metaKey || e.ctrlKey)) return;
      e.preventDefault();
      goNew();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [goNew]);
  // While the selected session is still loading we can't tell if it's live yet;
  // block send to avoid accidentally creating a duplicate session.
  const loadingSession = !!selectedId && !selected && !selectedMissing;
  // A live session accepts a message in any non-terminal state: RUNNING/INTERRUPTED queue
  // it, AWAITING_INPUT runs it now, and PENDING (still waiting for a slot, no claude yet)
  // queues it until the runner claims the session. A non-live (ended) session revives or
  // starts fresh. `live` is exactly "not terminal", so no per-status gate is needed here.
  const pendingSlashCommand = slashCommandName(text);
  const localSlashReady = pendingSlashCommand !== null && isLocalSlashCommand(pendingSlashCommand);
  const canSend = localSlashReady
    ? !send.isPending
    : // The main checkout's ask is a whole request on its own, so it sends with nothing typed.
      (!!text.trim() || images.length > 0 || (composing && !!draftFeedback) || replyTo?.target.kind === 'mainCheckout') &&
      !send.isPending &&
      runnerTakesWork &&
      !(placement.machines.length > 1 && placement.refusal && !placement.override && !trialOffer && !orbitStart) &&
      !(draftCantRun && !trialOffer && !orbitOffer) &&
      !shownNoModelsKey &&
      !selectedTrashed &&
      !sameSessionSendBlocked &&
      !selectedMissing &&
      !loadingSession &&
      // One first message at a time (decision Ⓐ): one that reads Not sent is retried or put back first.
      !(!selected && draftPending);
  // The single send button morphs into a Stop while the session has something to stop AND the
  // composer is empty — interrupting it. With content typed it stays Send, so a follow-up can
  // still be queued mid-turn. Ending the whole session isn't a button here: it's destructive
  // and the reaper recycles an idle/finished session's slot on its own.
  //
  // "Something to stop" reads the same two predicates the header draws the session with, off the
  // same row (`selectedSession ?? selected`), so the glyph and this button cannot disagree:
  //
  //   - `isGenerating` — the dispatched turn (RUNNING), or a turn the engine started for itself
  //     (AWAITING_INPUT + engineTurnActive: a background task reporting in, a scheduled wake-up).
  //     The latter never reaches /turn-complete, so the status stays parked for its whole
  //     duration while the engine streams; the runner asks the engine to interrupt
  //     unconditionally for exactly this case (src/runner-go/session.go), so a predicate reading
  //     the raw status left it unstoppable — no Stop, and no other way to reach the turn.
  //   - `outlivingSessionWork` — a sub-agent or background process still running under a parked
  //     turn. DELIBERATE, and the reason this is not a "generating" predicate: a session parked
  //     with only that work left also gets a Stop. Making the press stop the background work as
  //     well is a separate piece of work; until it lands, the stop still reaches the engine and
  //     what it found is reported in the transcript. Do not narrow this back as though the
  //     background case were an oversight.
  //
  // Only a genuinely idle session — nothing generating, nothing left running — keeps Send.
  //
  // This deliberately loosens the review fix in docs/interactive-claude-runner-design.md
  // ("disable Stop the moment turn_end arrives to close the race"): that kept Stop off a parked
  // session because a Stop clicked as the turn ended could file a stale interrupt onto it, where
  // it might land on the NEXT turn. The server holds that race itself now, which is why the
  // button can stay: `interrupt` drops every queued message/shell/steer turn in the same
  // transaction that files the interrupt (src/apiserver/src/sessions/sessions.service.ts), so
  // nothing queued is left to fire behind the stop; the interrupt takes its place in the turn
  // order, so a message sent after it is delivered after it; and the runner asks the engine and
  // waits for that request's answer (src/runner-go/session.go), so a stop is never left pending
  // for whatever turn comes next: what the engine answered — confirmed, or nothing to interrupt —
  // is written into the transcript.
  const showStop =
    !!selected &&
    (isGenerating(selectedSession ?? selected, sessionRunStateOf(selectedSession ?? selected)) ||
      outlivingSessionWork(selectedSession ?? selected) !== null) &&
    !text.trim() &&
    readyImages.length === 0 &&
    !replyTo &&
    // A message still on its way waits for its answer before Stop is offered: a Stop that reached the
    // server first could drop it from the queue while its bubble read as sent. The box is empty from
    // the press on (lib/pendingSend), so without this Stop would stand in for Send mid-send.
    !send.isPending;

  // Holding Send while a turn runs offers the other way to send the message — queued for the next
  // turn instead of into this one — which ⌥Enter does from a keyboard (decided 2026-10-16,
  // docs/mocks/steer-tray). A phone has no ⌥.
  const queueOffered = defaultSendIntent === 'CURRENT_WORK' && !showStop && runtimeTakesMidTurnSteer(selectedEngine);
  // Stop stays "Stopping…" from the press until the turn it stopped is over, the stop fails, Stop is no longer offered,
  // or the ceiling passes: a second press before then would only be a second interrupt of the same turn. Once the
  // engine has confirmed the stop, it waits only a short grace for the turn's end (lib/stopAnswer).
  const stopProgress = stopAwaiting && eventsSessionId === stopAwaiting.sessionId
    ? stopAnswer(events, stopAwaiting.afterSeq)
    : null;
  const awaitingStop = !!stopAwaiting && stopAwaiting.sessionId === selectedId && showStop && stopProgress !== 'settled';
  useEffect(() => {
    if (!stopAwaiting) return;
    if (!awaitingStop) {
      setStopAwaiting(null);
      return;
    }
    const wait = stopProgress === 'answered' ? STOP_SETTLE_GRACE_MS : STOP_ANSWER_CEILING_MS;
    const timer = setTimeout(() => setStopAwaiting(null), wait);
    return () => clearTimeout(timer);
  }, [stopAwaiting, awaitingStop, stopProgress]);

  const taRef = useRef<HTMLTextAreaElement>(null);
  // Drag-and-drop files anywhere onto the session pane (transcript + composer) — a far bigger
  // target than the composer box, matching Slack/ChatGPT. Same upload path as the picker/paste,
  // gated on canAttach. dragDepth counts enter/leave across child elements (each fires its own
  // events) so the drop hint doesn't flicker as the pointer crosses messages, the textarea, etc.
  const dragDepth = useRef(0);
  const [dragging, setDragging] = useState(false);
  const dragHasFiles = (e: ReactDragEvent): boolean => dragCarriesFiles(e.dataTransfer?.types);
  const onSessionDragEnter = (e: ReactDragEvent): void => {
    if (!canAttach || !dragHasFiles(e)) return;
    e.preventDefault();
    dragDepth.current += 1;
    setDragging(true);
  };
  const onSessionDragOver = (e: ReactDragEvent): void => {
    if (!canAttach || !dragHasFiles(e)) return;
    // preventDefault marks the pane a valid drop target; without it the browser opens the file.
    e.preventDefault();
    e.dataTransfer.dropEffect = 'copy';
  };
  const onSessionDragLeave = (): void => {
    if (!dragging) return;
    dragDepth.current -= 1;
    if (dragDepth.current <= 0) {
      dragDepth.current = 0;
      setDragging(false);
    }
  };
  const onSessionDrop = (e: ReactDragEvent): void => {
    dragDepth.current = 0;
    setDragging(false);
    if (!canAttach) return;
    const files = Array.from(e.dataTransfer?.files ?? []);
    if (!files.length) return;
    e.preventDefault();
    files.forEach((f) => void addImage(f));
  };
  // Scope the `/` menu to the composer's workspace: host-level assets (no workspaceId — e.g.
  // ~/.claude or the runner's default dir) plus the assets of the workspace this session
  // runs as. A live session's workspace is fixed; a draft uses the picked workspace.
  const composerWorkspaceId = live ? selected?.workspace?.id : workspaceId;
  const slashItems = useMemo<ComposerSlashItem[]>(
    () => composerSlashItems(runner.commands, runner.skills, codexComposer, shownEngine, composerWorkspaceId),
    [runner.commands, runner.skills, composerWorkspaceId, codexComposer, shownEngine],
  );
  // ── Compact and Start a new coordinator (boards 01 and 02, docs/coordinator-handoff.md) ──
  // The handoff as the open session's detail and `session.updated` carry it: on the outgoing
  // coordinator (`coordinatorHandoff`) and on its successor (`coordinatorHandoffReceived`).
  const handoffRow = (selected ? (selectedSession ?? selected) : null) as any;
  const coordinatorHandoff: SessionCoordinatorHandoff | null = handoffRow?.coordinatorHandoff ?? null;
  const coordinatorHandoffReceived: SessionCoordinatorHandoffReceived | null =
    handoffRow?.coordinatorHandoffReceived ?? null;
  // What the successor does not draw — the decisions and merges stamped before it was created —
  // counted on its note card, which links to where they are (handoff v2 §4, board 3).
  const handoffHistory = useMemo(
    () => recordsBeforeConversation(
      conversationCreatedAt,
      [
        ...(openItems.data?.closedQuestions ?? []).map((record) => record.resolvedAt),
        ...(criteriaDecisions.data?.settled ?? []).map((settled) => settled.decidedAt),
        ...(pendingDecisions.data?.decided ?? []).map((decided) => decided.decidedAt),
        acceptanceConfirmation.data?.confirmation?.confirmedAt,
      ],
      (mergedPromotions.data ?? []).map(promotionRecordMoment),
    ),
    [
      acceptanceConfirmation.data,
      conversationCreatedAt,
      criteriaDecisions.data,
      mergedPromotions.data,
      openItems.data,
      pendingDecisions.data,
    ],
  );
  const handingOver = coordinatorHandoff?.state === 'WRITING' || coordinatorHandoff?.state === 'HANDING_OVER';
  const coordinatorHandedOver = coordinatorHandoff?.state === 'COMPLETED';
  const turnRunning = !!handoffRow && isGenerating(handoffRow, sessionRunStateOf(handoffRow));
  // Only the project's current coordinator is its COORDINATOR member, and only while it is not completed.
  const handoffProjectId: string | null =
    handoffRow && !selectedTrashed && handoffRow.projectMembership?.role === 'COORDINATOR'
      && sessionLifecycleStateOf(handoffRow) !== 'COMPLETED'
      ? handoffRow.projectMembership.projectId
      : null;
  // Compact is the engine's own `/compact`, offered where the engine advertises it among its slash
  // assets (Claude Code does; Cursor, Codex and the engines without a registry do not).
  const compactOffered =
    !!selected && !selectedTrashed && !selectedMissing && !handingOver && !coordinatorHandedOver
    && slashItems.some((it) => it.type === 'command' && it.name === 'compact');
  const [handoffConfirm, setHandoffConfirm] = useState<{ projectId: string; projectTitle: string; running: boolean } | null>(null);
  const handoffEngines = useMemo(() => engineChoices(choiceSources), [choiceSources]);
  // The outgoing coordinator the owner handed over from here: once its successor exists, go there.
  const [followHandoff, setFollowHandoff] = useState<string | null>(null);
  const handoffAction = useMutation({
    mutationFn: ({ projectId, action, successor }: {
      projectId: string;
      action: CoordinatorHandoffAction;
      sessionId: string;
      successor?: CoordinatorHandoffSuccessor | null;
    }) => coordinatorHandoffRequest(projectId, action, successor),
    onSuccess: (view, { sessionId, action }) => {
      qc.invalidateQueries({ queryKey: ['session', sessionId] });
      refreshSessionLists();
      if (action !== 'cancel') setFollowHandoff(sessionId);
      if (view.handedOverToSessionId && selectedId === sessionId) navigate(sessionPath(view.handedOverToSessionId));
    },
    onError: (e: Error) => message.error(t('sessions.consoleHandoffRefused'), e.message),
  });
  const runHandoffAction = (action: CoordinatorHandoffAction, successor?: CoordinatorHandoffSuccessor | null): void => {
    const projectId = handoffRow?.projectMembership?.projectId ?? handoffRow?.projectId;
    if (!projectId || !selectedId || handoffAction.isPending) return;
    handoffAction.mutate({ projectId, action, sessionId: selectedId, successor });
  };
  // Start a fresh coordinator from an ended coordinator's waiting strip (`POST /projects/:id/coordinator/replace`).
  const replaceCoordinatorMutation = useMutation({
    mutationFn: ({ projectId, successor }: { projectId: string; successor?: CoordinatorHandoffSuccessor }) =>
      replaceProjectCoordinator(projectId, undefined, successor),
    onSuccess: (res) => {
      refreshSessionLists();
      qc.invalidateQueries({ queryKey: ['projects', 'sidebar'] });
      if (coordinatedProjectId) {
        qc.invalidateQueries({ queryKey: ['projectOpenItems', coordinatedProjectId] });
      }
      if (res.sessionId) navigate(sessionPath(res.sessionId));
    },
    onError: (e: Error) => message.error(t('sessions.consoleNewCoordinatorFailed'), e.message),
  });
  // OPEN only: a closed project the sidebar still lists while it lands keeps whatever pause it closed with.
  const coordinatedProject = coordinatedProjectId
    ? (projectsQ.data ?? []).find((p) => p.id === coordinatedProjectId && p.status === 'OPEN') ?? null
    : null;
  const coordinatorWaitingMode: CoordinatorWaitingMode | null = useMemo(() => {
    if (!selectedId || !coordinatedProjectId || selectedTrashed || coordinatorHandedOver) return null;
    if (handoffRow?.projectMembership?.role && handoffRow.projectMembership.role !== 'COORDINATOR') return null;
    if (coordinatedProject?.pausedAt && coordinatedProject.pausedReason === 'COORDINATOR_ENDED') return 'ended';
    if (
      handoffRow?.released === true
      && !handoffRow.endReason
      && handoffRow.lastTurnOutcome === 'FAILED'
    ) {
      // Even with a retry armed: one waiting out a quota may be a day away, and replacing the
      // coordinator on another model is the way out the strip offers.
      return 'failed';
    }
    return null;
  }, [
    selectedId,
    coordinatedProjectId,
    selectedTrashed,
    coordinatorHandedOver,
    handoffRow?.projectMembership?.role,
    handoffRow?.released,
    handoffRow?.endReason,
    handoffRow?.lastTurnOutcome,
    coordinatedProject?.pausedAt,
    coordinatedProject?.pausedReason,
  ]);
  // The model a failed coordinator ran out on or lost its sign-in for: the replace confirm then preselects
  // nothing and greys that model (board coordinator-replace-model, decided A).
  const coordinatorFailedModel = useMemo(
    () => (coordinatorWaitingMode === 'failed' ? failedSuccessorModelOf(handoffRow, t) : null),
    [coordinatorWaitingMode, handoffRow?.engine, handoffRow?.provider, handoffRow?.error, t],
  );
  const coordinatorWaitingEntries = useMemo(
    () => coordinatorWaitingMode
      ? buildCoordinatorWaitingEntries(openItems.data?.withCoordinator, pendingDecisions.data?.waitingOnCoordinator, undefined, t)
      : [],
    [coordinatorWaitingMode, openItems.data?.withCoordinator, pendingDecisions.data?.waitingOnCoordinator, t],
  );
  useEffect(() => {
    if (!followHandoff || followHandoff !== selectedId) return;
    if (coordinatorHandoff?.state === 'COMPLETED' && coordinatorHandoff.handedOverToSessionId) {
      setFollowHandoff(null);
      navigate(sessionPath(coordinatorHandoff.handedOverToSessionId));
    }
  }, [followHandoff, selectedId, coordinatorHandoff?.state, coordinatorHandoff?.handedOverToSessionId]);
  const composerContextActions: Omit<ContextActionsProps, 'pct' | 'onPicked'> | undefined =
    compactOffered || (handoffProjectId && !coordinatorHandoff)
      ? {
          running: turnRunning,
          compact: compactOffered
            ? {
                // Through the send path, as if typed — but by itself: whatever is in the composer stays.
                onCompact: () => {
                  if (send.isPending) return;
                  pinToBottom();
                  send.mutate({ content: '/compact', images: [], intent: 'NEXT_TURN', held: true });
                },
              }
            : undefined,
          startCoordinator:
            // Hidden while the session carries any handoff, FAILED included: that row has its own doors.
            handoffProjectId && !coordinatorHandoff
              ? {
                  onStart: () =>
                    setHandoffConfirm({
                      projectId: handoffProjectId,
                      projectTitle: handoffRow?.projectMembership?.projectTitle ?? t('sessions.approvalBlockerTheProject'),
                      running: turnRunning,
                    }),
                }
              : undefined,
        }
      : undefined;
  // "Chat about this" on a question card hands the reply off to the main composer: show the
  // reply-context chip and focus the box. The send itself is rerouted to a deny in onSend.
  const startChatReply = (id: string, question: string, about?: string): void => {
    setReplyTo({
      target: { kind: 'approval', id },
      banner: question ? t('sessions.consoleReplyingToClaudeAbout', { question }) : t('sessions.consoleReplyingToClaude'),
      placeholder: t('sessions.consoleReplyToClaude'),
      ...(about ? { about } : {}),
    });
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // Declining one of Orbit's own asks — same channel as a chat reply, because a decline IS a
  // deny+message; what differs is that the sentence is the point rather than an alternative to
  // picking an option. See `decliningPrefix`.
  const startDeclineReply = (id: string, toolName: string, subject: string): void => {
    setReplyTo({
      target: { kind: 'approval', id },
      banner: decliningPrefix(toolName) + subject,
      placeholder: t('sessions.approvalDeclinePlaceholder'),
    });
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // The confirmation card's send-back: the next send carries the typed text to the
  // owner-confirmation door as the SEND_BACK's reason. The card stays until then, with its own
  // confirm still live — pressing that is the other way out.
  const startOwnerSendBack = (waiting: OwnerConfirmationWaiting, title: string): void => {
    if (!selectedTaskId) return;
    setReplyTo({
      target: { kind: 'ownerConfirmation', taskId: selectedTaskId, requestId: waiting.requestId },
      banner: OWNER_SENDING_BACK_PREFIX + title,
      placeholder: OWNER_SEND_BACK_LABEL,
    });
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // The evidence card's "Chat about this": the next send carries the typed text to the evidence
  // decision door as the SEND_BACK's note — the reason the next version of the evidence has to
  // answer, which is the only thing the door's refusal will accept. The card stays until then, with
  // its own confirm still live — pressing that is the other way out.
  const startEvidenceSendBack = (row: PendingDecisionRow): void => {
    setReplyTo({
      target: {
        kind: 'evidenceDecision',
        taskId: row.taskId,
        evidenceRevision: row.evidenceRevision,
        decidingSessionId: row.ownerCard?.decidingSessionId ?? null,
      },
      banner: DECISION_SENDING_BACK_PREFIX + row.title,
      placeholder: DECISION_SEND_BACK_LABEL,
    });
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // The settlement card's "Chat about this": the next send is an ordinary turn saying what should
  // change about the plan, with the plan itself carried in front of it. Unlike the three above it
  // answers nothing — the agent has finished writing the criteria and is waiting — so no door is
  // named here. The card stays until then, with its own Start the project still live.
  const startPlanChangeChat = (plan: SettlementPlanChat): void => {
    setReplyTo({
      target: { kind: 'planChange', projectId: plan.projectId, criteriaDigest: plan.criteriaDigest },
      banner: ACCEPTANCE_PLAN_CHANGE_PREFIX + plan.projectTitle,
      // What the composer asks for follows the card that armed it: the start card's "before it
      // starts", the change card's "about these".
      placeholder: acceptancePlanChangePlaceholder(plan.question),
      context: acceptancePlanChangeContext(plan),
    });
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // A LIVE session's pills show its stored choice (editable any time the runner is
  // online — see configEditable); otherwise they're editable and reflect local state.
  const selectedWorkspace = workspacesForRunner.find((a) => a.id === selected?.workspace?.id);
  const effectiveModel = effectiveSessionModel(
    shownEngine,
    shownProvider,
    selectedPick.model,
    detailForSelected?.workspace?.model ?? selectedWorkspace?.model,
    runner.modelCatalog,
    configuredProviders,
    runner.runtimeDefaultModels,
  );
  const effectiveEffort =
    selected?.effort ?? detailForSelected?.workspace?.effort ?? selectedWorkspace?.effort ?? '';
  // No workspace or account fallback beside it, unlike effort: fast mode is per-session, so the
  // only thing that can be inheriting here is nothing.
  const effectiveFastMode: boolean = selected?.fastMode === true;
  const shownModel: string = live ? effectiveModel : model;
  // A Cursor CLI model value names the model's context and fast lane beside it (shared cursorModels.ts):
  // the model rows check the model, and its Context and Speed rows read the rest.
  const shownCursorPick = shownEngine === AgentProvider.CURSOR ? cursorModelPick(shownModel, runner.modelCatalog) : null;
  const shownModelName = shownCursorPick?.model ?? shownModel;
  // The models of the pair the composer is on: a key brings its own table to every engine that runs
  // it, OpenCode included, and DeepSeek Harness lists its runner's catalogue.
  const catalogModelOptions = shownProviderCapabilitiesResolved
    ? modelOptionsFor(shownEngine, shownProvider, runner.modelCatalog, configuredProviders).filter(
        (option) => !(freeModelsCantRun && (option.group === 'safe' || option.group === 'unsafe')),
      )
    : [];
  // Nothing left to offer: the chip opens Connect a model instead of a menu of models that cannot run.
  const noModel = freeModelsCantRun && shownEngine === AgentProvider.OPENCODE && catalogModelOptions.length === 0;
  // Runtime configuration can name a valid model that is not in the reported catalog yet. Keep
  // that effective default/selectable session value visible in the picker instead of rendering a
  // value the user cannot return to after trying another model.
  const shownModelOptions = shownNoModelsKey
    ? []
    : catalogModelOptions.some((option) => option.value === shownModelName)
    ? catalogModelOptions
    : [
        {
          value: shownModelName,
          label:
            !shownProviderCapabilitiesResolved && !selected
              ? t('sessions.pickerRuntimeDefault')
              : // No model named (Pi's own config with no catalogue reported): the engine picks its own.
                !shownModelName
                ? t('sessions.pickerEffortDefault')
                : shownEngine === AgentProvider.CLAUDE
                ? claudeModelName(shownModelName)
                : shownModelName,
        },
        ...catalogModelOptions,
      ];
  // A session on an account pool spends one account at a time, so the status bar names that
  // account and shows its quota — not the pool's name, which says nothing about whose quota it is.
  // On a draft that is the account the claim will pick. On a session it is the one the detail row
  // recorded (the pick, until its first claim), and nobody until that row is in: a session still
  // loading must not borrow the draft's answer.
  const shownPool = accountPools.find((pool) => pool.slug === shownProvider) ?? null;
  // A shared pool's session records the key its claim chose, an account pool's the account.
  const shownPoolMemberId = shownPool?.shared
    ? detailForSelected?.poolKeyId
    : detailForSelected?.poolMemberProviderId;
  // A login pool's session records the ChatGPT account it runs on (`poolCodexLogin`), and names that —
  // not the pool's `next` member, which is the answer for a session starting now: with the pool's
  // oldest account spent there is no next, while the session runs on that very account.
  const shownPoolAccount =
    shownPool && (!selectedId || detailForSelected)
      ? isLoginPool(shownPool) && selectedId && detailForSelected?.poolCodexLogin
        ? poolSessionLoginMember(shownPool, detailForSelected.poolCodexLogin)
        : sessionPoolAccount(shownPool, selectedId ? shownPoolMemberId : null)
      : null;
  // Which of the runner's accounts a built-in Codex, Claude, Antigravity or Kimi session spends — the
  // draft's pick, or the one picked for the session, else its workspace's — and Default for an id this
  // runner does not report, as dispatch resolves it (providers/account.ts accountOnRunner).
  const accountOnThisRunner = (engine: AccountEngine, wanted: string | null | undefined): string =>
    wanted && accountsOf(runner, engine).some((account) => account.id === wanted) ? wanted : 'default';
  // The runner's quota, Antigravity's included: its accounts' travels with that engine's health.
  const runnerUsage = withEnginePlanUsage(runner.planUsage, runner.engines);
  // Automatic is on offer for an engine where the workspace leaves its account to Orbit: it picked none,
  // and its env selects no other config directory and no key of its own — with two accounts or more
  // to choose between. A new session there starts on the runner's account whose quota resets soonest:
  // the choice the server makes when it creates the session (automaticAccount), asked of the same numbers.
  const automaticOfferedOn = (
    engine: AccountEngine,
    workspace:
      | {
          env?: Record<string, string> | null;
          codexAccount?: string | null;
          claudeAccount?: string | null;
          antigravityAccount?: string | null;
          kimiAccount?: string | null;
          cursorAccount?: string | null;
        }
      | null
      | undefined,
  ): boolean =>
    !workspace?.[ACCOUNT_FIELD[engine]] &&
    accountsOf(runner, engine).length >= 2 &&
    accountOfEnv(engine, workspace?.env ?? null, accountsOf(runner, engine)) === 'default';
  const codexAccountsHere = accountsOf(runner, 'codex');
  const codexAutoOffered = automaticOfferedOn('codex', pickedWorkspace);
  const claudeAutoOffered = automaticOfferedOn('claude', pickedWorkspace);
  const antigravityAutoOffered = automaticOfferedOn('antigravity', pickedWorkspace);
  const kimiAutoOffered = automaticOfferedOn('kimi', pickedWorkspace);
  const cursorAutoOffered = automaticOfferedOn('cursor', pickedWorkspace);
  const codexAutoAccount = codexAutoOffered ? accountToStartOn('codex', codexAccountsHere, runner.planUsage, new Date()) : null;
  const claudeAutoAccount = claudeAutoOffered
    ? accountToStartOn('claude', accountsOf(runner, 'claude'), runner.planUsage, new Date())
    : null;
  // Automatic weighs an Antigravity account by the quota the model spends, as the server does (runModelOn).
  const antigravityRunModel =
    shownModel || runner.runtimeDefaultModels?.antigravity || runner.modelCatalog?.antigravity?.[0]?.value;
  const antigravityAutoAccount = antigravityAutoOffered
    ? accountToStartOn('antigravity', accountsOf(runner, 'antigravity'), runnerUsage, new Date(), { model: antigravityRunModel })
    : null;
  const kimiAutoAccount = kimiAutoOffered
    ? accountToStartOn('kimi', accountsOf(runner, 'kimi'), runnerUsage, new Date())
    : null;
  const cursorAutoAccount = cursorAutoOffered
    ? accountToStartOn('cursor', accountsOf(runner, 'cursor'), runnerUsage, new Date())
    : null;
  // Where an ended session's held switch onto `engine` resumes, as the server decides it
  // (accountOnProviderSwitch): the account it names; else, unless the session is pinned there,
  // Automatic's pick; else where it already was.
  const pendingEngineAccount = (engine: AccountEngine): string | null | undefined => {
    if (pendingResumeAccount && pendingResumeAccount !== AUTOMATIC_ACCOUNT) return pendingResumeAccount;
    const own = detailForSelected?.[ACCOUNT_FIELD[engine]];
    const pinned = detailForSelected?.[ACCOUNT_PINNED_FIELD[engine]];
    if (pinned && pendingResumeAccount !== AUTOMATIC_ACCOUNT) return own;
    const workspace = workspacesForRunner.find((w) => w.id === selected?.workspace?.id);
    return automaticOfferedOn(engine, workspace)
      ? accountToStartOn(engine, accountsOf(runner, engine), runnerUsage, new Date(), { model: antigravityRunModel })
      : (own ?? detailForSelected?.workspace?.[ACCOUNT_FIELD[engine]]);
  };
  const shownCodexAccount = accountOnThisRunner(
    'codex',
    selectedId
      ? pendingResumeProvider === 'codex'
        ? pendingEngineAccount('codex')
        : (detailForSelected?.codexAccount ?? detailForSelected?.workspace?.codexAccount)
      : (draftCodexAccount ?? pickedWorkspace?.codexAccount ?? codexAutoAccount),
  );
  const shownClaudeAccount = accountOnThisRunner(
    'claude',
    selectedId
      ? pendingResumeProvider === 'claude'
        ? pendingEngineAccount('claude')
        : (detailForSelected?.claudeAccount ?? detailForSelected?.workspace?.claudeAccount)
      : (draftClaudeAccount ?? pickedWorkspace?.claudeAccount ?? claudeAutoAccount),
  );
  const shownAntigravityAccount = accountOnThisRunner(
    'antigravity',
    selectedId
      ? pendingResumeProvider === 'antigravity'
        ? pendingEngineAccount('antigravity')
        : (detailForSelected?.antigravityAccount ?? detailForSelected?.workspace?.antigravityAccount)
      : (draftAntigravityAccount ?? pickedWorkspace?.antigravityAccount ?? antigravityAutoAccount),
  );
  const shownKimiAccount = accountOnThisRunner(
    'kimi',
    selectedId
      ? pendingResumeProvider === 'kimi'
        ? pendingEngineAccount('kimi')
        : (detailForSelected?.kimiAccount ?? detailForSelected?.workspace?.kimiAccount)
      : (draftKimiAccount ?? pickedWorkspace?.kimiAccount ?? kimiAutoAccount),
  );
  const shownCursorAccount = accountOnThisRunner(
    'cursor',
    selectedId
      ? pendingResumeProvider === 'cursor'
        ? pendingEngineAccount('cursor')
        : (detailForSelected?.cursorAccount ?? detailForSelected?.workspace?.cursorAccount)
      : (draftCursorAccount ?? pickedWorkspace?.cursorAccount ?? cursorAutoAccount),
  );
  const shownAccount =
    shownProvider === 'codex'
      ? shownCodexAccount
      : shownProvider === 'claude'
        ? shownClaudeAccount
        : shownProvider === 'antigravity'
          ? shownAntigravityAccount
          : shownProvider === 'kimi'
            ? shownKimiAccount
            : shownProvider === 'cursor'
              ? shownCursorAccount
              : 'default';
  // The engine whose account the composer names — Codex, Claude, Antigravity or Kimi on its own sign-in
  // on the runner, never a key or an account pool: accounts are the sign-in's alone — and the account
  // it names in the quota gauge's popover, once the runner has more than one to tell apart.
  const shownAccountEngine: AccountEngine | null =
    isLoginProvider(shownProvider) && shownProvider === shownEngine && isAccountEngine(shownEngine) ? shownEngine : null;
  const shownAccountsHere = shownAccountEngine ? accountsOf(runner, shownAccountEngine) : [];
  const shownAccountRow =
    shownAccountsHere.length >= 2
      ? (shownAccountsHere.find((account) => account.id === shownAccount) ??
        // An account the runner does not report runs on Default — under whatever Default is called.
        shownAccountsHere.find((account) => account.id === 'default') ?? { id: 'default', name: undefined })
      : null;
  const shownAccountLabel = shownAccountRow ? accountNameOf(shownAccountRow, t) : null;
  const shownPlanUsage = shownPool
    ? (shownPoolAccount?.member.planUsage ?? null)
    : shownAccountEngine && shownAccount !== 'default'
      ? accountPlanUsage(runnerUsage, shownAccountEngine, shownAccount)
      : sessionPlanUsage(shownEngine, shownProvider, runnerUsage, configuredProviders);
  // The user's own keys, every one — the turned-off ones too, which GET /providers leaves out: where a
  // session's key is fixed (DeepSeek Harness's own, a Gemini key for Antigravity), and what became of
  // a key the Provider menu no longer lists. And where a refused account's key is, for its failure card.
  const shownProviderListed = shownEngineProviders.some((choice) => choice.slug === shownProvider);
  const ownKeys = useQuery({
    queryKey: PROVIDERS_LIST_KEY,
    meta: { entities: ['provider'] },
    queryFn: () => api<ProviderRow[]>(PROVIDERS_BASE),
    enabled:
      shownEngine === AgentProvider.ANTIGRAVITY ||
      shownEngine === AgentProvider.DSH ||
      selectedSession?.failureReason?.class === 'AUTH' ||
      (!!selected && !shownProviderListed && !isLoginProvider(shownProvider) && shownProvider !== AgentProvider.OPENCODE),
  });
  // What became of the session's own key when its engine's menu no longer lists it: turned off — its
  // page is where it is turned back on — or deleted, which nothing here undoes. The engine stays
  // either way; a credential of the same engine below fixes the session (board 5, case 4). Null for
  // anything else, the legacy built-in `dsh` included: that is no key of the user's.
  const shownKeyGone: { status: string; deleted?: true; href?: string } | null = (() => {
    if (!selected || shownProviderListed || isLoginProvider(shownProvider) || shownProvider === AgentProvider.OPENCODE) return null;
    if (configuredProviders.some((p) => p.slug === shownProvider) || !ownKeys.data) return null;
    const row = ownKeys.data.find((p) => p.slug === shownProvider);
    if (row) return row.enabled ? null : { status: t('settings.sharedLinksTurnedOffWord'), href: `/settings/providers/keys/${encodeId(row.id)}` };
    return shownProvider === AgentProvider.DSH ? null : { status: t('sessions.pickerKeyDeleted'), deleted: true };
  })();
  // Where this session could move without changing engine: the credentials its engine runs on here.
  // Offered on the three routes that actually carry a provider: a live session's config PATCH, the
  // resume that revives an ended one, and the draft's create — whose engine the hero above picks. A
  // terminal session that can't be resumed would start a NEW session on send, where the workspace
  // decides. A single entry means there is nowhere to go, and the Provider row stays out of the menu
  // entirely — the common case, one Claude sign-in and no keys. The one row that is not among them is
  // the session's own provider when its engine no longer lists it (a key turned off or deleted, the
  // legacy built-in `dsh`): it has no natural position, so it leads.
  // The sign-in's accounts say the quota the shown model spends: another model group's stops nothing here.
  const providerSwitchChoices = useMemo((): ProviderChoice[] => {
    if (!(live || resumable || !selected)) return [];
    const health = runner.engines?.find((entry) => entry.engine === shownEngine);
    const listed = shownEngineProviders.map((choice) =>
      choice.accounts
        ? { ...choice, accounts: accountChoices(shownEngine, health, withEnginePlanUsage(runner.planUsage, runner.engines), t, shownModel) }
        : choice,
    );
    return shownProviderListed
      ? listed
      : [currentProviderChoice(shownEngine, shownProvider, shownEngineProviders, choiceSources), ...listed];
  }, [live, resumable, selected, shownProviderListed, shownEngineProviders, shownEngine, shownProvider, choiceSources, runner, shownModel, t]);
  const { tokens: contextTokens, window: reportedContextWindow } = lastContextReading(events);
  // Remedy + retry for a sign-in failure card in the transcript. Retry is offered only when
  // there's actually a message to re-send and the session can take one — a trashed/missing
  // session would just throw out of the send mutation.
  // What a retry re-sends: the words, and the ids of the files that went out with them. Read as
  // one, off one event — the attachments belong to that message, and a second walk back through the
  // transcript could stop at a different one.
  // Memoized: it builds a fresh object, and the two cards below hold it in a dependency list that
  // exists to keep them from being rebuilt on every render.
  const echoedRetry = useMemo(() => lastTypedUserMessage(events), [events]);
  const echoedAttachmentRefs = useMemo(() => lastEchoedUserAttachmentRefs(events), [events]);
  const retry = useMemo(
    () => lastTypedUserMessage(events, detailForSelected?.prompt, selected?.numTurns),
    [events, detailForSelected?.prompt, selected?.numTurns],
  );
  // Whose words the window's answer is an answer for. Another Orbit session's are not the reader's
  // to send again: through `send` they would go out in the owner's name, signed by nobody. So that
  // press goes to the server's own chooser (`resendFromSession`, docs/session-request-reply-contract.md
  // §2.1) — and where the promise belongs to the server, it has to BE the server's answer. The
  // window cannot see turn attribution or whether a message was already answered, so on 2026-10-07 a
  // card that promised the window's bubble had its press answered with "this session has no message
  // for a retry to re-send" (session 34b78GE7Ud2aXWq8H1JsU: the failure had landed on a turn nobody
  // sent, which the chooser refuses to walk past).
  //
  // Nor are the window's latest words the ones a retry re-sends when the failure came after they had
  // been answered: then it is about a message the window never saw (failureFollowsAnsweredMessage, or
  // a never-started run after an ended turn), and only the server can say which — or when no user
  // event was echoed at all (a first-run failure or a 200-event tail window), where only the server's
  // answer carries the message's attachments.
  const failureAfterAnswer = useMemo(() => failureFollowsAnsweredMessage(events), [events]);
  const neverStartedAfterEndedTurn = useMemo(
    () => !!neverStarted && lastTypedMessageEnded(events),
    [neverStarted, events],
  );
  const windowHoldsRetryWords =
    !!echoedRetry.text && !echoedRetry.sessionMessage && !echoedRetry.repliedTo && !echoedRetry.externalSender &&
    !failureAfterAnswer && !neverStartedAfterEndedTurn;
  const openTranscriptRepair = useMemo(
    () => hasOpenTranscriptRepairCard(transcriptEvents, selectedRuntime),
    [transcriptEvents, selectedRuntime],
  );
  // A session standing on a failure may have lost its last message before the runner echoed it, and
  // only the server knows that message (withUndeliveredTurn). One parked on its retry card has too.
  const transcriptLoaded = !!selectedId && eventsSessionId === selectedId && !seeding;
  const selectedRunFailed =
    !!selectedSession &&
    !selectedTrashed &&
    !selectedMissing &&
    (sessionSourceRefused(selectedSession) || sessionRunStateOf(selectedSession) === 'FAILED');
  const standsOnFailure =
    selectedRunFailed ||
    (!!selectedSession && !selectedTrashed && !selectedMissing && openTranscriptRepair &&
      sessionRunStateOf(selectedSession) === 'AWAITING_INPUT');
  const [retryMessageAskedFor, setRetryMessageAskedFor] = useState<string | null>(null);
  // Keyed by the newest echo: an answer read before it names a message that a newer turn replaced.
  const newestEchoSeq = useMemo(
    () => (eventsSessionId === selectedId ? (lastUserEventSeq(events) ?? 0) : 0),
    [events, eventsSessionId, selectedId],
  );
  const needsServerRetryNow =
    !windowHoldsRetryWords &&
    !selectedTrashed &&
    !selectedMissing &&
    (!!neverStarted || !!dshQueueRepair || !!antigravityQueueRepair || coordinatorWaitingMode === 'failed');
  const serverRetry = useQuery({
    queryKey: ['session', selectedId, 'retry-message', newestEchoSeq],
    meta: { entities: ['session'] },
    queryFn: () => getSessionRetryMessage(selectedId!),
    enabled:
      !!selectedId &&
      (retryMessageAskedFor === selectedId || needsServerRetryNow ||
        (selectedRunFailed && transcriptLoaded && !failureIsOfNewestEcho(events, selectedSession?.error))),
  }).data;
  // The conversation as it is drawn: with the failed turn's message when its echo never came.
  const reachesTranscriptStart = !hasOlderNow();
  const shownTranscriptEvents = useMemo(
    () =>
      selectedId && standsOnFailure && transcriptLoaded && !detached
        ? (withUndeliveredTurn(transcriptEvents, {
            sessionId: selectedId,
            retry: serverRetry,
            reachesStart: reachesTranscriptStart,
            accepted: acceptedUserTurns,
            queued: visibleQueuedTurns,
          }) as RunEvent[])
        : transcriptEvents,
    [
      selectedId, standsOnFailure, transcriptLoaded, detached, transcriptEvents, serverRetry,
      reachesTranscriptStart, acceptedUserTurns, visibleQueuedTurns,
    ],
  );
  const retryIsTheReaders = windowHoldsRetryWords && shownTranscriptEvents === transcriptEvents;
  const serverRetryText = serverRetry?.text ?? '';
  const openingPromptFallback =
    !echoedRetry.text && !echoedRetry.sessionMessage && !failureAfterAnswer && !neverStartedAfterEndedTurn
      ? retry.text
      : '';
  // The words a re-send would carry: the reader's own echoed bubble when it is in the window, else
  // the server's answer (falling back to the 0-turn opening prompt while the fetch is pending or empty).
  const autoRetryText = retryIsTheReaders
    ? echoedRetry.text
    : serverRetryText || (!serverRetry?.nothingToResend ? openingPromptFallback : '');
  // …and whether the server said there is nothing at all for a re-send to carry. The card swaps
  // its verb for a continue then — and there is nothing to quote or to hand `send` as the reader's
  // words, because the continue is the platform's own sentence (`CONTINUE_MESSAGE`). Only while the
  // window is not holding words of the reader's: those are their own to send, and a frozen answer
  // from an earlier look must not claim otherwise.
  const nothingToResend = !retryIsTheReaders && !!serverRetry?.nothingToResend;
  // Read off the same bubble as the words, or off the server's answer when the window held none or
  // held somebody else's — the route and the words must never come from two different messages.
  // A Feishu reply takes the server's route too: `send` cannot carry the message it answers. So does a message
  // somebody outside Orbit wrote, which `send` would make the owner's — and, until the server has answered, the
  // opening prompt, which may be one.
  const retryFromSession = retryIsTheReaders
    ? undefined
    : serverRetry
      ? (serverRetry.sessionMessage ?? serverRetry.repliedTo ?? serverRetry.externalSender)
      : openingPromptFallback || undefined;
  const retryAttachmentRefs: readonly TurnAttachmentRef[] = useMemo(() => {
    if (retryIsTheReaders) return echoedAttachmentRefs;
    if (nothingToResend) return [];
    if (serverRetry?.attachments?.length) return serverRetry.attachments;
    if (openingPromptFallback && selectedId) {
      return (
        acceptedUserTurns.find((t) => t.sessionId === selectedId && t.key === `initial:${selectedId}`)?.attachments ??
        []
      );
    }
    return [];
  }, [
    retryIsTheReaders,
    echoedAttachmentRefs,
    nothingToResend,
    serverRetry?.attachments,
    openingPromptFallback,
    selectedId,
    acceptedUserTurns,
  ]);
  const retryAttachmentIds = useMemo(
    () => retryAttachmentRefs.map((ref) => ref.id),
    [retryAttachmentRefs],
  );
  const serverRetryAttachmentIds = retryIsTheReaders ? [] : retryAttachmentIds;
  const resendFromSession = useMutation({
    // With whatever the composer has picked — pressing Retry after choosing a provider means
    // "re-send this there", and the server moves the session as it would on a send.
    mutationFn: (vars: string | { sessionId: string; model?: string }) => {
      const sessionId = typeof vars === 'string' ? vars : vars.sessionId;
      const retryModel = typeof vars === 'string' ? undefined : vars.model;
      return resendSessionRetryMessage(sessionId, {
        ...(pendingResumeProvider ? { provider: pendingResumeProvider } : {}),
        ...(pendingResumeAccount ? { account: pendingResumeAccount } : {}),
        ...(retryModel ? { model: retryModel } : {}),
      });
    },
    onSuccess: (_answer, vars) =>
      qc.invalidateQueries({ queryKey: ['session', typeof vars === 'string' ? vars : vars.sessionId] }),
    // Said, not returned: an error toast stays until it is dismissed, and React Query waits on what
    // `onError` hands back before the press stops being in flight. Returned, a press that failed — or
    // whose answer was lost — held Retry disabled for as long as the toast stood, and pressing again
    // is exactly how such a press is answered (§8 criterion 22): the server's key is the failure's.
    onError: (e: Error) => void message.error(t('sessions.consoleResendFailed'), e.message),
  });
  const resendFromSessionMutate = resendFromSession.mutate;
  // The card's switch to another engine, once confirmed: the message that failed goes out again there, or the
  // platform's continue when its turn had already done work. Its refusal is the confirmation's to show.
  const switchEngine = useMutation({
    mutationFn: ({ sessionId, target, continues }: { sessionId: string; target: EngineSwitchTarget; continues: boolean }) => {
      const identity = {
        engine: target.engine,
        switchEngine: true as const,
        provider: target.provider,
        ...(target.account ? { account: target.account } : {}),
        ...(target.model ? { model: target.model } : {}),
      };
      return continues ? resumeSession(sessionId, CONTINUE_MESSAGE, identity) : resendSessionRetryMessage(sessionId, identity);
    },
    onSuccess: (_answer, { sessionId }) => {
      // A credential picked for the engine it has left.
      setEndedProviderPick(null);
      refreshSessionLists();
      return qc.invalidateQueries({ queryKey: ['session', sessionId] });
    },
  });
  /**
   * "Start it again" on the refused-run card: a NEW run of the task, which is what the task panel's
   * Run now makes and the only recovery SR34 leaves for a refused SOURCE — the pin is terminal, so
   * the next start resolves against the configuration as it stands, never against this baseline.
   * `triggerId` is the press's own name, drawn at the click: a resend of a lost answer reuses it
   * and is one request, while the next click draws another and is a second run.
   */
  const startRunAgain = useMutation({
    ...runRequestResend,
    mutationFn: ({ taskId, triggerId }: { taskId: string; triggerId: string }) =>
      api(`/tasks/${taskId}/execute`, { method: 'POST', body: { triggerId } }),
    onSuccess: () => {
      message.success(t('sessions.consoleAssigneeTriggered'));
      refreshSessionLists();
      if (selectedId) void qc.invalidateQueries({ queryKey: ['session', selectedId] });
    },
    // The task moved on between the page's read and the press; the refusal names the run that has
    // it, so it is reported as that run rather than as the server's sentence about claims.
    onError: (e: Error) => reportTaskRunConflict(message, e, t),
  });
  const sendMutate = send.mutate;
  // §2.1, §8 criterion 19: a Retry already in flight is not offered a second time. The server is
  // idempotent on the failed message, so a second click could not queue a second turn for one — but
  // the owner's own message goes through the send door, where a second call would be a second turn,
  // and either way the button must not promise an attempt it is not making. Both cards draw it
  // disabled from this, and both handlers refuse a re-entry that reaches them anyway.
  const retryInFlight = send.isPending || resendFromSession.isPending || switchEngine.isPending;
  // The key a Harness session runs on is the session's own provider — whichever DeepSeek key that
  // is — and its page is where the key is fixed.
  const dshProviderRow =
    selectedEngine === AgentProvider.DSH ? ownKeys.data?.find((p) => p.slug === selectedPick.provider) : undefined;
  const geminiProvider = ownKeys.data?.find((p) => p.presetSlug === 'gemini' && p.runtime === 'antigravity');
  const geminiChoice = providerSwitchChoices.find((c) =>
    c.kind === 'key' && configuredProviders.some((p) => p.slug === c.slug && p.presetSlug === 'gemini' && p.runtime === 'antigravity'),
  );
  const installAntigravity = useMutation({
    mutationFn: () => api(`/runners/${encodeId(runner.id)}/install`, { method: 'POST', body: { engine: 'antigravity' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['runners'] }),
    onError: (e: Error) => void message.error(t('sessions.consoleInstallFailed', { engine: 'Antigravity CLI' }), e.message),
  });
  const installDsh = useMutation({
    mutationFn: () => api(`/runners/${encodeId(runner.id)}/install`, { method: 'POST', body: { engine: 'dsh' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['runners'] }),
    onError: (e: Error) => void message.error(t('sessions.consoleInstallFailed', { engine: 'DeepSeek Harness' }), e.message),
  });
  // The never-started card's Install for a Cursor CLI session: the engine row's own request, offered
  // only on a runner whose release knows Cursor CLI (one that does not is told to update instead).
  const installCursor = useMutation({
    mutationFn: () => api(`/runners/${encodeId(runner.id)}/install`, { method: 'POST', body: { engine: 'cursor' } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['runners'] }),
    onError: (e: Error) => void message.error(t('sessions.consoleInstallFailed', { engine: CURSOR_CLI }), e.message),
  });
  // Hand an undelivered message back to the composer, so a message the engine never received can
  // be re-sent without being retyped out of a bubble. Explicitly user-initiated, so unlike the
  // interrupt/withdraw fold-backs (which fire on their own and therefore only write into an empty
  // composer) it never discards a draft: whatever is being typed keeps its place above it.
  const restoreUndelivered = useMemo(
    () =>
      selectedTrashed || selectedMissing
        ? null
        : (
            text: string,
            attachments?: readonly { id: string; mime?: string; mimeType?: string; name?: string }[],
          ) => {
            const body = text.trim();
            if (!body && !attachments?.length) return;
            if (body) setText((draft) => (draft.trim() ? `${draft}\n\n${body}` : body));
            stageRestored(attachments);
            setTimeout(() => taRef.current?.focus(), 0);
          },
    [selectedTrashed, selectedMissing],
  );
  restoreUndeliveredRef.current = restoreUndelivered;
  // The main checkout behind this console (docs/main-checkout-git-contract.md): its card and result lines in the
  // conversation, its bar above the worktree bar, and the review drawer they open.
  const consoleWorkspace = workspacesForRunner.find((a) => a.id === consoleWorkspaceId);
  const [openDiffSignal, setOpenDiffSignal] = useState(0);
  const mainCheckoutTargets = useMemo<MainCheckoutTarget[]>(
    () =>
      (sessionsQ.data ?? [])
        .filter(
          (s) =>
            s.workspace?.id === consoleWorkspaceId &&
            s.isolationStatus === 'worktree' &&
            !!s.branch &&
            s.mergeStatus !== 'merged' &&
            s.branchMerged !== true &&
            !s.deletedAt,
        )
        .map((s) => ({
          id: s.id,
          title: s.title || t('sessions.listUntitled'),
          branch: s.branch,
          busy: (s.runState ?? s.runStatus ?? s.status) === 'RUNNING',
        })),
    [sessionsQ.data, consoleWorkspaceId, t],
  );
  const consoleRepoRoot = consoleWorkspaceRepoHealth?.root;
  // Stable, so the main checkout's context changes only when what it says does.
  const mainCheckoutCleanUp = useMemo(
    () => (consoleWorkspaceId && consoleRepoRoot ? () => askCleanUpRepo(consoleWorkspaceId, consoleRepoRoot) : undefined),
    // askCleanUpRepo reads only the confirm dialog and the mutation's stable mutateAsync.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [consoleWorkspaceId, consoleRepoRoot],
  );
  const viewSessionChanges = useCallback(() => setOpenDiffSignal((n) => n + 1), []);
  // The rescue line's Open in a new session: this workspace's new-session draft, the prompt waiting in it. The switch
  // effect restores the 'new' draft on arrival, so the prompt is put there rather than into `text`.
  const openMainCheckoutSession = useMemo(
    () =>
      consoleWorkspaceId
        ? (prompt: string) => {
            const kept = drafts.current.get('new')?.trim();
            drafts.current.set('new', kept ? `${kept}\n\n${prompt}` : prompt);
            navigateWithPaneSlide('push', () =>
              navigate(`/workspaces/${encodeId(consoleWorkspaceId)}/new`, { state: stampFromList() }),
            );
            setTimeout(() => taRef.current?.focus(), 0);
          }
        : undefined,
    // navigate, navigateWithPaneSlide and stampFromList read only refs and the router.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [consoleWorkspaceId],
  );
  const mainCheckout = useMainCheckoutController({
    workspaceId: consoleWorkspaceId,
    sessionId: selectedId && !selectedTrashed && !selectedMissing ? selectedId : undefined,
    sessionTitle: selectedSession?.title ?? undefined,
    sessionBranch:
      detailForSelected?.isolationStatus === 'worktree' ? (detailForSelected.branch ?? undefined) : undefined,
    actionsSupported: consoleWorkspace?.mainCheckoutActions === true,
    health: (consoleWorkspace?.repoHealth as MainCheckoutRepoHealth | null | undefined) ?? null,
    targets: mainCheckoutTargets,
    askAgent: selectedTrashed || selectedMissing ? undefined : startMainCheckoutAsk,
    openNewSession: openMainCheckoutSession,
    cleanUp: mainCheckoutCleanUp,
    viewChanges: viewSessionChanges,
  });
  // Steer is offered while a turn runs on an engine that can take a message into one (the server
  // still asks the runner, and refuses one too old).
  const steerOffered = !!live && selectedRunStatus === 'RUNNING' && runtimeTakesMidTurnSteer(selectedEngine);
  const { cancelQueued, steerWithdrawal, pendingTrayRows, steerQueued, steeringTurns } = usePendingTray({
    selectedId: selectedId ?? null,
    selectedTrashed,
    selectedMissing,
    queued,
    setQueued,
    visibleQueuedTurns,
    transcriptEvents,
    turnImages,
    restoreUndelivered,
    shownEngine,
    steerOffered,
    queuedHeldTag,
  });
  // The turn telling this session one of its owner requests ended, by request id: nobody typed it, so it waits on the
  // request's own card rather than in the tray or the queued tail, and the card says where it stands — queued (with
  // Send now while a turn runs that can take it), sent into the running turn, or read (docs/mocks/owner-request-ended-turn, A).
  const resolutionTurns = useMemo(() => {
    const progress = new Map<string, ResolutionTurnProgress>();
    for (const event of transcriptEvents) {
      if (event.type !== 'user') continue;
      const text = (event.payload as { text?: unknown } | undefined)?.text;
      const requestId = typeof text === 'string' ? resolutionTurnRequestId(text) : null;
      if (requestId) progress.set(requestId, { stage: 'read', at: event.ts });
    }
    if (selectedTrashed) return progress;
    for (const turn of visibleQueuedTurns) {
      const requestId = turn.delivery == null ? resolutionTurnRequestId(turn.content) : null;
      if (!requestId || progress.has(requestId)) continue;
      const sending = steeringTurns.has(turn.turnId);
      progress.set(
        requestId,
        turn.placement === 'steer'
          ? { stage: 'steered' }
          : { stage: 'queued', sending, ...(steerOffered && !sending ? { sendNow: () => void steerQueued(turn.turnId) } : {}) },
      );
    }
    return progress;
    // steerQueued is rebuilt every render and reads only state it is handed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [transcriptEvents, visibleQueuedTurns, selectedTrashed, steeringTurns, steerOffered]);
  // A SubAgent's end turn still on the queue, by run id: its card says the agent has not read it yet, and its
  // `Don't send` does what the tail's Cancel did (SubagentCardEnd).
  const subagentQueuedWakes = useMemo(() => {
    const out = new Map<string, () => void>();
    if (selectedTrashed) return out;
    for (const turn of visibleQueuedTurns) {
      const wake = queuedSubagentWake(turn);
      for (const runId of wake?.runIds ?? []) out.set(runId, () => void cancelQueued(turn.turnId));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelQueued is rebuilt each render; it reads the latest queue itself
  }, [visibleQueuedTurns, selectedTrashed]);
  // A background job's wake still on the queue, by job id: its card says the agent has not read it yet, and its
  // `Don't send` does what the tail's Cancel did (JobCard, board E1).
  const jobQueuedWakes = useMemo(() => {
    const out = new Map<string, () => void>();
    if (selectedTrashed) return out;
    for (const turn of visibleQueuedTurns) {
      // A steer is on its way into the running turn and cannot be withdrawn (409): only a queued wake has a Don't send.
      if (turn.sessionMessage || turn.placement === 'steer') continue;
      for (const jobId of queuedJobWake(turn.content)?.jobIds ?? []) out.set(jobId, () => void cancelQueued(turn.turnId));
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- cancelQueued is rebuilt each render; it reads the latest queue itself
  }, [visibleQueuedTurns, selectedTrashed]);
  // Take back a message whose delivery settled undelivered. Nothing read it, so this bubble is
  // the only copy of what was typed: hand it back the way the transcript's own undelivered card
  // does (appended, never overwriting a draft), then discard the row so the pane stops carrying a
  // red bubble under a conversation that has long since moved past it.
  const takeBackUndelivered = async (turn: QueuedTurn): Promise<void> => {
    if (!selectedId || !restoreUndelivered) return;
    restoreUndelivered(turn.content, turn.attachments);
    setQueued((q) => q.filter((x) => x.turnId !== turn.turnId));
    try {
      await cancelQueuedTurn(selectedId, turn.turnId);
    } catch (e) {
      message.error(t('sessions.trayCouldNotDiscard'), e instanceof Error ? e.message : undefined);
    }
  };
  // The same retry, plus the pending auto-retry, for the quota / provider-error card. Disarming
  // is a plain fire-and-forget: the detail query refetches on settle, and the card's own
  // countdown is driven by the value it reads back.
  // Whose outage the card names. The session's own provider — deliberately NOT `shownProvider`,
  // which carries the composer's pending pick: choosing another provider for the next turn (which
  // is exactly what a person does when a quota is spent) renamed the provider that had actually
  // failed, so a card about claude's spent window read as deepseek's. `detailForSelected` first,
  // because a pick just made is the stale thing here, not the detail.
  const outageProvider = detailForSelected?.provider ?? selected?.provider ?? 'claude';
  // The card names it as the composer does: "Qwen (Model Studio)", "Claude Code" — never the slug.
  const outageProviderName = providerNameOn(shownEngine, shownProviderChoice(outageProvider));
  // A Cursor CLI session's quota card speaks of the account it ran on — or the key — by its name, with
  // the plan Cursor reported and when its usage comes back, and offers another signed-in account with
  // room for a new session: the conversation can't move there yet (D5).
  const startCursorSessionOn = (account: string): void => {
    const target = scopeWorkspaceId ?? selected?.workspace?.id;
    if (!target) return;
    setDraftPick({ workspaceId: target, engine: AgentProvider.CURSOR, provider: AgentProvider.CURSOR });
    setDraftAccountPick({ workspaceId: target, runnerId: runner.id, engine: AgentProvider.CURSOR, account });
    goNew();
  };
  // The card holds its press across renders (autoRetryHelp is memoized): it calls the latest.
  const startCursorSession = useRef(startCursorSessionOn);
  startCursorSession.current = startCursorSessionOn;
  const cursorQuotaHelp: CursorQuotaHelp | null = (() => {
    if (selectedEngine !== AgentProvider.CURSOR || !selected) return null;
    if (outageProvider !== AgentProvider.CURSOR) {
      return { account: configuredProviders.find((p) => p.slug === outageProvider)?.label ?? outageProvider };
    }
    const accounts = accountsOf(runner, 'cursor');
    const account = accounts.find((entry) => entry.id === shownCursorAccount) ?? { id: shownCursorAccount };
    const snapshot = accountPlanUsage(runnerUsage, 'cursor', account.id);
    const elsewhere = accounts.find(
      (entry) =>
        entry.id !== account.id &&
        entry.auth === 'yes' &&
        !accountIsPaused(entry.pausedUntil) &&
        !cursorUsageLimit(accountPlanUsage(runnerUsage, 'cursor', entry.id)),
    );
    return {
      account: accountNameOf(account, t),
      plan: snapshot?.planName ?? null,
      resetsAt: snapshot?.includedUsage?.resetsAt ?? null,
      elsewhere: elsewhere ? { label: accountNameOf(elsewhere, t), start: () => startCursorSession.current(elsewhere.id) } : null,
    };
  })();
  // Whether the card's Other model… can open a menu that can act: configEditable's own condition, read here
  // because that is declared below the card's help.
  const configEditableForCard = !selectedTrashed && !selectedMissing && (!live || runner.online);
  const autoRetryHelp: AutoRetryHelp = useMemo(
    () => {
      const canRetryOnModel = !selectedTrashed && !selectedMissing && !!selectedId && (nothingToResend || !!autoRetryText);
      // The card's press on another model: the same words, or the continue, sent on it, which moves the session
      // onto it (a model's own limit, docs/mocks/quota-model-limit; a provider that could not answer on this
      // model, docs/mocks/agy-output-retries).
      const retryOn = (next: { value: string; label: string } | null) => {
        if (!next) return null;
        return {
          label: next.label,
          run: () => {
            if (retryInFlight) return;
            if (!live) {
              modelSeedState.current = dirtyContextSeed(modelContextKey);
              setModel(next.value);
            }
            if (!nothingToResend && retryFromSession && selectedId) {
              resendFromSessionMutate({ sessionId: selectedId, model: next.value });
              return;
            }
            sendMutate({
              content: nothingToResend ? CONTINUE_MESSAGE : autoRetryText,
              images: [],
              attachmentIds: !nothingToResend
                ? (retryIsTheReaders ? retry.attachmentIds : serverRetryAttachmentIds)
                : [],
              attachmentRefs: nothingToResend ? undefined : retryAttachmentRefs,
              model: next.value,
              source: 'autoRetry',
              held: true,
            });
          },
        };
      };
      return {
      provider: outageProviderName,
      cursor: cursorQuotaHelp,
      runnerName: runnerShownName,
      retryAt: detailForSelected?.retryAt ?? null,
      attempts: detailForSelected?.retryAttempts ?? 0,
      onRetry:
        !selectedTrashed && !selectedMissing && selectedId && (nothingToResend || autoRetryText)
          ? nothingToResend
            ? () => {
                // Nothing of the reader's to send, so the press sends the platform's continue in
                // their name — the words the note under the button quotes. Through `send`, so the
                // composer's pick travels with it and a refusal arrives as any send's does.
                if (retryInFlight) return;
                sendMutate({
                  content: CONTINUE_MESSAGE,
                  images: [],
                  attachmentIds: [],
                  source: 'autoRetry',
                });
              }
            : retryFromSession
              ? () => {
                  if (retryInFlight) return;
                  resendFromSessionMutate(selectedId);
                }
              : () => {
                  if (retryInFlight) return;
                  sendMutate({
                    content: autoRetryText,
                    images: [],
                    // The files of the bubble THOSE words came from — or the attachments the server's
                    // chooser found on the turn when the window holds no echoed bubble for it.
                    attachmentIds: retryIsTheReaders ? retry.attachmentIds : serverRetryAttachmentIds,
                    attachmentRefs: retryAttachmentRefs,
                    source: 'autoRetry',
                  });
                }
          : undefined,
      retryDisabled: retryInFlight,
      // Never the continue: the card states that sentence under its own button, and a "Will
      // re-send:" quote would read as the reader's own words.
      retryText: nothingToResend ? '' : autoRetryText,
      nothingToResend,
      // Read off the WINDOW alone — false when it holds somebody else's message or none at all,
      // which are the two cases the card asks the server about (see `retryIsTheReaders`).
      retryWordsAreTheReaders: retryIsTheReaders,
      // The card's own Retry goes through `send`, so its refusal arrives in the same handler as a
      // typed message's. Handed to the card rather than left to the toast: it is the card's offer
      // to re-send that has stopped being true, so the card is where that has to show.
      // …but never a QUESTION: a confirmation is about the provider the reader just picked in the
      // composer, and it is answered there, where the only controls that can answer it live.
      takenOver:
        runConflict?.vars.source === 'autoRetry' && runConflict.conflict.kind !== 'CONFIRM_SWITCH'
          ? runConflict.conflict
          : null,
      onNeedRetryText: selectedId ? () => setRetryMessageAskedFor(selectedId) : undefined,
      // A model's own limit (docs/mocks/quota-model-limit): the same words, or the continue, on the model the
      // composer lists after the spent one — the free-model line's Try, which moves the session onto it.
      retryOnModel: canRetryOnModel ? (limited: string) => retryOn(modelAfterLimit(limited, catalogModelOptions)) : undefined,
      // A provider that could not answer on this model (docs/mocks/agy-output-retries): the same words on the
      // composer's next model, which the session then stays on.
      retryOnNextModel: canRetryOnModel ? retryOn(modelAfterCurrent(shownModel, catalogModelOptions)) : undefined,
      onOtherModel: configEditableForCard ? () => setTimeout(() => setModelMenuOpen(true), 0) : undefined,
      onCancelAuto: selected?.id
        ? () => {
            cancelAutoRetry(selected.id)
              .then(() => qc.invalidateQueries({ queryKey: ['session', selected.id] }))
              .catch((e: Error) => message.error(t('sessions.consoleAutoRetryOffFailed'), e.message));
          }
        : undefined,
      onArmAuto: selected?.id
        ? (at: Date) => {
            armAutoRetry(selected.id, at)
              .then(() => qc.invalidateQueries({ queryKey: ['session', selected.id] }))
              .catch((e: Error) => message.error(t('sessions.consoleAutoRetryOnFailed'), e.message));
          }
        : undefined,
      };
    },
    [
      outageProviderName,
      // Rebuilt each render, so compared by what it says; its press only opens a draft.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      JSON.stringify(cursorQuotaHelp),
      runnerShownName,
      detailForSelected?.retryAt,
      detailForSelected?.retryAttempts,
      autoRetryText,
      nothingToResend,
      retry,
      retryAttachmentIds,
      retryAttachmentRefs,
      retryIsTheReaders,
      serverRetryAttachmentIds,
      retryInFlight,
      retryFromSession,
      runConflict?.conflict,
      selectedTrashed,
      selectedMissing,
      sendMutate,
      resendFromSessionMutate,
      selected?.id,
      selectedId,
      qc,
      // Compared by what it lists; the press reads the latest through it.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      JSON.stringify(catalogModelOptions),
      live,
      configEditableForCard,
      shownModel,
      t,
    ],
  );
  // The intent, where the Mode menu's check sits: the session's stored mode while it is live, else the
  // pick the next start sends. What the capsule itself says is the mode actually running (`shownModeCapsule`).
  const shownMode: string = live ? (PERMISSION_TO_MODE[effectivePermissionMode] ?? 'Default') : mode;
  // Effort is the engine's vocabulary, never the provider slug's: a key on Codex's protocol offers
  // Codex's levels, a key under OpenCode OpenCode's variants.
  const shownEffort: string = normalizeEffortFor(
    shownEngine,
    shownProvider,
    live ? effectiveEffort : effort,
    shownModel,
    runner.modelCatalog,
    configuredProviders,
  );
  const shownEffortOptions = effortOptionsFor(
    shownEngine,
    shownProvider,
    shownModel,
    runner.modelCatalog,
    configuredProviders,
  );
  // Whether this session has a fast lane to offer at all — Claude's `/fast` on the models that
  // carry it, Codex's "Fast" service tier on a model whose row in this runner's catalogue
  // advertises it. The engine, never the slug: a key runs on whichever engine the session has.
  // Unresolved means no, which is the safe direction: a pill that appears and then vanishes is
  // worse than one that appears a moment late, and this is the same fact the server polices at
  // dispatch.
  const fastModeUsable =
    shownProviderCapabilitiesResolved && fastModeAvailable(shownEngine, shownModel, runner.modelCatalog);
  const shownFastMode: boolean = live ? effectiveFastMode : fastMode;
  // What a permission mode ACTUALLY means on the engine that will run it. Derived with the same
  // shared table the server stamps onto the session payload, so the picker cannot drift from it —
  // from the session's own engine, which a key no longer hides. A key (or pool) on Claude Code owns
  // its model space, which Claude's per-model Auto list cannot speak for (supportsAuto), so its model
  // is left out of that one question.
  const shownOnOwnModels =
    shownEngine === AgentProvider.CLAUDE &&
    !isLoginProvider(shownProvider) &&
    configuredProviders.some((p) => p.slug === shownProvider);
  const permissionSemanticsFor = useCallback(
    (label: string) =>
      derivePermissionSemantics(
        shownEngine,
        MODE_TO_PERMISSION[label],
        shownOnOwnModels ? undefined : shownModel,
        runner.runsAsRoot,
        runner.modelCatalog,
      ),
    [shownEngine, shownOnOwnModels, shownModel, runner.runsAsRoot, runner.modelCatalog],
  );
  // Model, Mode, Effort & Provider can be changed any time on a live session (the runner must be
  // online to act on it), and none of them aborts the running turn. When the change lands is the
  // server's call (SessionsService.updateConfig): model, permission mode and effort reach a
  // resident Claude Code over its control channel, and everything else waits for the re-spawn the
  // inbox defers to the end of the turn.
  // When not live they're freely editable (pre-session config).
  // Workspace stays fixed once the session exists (it's never re-assigned on resume).
  const configEditable = selectedTrashed || selectedMissing ? false : live ? runner.online : true;
  // An existing session's workspace is fixed (live or recycled/terminal); only a brand-new
  // compose draft reflects the local pick.
  const shownWorkspaceId: string | undefined = selected ? (selected.workspace?.id ?? undefined) : workspaceId;
  // ✦ Optimize's context (docs/prompt-optimizer-design.md, D1): a session supplies its own; a new
  // draft has none yet, so it names the workspace the composer picked.
  // A draft armed as a card's reply also says what it answers, so the rewrite stays a reply to it.
  const replyingTo = replyTo ? replyTo.about ?? [replyTo.banner, replyTo.context].filter(Boolean).join('\n\n') : '';
  const promptOptimizerTarget = useMemo<PromptOptimizerTarget>(
    () => ({
      ...(selectedId ? { sessionId: selectedId } : shownWorkspaceId ? { workspaceId: shownWorkspaceId } : {}),
      ...(replyingTo ? { replyingTo } : {}),
      onInserted: setOptimizedInsert,
    }),
    [selectedId, shownWorkspaceId, replyingTo],
  );
  useEffect(() => setOptimizedInsert(null), [selectedId]);
  // The workspace can't be switched once the session exists (live or terminal), nor when the
  // view is locked to one workspace. In those cases the Select is dropped from the controls row
  // entirely — the workspace is already named in the header and the sidebar.
  const workspaceReadOnly = !!selected || !!lockedWorkspaceId || machineDraft;
  const shownWorkspaceName =
    workspacesForRunner.find((a) => a.id === shownWorkspaceId)?.name ??
    selected?.workspace?.name ??
    lockedWorkspace?.name;
  // While the outgoing coordinator writes its note and hands over, nothing more goes to it (board 02-2).
  const composerDisabled = selectedTrashed || selectedMissing || handingOver || viewsOnly;
  // Switching session leaves whatever history recall was in progress; reset the cursor
  // so the next Up starts fresh from the (per-session) history.
  useEffect(() => {
    setHistIdx(-1);
    setHeaderMenuOpen(false);
  }, [selectedId]);
  // Title shown above the session list (and in the draft header). /sessions/<id>
  // has no workspace in the URL, so fall back to the open session's workspace, then runner.
  const headWorkspaceName =
    lockedWorkspace?.name ?? selected?.workspace?.name ?? runnerShownName;

  // ── Folders (docs/session-folders-move-design.md §3, §7) ──
  // In and out of a folder's page is a change of the `folder` param on whichever route the console
  // is at, so the conversation on the right stays put. On a phone it slides like opening a session.
  const setFolderParam = (folderId: string | null, replace = false): void => {
    navigateWithPaneSlide(
      folderId ? 'push' : 'pop',
      () => setListPage(folderId ? encodeId(folderId) : null, replace),
      { swapsPane: false },
    );
  };
  const enterFolder = (folder: SessionFolder): void => {
    setSwipeOpen(null);
    setFolderEdit(null);
    setFolderParam(folder.id);
  };
  const leaveFolder = (replace = false): void => {
    setFolderEdit(null);
    setFolderParam(null, replace);
  };
  // At phone width the project's sessions page takes the list's place. Wider, the list stays as it
  // is: the session named opens (a project row's coordinator, a member whose mark was pressed), with
  // the page in the column beside it (owner 2026-11-11); with none named, the column opens one of the
  // project's members itself.
  const enterProjectSessions = (projectId: string, openId?: string | null): void => {
    setSwipeOpen(null);
    setMenuOpenId(null);
    if (!isMobile) {
      if (openId) {
        carryProjectPage(projectId);
        navigate(`/sessions/${encodeId(openId)}`, { state: stampFromList() });
        return;
      }
      setProjectPage(projectId);
      return;
    }
    navigateWithPaneSlide('push', () => setProjectPage(projectId, effectiveView === 'completed'), { swapsPane: false });
  };
  const leaveProjectSessions = (): void => {
    setView(effectiveView);
    navigateWithPaneSlide('pop', () => setProjectPage(null), { swapsPane: false });
  };
  // The title bar's Project sessions button (owner 2026-11-11, boards 2-4): it folds and unfolds the
  // column of the open conversation's project, and opens that column where the address names none.
  const toggleProjectColumn = (): void => {
    if (!titleBarProjectId) return;
    if (slot.top && slot.top.id !== 'project') {
      if (!rightSlot.resume('project')) slot.closeAll();
      if (projectColumnOpen && titleBarProjectId === columnProjectId) return;
    }
    if (titleBarProjectId === columnProjectId) {
      foldProjectColumn(projectColumnOpen);
      return;
    }
    foldProjectColumn(false);
    setProjectPage(titleBarProjectId);
  };
  const startNewFolder = (): void => setFolderEdit({ id: null, draft: '', error: null, saving: false });
  // New Folder… and Rename… save on Return (or when the field is left with a name in it); an empty
  // or unchanged name just closes the field. A name the workspace already has is said under it.
  const saveFolderEdit = async (): Promise<void> => {
    const edit = folderEditRef.current;
    if (!edit || folderSaving.current) return;
    const name = folderNameDraft(edit.draft);
    const current = edit.id ? workspaceFolders.find((f) => f.id === edit.id) : null;
    if (!name || (current && current.name === name) || !scopeWorkspaceId) {
      setFolderEdit(null);
      return;
    }
    folderSaving.current = true;
    setFolderEdit({ ...edit, saving: true, error: null });
    try {
      const saved = edit.id
        ? await renameSessionFolder(edit.id, name)
        : await createSessionFolder({ workspaceId: scopeWorkspaceId, name });
      qc.setQueryData<SessionFolder[]>(['session-folders'], (old) =>
        old ? (edit.id ? old.map((f) => (f.id === saved.id ? saved : f)) : [...old, saved]) : old,
      );
      void qc.invalidateQueries({ queryKey: ['session-folders'] });
      setFolderEdit(null);
    } catch (error) {
      setFolderEdit({
        ...edit,
        saving: false,
        error: folderNameFailure(error, name, headWorkspaceName, edit.id ? 'renamed' : 'created', t),
      });
    } finally {
      folderSaving.current = false;
    }
  };
  const folderEditKeys = (e: React.KeyboardEvent<HTMLInputElement>): void => {
    if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
      e.preventDefault();
      void saveFolderEdit();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      setFolderEdit(null);
    }
  };
  // Delete Folder…: only the folder goes. Its sessions are back in the list, none of them deleted.
  const confirmDeleteFolder = (folder: SessionFolder, returnFocus?: RefObject<HTMLElement | null>): void => {
    void confirm({
      title: folderWords.deleteTitle(folder.name),
      description: folderWords.deleteMessage,
      confirmText: folderWords.deleteConfirm,
      danger: true,
      cancelText: t('common.cancel'),
      returnFocus,
      onConfirm: async () => {
        try {
          await deleteSessionFolder(folder.id);
        } catch (error) {
          message.error(folderDeleteFailure(error, t));
          return;
        }
        qc.setQueryData<SessionFolder[]>(['session-folders'], (old) => old?.filter((f) => f.id !== folder.id));
        qc.setQueriesData<any[]>({ queryKey: ['sessions'] }, (old) =>
          Array.isArray(old) ? old.map((s) => (s.folderId === folder.id ? { ...s, folderId: null } : s)) : old,
        );
        patchListings(qc, (row) => (row.folderId === folder.id ? { ...row, folderId: null } : row));
        void qc.invalidateQueries({ queryKey: ['session-folders'] });
        refreshSessionLists();
        if (openFolder?.id === folder.id) leaveFolder(true);
      },
    });
  };
  // A folder's two management entries — its row's ⋯ and its page's ⋯ offer the same pair.
  // The menu stops its own clicks before they reach the row, which would open the folder.
  const togglePinFolder = async (folder: SessionFolder): Promise<void> => {
    const pinned = !folder.pinnedAt;
    const prior = folder;
    const optimistic: SessionFolder = { ...folder, pinnedAt: pinned ? new Date().toISOString() : null };
    qc.setQueryData<SessionFolder[]>(['session-folders'], (old) =>
      old ? old.map((f) => (f.id === folder.id ? optimistic : f)) : old,
    );
    try {
      const saved = await setSessionFolderPinned(folder.id, pinned);
      qc.setQueryData<SessionFolder[]>(['session-folders'], (old) =>
        old ? old.map((f) => (f.id === saved.id ? saved : f)) : old,
      );
      void qc.invalidateQueries({ queryKey: ['session-folders'] });
    } catch {
      qc.setQueryData<SessionFolder[]>(['session-folders'], (old) =>
        old ? old.map((f) => (f.id === prior.id ? prior : f)) : old,
      );
    }
  };
  const folderMenuItems = (folder: SessionFolder, returnFocus?: RefObject<HTMLElement | null>): MenuItem[] => [
    {
      key: 'pin',
      icon: folder.pinnedAt ? <PushpinFilled /> : <PushpinOutlined />,
      label: folder.pinnedAt ? folderWords.unpin : folderWords.pin,
      onSelect: () => {
        setFolderMenuOpenId(null);
        void togglePinFolder(folder);
      },
    },
    {
      key: 'rename',
      icon: <EditOutlined />,
      label: folderWords.rename,
      onSelect: () => {
        setFolderMenuOpenId(null);
        afterMenu(returnFocus?.current, () => setFolderEdit({ id: folder.id, draft: folder.name, error: null, saving: false }));
      },
    },
    {
      key: 'delete',
      icon: <DeleteOutlined />,
      label: folderWords.delete,
      danger: true,
      onSelect: () => {
        setFolderMenuOpenId(null);
        confirmDeleteFolder(folder, returnFocus);
      },
    },
  ];
  // Move… from a row, the open conversation's ⋯ or a swipe: the row as the list has it, so the
  // dialog ticks the folder the list shows the session in.
  const openMove = (s: any): void => {
    setSwipeOpen(null);
    setMenuOpenId(null);
    setHeaderMenuOpen(false);
    setMoveTarget({ id: s.id, title: s.title, folderId: s.folderId ?? null, workspace: s.workspace,
      projectId: s.projectMembership?.projectId });
  };
  // ── Drag a row onto a folder (lib/sessionDrag): Move…'s first group, as a shortcut ──
  // Somewhere to drop: the workspace's folder rows, on a folder's page its head (No Folder), and
  // always the sidebar's other workspaces (Move… → Another Workspace, confirmed as there).
  // Driven by window pointer events instead of native HTML5 drag-and-drop so Chrome on macOS
  // never traps the mouse in a stuck OS dragging session, and releasing the mouse always settles
  // the drag even if an expanded source folder scrolls or refreshes mid-drag.
  const dropTargetsShown = !listProjectId && !!scopeWorkspaceId;
  const { fileInFolder } = useSessionFolderFiling();
  // A picked row carries the rows picked with it that may be filed too (sessionRowDraggable's rule).
  const [draggedSession, setDraggedSession] = useState<(DraggedSession & { with?: DraggedSession[]; label: string; x: number; y: number }) | null>(null);
  // The target under the pointer that would take the drop: a folder's id, or null for No Folder.
  const [dropHover, setDropHover] = useState<string | null | undefined>(undefined);
  const knownFolderIds = useMemo(() => new Set(workspaceFolders.map((f) => f.id)), [workspaceFolders]);
  const dragCardRef = useRef<HTMLDivElement | null>(null);
  const dragPointer = useRef<{ x: number; y: number } | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const dragCtxRef = useRef({
    scopeWorkspaceId,
    workspaceFolders,
    knownFolderIds,
    pickedSet,
    pickedIds,
    pickedRows,
    fileInFolder,
    clearPicked,
    message,
  });
  dragCtxRef.current = {
    scopeWorkspaceId,
    workspaceFolders,
    knownFolderIds,
    pickedSet,
    pickedIds,
    pickedRows,
    fileInFolder,
    clearPicked,
    message,
  };
  type SessionDropHit =
    | { kind: 'folder'; folderId: string | null; files: DraggedSession[] }
    | { kind: 'workspace'; workspaceId: string }
    | null;
  const resolveSessionDropHit = (
    drag: DraggedSession & { with?: DraggedSession[] },
    x: number,
    y: number,
    fallbackTarget: EventTarget | null,
  ): SessionDropHit => {
    const { scopeWorkspaceId: wsId, knownFolderIds: known } = dragCtxRef.current;
    const hit = typeof document.elementFromPoint === 'function' ? document.elementFromPoint(x, y) : null;
    const el = hit ?? (fallbackTarget instanceof Element ? fallbackTarget : null);
    if (!el) return null;
    const target = el.closest<HTMLElement>('.session-folder-row[data-folder-id], .session-folder-head, [data-workspace-drop-id]');
    if (!target) return null;
    if (target.dataset.workspaceDropId) {
      const workspaceId = target.dataset.workspaceDropId;
      return workspaceDropTakes(drag, workspaceId) ? { kind: 'workspace', workspaceId } : null;
    }
    if (!wsId) return null;
    const folderId = target.classList.contains('session-folder-head') ? null : (target.dataset.folderId ?? null);
    const files = (drag.with ?? [drag]).filter((d) =>
      folderDropVerdict(d, { workspaceId: wsId, folderId }, known) === 'move');
    return files.length > 0 ? { kind: 'folder', folderId, files } : null;
  };
  const endSessionDrag = useCallback((): void => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = null;
    dragPointer.current = null;
    setActiveSessionDrag(null);
    setDraggedSession(null);
    setDropHover(undefined);
    document.body.classList.remove('dragging-session-global');
  }, []);
  useEffect(() => () => { endSessionDrag(); }, [endSessionDrag]);
  const pointerDownSessionDrag = (e: ReactPointerEvent, s: any, title: string): void => {
    if (e.pointerType === 'touch' || e.button !== 0 || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.target instanceof Element && e.target.closest('button, input, textarea, a, .session-right')) return;
    const { scopeWorkspaceId: wsId } = dragCtxRef.current;
    const workspaceId = s.workspaceId ?? s.workspace?.id ?? wsId;
    if (!workspaceId) return;

    dragCleanupRef.current?.();
    dragCleanupRef.current = null;

    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    let active: (DraggedSession & { with?: DraggedSession[]; label: string; x: number; y: number }) | null = null;

    const applyHit = (hit: SessionDropHit): void => {
      const nextFolder = hit?.kind === 'folder' ? hit.folderId : undefined;
      setDropHover((prev) => (prev === nextFolder ? prev : nextFolder));
      setHoveredWorkspaceDrop(hit?.kind === 'workspace' ? hit.workspaceId : null);
    };

    const suppressNextClick = (): void => {
      const stop = (ev: MouseEvent): void => {
        ev.preventDefault();
        ev.stopPropagation();
      };
      window.addEventListener('click', stop, true);
      window.setTimeout(() => window.removeEventListener('click', stop, true), 0);
    };

    const cleanup = (): void => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onCancel);
    };

    const finish = (dropEvent: PointerEvent | null): void => {
      const drag = active;
      active = null;
      dragCleanupRef.current = null;
      cleanup();
      dragPointer.current = null;
      setActiveSessionDrag(null);
      setDraggedSession(null);
      setDropHover(undefined);
      document.body.classList.remove('dragging-session-global');
      if (!drag) return;
      suppressNextClick();
      if (!dropEvent) return;
      const hit = resolveSessionDropHit(drag, dropEvent.clientX, dropEvent.clientY, dropEvent.target);
      if (!hit) return;
      if (hit.kind === 'workspace') {
        dispatchWorkspaceDrop(hit.workspaceId, drag);
        return;
      }
      const { workspaceFolders: folders, fileInFolder: file, clearPicked: clear, message: toast } = dragCtxRef.current;
      const folder = hit.folderId ? (folders.find((f) => f.id === hit.folderId) ?? null) : null;
      if (hit.folderId && !folder) return;
      if (hit.files.length === 1) {
        const origin = folders.find((f) => f.id === hit.files[0].folderId) ?? null;
        void file(hit.files[0], folder, origin);
        return;
      }
      clear();
      void Promise.all(hit.files.map((d) => file(d, folder, null, true))).then((done) => {
        const n = done.filter(Boolean).length;
        if (n) toast.success(pickedWords.filed(n, folder?.name ?? null));
      });
    };

    const activate = (x: number, y: number): void => {
      const { pickedSet: pSet, pickedIds: pIds, pickedRows: pRows } = dragCtxRef.current;
      window.getSelection()?.removeAllRanges();
      setSwipeOpen(null);
      setMenuOpenId(null);
      const dragged = (row: any): DraggedSession => ({
        id: row.id,
        title: row.title,
        workspaceId: row.workspaceId ?? row.workspace?.id ?? workspaceId,
        folderId: row.folderId ?? null,
        projectId: row.projectMembership?.projectId,
      });
      // Dragged from among the picked rows, the drag takes them all (Finder's and Gmail's way).
      const group = pSet.has(s.id) && pIds.length > 1
        ? pRows().filter((row) => sessionMovable(row) || !!row.projectMark).map(dragged)
        : [];
      const label = group.length > 1 ? pickedWords.sessions(group.length) : title;
      active = { ...dragged(s), ...(group.length > 1 ? { with: group } : {}), label, x, y };
      document.body.classList.add('dragging-session-global');
      setActiveSessionDrag(active);
      setDraggedSession(active);
    };

    const onMove = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      // If the mouse button was released outside the window, end the drag immediately.
      if (ev.pointerType === 'mouse' && ev.buttons === 0) {
        finish(null);
        return;
      }
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < SESSION_DRAG_THRESHOLD) return;
        activate(ev.clientX, ev.clientY);
      }
      dragPointer.current = { x: ev.clientX, y: ev.clientY };
      if (dragCardRef.current) {
        dragCardRef.current.style.transform = `translate3d(${ev.clientX + DRAG_CARD_OFFSET}px, ${ev.clientY + DRAG_CARD_OFFSET}px, 0)`;
      }
      applyHit(resolveSessionDropHit(active!, ev.clientX, ev.clientY, ev.target));
    };

    const onUp = (ev: PointerEvent): void => {
      if (ev.pointerId !== pointerId) return;
      finish(ev);
    };

    const onCancel = (): void => {
      finish(null);
    };

    const onKeyDown = (ev: KeyboardEvent): void => {
      if (ev.key === 'Escape' && active) {
        ev.preventDefault();
        ev.stopPropagation();
        finish(null);
      }
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onCancel);
  };
  // Held near the list's top or bottom edge, a drag scrolls it, so the folders at the top are in
  // reach from a row far down. A frame loop scrolls and re-checks which folder sits under the pointer.
  useEffect(() => {
    if (!draggedSession) return;
    let frame = 0;
    const tick = (): void => {
      const list = listRef.current;
      const pt = dragPointer.current;
      if (list && pt) {
        const rect = list.getBoundingClientRect();
        if (pt.x >= rect.left && pt.x <= rect.right) {
          const step = dragEdgeScrollStep(pt.y, rect);
          if (step) {
            const before = list.scrollTop;
            list.scrollTop += step;
            if (list.scrollTop !== before) {
              const hit = resolveSessionDropHit(draggedSession, pt.x, pt.y, null);
              const nextFolder = hit?.kind === 'folder' ? hit.folderId : undefined;
              setDropHover((prev) => (prev === nextFolder ? prev : nextFolder));
              setHoveredWorkspaceDrop(hit?.kind === 'workspace' ? hit.workspaceId : null);
            }
          }
        }
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(frame);
      dragPointer.current = null;
    };
  }, [draggedSession]);
  // A folder row: the folder, and who in it waits on you. No count of what it holds (the owner, 2026-11-30: a
  // folder shows that it is doing something, not how much is in it). Activity sits on the folder itself as on the
  // sidebar's Workspace rows: a still dot while a session runs or runs a task it created, a breathing one while
  // only a background job does. Its ⋯ takes the chevron's place on hover.
  const folderRowView = (row: SessionFolderRow): ReactNode => {
    const enter = (): void => enterFolder(row.folder);
    // The triangle opens the folder in place; the rest of the row still opens its page. An empty folder has none.
    // Nor has one on a phone, where the whole row opens the page and a second line says what is in the folder
    // (board docs/mocks/mobile-web-session-list).
    const expandable = !isMobile && row.sessionCount > 0;
    const expanded = expandable && openFolders.ids.has(row.folder.id);
    // One number on the row: who waits on you takes the total's place, which moves into its label.
    const waiting = t('sessions.consoleFolderNeedsReply', { count: row.needsYou, sessions: pickedWords.sessions(row.sessionCount) });
    const folderRow = (
      <div
        data-folder-id={row.folder.id}
        className={`session-folder-row${isMobile && row.sessionCount === 0 ? ' is-empty' : ''}${folderMenuOpenId === row.folder.id ? ' menu-open' : ''}${
          dropHover === row.folder.id ? ' drop-target' : ''}${expanded ? ' expanded' : ''}${
          !expanded && selectedSession?.folderId === row.folder.id ? ' holds-active' : ''}`}
        role="button"
        tabIndex={0}
        onClick={enter}
        onKeyDown={(e) => {
          if (e.target !== e.currentTarget) return;
          if (expandable && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
            e.preventDefault();
            setFolderOpen(row.folder.id, e.key === 'ArrowRight');
            return;
          }
          if (e.key !== 'Enter' && e.key !== ' ') return;
          e.preventDefault();
          enter();
        }}
      >
        {expandable ? (
          <button
            type="button"
            className="session-folder-toggle"
            aria-expanded={expanded}
            aria-label={t(expanded ? 'sessions.consoleCollapseFolder' : 'sessions.consoleExpandFolder', { folder: row.folder.name })}
            onClick={(e) => {
              e.stopPropagation();
              setFolderOpen(row.folder.id, !expanded);
            }}
          >
            <CaretRightFilled aria-hidden />
          </button>
        ) : isMobile ? null : (
          <span className="session-folder-toggle" aria-hidden="true" />
        )}
        <span className="session-icon session-folder-icon">
          <FolderOutlined />
          {row.folder.pinnedAt ? (
            <span className="session-folder-pin" aria-label={t('sessions.listSectionPinned')}>
              <PushpinFilled aria-hidden="true" />
            </span>
          ) : null}
          {row.running ? (
            <Tooltip content={t('sessions.displayRunning')} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
              <span className="session-folder-activity" aria-label={t('sessions.displayRunning')} />
            </Tooltip>
          ) : row.waiting || row.queued ? (
            // Held by a full runner (board queue-on-folder-and-workspace) or any other queued turn with nothing in
            // it running: the waiting clock, its tip saying which wait it is.
            <Tooltip content={t(row.waiting ? 'sessions.subagentWaitingForSlot' : 'sessions.displayQueued')} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
              <span className="session-folder-waiting" role="img" aria-label={t(row.waiting ? 'sessions.subagentWaitingForSlot' : 'sessions.displayQueued')}>
                <ClockCircleOutlined aria-hidden="true" />
              </span>
            </Tooltip>
          ) : null}
        </span>
        {isMobile ? (
          <span className="session-folder-lines">
            <span className="session-folder-name">{row.folder.name}</span>
            {row.sessionCount === 0 ? (
              <span className="session-folder-line">{t('sessions.listNoSessions')}</span>
            ) : row.preview ? (
              <span className="session-folder-line">
                {row.preview.needsYou && <span className="session-folder-line-needs">{t('common.needsYou')}</span>}
                <span className="session-folder-line-title">{row.preview.title}</span>
                {row.preview.timestamp && <span className="session-folder-line-time">{fmtTime(row.preview.timestamp, t, resolved)}</span>}
              </span>
            ) : null}
          </span>
        ) : <span className="session-folder-name">{row.folder.name}</span>}
        {row.needsYou > 0 ? (
          <Tooltip content={waiting} align="end" delay={TEXT_TOOLTIP_DELAY_MS}>
            <span className="session-folder-needs" aria-label={waiting}>
              {row.needsYou}
            </span>
          </Tooltip>
        ) : null}
        <span className="session-folder-end">
          {/* A folder with a triangle has no ›: two arrows on one row would mean two things. */}
          {expandable ? null : <RightOutlined className="session-folder-chev" />}
          <Menu
            side="bottom"
            align="end"
            // The ⋯ stays the span it is drawn as (see `.session-folder-more`); the menu makes it a button.
            nativeButton={false}
            open={folderMenuOpenId === row.folder.id}
            onOpenChange={(open) => setFolderMenuOpenId(open ? row.folder.id : null)}
            items={folderMenuItems(row.folder)}
            tooltip={folderWords.more}
            trigger={
              <span
                className="session-kebab session-folder-more"
                role="button"
                aria-label={folderWords.more}
              >
                <MoreOutlined />
              </span>
            }
          />
        </span>
      </div>
    );
    // One wrapper, open or not, so the row keeps its node (and keyboard focus) as it opens and closes.
    return (
      <div key={row.folder.id} className={`session-folder-group${expanded ? ' open' : ''}`}>
        {folderRow}
        {expanded && (
          <FolderPreviewRows
            folderId={row.folder.id}
            label={row.folder.name}
            total={row.sessionCount}
            runnerId={listRunnerId}
            workspaceId={scopeWorkspaceId}
            view={listingView}
            selectedId={selectedId}
            poll={(query) => listPollMs(controlLive, query)}
            entries={(pages) => folderListingEntries(row.folder.id, pages)}
            renderEntry={(entry) => entryRow(entry, null)}
            onShown={(folderId, sessions) => {
              if (sessions) folderSteps.current.set(folderId, sessions);
              else folderSteps.current.delete(folderId);
            }}
            onShowAll={enter}
          />
        )}
      </div>
    );
  };
  // New Folder…'s field (id null) or Rename…'s, in the folder row's place.
  const folderEditRow = (id: string | null): ReactNode =>
    folderEdit && (
      <div key={id ?? 'new-folder'} className="session-folder-row editing">
        <span className="session-icon session-folder-icon">
          <FolderOutlined />
        </span>
        <span className="session-folder-edit">
          <input
            className={`folder-name-input${folderEdit.error ? ' error' : ''}`}
            autoFocus
            maxLength={60}
            placeholder={folderWords.namePlaceholder}
            aria-label={t(id ? 'sessions.folderDialogName' : 'sessions.folderNewFolderName')}
            value={folderEdit.draft}
            readOnly={folderEdit.saving}
            onFocus={(e) => e.currentTarget.select()}
            onChange={(e) => setFolderEdit({ ...folderEdit, draft: e.target.value, error: null })}
            onKeyDown={folderEditKeys}
            onBlur={() => void saveFolderEdit()}
          />
          <span className={folderEdit.error ? 'session-folder-error' : 'session-folder-hint'}>
            {folderEdit.error ?? folderWords.editHint}
          </span>
        </span>
      </div>
    );
  // The view the header names (and the menu check-marks).
  const shownView: SessionView = effectiveView;
  // Switching view while a session transcript is open closes it: the open session belongs
  // to the view it was opened from, so browsing another one means leaving the conversation.
  const switchView = (next: SessionView): void => {
    setMenuOpenId(null);
    setView(next);
    if (next === 'all' || next === 'open') {
      try {
        if (next === 'all') localStorage.setItem(SESSION_LIST_VIEW_KEY, 'all');
        else localStorage.removeItem(SESSION_LIST_VIEW_KEY);
      } catch {
        // Private mode: the choice lasts this page.
      }
    }
    // A folder's page (or Scheduled runs) stays open across Open and Completed; Trash has no folders, so
    // it is the workspace's Trash.
    const keepPage = !!folderParam && next !== 'trash';
    if (!selectedId) {
      if (folderParam && !keepPage) leaveFolder();
      return;
    }
    const a = scopeWorkspaceId ?? workspacesForRunner[0]?.id;
    navigate(a ? `/workspaces/${encodeId(a)}${keepPage ? listSearch : ''}` : `/settings/machines/${encodeId(runner.id)}`);
  };
  const activeTag = tagFilter ? (sessionTags.find((t) => t.id === tagFilter) ?? null) : null;
  // ── The composer's model control ───────────────────────────────────────────────────────────
  // Provider, model, effort and speed used to be four pills; they are one button now, labelled
  // "model effort", with a menu that lists the current provider's models and puts the rarer
  // choices — provider, effort, speed — one level down, each row saying its current value the way
  // the session list's scope menu does. Each pick runs what its pill's onChange did. A menu
  // (unlike a Select) also fires for the value already chosen, and re-picking the running provider
  // would PATCH a reload for nothing — so every pick first checks that it changes something.
  // Another of the runner's accounts for this session, or Automatic: the server stores it — and on a
  // live session re-spawns the engine there, the runner carrying the conversation across; an ended one
  // takes it with its next resume. One the CLI says is signed out is a request for its sign-in, as a
  // provider row in that state is.
  const pickAccount = (account: string, signedOut: boolean): void => {
    if (!shownAccountEngine) return;
    if (signedOut) {
      navigate(`/settings/machines/${encodeId(runner.id)}?engine=${shownAccountEngine}`);
      return;
    }
    // A draft starts on it: nothing on the server yet, so the pick rides on the create.
    if (!selected) {
      pickDraftAccount(shownAccountEngine, account === AUTOMATIC_ACCOUNT ? null : account);
      return;
    }
    // An ended session whose switch onto this engine is still held: nothing on the server is on the
    // engine yet, so the account rides along with the switch, on the message that revives it.
    if (pendingResumeProvider && endedProviderPick) {
      setEndedProviderPick({ ...endedProviderPick, account });
      return;
    }
    // Nothing moves: Automatic picked again, or the account the session is already pinned to.
    if (account === AUTOMATIC_ACCOUNT ? sessionAutomatic : account === shownAccount && !sessionAutomatic) return;
    accountMut.mutate({ id: selected.id, account });
  };
  // `account`, when the pick was one of the engine's accounts listed under it rather than the engine's
  // own row: the switch lands the session there (SessionConfigDto.account) — Automatic's pick otherwise.
  // Every row is a credential of the session's own engine, so no pick here changes the engine — the
  // server refuses one that would (ENGINE_IMMUTABLE, PROVIDER_ENGINE_INCOMPATIBLE).
  const pickProvider = (v: string, account?: string): void => {
    if (v === shownProvider) {
      if (account !== undefined) pickAccount(account, false);
      return;
    }
    // A provider this runner can't run isn't a switch — it's a request for the sign-in (or
    // install) that would make it one. Go straight to that engine's row on Infrastructure, as
    // the New Session hero's row does — or, for a choice that names its own fix (an account
    // pool), to that page. The chip keeps showing the provider still in use.
    const picked = providerSwitchChoices.find((c) => c.slug === v);
    if (picked?.unavailable) {
      navigate(
        picked.fixHref ??
          `/settings/machines/${encodeId(runner.id)}?engine=${picked.fixEngine ?? shownEngine}`,
      );
      return;
    }
    // A draft holds the pick for its create. Model, mode and effort re-seed on their own: the
    // provider is part of the draft's seed context (`modelContextKey`).
    if (!selected) {
      if (account === undefined) pickDraft(shownEngine, v);
      else if (isAccountEngine(v)) pickDraftAccount(v, account === AUTOMATIC_ACCOUNT ? null : account);
      return;
    }
    // Each credential owns its model space on the engine, so carry the running model only when the
    // new one offers it (two Anthropic accounts do; a third-party endpoint with its own list does not)
    // and otherwise take that one's default. Effort follows the model, exactly as a model switch makes
    // it; the mode stays the intent, which the server runs as Default on a model with no Auto.
    const nextModel = modelOptionsFor(shownEngine, v, runner.modelCatalog, configuredProviders).some(
      (option) => option.value === shownModelName,
    )
      ? shownModel
      : defaultModelFor(shownEngine, v, runner.modelCatalog, configuredProviders, runner.runtimeDefaultModels);
    const currentEffort = live ? effectiveEffort : effort;
    const nextEffort = normalizeEffortFor(
      shownEngine,
      v,
      currentEffort,
      nextModel,
      runner.modelCatalog,
      configuredProviders,
    );
    if (live) {
      configMut.mutate({
        provider: v,
        ...(account !== undefined ? { account } : {}),
        ...(nextModel !== shownModel ? { model: nextModel } : {}),
        ...(nextEffort !== currentEffort ? { effort: nextEffort } : {}),
      });
      return;
    }
    // Ended: hold the pick until the resume carries it, and move the values that depend on it now
    // — marking their seeds dirty, exactly as a manual Model or Mode edit does, so the seeding
    // effect doesn't put the old values back.
    setEndedProviderPick({ sessionId: selected!.id, provider: v, ...(account !== undefined ? { account } : {}) });
    // A pick that may mean stopping a run is not a settled question any more: whatever the last
    // answer was, it was about the provider before this one.
    setRunConflict(null);
    if (nextModel !== shownModel) {
      modelSeedState.current = dirtyContextSeed(modelContextKey);
      setModel(nextModel);
    }
    if (nextEffort !== currentEffort) {
      effortSeedState.current = dirtyContextSeed(effortContextKey);
      setEffort(nextEffort);
    }
  };
  // The sign-in card's Retry is the same press through the same two doors, so it makes the same
  // promise: the window's words only while they are the reader's own to send. Another session's go
  // to the server's chooser, and are quoted — and routed — only as the server answered them.
  const authRetryText = autoRetryText;
  const authRetryFromSession = retryFromSession;
  // The account the session is on, while its runner reports it signed out: the card names it and signs
  // that one in. Signing in the runner's own login instead left the session where it was. Once the
  // session is on a signed-in account (Orbit moves one on Automatic), the card is as it was before.
  const signedOutAccount =
    shownAccountRow && 'auth' in shownAccountRow && shownAccountRow.auth === 'no' ? shownAccountRow : null;
  const failedProvider = selectedPick.provider;
  const hasOpenSignInFailure =
    !!selected && !selectedTrashed && !selectedMissing && !live
    && (openTranscriptRepair || neverStarted?.cause === 'ENGINE_SIGNED_OUT' || selectedSession?.failureReason?.class === 'AUTH');
  const cachedRunners = useQuery({ ...runnersQuery(), enabled: false }).data as Runner[] | undefined;
  const liveRunner = useMemo(
    () => cachedRunners?.find((r) => r.id === runner.id) ?? runner,
    [cachedRunners, runner],
  );
  const targetLoginEngine: LoginEngine | null = isLoginProvider(shownProvider) ? (shownProvider as LoginEngine) : null;
  const targetLoginAccount: string | undefined = shownAccountEngine ? shownAccount : undefined;
  const probeSignedInNow = useMemo(
    () => (targetLoginEngine ? probeReportsSignedIn([liveRunner], liveRunner.id, targetLoginEngine, targetLoginAccount) : false),
    [liveRunner, targetLoginEngine, targetLoginAccount],
  );
  const probeSignedOutNow = useMemo(() => {
    if (!targetLoginEngine) return false;
    const health = liveRunner.engines?.find((e) => e.engine === targetLoginEngine);
    if (!health) return false;
    if (targetLoginAccount && health.accounts) {
      const row = health.accounts.find((a) => a.id === targetLoginAccount);
      if (row) return row.auth === 'no';
      if (targetLoginAccount !== 'default') return false;
    }
    return health.auth === 'no';
  }, [liveRunner.engines, targetLoginEngine, targetLoginAccount]);
  const sawSignedOutRef = useRef<Set<string>>(new Set());
  const signInScope =
    selectedId && targetLoginEngine
      ? `${selectedId}:${liveRunner.id}:${targetLoginEngine}:${targetLoginAccount ?? 'default'}`
      : null;
  if (hasOpenSignInFailure && signInScope && probeSignedOutNow) {
    sawSignedOutRef.current.add(signInScope);
  }
  if (!hasOpenSignInFailure && selectedId) {
    for (const key of sawSignedOutRef.current) {
      if (key.startsWith(`${selectedId}:`)) sawSignedOutRef.current.delete(key);
    }
  }
  const flippedToSignedIn = !!signInScope && sawSignedOutRef.current.has(signInScope) && probeSignedInNow;
  const runnerLoginState = useQuery({
    queryKey: loginKey(runner.id),
    queryFn: () => api<RunnerLoginState>(`/runners/${runner.id}/login`),
    enabled: hasOpenSignInFailure && !!targetLoginEngine,
  }).data;
  useEffect(() => {
    if (!hasOpenSignInFailure) return;
    void qc.invalidateQueries({ queryKey: runnersQuery().queryKey });
    const refresh = () => {
      if (document.visibilityState === 'hidden') return;
      void qc.invalidateQueries({ queryKey: runnersQuery().queryKey });
      if (targetLoginEngine) void qc.invalidateQueries({ queryKey: loginKey(runner.id) });
    };
    window.addEventListener('focus', refresh);
    document.addEventListener('visibilitychange', refresh);
    return () => {
      window.removeEventListener('focus', refresh);
      document.removeEventListener('visibilitychange', refresh);
    };
  }, [hasOpenSignInFailure, qc, runner.id, targetLoginEngine]);
  const sessionFailedAt = detailForSelected?.finishedAt ?? selectedSession?.updatedAt ?? null;
  const readyAccountLabel = shownAccount !== 'default' ? shownAccountLabel : null;
  const checkSignedIn = useCallback(
    (ts?: string, errText?: string): boolean => {
      if (isLoginProvider(failedProvider) && !isLoginProvider(shownProvider) && shownProviderListed) {
        return true;
      }
      if (!targetLoginEngine) return false;
      if (flippedToSignedIn) return true;
      if (endedProviderPick && selected && endedProviderPick.sessionId === selected.id && endedProviderPick.account !== undefined && probeSignedInNow) {
        return true;
      }
      const anchor = ts ?? sessionFailedAt;
      const anchorMs = anchor ? Date.parse(anchor) : Number.NaN;
      const loginAtMs = runnerLoginState?.at ? Date.parse(runnerLoginState.at) : Number.NaN;
      if (
        runnerLoginState?.status === 'done'
        && (runnerLoginState.engine ?? 'claude') === targetLoginEngine
        && (runnerLoginState.account ?? 'default') === (targetLoginAccount ?? 'default')
        && Number.isFinite(anchorMs)
        && Number.isFinite(loginAtMs)
        && loginAtMs >= anchorMs
        && (probeSignedInNow || Date.now() - loginAtMs < PROBE_WAIT_MS)
      ) {
        return true;
      }
      const beatMs = liveRunner.lastHeartbeatAt ? Date.parse(String(liveRunner.lastHeartbeatAt)) : Number.NaN;
      if (
        /\bnot signed in\b/i.test(errText ?? '')
        && probeSignedInNow
        && Number.isFinite(anchorMs)
        && Number.isFinite(beatMs)
        && beatMs > anchorMs + 5_000
      ) {
        return true;
      }
      return false;
    },
    [
      failedProvider,
      shownProvider,
      shownProviderListed,
      targetLoginEngine,
      targetLoginAccount,
      flippedToSignedIn,
      endedProviderPick,
      selected?.id,
      probeSignedInNow,
      sessionFailedAt,
      runnerLoginState,
      liveRunner.lastHeartbeatAt,
    ],
  );
  const authErrorHelp: AuthErrorHelp = useMemo(
    () => ({
      provider: shownProvider,
      failedProvider,
      failedAt: sessionFailedAt,
      keyName: selectedKeyName,
      runnerName: runnerShownName,
      runnerId: runner.id,
      account: signedOutAccount?.id,
      accountLabel: signedOutAccount ? accountNameOf(signedOutAccount, t) : null,
      readyAccountLabel,
      runnerVersion: runner.version,
      googleLogin: runner.antigravity?.googleLogin,
      runtime: shownEngine,
      onConnectGemini: () => navigate(geminiProvider ? `/settings/providers/keys/${encodeId(geminiProvider.id)}` : '/settings/providers/new/gemini'),
      onSwitchToGemini: geminiChoice && !geminiChoice.unavailable && !selectedTrashed && !selectedMissing
        ? () => pickProvider(geminiChoice.slug)
        : undefined,
      onOpenProviders: () => navigate(`/settings/machines/${encodeId(runner.id)}?engine=antigravity`),
      onInstall: runner.online && runner.antigravity?.supported ? () => installAntigravity.mutate() : undefined,
      installDisabled: installAntigravity.isPending || installDsh.isPending || runner.install?.status === 'installing' || runner.install?.status === 'pending',
      onEditDshKey: () => navigate(dshProviderRow ? `/settings/providers/keys/${encodeId(dshProviderRow.id)}` : '/settings/providers'),
      onInstallDsh: runner.online && runner.capabilities?.includes(DSH_RUNNER_CAPABILITY) ? () => installDsh.mutate() : undefined,
      onRetry:
        !selectedTrashed && !selectedMissing && (authRetryText || nothingToResend)
          ? nothingToResend
            ? () => {
                if (retryInFlight) return;
                sendMutate({
                  content: CONTINUE_MESSAGE,
                  images: [],
                  attachmentIds: [],
                });
              }
            : authRetryFromSession && selectedId
              ? () => {
                  if (retryInFlight) return;
                  resendFromSessionMutate(selectedId);
                }
              : () => {
                  if (retryInFlight) return;
                  sendMutate({
                    content: authRetryText,
                    images: [],
                    // As the quota card's: the reader's echoed bubble carries its files, and when
                    // the window holds no echoed bubble the server's chooser supplies them.
                    attachmentIds: retryIsTheReaders ? retry.attachmentIds : serverRetryAttachmentIds,
                    attachmentRefs: retryAttachmentRefs,
                  });
                }
          : undefined,
      retryDisabled: retryInFlight,
      retryText: nothingToResend ? '' : authRetryText,
      nothingToResend,
      isSignedIn: checkSignedIn,
      // The card asks for the words when the window holds somebody else's (or none), for the same
      // reason the quota card does: that press is the server's own re-send.
      retryWordsAreTheReaders: retryIsTheReaders,
      onNeedRetryText: selectedId ? () => setRetryMessageAskedFor(selectedId) : undefined,
      // The provider gallery, not a preset vendor: the engine narrows it to a runtime, not to
      // whose key the user actually holds.
      onUseApiKey: () => navigate('/settings/providers'),
    }),
    // `send.mutate` is referentially stable; `send` itself is not, and depending on it would
    // rebuild this every render and re-render the card through the context.
    [
      shownProvider,
      failedProvider,
      sessionFailedAt,
      shownEngine,
      selectedKeyName,
      runnerShownName,
      runner.id,
      signedOutAccount,
      readyAccountLabel,
      runner.version,
      runner.online,
      runner.antigravity,
      runner.install,
      configuredProviders,
      geminiProvider,
      geminiChoice,
      pickProvider,
      installAntigravity.mutate,
      installAntigravity.isPending,
      installDsh.mutate,
      installDsh.isPending,
      dshProviderRow,
      runner.capabilities,
      shownModel,
      shownMode,
      effectiveEffort,
      effort,
      live,
      configMut.mutate,
      retry,
      retryAttachmentIds,
      retryAttachmentRefs,
      authRetryText,
      authRetryFromSession,
      nothingToResend,
      checkSignedIn,
      retryIsTheReaders,
      serverRetryAttachmentIds,
      retryInFlight,
      selectedId,
      selectedTrashed,
      selectedMissing,
      sendMutate,
      resendFromSessionMutate,
      navigate,
      t,
    ],
  );
  // The transcript's missing-bubblewrap warning (docs/mocks/codex-sandbox-fix-with-agent): the same
  // one-press door as the machine page's Fix with an agent, drawn under the row that caught it.
  const sandboxFix = useAgentFix(runner.id);
  const sandboxFixHelp: SandboxFixHelp = useMemo(
    () => ({
      fix: runner.agentFix,
      start: () => sandboxFix.mutate(sandboxFixTarget()),
      starting: sandboxFix.isPending,
    }),
    // `mutate` is referentially stable; `sandboxFix` itself is not, so depend on what moves.
    [runner.agentFix, sandboxFix.mutate, sandboxFix.isPending],
  );
  // A failed clone's Retry, from the never-started card (the conversation's first line has its own).
  const retryCloneNow = useMutation({
    mutationFn: (workspaceId: string) => retryClone(workspaceId),
    onSuccess: (_answer, workspaceId) => {
      hearClone(workspaceId, { state: 'PENDING', progress: null });
      if (selectedId) void qc.invalidateQueries({ queryKey: sessionQuery(selectedId).queryKey });
      refreshSessionLists();
    },
    onError: (e: Error) => message.error(t('settings.machineSetupCloneRetryFailed'), e.message),
  });
  // What the never-started card's presses do, in either of the places it stands (see its render).
  const neverStartedActions: NeverStartedActions = {
    // SR34: a refused run is not re-resolved, it is replaced by a NEW run of the
    // task — the same write the task panel's Run now makes, under the same
    // request token so a lost answer is resent rather than duplicated.
    startAgain: selectedSession?.taskId
      ? () =>
          startRunAgain.mutate({
            taskId: selectedSession.taskId as string,
            triggerId: newRunRequestToken(),
          })
      : undefined,
    // An ordinary session is resumable as it stands, so the message goes again —
    // the transcript's own retry, whose words it would carry.
    sendAgain: authErrorHelp.onRetry,
    install:
      selectedRuntime === AgentProvider.DSH
        ? authErrorHelp.onInstallDsh
        : selectedRuntime === AgentProvider.CURSOR
          ? runner.online && runnerKnowsCursor(runner) ? () => installCursor.mutate() : undefined
          : authErrorHelp.onInstall,
    openProviders:
      selectedRuntime === AgentProvider.DSH
        ? authErrorHelp.onEditDshKey
        : () => navigate(`/settings/machines/${encodeId(runner.id)}?engine=${encodeURIComponent(selectedRuntime)}`),
    openRunner: () => navigate(`/settings/machines/${encodeId(runner.id)}`),
    // The conversation is the other way to answer a refusal, so this only arms it:
    // the reader's own words are the point, and nothing is sent for them.
    chatAbout: () => setTimeout(() => taRef.current?.focus(), 0),
    // The region refusal's ways out (board 02 B): the same Claude Code on another credential, where
    // the Provider menu lists any (every row is the session's own engine's); a workspace on another
    // machine; and a check now, where this runner checks at all (`region` is null where it doesn't).
    otherProvider:
      configEditable && providerSwitchChoices.length > 1 ? openProviderMenu : undefined,
    moveSession: selectedSession ? () => openMove(selectedSession) : undefined,
    checkAgain: runner.region ? regionCheck.checkAgain : undefined,
    retryClone: detailForSelected?.workspace?.cloneState === 'FAILED' ? () => retryCloneNow.mutate(detailForSelected.workspace!.id) : undefined,
    busy: retryCloneNow.isPending || retryInFlight || startRunAgain.isPending || installCursor.isPending || regionCheck.asking,
  };
  // The card of a session its last turn failed (docs/mocks/session-failure-cards): one card per failure, so the
  // never-started card and the transcript's own line or card for the same failure give way to it.
  const failed =
    selected && selectedSession && !selectedTrashed && !selectedMissing && !scheduleRunCard
    && showsFailureCard(selectedSession, neverStarted !== null)
      ? selectedSession
      : null;
  const failedClass = failed?.failureReason?.class;
  // The prerequisite whose work the line lacks: the one the refusal named, else the task's own.
  const gatedTask = useQuery({
    queryKey: ['task', failed?.taskId, 'prerequisite'],
    queryFn: () => api(`/tasks/${failed!.taskId}`),
    enabled: failedClass === 'POLICY_GATE' && !!failed?.taskId,
    meta: { entities: ['task'] },
  }).data as any;
  const prerequisiteId: string | undefined =
    gatedTask?.dispatchRefusal?.missing?.find((m: any) => m.taskId)?.taskId ?? gatedTask?.dependsOn?.[0]?.dependsOnTaskId;
  const checkTurnId = failedClass === 'TASK_CHECK' ? checkOutputTurnId(shownTranscriptEvents) : null;
  const failureApiKey = !isEngine(outageProvider);
  const failedKeyRow = ownKeys.data?.find((p) => p.slug === outageProvider);
  // A refused sign-in done again since it failed, by the same reading as the transcript's own sign-in card.
  const failureSignedIn =
    failedClass === 'AUTH' && failed?.failureReason?.code === 'CREDENTIAL_REFUSED' && !failureApiKey
    && checkSignedIn(failureEventTs(shownTranscriptEvents, failed.error) ?? undefined, failed.error ?? undefined);
  const failureRunAgain = neverStartedActions.startAgain ?? autoRetryHelp.onRetry;
  const openFailedAccount = () =>
    navigate(
      failureApiKey
        ? failedKeyRow ? `/settings/providers/keys/${encodeId(failedKeyRow.id)}` : '/settings/providers'
        : `/settings/machines/${encodeId(runner.id)}?engine=${selectedRuntime}`,
    );
  const failedWorkRan = !!failed && failureWorkRan(shownTranscriptEvents, failed);
  // The other engines this session can continue on, offered where its own can't answer (design D3). Not where Orbit's own
  // models stopped it: their card says what to do next.
  const switchTargets =
    failed && detailForSelected?.canSwitchEngine && !isOrbitModelsStop(failed.failureReason?.code) && (failedClass === 'PROVIDER_LIMIT' || failedClass === 'PROVIDER_UNAVAILABLE')
      ? engineSwitchTargets(draftEngines, shownEngine, {
          configured: configuredProviders,
          modelCatalog: runner.modelCatalog,
          runtimeDefaultModels: runner.runtimeDefaultModels,
          engineHealth: runner.engines,
          planUsage: runnerUsage,
          automaticOn: (engine) => automaticOfferedOn(engine, workspacesForRunner.find((w) => w.id === shownWorkspaceId)),
        })
      : [];
  const askToSwitchEngine = (target: EngineSwitchTarget): void => {
    if (!selectedId || retryInFlight) return;
    const permission = MODE_TO_PERMISSION[shownMode] ?? 'default';
    const nextPermission = clampPermissionModeForEngine(permission, target.engine);
    const nextEffort = normalizeEffortFor(
      target.engine, target.provider, shownEffort, target.model, runner.modelCatalog, configuredProviders,
    );
    const nextEffortOption = effortOptionsFor(
      target.engine, target.provider, target.model, runner.modelCatalog, configuredProviders,
    ).find((option) => option.value === nextEffort);
    void confirm({
      title: t('sessions.engineSwitchTitle', { target: target.modelLabel }),
      description: (
        <>
          <p>{t('sessions.engineSwitchRecord', { engine: ENGINE_CLI_NAMES[target.engine] })}</p>
          <p>{t('sessions.engineSwitchFiles')}</p>
          <p>{t('sessions.engineSwitchSentTo', { vendor: target.vendor })}</p>
          {nextPermission !== permission && (
            <p>{t('sessions.engineSwitchMode', { mode: permissionModeLabel(nextPermission, t) })}</p>
          )}
          {nextEffort !== shownEffort && nextEffortOption && (
            <p>{t('sessions.engineSwitchEffort', { effort: effortName(nextEffortOption, t) })}</p>
          )}
        </>
      ),
      confirmText: t('sessions.engineSwitchConfirm'),
      onConfirm: () =>
        switchEngine.mutateAsync({ sessionId: selectedId, target, continues: nothingToResend || failedWorkRan }),
    });
  };
  const failurePresses: FailureCardPresses = {
    TRY_NOW: autoRetryHelp.onRetry,
    TURN_OFF_AUTO_RETRY: autoRetryHelp.onCancelAuto,
    TRY_AGAIN: autoRetryHelp.onRetry,
    CONTINUE: () => {
      if (retryInFlight) return;
      sendMutate({ content: CONTINUE_MESSAGE, images: [], attachmentIds: [], source: 'autoRetry' });
    },
    CHAT_ABOUT_THIS: neverStartedActions.chatAbout,
    // Another Cursor CLI account is a new session's (cursorQuotaHelp); a model's own limit leaves the other models.
    SWITCH_ACCOUNT_OR_MODEL:
      cursorQuotaHelp?.elsewhere?.start
      ?? ((providerSwitchChoices.length > 1 || switchTargets.length > 0) && !quotaLimitModel(failed?.error) && configEditableForCard
        ? openProviderMenu
        : autoRetryHelp.onOtherModel),
    RETRY_ON_MODEL: autoRetryHelp.retryOnNextModel?.run,
    modelLabel: autoRetryHelp.retryOnNextModel?.label,
    OPEN_MACHINES_AND_MODELS: openFailedAccount,
    VIEW_KEY_AND_BALANCE: openFailedAccount,
    useAnotherProvider:
      configEditableForCard && providerSwitchChoices.length > 1 ? openProviderMenu : () => navigate('/settings/providers'),
    OPEN_THE_RUNNER: neverStartedActions.openRunner,
    START_IT_AGAIN: failureRunAgain,
    EDIT_MESSAGE:
      restoreUndelivered && autoRetryText
        ? () => restoreUndelivered(autoRetryText, retryIsTheReaders ? retry.attachmentIds.map((id) => ({ id })) : undefined)
        : undefined,
    VIEW_CHECK_OUTPUT: checkTurnId
      ? () =>
          document
            .querySelector(`[data-turn-id="${CSS.escape(checkTurnId)}"]`)
            ?.scrollIntoView({ block: 'center', behavior: 'smooth' })
      : undefined,
    OPEN_THE_PREREQUISITE: prerequisiteId ? () => openTaskOverPage(encodeId(prerequisiteId)) : undefined,
    connectOwnModel: () => setConnectModelOpen(true),
    busy: retryInFlight || startRunAgain.isPending,
  };
  const failureCard = failed && selectedId && (
    <SessionFailureCard
      key={`failure:${selectedId}`}
      session={failed}
      sessionId={encodeId(selectedId)}
      names={{
        provider: outageProvider,
        providerLabel: outageProviderName,
        engine: ENGINE_CLI_NAMES[selectedRuntime],
        machine: runnerShownName,
        // Default is the machine's own sign-in, so the machine is its name.
        account: failureApiKey ? null : shownAccountRow && shownAccountRow.id !== 'default' ? shownAccountLabel : runnerShownName,
        apiKey: failureApiKey,
        keyBalance: failureApiKey && !!failedKeyRow && hasDeepSeekBalance(failedKeyRow),
      }}
      workRan={failedWorkRan}
      failedAt={failed.lastTurnAt ?? null}
      signedIn={failureSignedIn ? { account: readyAccountLabel } : null}
      help={autoRetryHelp}
      presses={failurePresses}
    />
  );
  const failureShown = useMemo(
    () => (failed?.error ? { error: failed.error as string, after: lastMessageSeq(shownTranscriptEvents) } : null),
    [failed?.error, shownTranscriptEvents],
  );
  const authSignedInForNeverStarted =
    neverStarted?.cause === 'ENGINE_SIGNED_OUT'
      ? checkSignedIn(
          sessionFailedAt ?? undefined,
          typeof selectedSession?.error === 'string' ? selectedSession.error : undefined,
        )
      : false;
  const neverStartedForView = useMemo(
    () =>
      neverStarted && authSignedInForNeverStarted && selected && !selectedTrashed && !selectedMissing
        ? runNeverStarted({
            session: selectedSession as NeverStartedSession,
            runtime: selectedRuntime,
            keyName: selectedKeyName,
            runnerName: runnerShownName,
            region: runner.region ?? null,
            signedIn: true,
            clone: detailForSelected?.workspace?.cloneState
              ? {
                  repository: githubRepositoryOf(detailForSelected.workspace.repoUrl),
                  error: detailForSelected.workspace.cloneError ?? null,
                }
              : null,
          }, t, resolved)
        : neverStarted,
    [
      t,
      resolved,
      neverStarted,
      authSignedInForNeverStarted,
      selected,
      selectedTrashed,
      selectedMissing,
      selectedSession,
      selectedRuntime,
      selectedKeyName,
      runnerShownName,
      runner.region,
      detailForSelected?.workspace,
    ],
  );
  // One fact, one card: when a failed run's refusal already has an unsettled repair or retry card in
  // the transcript (`AuthErrorCard`, `DshRepairCard`, `AntigravityRepairCard`, `AutoRetryCard`), do
  // not stack a second `RunNeverStartedCard` underneath it for the same failure.
  const transcriptCoversNeverStarted =
    !!selectedSession && sessionRunStateOf(selectedSession) !== 'QUEUED' && openTranscriptRepair;
  const pickModel = (v: string): void => {
    // A pick applies to this session (or draft) only: the next draft's model is the workspace's
    // `lastModel`, not an account-wide memory. A re-selection still marks the picker touched.
    if (draftWorkspace?.machines?.length) {
      setDraftPick({ workspaceId: draftScope, engine: shownEngine, provider: shownProvider, model: v });
    }
    if (v === shownModelName) {
      modelSeedState.current = dirtyContextSeed(modelContextKey);
      return;
    }
    // The mode is not touched: on a model with no Auto the server runs an Auto session as Default and
    // keeps the intent, which applies again on a model that has it (docs/mocks/permission-mode-actual).
    // An OpenCode variant is model-defined: a model switch can strip it.
    const currentEffort = live ? effectiveEffort : effort;
    const nextEffort = normalizeEffortFor(
      shownEngine,
      shownProvider,
      currentEffort,
      v,
      runner.modelCatalog,
      configuredProviders,
    );
    const resetEffort = nextEffort !== currentEffort;
    if (live) {
      configMut.mutate({
        model: v,
        ...(resetEffort ? { effort: nextEffort } : {}),
      });
      return;
    }
    modelSeedState.current = dirtyContextSeed(modelContextKey);
    setModel(v);
    if (resetEffort) {
      effortSeedState.current = dirtyContextSeed(effortContextKey);
      setEffort(nextEffort);
    }
  };
  // The free-model line's Try: the last message again on the next free model, or the platform's continue where
  // there is no message to re-send. The composer follows the model, and keeps its own draft.
  const freeModelHelp: FreeModelHelp = {
    onTry:
      !selectedTrashed && !selectedMissing && (live || resumable)
        ? (next) => {
            if (retryInFlight) return;
            if (!live) {
              modelSeedState.current = dirtyContextSeed(modelContextKey);
              setModel(next);
            }
            if (!nothingToResend && retryFromSession && selectedId) {
              resendFromSessionMutate({ sessionId: selectedId, model: next });
              return;
            }
            const hasRetryWords = !nothingToResend && !!autoRetryText;
            sendMutate({
              content: hasRetryWords ? autoRetryText : CONTINUE_MESSAGE,
              images: [],
              attachmentIds: hasRetryWords ? retryAttachmentIds : [],
              attachmentRefs: hasRetryWords ? retryAttachmentRefs : undefined,
              model: next,
              held: true,
            });
          }
        : undefined,
    disabled: retryInFlight,
    onNeedRetryText: selectedId ? () => setRetryMessageAskedFor(selectedId) : undefined,
    retryWordsAreTheReaders: retryIsTheReaders,
    onConnectOwn: selectedTrashed ? undefined : () => setConnectModelOpen(true),
  };
  const stepsIncompleteContinue: StepsIncompleteContinueHandle | null =
    !selectedTrashed && !selectedMissing && !!selectedSession && (live || resumable) && !isSessionWorking(selectedSession) && !sameSessionSendBlocked
      ? {
          onContinue: () => {
            if (retryInFlight) return;
            pinToBottom();
            sendMutate({ content: CONTINUE_MESSAGE, images: [], attachmentIds: [] });
          },
          disabled: retryInFlight,
        }
      : null;
  const pickEffort = (v: string): void => {
    if (v === shownEffort) return;
    effortSeedState.current = dirtyContextSeed(effortContextKey);
    const normalized = normalizeEffortFor(
      shownEngine,
      shownProvider,
      v,
      shownModel,
      runner.modelCatalog,
      configuredProviders,
    );
    // Remember as the account default (replaces localStorage) so the next new session — here or on
    // iOS/macOS — starts at this effort. Optimistically patch the cached `me` so the seed effect
    // sees it, then persist best-effort.
    qc.setQueryData<Me>(meQuery().queryKey, (prev) =>
      prev ? { ...prev, preferences: { ...prev.preferences, defaultEffort: normalized } } : prev,
    );
    void api('/users/me/preferences', {
      method: 'PATCH',
      body: { defaultEffort: normalized },
    }).catch(() => {});
    if (live) configMut.mutate({ effort: normalized });
    else setEffort(normalized);
  };
  const pickFastMode = (next: boolean): void => {
    if (next === shownFastMode) return;
    if (live) configMut.mutate({ fastMode: next });
    else setFastMode(next);
  };
  const shownModelLabel = shownNoModelsKey
    ? NO_MODELS_CONFIGURED
    : (shownModelOptions.find((o) => o.value === shownModelName)?.label ?? shownModelName);
  // The Mode capsule (docs/mocks/permission-mode-actual, A1 and C1): the mode the session's engine actually
  // runs in, as the server recorded it, with any gap from the intent the menu's check stays on; before the
  // session runs, the mode it will start in.
  const shownModeFacts = {
    intent: MODE_TO_PERMISSION[shownMode] ?? 'default',
    engine: shownEngine,
    modelHasAuto:
      !shownProviderCapabilitiesResolved ||
      supportsAuto(shownModel, shownEngine, shownProvider, configuredProviders, runner.modelCatalog),
    modelLabel: shownModelLabel,
    runsAsRoot: runner.runsAsRoot,
    scheduled: isScheduleRun,
  };
  const shownModeCapsule = useModeCapsule({
    ...shownModeFacts,
    actual: recordedPermissionMode,
    latest: permissionModeChanges?.at(-1) ?? null,
    pickedAt: modePickedAt?.sessionId === selectedId ? modePickedAt.at : null,
    // The detail's, which stands whether or not its event is loaded; else the newest of those loaded.
    refusal: standingRefusal(detailForSelected?.permissionModeCorrectionRefusal, permissionModeRefusals),
    t,
  });
  // Auto stays selectable on a model with no Auto, and its row says what the session does instead (C1).
  const autoModeNote = autoMenuNote(shownModeFacts, !!recordedPermissionMode, t);
  const shownEffortOption = shownEffortOptions.find((o) => o.value === shownEffort);
  const shownEffortLabel = shownEffortOption ? effortName(shownEffortOption, t) : shownEffort;
  // Cursor CLI on Auto — its catalogue's `default`, or no model named at all, which runs as Auto.
  const cursorAuto = shownEngine === AgentProvider.CURSOR && (!shownModelName || shownModelName === 'default');
  // A Cursor model's context size and fast lane, where its row in the runner's catalogue lists them.
  const cursorSettings = cursorAuto ? [] : cursorSettingRows(shownCursorPick, t);
  // A setting picked is written into the model value, and one back at the model's own default is taken
  // out of it, which the runner sets as the default (contract §10). It moves the model value only, as a
  // model pick does.
  const pickCursorSetting = (id: string, value: string): void => {
    if (!shownCursorPick || cursorSettings.find((row) => row.id === id)?.value === value) return;
    const next = encodeCursorModel(shownCursorPick.model, { ...shownCursorPick.parameters, [id]: value }, shownCursorPick.row);
    if (draftWorkspace?.machines?.length) {
      setDraftPick({ workspaceId: draftScope, engine: shownEngine, provider: shownProvider, model: next });
    }
    if (live) {
      configMut.mutate({ model: next });
      return;
    }
    modelSeedState.current = dirtyContextSeed(modelContextKey);
    setModel(next);
  };
  // The runner's accounts of the session's engine, listed under it in the Provider submenu for a
  // session on built-in Codex, Claude, Antigravity or Kimi to move between — each with its own quota, as
  // the New Session picker lists them. Only with two or more (one is nothing to choose), and for a session
  // only on a runner that carries a conversation from one account to another: an older one would resume
  // it where it was. A draft has no conversation to carry, so it starts on any of them.
  // A Cursor CLI session moves the way the server lets it (P6b, D5): one that has not talked to any
  // account or key, on every runner; one that has, only on a runner that carries its conversation —
  // until then its other accounts and keys are listed but can't be picked, and the menu says why.
  const cursorMoveBlocked =
    shownEngine === AgentProvider.CURSOR &&
    !!selected &&
    cursorConversationStarted(selectedSession) &&
    !runner.capabilities?.includes(ACCOUNT_MOVE_CAPABILITY.cursor);
  const accountsMove = (engine: AccountEngine): boolean =>
    !selected || engine === AgentProvider.CURSOR || !!runner.capabilities?.includes(ACCOUNT_MOVE_CAPABILITY[engine]);
  const accountRows =
    shownAccountEngine && accountsMove(shownAccountEngine)
      ? (providerSwitchChoices.find((choice) => choice.slug === shownAccountEngine)?.accounts ?? [])
      : [];
  const accountsOffered = accountRows.length > 1;
  // Automatic above them — Orbit keeps the session on an account with room, and moves it when the one
  // it is on hits its limit — where its workspace leaves the account to Orbit, as for a new session.
  // The session is on it unless an account was picked for it by hand.
  const shownWorkspaceRow = workspacesForRunner.find((w) => w.id === shownWorkspaceId) ?? null;
  const automaticHere = !!shownAccountEngine && automaticOfferedOn(shownAccountEngine, shownWorkspaceRow);
  const sessionAutomatic =
    automaticHere &&
    (!selected
      ? !draftAccountOf(shownAccountEngine)
      : pendingResumeProvider
      ? !pendingResumeAccount || pendingResumeAccount === AUTOMATIC_ACCOUNT
      : !detailForSelected?.[ACCOUNT_PINNED_FIELD[shownAccountEngine]]);
  // The runner's other accounts of a session's engine, a line each in the Plan usage popover
  // (docs/mocks/plan-usage-accounts): Switch there is the Provider menu's pick of that account, pinning
  // it. Listed where the runner can't carry the conversation across too, without the Switch. A draft
  // picks its account in the menu.
  const planUsageOthers = ((): ComponentProps<typeof PlanUsageIndicator>['others'] => {
    if (!selected || !shownAccountEngine) return undefined;
    const rows = providerSwitchChoices.find((choice) => choice.slug === shownAccountEngine)?.accounts ?? [];
    if (rows.length < 2) return undefined;
    const current = shownAccountRow?.id ?? shownAccount;
    const switching =
      accountMut.isPending && accountMut.variables?.id === selected.id ? accountMut.variables.account : undefined;
    return {
      accounts: rows
        .filter((row) => row.id !== current)
        .map((row) => ({
          id: row.id,
          label: row.label,
          usage: accountPlanUsage(runnerUsage, shownAccountEngine, row.id),
          signedOut: !!row.unavailable,
        })),
      onSwitch: accountsMove(shownAccountEngine) && !cursorMoveBlocked ? pickAccount : undefined,
      switching,
    };
  })();
  // A queued session its paused account holds (`holdReason` ACCOUNT_PAUSED): the card that says so in place of the
  // queued note, with a switch to each of the engine's other accounts that can take it now (signed in, not paused) —
  // the Plan usage popover's Switch — and Resume for the paused one where it is one of the runner's own accounts.
  // The queued note gives way at once; the card waits for the session's detail, which says the account it is on.
  const accountPausedHold =
    !!selected && !selectedTrashed && selectedIsQueued && sessionHoldReasonOf(selectedSession ?? selected) === 'ACCOUNT_PAUSED';
  const accountPausedCard = ((): ComponentProps<typeof AccountPausedCard> | null => {
    if (!selected || !accountPausedHold || !detailForSelected) return null;
    const engine = shownAccountEngine;
    const pausedOf = (id: string) => accountIsPaused(shownAccountsHere.find((entry) => entry.id === id)?.pausedUntil);
    const current = engine ? (shownAccountsHere.find((entry) => entry.id === shownAccount) ?? null) : null;
    const rows = engine ? (providerSwitchChoices.find((choice) => choice.slug === engine)?.accounts ?? []) : [];
    return {
      account: current ? accountNameOf(current, t) : null,
      others: rows
        .filter((row) => row.id !== shownAccount && !row.unavailable && !pausedOf(row.id))
        .map((row) => ({ id: row.id, label: row.label })),
      onSwitch: engine && accountsMove(engine) && !cursorMoveBlocked ? (id: string) => pickAccount(id, false) : undefined,
      switching: accountMut.isPending && accountMut.variables?.id === selected.id ? accountMut.variables.account : undefined,
      resume: engine && current && accountIsPaused(current.pausedUntil)
        ? {
            name: accountNameOf(current, t),
            until: current.pausedUntil ?? null,
            endpoint: `/runners/${runner.id}/accounts/${engine}/${current.id}/pause`,
          }
        : null,
      onOpenSettings: engine ? () => navigate(`/settings/machines/${encodeId(runner.id)}?engine=${engine}`) : undefined,
    };
  })();
  // Another built-in engine's accounts, listed under it as the engine's own are: a switch
  // onto that engine can land on any of them. For a session, on a runner that carries a conversation
  // between them.
  const accountRowsFor = (engine: AccountEngine) => {
    const rows = accountsMove(engine)
      ? (providerSwitchChoices.find((choice) => choice.slug === engine)?.accounts ?? [])
      : [];
    return rows.length > 1 ? rows : [];
  };
  // A task run whose model smart selection picked (docs/model-routing-design.md §9): the chip carries
  // a ✦ on a light blue ground, and its menu opens on why — the decision's own first sentence — and
  // on where to fix the model for every run. Only while the chip still shows the pick: a model
  // changed here is this run's own. A session opened by hand has no route, and a run on an Agent
  // without smart selection has one that was not applied, so both look as they always have — and
  // with the account's switch off (the default), so does every run.
  const smartRoute = (() => {
    if (me.data?.preferences?.modelRouting === false) return null;
    const route = detailForSelected?.route;
    return selected?.taskId && route?.applied && route.level && route.model === shownModel ? route : null;
  })();
  // The menu's title: the engine this session runs on — its own, recorded when it started and never
  // changed, so no pick below can move it (board 5 ③); a draft's is the one the hero picked.
  const engineTitle = useMemo(() => engineTitleFor(shownEngine), [shownEngine]);
  // What the Provider row says it is on: an engine's own sign-in by the account in use — Automatic
  // while Orbit picks it — OpenCode's own configuration by that, anything else by its own name.
  const shownProviderRow = providerSwitchChoices.find((choice) => choice.slug === shownProvider);
  const shownProviderValue =
    shownProviderRow?.kind === 'login'
      ? accountsOffered && sessionAutomatic
        ? t('sessions.pickerAutomatic')
        : (shownAccountLabel ?? shownProviderRow.label)
      : shownProviderRow?.kind === 'opencode'
        ? t('sessions.pickerOwnSignIn')
        : shownProviderRow?.kind === 'pi'
          ? t('sessions.pickerOwnConfig')
          : (shownProviderRow?.label ?? shownProvider);
  // One credential's row — and, under an engine's own sign-in, its accounts. On the sign-in the
  // session is on, those are the ones it moves between (switchAccount); on a session spending a key
  // or a pool of the same engine, the ones a switch onto the sign-in lands on (pickProvider with the
  // account).
  const providerRows = (choice: ProviderChoice): MenuItem[] => {
    // Carry the reason on the row itself, where it answers the question being asked ("why can't I
    // pick Claude?"). It stays pickable rather than greyed because picking it does something useful
    // — it goes where the fix is (see pickProvider), which is the New Session hero's behaviour for
    // the same engine. The running provider is exempt: it is the chip's own provider, and needs no
    // parenthetical.
    const blocked = !!choice.unavailable && choice.slug !== shownProvider;
    const here = choice.slug === shownAccountEngine;
    const engine: AccountEngine | null = choice.kind === 'login' && isAccountEngine(choice.slug) ? choice.slug : null;
    const accounts = here ? (accountsOffered ? accountRows : []) : engine && !blocked ? accountRowsFor(engine) : [];
    const automatic =
      accounts.length > 0 && (here ? automaticHere : !!engine && automaticOfferedOn(engine, shownWorkspaceRow));
    const pick = (account: string, signedOut: boolean) => {
      if (here) return pickAccount(account, signedOut);
      if (signedOut) {
        navigate(`/settings/machines/${encodeId(runner.id)}?engine=${engine}`);
        return;
      }
      pickProvider(engine!, account);
    };
    // An engine's own sign-in with more than one account is its accounts: the sign-in row itself
    // would name nothing they do not.
    const rows: MenuItem[] =
      accounts.length > 0
        ? []
        : [
            {
              key: `provider:${choice.slug}`,
              disabled: cursorMoveBlocked && choice.slug !== shownProvider,
              // Distinguishable at a glance from a credential that is ready to run, without being
              // inert: the identity is dimmed, the call to action is not.
              className: blocked ? 'composer-provider-fix' : undefined,
              label: (
                <span className="scope-menu-row">
                  <span className="composer-provider-name">
                    {(choice.kind === 'pool' || choice.kind === 'key') && <BrandMark choice={choice} size={16} />}
                    {/* The runner's Claude region has no fix on any page (board 02 C ③): the row names the
                        reason alone, and its press opens the machine's row, which explains it. */}
                    {blocked
                      ? t(choice.regionBlocked ? 'sessions.pickerUnavailable' : 'sessions.pickerUnavailableFix', {
                          name: providerNameOn(shownEngine, choice),
                          reason: choice.unavailable!,
                        })
                      : choice.kind === 'orbit'
                        ? <ModelOptionName option={{ value: configuredProviders.find((p) => p.slug === choice.slug)?.defaultModel ?? '', label: choice.modelLabel, group: 'orbit' }} />
                        : choice.label}
                    {choice.labelDetail && <small className="np-label-detail">{choice.labelDetail}</small>}
                    {choice.noModels && <small className="np-label-detail is-no-models">⚠ {t('settings.providersNoModelsConfigured')}</small>}
                  </span>
                  {checkSlot(choice.slug === shownProvider)}
                </span>
              ),
              onSelect: () => pickProvider(choice.slug),
            },
          ];
    return [
      ...rows,
      ...(automatic
        ? [
            {
              key: `${choice.slug}-account:automatic`,
              disabled: cursorMoveBlocked,
              className: 'composer-account-row',
              label: (
                <span className="scope-menu-row">
                  <span className="composer-account-row-name">{t('sessions.pickerAutomatic')}</span>
                  {menuValue(t('sessions.pickerSoonestReset'))}
                  {checkSlot(here && sessionAutomatic)}
                </span>
              ),
              onSelect: () => pick(AUTOMATIC_ACCOUNT, false),
            },
          ]
        : []),
      ...accounts.map((account) => ({
        key: `${choice.slug}-account:${account.id}`,
        disabled: cursorMoveBlocked,
        className: `composer-account-row${account.nearLimit ? ' near-limit' : ''}${
          account.unavailable ? ' composer-provider-fix' : ''
        }`,
        label: (
          <span className="scope-menu-row">
            <span className="composer-account-row-name">
              {account.unavailable ? t('sessions.pickerUnavailableSignIn', { name: account.label, reason: account.unavailable }) : account.label}
            </span>
            {!account.unavailable && account.quota && menuValue(account.quota)}
            {checkSlot(here && account.id === shownAccount && !sessionAutomatic)}
          </span>
        ),
        onSelect: () => pick(account.id, !!account.unavailable),
      })),
    ];
  };
  // The session's own provider when its engine no longer lists it — a key turned off or deleted, the
  // legacy built-in `dsh` — first, under its own heading, saying what became of it: a turned-off key
  // opens its page, where it is turned back on; a deleted one is no choice at all (board 5 ④).
  const sessionKeyRow = (choice: ProviderChoice): MenuItem => ({
    key: `provider:${choice.slug}`,
    disabled: !!shownKeyGone?.deleted,
    className: shownKeyGone ? 'composer-provider-gone' : undefined,
    label: (
      <span className="scope-menu-row">
        <span className="composer-provider-name">
          <BrandMark choice={choice} size={16} />
          {choice.label}
          {choice.labelDetail && <small className="np-label-detail">{choice.labelDetail}</small>}
        </span>
        {shownKeyGone ? (
          <span className="scope-menu-value is-warning">
            <span className="scope-menu-value-text">{shownKeyGone.deleted ? t('sessions.pickerDeleted') : shownKeyGone.status}</span>
          </span>
        ) : (
          checkSlot(true)
        )}
      </span>
    ),
    onSelect: () => (shownKeyGone?.href ? navigate(shownKeyGone.href) : undefined),
  });
  // The submenu, grouped by where a credential comes from (board 4 ④): the runner's own sign-in (or
  // OpenCode's own configuration on it), the account pools, the keys — only what the session's engine
  // runs (the compatibility table), never another engine's.
  const providerGroup = (key: string, label: string, choices: ProviderChoice[]): MenuItem[] =>
    choices.length === 0
      ? []
      : [{ key: `provider-group:${key}`, type: 'group' as const, label, children: choices.flatMap(providerRows) }];
  // The machine the session's engine runs on, as its sign-in group names it.
  const runnerLabel = runnerShownName;
  const listedChoices = shownProviderListed ? providerSwitchChoices : providerSwitchChoices.slice(1);
  const ownCredential = listedChoices.filter((c) => c.kind === 'login' || c.kind === 'opencode' || c.kind === 'pi' || c.kind === 'team');
  // A Claude subscription token is the one key on Anthropic's protocol OpenCode and PI do not run, so its
  // absence under OpenCode or PI is said rather than left to be wondered about (board 4 ⑤).
  const subscriptionOnly =
    shownEngine === AgentProvider.OPENCODE || shownEngine === AgentProvider.PI
      ? configuredProviders.filter(
          (p) => p.runtime === AgentProvider.CLAUDE && p.engines?.length === 1 && p.engines[0] === AgentProvider.CLAUDE,
        )
      : [];
  const providerMenuGroups: MenuItem[] = [
    ...(!shownProviderListed && providerSwitchChoices[0]
      ? [{ key: 'provider-group:session', type: 'group' as const, label: t('sessions.pickerSessionKey'), children: [sessionKeyRow(providerSwitchChoices[0])] }]
      : []),
    ...providerGroup(
      'machine',
      t(ownCredential.some((c) => c.kind === 'login' && !c.unavailable) ? 'sessions.pickerSignedInOn' : 'sessions.pickerOnRunner', { runner: runnerLabel }),
      ownCredential,
    ),
    ...providerGroup('pools', t('settings.providersAccountPools'), listedChoices.filter((c) => c.kind === 'pool')),
    // What a pool's row risks (ProviderChoice.notice), said once under the pools, as the feet below are.
    ...[...new Set(listedChoices.flatMap((c) => (c.kind === 'pool' && c.notice ? [c.notice] : [])))].map((notice) => ({
      key: `provider-foot-pool:${notice}`,
      type: 'group' as const,
      label: <span className="composer-provider-foot">{notice}</span>,
    })),
    ...providerGroup('keys', t('settings.providersApiKeys'), listedChoices.filter((c) => c.kind === 'key')),
    ...providerGroup('orbit', t('sessions.pickerGroupOrbit'), listedChoices.filter((c) => c.kind === 'orbit')),
    ...(cursorMoveBlocked
      ? [
          {
            key: 'provider-foot-cursor',
            type: 'group' as const,
            label: <span className="composer-provider-foot">{cursorMoveBlockedNote(t)}</span>,
          },
        ]
      : []),
    ...(subscriptionOnly.length > 0
      ? [
          {
            key: 'provider-foot',
            type: 'group' as const,
            label: (
              <span className="composer-provider-foot">
                {t('sessions.pickerSubscriptionOnly', { count: subscriptionOnly.length, labels: subscriptionOnly.map((p) => p.label).join(', ') })}
              </span>
            ),
          },
        ]
      : []),
    ...(switchTargets.length > 0
      ? [
          { key: 'engine-switch-divider', type: 'separator' as const },
          {
            key: 'engine-switch',
            type: 'group' as const,
            label: t('sessions.engineSwitchFromRecord'),
            children: switchTargets.map((target) => {
              const resetsAt = target.spent?.resetsAt ? new Date(target.spent.resetsAt) : null;
              const value = resetsAt
                ? t('sessions.composerResetsAt', { time: formatClock(resetsAt, resolved) })
                : target.spent
                  ? t('settings.poolStatusSpent')
                  : target.percentLeft !== undefined
                    ? t('sessions.engineSwitchLeft', { percent: String(target.percentLeft) })
                    : null;
              return {
                key: `engine-switch:${target.engine}`,
                disabled: !!target.spent || retryInFlight,
                label: (
                  <span className="scope-menu-row">
                    <span className="composer-provider-name">{`${ENGINE_CLI_NAMES[target.engine]} · ${target.modelLabel}`}</span>
                    {value && menuValue(value)}
                  </span>
                ),
                onSelect: () => askToSwitchEngine(target),
              };
            }),
          },
        ]
      : []),
  ];
  const modelMenuItems = composerModelMenuItems({
    shownEngine,
    engineTitle,
    smartRoute,
    providerRowShown: providerSwitchChoices.length > 1 || switchTargets.length > 0 || accountsOffered || providerSwitchChoices[0]?.kind === 'key',
    providerMenuOpen,
    setProviderMenuOpen,
    shownKeyGone,
    shownProviderValue,
    providerMenuGroups,
    shownModelOptions,
    shownProviderCapabilitiesResolved,
    shownModelName,
    pickModel,
    cursorAuto,
    shownEffortLabel,
    shownEffortOptions,
    shownEffort,
    pickEffort,
    cursorSettings,
    pickCursorSetting,
    fastModeUsable,
    shownFastMode,
    pickFastMode,
    addModel: shownNoModelsKey
      ? () => {
          setModelMenuOpen(false);
          navigate(keySettingsHref(shownNoModelsKey));
        }
      : undefined,
    openTask: () => openTaskOverPage(encodeId(selected.taskId)),
    connectModel: () => {
      setModelMenuOpen(false);
      setConnectModelOpen(true);
    },
    t,
  });
  const selectedSessionTagIds = ((selected?.tags ?? []) as SessionTagRef[]).map((t) => t.id);
  const setTagsFromMenu = ({
    key,
    selectedKeys,
  }: {
    key: string;
    selectedKeys: string[];
  }): void => {
    if (!selected || tagSaveInFlight.current || !sessionTags.some((t) => t.id === key)) return;
    const available = new Set(sessionTags.map((t) => t.id));
    tagSaveInFlight.current = true;
    setTagsMut.mutate({
      id: selected.id,
      tagIds: selectedKeys.filter((id) => available.has(id)),
    });
  };
  // A tag item adds its tag or takes it off; the whole selection is then written in one go.
  const toggleTag = (key: string): void => {
    if (!selectedSessionTagIds.includes(key)) rememberSessionTag(key);
    setTagsFromMenu({
      key,
      selectedKeys: selectedSessionTagIds.includes(key)
        ? selectedSessionTagIds.filter((id) => id !== key)
        : [...selectedSessionTagIds, key],
    });
  };
  // One menu for everything that scopes the list: which slice (exclusive), then — below a
  // divider — the tag narrowing and sectioning. Tag entries only appear once the owner has
  // tags; the view entries always do, so Trash is reachable without ever having made one.
  // No group headings: the trigger already names the axis, and the shared check column is
  // what marks the three views as a mutually exclusive set.
  const scopeItems: MenuItem[] = [
    ...SESSION_VIEWS.map((v) => ({
      key: v.value,
      label: (
        <span className="scope-menu-row">
          {t(v.label)}
          {checkSlot(shownView === v.value)}
        </span>
      ),
      onSelect: () => switchView(v.value),
    })),
    ...(sessionTags.length > 0
      ? [
          { key: 'tag-divider', type: 'separator' as const },
          {
            key: 'filter',
            label: (
              <span className="scope-menu-row">
                {t('sessions.listFilterByTag')}
                {activeTag && (
                  <span className="scope-menu-value">
                    <span className="session-section-dot" style={{ background: activeTag.color }} />
                    <span className="scope-menu-value-text">{activeTag.name}</span>
                  </span>
                )}
              </span>
            ),
            children: [
              {
                key: 'all',
                // Colourless by nature, but it still takes the swatch column (an unpainted
                // dot) so every name in the menu starts on the same edge.
                label: (
                  <span className="scope-menu-row">
                    <span className="scope-tag-label">
                      <span className="session-section-dot" />
                      {t('sessions.listAll')}
                    </span>
                    {checkSlot(tagFilter === null)}
                  </span>
                ),
                onSelect: () => setTagFilter(null),
              },
              // Colour is how a tag is identified everywhere else (the row dots, the
              // "Group by Tag" headings), so carry the swatch here too.
              ...sessionTags.map((t) => ({
                key: t.id,
                label: (
                  <span className="scope-menu-row">
                    <span className="scope-tag-label">
                      <span className="session-section-dot" style={{ background: t.color }} />
                      {t.name}
                    </span>
                    {checkSlot(tagFilter === t.id)}
                  </span>
                ),
                onSelect: () => setTagFilter(tagFilter === t.id ? null : t.id),
              })),
            ],
          },
          {
            key: 'group',
            label: (
              <span className="scope-menu-row">
                {t('sessions.listGroupByTag')}
                {checkSlot(groupByTag)}
              </span>
            ),
            onSelect: () => setGroupByTag((g) => !g),
          },
        ]
      : []),
    // Where iOS keeps it, in the menu that scopes the list (§3.4). Only where folders show: a list
    // narrowed to or grouped by a tag, or Trash, would have nowhere to draw the new one.
    ...(scopeWorkspaceId && !folderParam && listShowsFolders(shownView, listByTag)
      ? [
          { key: 'folder-divider', type: 'separator' as const },
          {
            key: 'new-folder',
            label: <span className="scope-menu-row">{folderWords.newFolder}</span>,
            onSelect: () => afterMenu(scopeTrigger.current, startNewFolder),
          },
        ]
      : []),
  ];
  // A folder's page keeps the folder's own actions under the view menu, as iOS does.
  const headMenuItems: MenuItem[] = openFolder
    ? [...scopeItems, { key: 'folder-actions-divider', type: 'separator' as const }, ...folderMenuItems(openFolder, scopeTrigger)]
    : scopeItems;
  // What narrows the list, for a phone's bar: its filter icon does not name the view as the text trigger does.
  const shownScope = [
    shownView === 'open' ? null : t(SESSION_VIEWS.find((v) => v.value === shownView)!.label),
    activeTag?.name,
  ].filter(Boolean).join(' · ');
  // A phone's list has one bar (board docs/mocks/mobile-web-session-list ⑦): search, filter and New session are
  // icons at its end.
  const phoneBarActions = (
    <span className="session-phone-actions">
      <button
        type="button"
        className="session-phone-button"
        aria-label={openFolder ? folderWords.searchIn(openFolder.name) : t('common.searchSessions')}
        onClick={openSessionSearch}
      >
        <SearchOutlined />
      </button>
      <Menu
        side="bottom"
        align="end"
        nativeButton={false}
        popupClassName="session-scope-popup"
        items={headMenuItems}
        trigger={
          <span
            ref={scopeTrigger}
            className={`session-phone-button${shownView !== 'open' || tagFilter || groupByTag ? ' on' : ''}`}
            aria-label={t('sessions.listScopeOf', { view: t(SESSION_VIEWS.find((v) => v.value === shownView)!.label) })}
          >
            <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true">
              <path d="M3 7h18M6.5 12h11M10 17h4" />
            </svg>
          </span>
        }
      />
      <button type="button" className="session-phone-button" aria-label={t('sessions.newSession')} onClick={goNew}>
        <FormOutlined />
      </button>
    </span>
  );
  // The workspace's list and a folder's page share this layout. Bulk actions replace the search row.
  const compactHeader = !isMobile && pickedIds.length === 0;
  const newSessionButton = (
    <Tooltip content={isStandalone
      ? <span className="card-key-tip">{t('sessions.newSession')}<kbd>{NEW_SESSION_HINT}</kbd></span>
      : t('sessions.newSession')}>
      <button
        type="button"
        className="session-new"
        onClick={goNew}
        aria-label={t('sessions.newSession')}
      >
        <PlusOutlined />
        <span className="session-new-label">{t('sessions.newSession')}</span>
        {isStandalone && <kbd className="session-new-kbd">{NEW_SESSION_HINT}</kbd>}
      </button>
    </Tooltip>
  );
  // Keep the current view visible even when a tag narrows the list.
  const scopeMenu = (
    <Menu
      side="bottom"
      align="end"
      nativeButton={false}
      popupClassName="session-scope-popup"
      items={headMenuItems}
      tooltip={t('sessions.listViewHelp')}
      trigger={
        <span
          ref={scopeTrigger}
          className={`session-scope-menu${shownView !== 'open' || tagFilter || groupByTag ? ' on' : ''}`}
        >
          {compactHeader && <FilterOutlined aria-hidden="true" />}
          {t(SESSION_VIEWS.find((v) => v.value === shownView)!.label)}
          <DownOutlined />
        </span>
      }
    />
  );
  // Header subtitle keeps run outcome and lifecycle location visibly separate, followed by
  // last activity. Task state remains on its own task affordance above the title.
  const headTime = selected
    ? fmtTime(selected.lastTurnAt ?? selected.startedAt ?? selected.createdAt, t, resolved)
    : '';
  // While a handoff note is written and the replacement runs, the outgoing coordinator's header
  // says "Handing over" in place of the run word (board 02-2).
  const headRunWord = !selected
    ? ''
    : handingOver
      ? t('sessions.consoleHandoffBadge')
      : statusLabel(selectedSession ?? selected, selectedWatchingWord, runnerShownName, managedOfflineLabel, t);
  // The agent tools' connection, for the ⋯ row and — when it has failed — a pill by the title.
  const selectedAgentToolsStatus = agentToolsMenuStatus(
    detailForSelected?.agentTools,
    detailForSelected?.engine ?? selectedSession?.engine,
  );
  const headLifecycleWord = selectedLifecycleState
    ? sessionLifecycleLabel(selectedLifecycleState, t)
    : null;
  // The marks beside the header's state word (lib/sessionDisplay); none from an older control plane, or while the
  // header says "Handing over" in place of the state.
  const headMarks = selected && !handingOver ? sessionMarks(selectedSession ?? selected) : null;
  const headRest = selected
    ? [
        // A session you filed reads "Completed" on both axes; say it once rather than twice.
        headLifecycleWord === headRunWord ? null : headLifecycleWord,
        headTime,
      ].filter(Boolean)
    : [];
  // A new session's subtitle says where it will run — workspace, then folder — not its title again.
  const headSub = composing
    ? [headWorkspaceName, openFolder?.name].filter(Boolean).join(' › ')
    : selected
      ? headMarks && headMarks.length > 0
        ? (
          <>
            <span className="session-head-state">
              {headRunWord}
              <SessionMarkChips marks={headMarks} />
            </span>
            {headRest.length > 0 ? ` · ${headRest.join(' · ')}` : ''}
          </>
        )
        : [headRunWord, ...headRest].filter(Boolean).join(' · ')
      : selectedMissing
        ? t('sessions.consoleSessionNotFound')
      : selectedId
        ? t('common.menuBarStarting')
        : '';
  // Where a new session runs, said and picked under the engine (docs/mocks/new-session-top ②⑤). Another
  // workspace opens its own draft (the 'new' draft's text goes along); a folder is the `folder` param the
  // send already files the session by. The Projects framing names the workspace alone: a project has no folder.
  const draftPlace: NewSessionPlace | null = pickedWorkspace
    ? {
        workspace: { id: pickedWorkspace.id, name: pickedWorkspace.name },
        workspaces: orderWorkspaces(workspacesQ.data ?? [])
          .filter((w) => workspaceRunnerId(w) != null)
          .map((w) => ({ id: w.id, name: w.name })),
        folder: openFolder && openFolder.workspaceId === pickedWorkspace.id
          ? { id: openFolder.id, name: openFolder.name }
          : null,
        // Every workspace's folders, each its workspace's submenu (docs/mocks/new-session-place 02 ②).
        folders: projectIntent
          ? []
          : (foldersQ.data ?? []).map((f) => ({ id: f.id, name: f.name, workspaceId: f.workspaceId })),
        // A folder of this workspace is the `folder` param the send already files the session by; another
        // workspace opens its own draft (the 'new' draft's text goes along), in the folder picked there.
        onPick: (id, folderId) => {
          if (id === pickedWorkspace.id) {
            setFolderParam(folderId, true);
            return;
          }
          const query = new URLSearchParams();
          if (projectIntent) query.set('intent', 'project');
          if (folderId) query.set('folder', encodeId(folderId));
          const search = query.toString();
          navigate(`/workspaces/${encodeId(id)}/new${search ? `?${search}` : ''}`);
        },
      }
    : null;
  // A wide window's draft has no header (docs/mocks/new-session-top ②c): with no session there is no title,
  // Share or ⋯ to put in one, and where the session runs is said under the engine. A machine's own draft
  // keeps it (no hero there), as does a runner draining for its update, whose pill lives in the header.
  // A team keeps it too, for the chip that says the session starts there.
  const draftHeaderless = composing && !isMobile && !machineDraft && account?.kind !== 'TEAM' && !runnerUpdateIndicator(runner, runnerShownName, t);
  // The open session's settings, for the column beside the conversation or the sheet on a phone.
  const settingsProps = selected && !selectedTrashed && !composing
    ? {
        open: settingsOpen,
        onClose: () => setSettingsOpen(false),
        sessionId: selected.id,
        title: selected.title,
        onRename: (title: string) => renameMut.mutate({ id: selected.id, title }),
        focusNameRequest: settingsNameFocus,
        sessionTags: (selected.tags ?? []) as SessionTagRef[],
        tagLibrary: sessionTags,
        onToggleTag: toggleTag,
        tagsSaving: setTagsMut.isPending,
        engineName: selectedSession?.engine ? engineTitle.name : null,
        // The machine the session itself runs on: a workspace with several machines may have put it on
        // another than the one this page is for.
        runnerName: (selectedSession?.assignedRunner ? machineName(selectedSession.assignedRunner, managedRunnerId, t) : '')
          || (runner ? runnerShownName : null),
        accountLabel:
          // An engine's own sign-in by the account it is on, as the composer's Provider row names it.
          shownProviderRow?.kind === 'login'
            ? `${engineTitle.name} · ${shownAccountLabel ?? shownProviderRow.label}`
            : shownProviderValue,
      }
    : null;
  const composerPlaceholder = viewsOnly
    ? `You can view ${account?.name}'s work. Ask an admin to make you a member to work here.`
    : selectedTrashed
    ? t('sessions.consoleRestoreToContinue')
    : handingOver
      ? t('sessions.consoleHandoffHandingOver')
    : selectedMissing
      ? t('sessions.consoleSessionNotFound')
      : sameSessionSendBlocked
        ? sameSessionSendBlockedCopy
        : !runnerTakesWork
          ? (managed?.display.title ?? t('common.runnerOffline'))
          : replyTo
            ? replyPlaceholder(replyTo.placeholder, t)
            : selectedId
              ? // Cursor CLI takes no message mid-turn: one written now waits for the turn to end.
                selectedEngine === AgentProvider.CURSOR && selectedRunStatus === 'RUNNING'
                ? cursorRunningPlaceholder(t)
                : t('sessions.composerReplyPlaceholder')
              : machineDraft
                ? composerPlaceholderFor(runnerShownName, t)
                : severalAccounts && account
                  ? `Ask an agent in ${account.kind === 'TEAM' ? account.name : 'Personal'}…`
                  : t('sessions.consoleSendTask');
  // The engine's guess at the next message (lib/promptSuggestion): offered in an idle, empty
  // composer as a grey line where "Reply…" would be, taken with Tab (a double-tap on a touch
  // screen). Only the placeholders above that explain why the box cannot send outrank it — and
  // those states never offer one. Read off the transcript as drawn: a message accepted but not yet
  // echoed (a full runner) is a user row there, and hides the queued tail that `queuedTurns` counts.
  const waitingSummary = selectedSession as { pendingApprovals?: number; waitingKind?: string | null } | null;
  const offeredSuggestion = offeredPromptSuggestion(
    eventsSessionId === selectedId ? currentPromptSuggestion(transcriptEvents) : null,
    {
      idle,
      queuedTurns: visibleQueuedTurns.length,
      draftEmpty: text === '' && images.length === 0,
      replying: !!replyTo,
      pendingApprovals: approvals.length + (waitingSummary?.pendingApprovals ?? 0),
      waitingKind: waitingSummary?.waitingKind,
      sendable:
        !!selectedSession &&
        !selectedTrashed &&
        !selectedMissing &&
        !loadingSession &&
        !sameSessionSendBlocked &&
        runnerTakesWork,
      failed: !!selectedSession && sessionRunStatusOf(selectedSession) === 'FAILED',
    },
  );
  // Into the box with the caret at the end, the way a recalled draft lands: a guess is where the
  // message starts, not a message sent — the person reads it, edits it if they like, and sends.
  const acceptSuggestion = (): void => {
    if (!offeredSuggestion) return;
    setText(offeredSuggestion);
    if (histIdx !== -1) setHistIdx(-1);
    setTimeout(() => {
      const ta = taRef.current;
      if (!ta) return;
      ta.focus();
      ta.selectionStart = ta.selectionEnd = ta.value.length;
    }, 0);
  };

  // The project's sessions page: in the list's place at phone width, and wider in the column at the
  // conversation's right edge (owner 2026-11-11). A back chevron leads the title; a ✕ ends the bar,
  // top-right, as every other panel's does (owner 2026-11-27). The docked column has no ✕ (owner
  // 2026-12-15); over a narrow conversation it keeps one, since it covers the title bar's button there.
  const projectPageHead = (onClose: (() => void) | null, closeLabel: string, closeIcon: ReactNode, closeAtEnd = false): ReactNode => {
    const close = onClose && (
      <Tooltip side="bottom" align={closeAtEnd ? 'end' : 'start'} content={closeLabel}>
        <button type="button" className={`session-folder-back${closeAtEnd ? ' session-project-page-close' : ''}`}
          aria-label={closeLabel} onClick={onClose}>
          {closeIcon}
        </button>
      </Tooltip>
    );
    return openProjectId && (
    <div className="session-col-head session-folder-head session-project-page-header">
      {!closeAtEnd && close}
      <span className="session-folder-titles">
        <span className="session-folder-title">{pageProjectTitle}</span>
        <span className="session-folder-workspace">
          {loadingProjectSessions && projectMembers.length === 0
            ? projectWords.pageSubtitleLoading
            : projectWords.pageSubtitle(projectMembers.length)}
        </span>
      </span>
      {/* The page's one action, as iOS's toolbar has it: the project's own page. The
          coordinator is the first row below, so it needs no entry of its own up here. */}
      <Tooltip side="bottom" align="end" content={projectWords.openProject}>
        <button type="button" className="session-kebab session-folder-head-more session-project-page-open"
          aria-label={projectWords.openProject}
          onClick={() => navigate(`/projects/${encodeId(openProjectId)}`, {
            state: returnHereState(),
          })}>
          <AppstoreOutlined />
        </button>
      </Tooltip>
      {closeAtEnd && close}
    </div>
    );
  };
  // The project's first card and its merge into main lead the list and scroll with it, as on iOS
  // (docs/mocks/project-sessions-page-web); the coordinator's conversation keeps a line about the
  // merge. A DONE project's first card is its ending, in the progress card's place
  // (docs/mocks/project-done-sessions-page) — the progress card itself would say nothing but the
  // word Done.
  const projectPageTop = (projectId: string): ReactNode => (
    <>
      {pageSettledDoc && <ProjectSessionsDoneCard projectId={projectId} project={pageSettledDoc} />}
      {!pageSettledDoc && (
        <>
          <div className="session-project-page-card">
            <div className={`session-project-page-progress${pagePaused ? ' paused' : ''}`}>
              {pageTaskCounts ? (
                <>
                  <SessionProjectProgressBar counts={pageTaskCounts} runningCount={pageRunningCount} />
                  <span>
                    {pageNotStarted
                      ? projectWords.pageNotStarted(pageTaskCounts.total)
                      : projectWords.pageProgress(pageTaskCounts.done, pageTaskCounts.total, pageRunningCount)}
                  </span>
                </>
              ) : pageStatus ? <span>{projectWords.pageStatus(pageStatus)}</span> : null}
            </div>
            {pageStart ? <SessionProjectStartRow start={pageStart} projectId={projectId} /> : null}
            {pagePaused?.pause ? (
              <SessionProjectPausedRow line={pagePaused.line} pause={pagePaused.pause} resuming={projectPauseMut.isPending}
                onResume={() => projectPauseMut.mutate({ projectId, door: 'resume', pause: pagePaused.pause })} />
            ) : null}
          </div>
        </>
      )}
      <ProjectMergeStrip key={`merge:${projectId}`} projectId={projectId}
        onOpenCoordinator={pageCoordinator ? () => navigateWithPaneSlide('push', () =>
          navigate(sessionPath(pageCoordinator.id), { state: stampFromList() })) : null}
        onOpenSession={(sid) => navigateWithPaneSlide('push', () =>
          navigate(sessionPath(sid), { state: stampFromList() }))} />
      <ProjectStaleDoneRow view={pageOpenItemsQ.data} />
      <ProjectDoneDeclineRow items={pageOpenItemsQ.data} />
    </>
  );
  const projectPageEmpty = (
    projectMembers.length === 0 && !loadingProjectSessions && (
      <div className="session-project-empty">
        {pageSessionsError ? (
          <>
            <ExclamationCircleOutlined className="session-project-empty-icon" />
            <b>{projectWords.pageUnread}</b>
            <span>{pageSessionsError.message}</span>
            <button type="button" className="session-project-empty-retry" onClick={() => {
              void projectSessionsQ.refetch();
              void completedProjectSessionsQ.refetch();
            }}>
              {projectWords.retry}
            </button>
          </>
        ) : (
          <>
            <MessageOutlined className="session-project-empty-icon" />
            <b>{projectWords.pageEmpty}</b>
          </>
        )}
      </div>
    )
  );
  // The list's gestures as every row reads them (SessionListRow): a session's row and a project's alike.
  // One object for the list's life, whose functions are this render's, so handing it to a row never
  // redraws the row; what of the list's state is a row's own goes to that row as props.
  const rowFns = useRef({
    takeClick: (): boolean => true,
    touchStart: onRowTouchStart,
    touchMove: onRowTouchMove,
    touchEnd: onRowTouchEnd,
    touchCancel: onRowTouchCancel,
    pointerDownDrag: pointerDownSessionDrag,
  });
  rowFns.current = {
    takeClick: () => {
      if (swipeClickGuard.current) {
        swipeClickGuard.current = false;
        return false; // this click merely ends a swipe
      }
      if (swipeOpen) {
        setSwipeOpen(null); // a tap anywhere on an open row just closes it
        return false;
      }
      setMenuOpenId(null);
      return true;
    },
    touchStart: onRowTouchStart,
    touchMove: onRowTouchMove,
    touchEnd: onRowTouchEnd,
    touchCancel: onRowTouchCancel,
    pointerDownDrag: pointerDownSessionDrag,
  };
  const rowController = useMemo<SessionRowController>(() => ({
    touch: isMobile,
    onMenuOpenChange: (id, open) => {
      setMenuOpenId((current) => open ? id : current === id ? null : current);
      if (open) setSwipeOpen(null);
    },
    closeMenu: () => setMenuOpenId(null),
    closePressMenu: () => setPressMenu(null),
    takeClick: () => rowFns.current.takeClick(),
    touchStart: (e, id, swipe) => rowFns.current.touchStart(e, id, swipe),
    touchMove: (e) => rowFns.current.touchMove(e),
    touchEnd: (e) => rowFns.current.touchEnd(e),
    touchCancel: () => rowFns.current.touchCancel(),
    kebabRef: (id) => (node) => {
      if (node) rowKebabs.current.set(id, node);
      else rowKebabs.current.delete(id);
    },
    kebab: (id) => rowKebabs.current.get(id) ?? null,
    pointerDownDrag: (e, subject, title) => rowFns.current.pointerDownDrag(e, subject, title),
  }), [isMobile]);
  // What a row asks the list to do, as this render's functions (SessionListActions).
  const listActions = useRef<SessionListActions>(null!);
  listActions.current = {
    swipe: runSwipeAction,
    rename: (id, kebab) => afterMenu(kebab, () => setRenamingId(id)),
    renamed: (id, title) => {
      setRenamingId(null);
      if (title) renameMut.mutate({ id, title });
    },
    pick: (id, range) => {
      const anchor = pickAnchor.current ?? selectedId;
      const from = anchor ? pickableIds.indexOf(anchor) : -1;
      const to = pickableIds.indexOf(id);
      if (to < 0) return;
      if (range && from >= 0) {
        setPicked(new Set(pickableIds.slice(Math.min(from, to), Math.max(from, to) + 1)));
        pickAnchor.current = anchor;
        return;
      }
      setPicked((prev) => {
        const next = new Set(prev);
        if (!next.delete(id)) next.add(id);
        return next;
      });
      pickAnchor.current = id;
    },
    unpick: (id) => {
      clearPicked();
      pickAnchor.current = id;
    },
    picked: runPicked,
    openSession: (session, page) => {
      // Picked in the phone's sheet: the sheet closes and the conversation turns into the member,
      // in the open conversation's place, so ← still returns to the list behind it (board 5).
      if (page && sheetProjectId) {
        setSheetProjectId(null);
        navigate(sessionItemPath(session), { replace: true, state: window.history.state?.usr });
        return;
      }
      navigateWithPaneSlide('push', () =>
        navigate(sessionItemPath(session), { state: stampFromList() }),
      );
    },
    projectSessions: enterProjectSessions,
    openProject: (projectId) => navigate(`/projects/${encodeId(projectId)}`, { state: returnHereState() }),
    // The menu's Open Session: the session the row's second line is about (§4.3).
    openTarget: (row) => {
      if (row.target.kind === 'project') enterProjectSessions(row.target.id);
      else navigateWithPaneSlide('push', () =>
        navigate(sessionItemPath(row.target), { state: stampFromList() }));
    },
    openProjectRow: (row, coordinatorId) => {
      // A phone opens the coordinator's conversation itself, with no push into the project's
      // page (owner 2026-11-11, board 5): the title bar's button brings that page up as a sheet.
      // A row whose line says a member is waiting on you opens that member instead, at its
      // waiting card (owner 2026-11-14, docs/mocks/project-row-opens-waiting) — and the
      // coordinator itself, waiting on you with a question, opens at that card too
      // (owner 2026-11-16, docs/mocks/coordinator-question-jump).
      const waiting = row.line.tone === 'approval' && row.target.kind === 'session'
        ? row.target.id : null;
      const opens = waiting ?? coordinatorId;
      setWaitingReveal(waiting);
      if (isMobile) navigateWithPaneSlide('push', () =>
        navigate(sessionPath(opens), { state: stampFromList() }));
      else enterProjectSessions(row.projectId, opens);
    },
    completeProject: (row) => completeProjectMut.mutate({ projectId: row.projectId, memberIds: row.members.map((m: any) => m.id) }),
    projectState: (row, action) => {
      if (action === 'complete') completeProjectMut.mutate({ projectId: row.projectId, memberIds: row.members.map((m: any) => m.id) });
      else projectPauseMut.mutate({ projectId: row.projectId, door: action, pause: row.pause, running: row.runningCount });
    },
  };
  // Each row's swipe as the list holds it, one object per row while it stays as it is.
  const swipeStates = useMemo(() => {
    const states = new Map<string, SessionRowSwipeState>();
    if (swipeOpen) states.set(swipeOpen.id, { drag: null, open: swipeOpen.side });
    if (swipeDrag) states.set(swipeDrag.id, { drag: { dx: swipeDrag.dx, armed: swipeDrag.armed }, open: states.get(swipeDrag.id)?.open ?? null });
    return states;
  }, [swipeOpen, swipeDrag]);
  // The items the column keeps mounted wherever it is scrolled: its top block, and a row being dragged
  // (its drag ends on it) or with its menu, its swipe or its Rename… field open.
  const listKeepMounted = useMemo(() => {
    const ids = new Set([draggedSession?.id, menuOpenId, pressMenu?.id, renamingId, swipeOpen?.id, swipeDrag?.id]
      .filter((id): id is string => !!id));
    const keep = [0];
    if (ids.size) listItems.forEach((item, i) => {
      if (item.kind === 'folder') {
        const folderId = item.row.folder.id;
        if (draggedSession?.folderId === folderId ||
          (folderSteps.current.get(folderId)?.some((s) => ids.has(s.id)) ?? false)) keep.push(i);
        return;
      }
      if (item.kind !== 'entry') return;
      const { entry } = item;
      if (ids.has(entry.id) || (entry.kind === 'project' && !!entry.coordinator && ids.has(entry.coordinator.id))) keep.push(i);
    });
    return keep;
  }, [listItems, draggedSession?.id, draggedSession?.folderId, menuOpenId, pressMenu?.id, renamingId, swipeOpen?.id, swipeDrag?.id]);
  // One row of the list or of a project's page (`pageProjectId`), whose rows open with the page kept in
  // the address: everything the row reads, each as the same value while it reads the same.
  const entryRow = (entry: SessionProjectEntry<SessionListItem>, pageProjectId: string | null): ReactNode => {
    if (entry.kind === 'project') {
      // The project row as it reads now (`liveListing`), placed where the list's shape put it.
      const s = (liveListing.projects.get(entry.projectId) ?? entry) as SessionProjectRow<any> & { kind: 'project' };
      return (
        <ProjectEntryRow
          key={s.id}
          entry={s}
          active={s.members.some((member) => member.id === selectedId) ||
            selectedSession?.projectMembership?.projectId === s.projectId}
          page={!!pageProjectId}
          view={effectiveView}
          dropTargets={dropTargetsShown}
          menuOpen={menuOpenId === s.id}
          pressAt={pressMenu?.id === s.id ? pressMenu : null}
          swipeAt={swipeStates.get(s.id) ?? null}
          dragging={!!s.coordinator && draggedSession?.id === s.coordinator.id}
          picked={!pageProjectId && !!s.coordinator && pickedSet.has(s.coordinator.id) ? pickedIds.length : 0}
          rows={rowController}
          actions={listActions}
        />
      );
    }
    const watching = sessionWatching(watchingBySession, entry.id);
    const active = entry.id === selectedId;
    const draftPreview = active
      ? null
      : formatSessionDraftPreview(
          savedSessionDrafts[entry.id],
          imagesByDraft[entry.id],
        );
    return (
      <SessionEntryRow
        key={entry.id}
        entry={entry}
        detail={listedSelection?.id === entry.id ? listedSelection : null}
        listView={rowView}
        page={!!pageProjectId}
        fixing={!!pageProjectId && pageFixingSessions.has(entry.id)}
        watchingWord={watching?.word ?? null}
        watchingLine={watching?.line ?? null}
        draftPreviewText={draftPreview?.text ?? null}
        draftAttachmentOnly={draftPreview?.attachmentOnly ?? false}
        active={active}
        renaming={renamingId === entry.id}
        menuOpen={menuOpenId === entry.id}
        pressAt={pressMenu?.id === entry.id ? pressMenu : null}
        swipeAt={swipeStates.get(entry.id) ?? null}
        dragging={draggedSession?.id === entry.id}
        dropTargets={dropTargetsShown}
        recaps={recapsEnabled}
        machine={runnerShownName}
        managedOfflineLabel={managedOfflineLabel}
        hoverTipOpen={hoverTipOpen}
        picked={!pageProjectId && pickedSet.has(entry.id) ? pickedIds.length : 0}
        rows={rowController}
        actions={listActions}
      />
    );
  };
  // A section's heading: the Pinned and Needs you headings fold their rows on the workspace's list.
  const sectionHead = (sec: ListSection, pageProjectId: string | null): ReactNode =>
    !pageProjectId && sec.key in FOLD_KEYS ? (
      <button
        type="button"
        className="session-section-head session-section-fold"
        aria-expanded={!foldedSections.has(sec.key)}
        onClick={() => toggleFold(sec.key)}
      >
        {sessionSectionTitle(sec.title, t)}
        <RightOutlined
          className={`session-section-chev${foldedSections.has(sec.key) ? '' : ' open'}`}
          aria-hidden
        />
      </button>
    ) : (
      <div className="session-section-head">
        {sec.tag && (
          <span className="session-section-dot" style={{ background: sec.tag.color }} />
        )}
        {sec.tag ? sec.title : sessionSectionTitle(sec.title, t)}
      </div>
    );
  // One item of the column (ColumnItem), or of a project's page (`pageProjectId`); `top` is the column's
  // top block.
  const columnItem = (item: ColumnItem, pageProjectId: string | null, top: () => ReactNode): ReactNode => {
    switch (item.kind) {
      case 'top':
        return <div className="session-list-top">{top()}</div>;
      case 'folder-edit':
        return folderEditRow(item.folderId);
      case 'folder':
        return folderRowView(item.row);
      case 'head':
        return sectionHead(item.section, pageProjectId);
      case 'coordinator':
        return (
          <section className="session-project-coordinator">
            {sectionHead(item.section, pageProjectId)}
            {item.section.sessions.map((entry) => entryRow(entry, pageProjectId))}
          </section>
        );
      case 'entry':
        return entryRow(item.entry, pageProjectId);
    }
  };
  // A project's page beside the conversation (its column, or a phone's sheet): the same items, all of
  // them drawn — a project's page is its own sessions, a few rows.
  const projectPageItems = (pageProjectId: string): ReactNode => [
    { kind: 'top' as const, key: 'top' },
    ...sectionItems(projectSections, true),
  ].map((item) => (
    <div key={item.key} className="session-list-item">
      {columnItem(item, pageProjectId, () => <>{projectPageTop(pageProjectId)}{projectPageEmpty}</>)}
    </div>
  ));

  // The pinned strip, in the half asked for: its line goes to the cards that wait on the reader,
  // drawn as the top capsule's first segment; its fold is a bar under the header (DecisionStrip).
  const decisionStrip = (part: StripPart) => selectedId ? (
    <SessionDecisionStrip
      part={part}
      onWaiting={part === 'line' ? setDecisionWaiting : undefined}
      sessionId={selectedId}
      projectId={selectedSession?.projectId ?? null}
      cards={decisionCards}
      confirmation={
        openSettlementIn?.sessionId === selectedId ? openSettlementIn.question : false
      }
      // Named in the card's own words, with how long the run has waited — never a number
      // first. Only when the card below is drawn in this session, so a press always arrives;
      // and not while its report is still with its reviewer, which is somebody else's to look
      // at first — the card is there, but nothing points the owner at it (contract §5 N1). Nor, in a
      // team, while it waits on another member.
      ownerConfirmation={
        ownerWaiting && ownerConfirmation.data && ownerWaiting.review?.state !== 'UNDER_REVIEW' && answersToMe({ decider: sessionDecider })
          ? {
              title: ownerConfirmation.data.title,
              ageSeconds: Math.max(
                0,
                Math.floor((Date.now() - Date.parse(ownerWaiting.requestedAt)) / 1000),
              ),
            }
          : null
      }
      // The exception cards the owner presses (plus AWAITING_OWNER landing candidates), with how
      // long each has been theirs and which side of the reader it sits on now.
      needsYou={ownerExceptionRows.map((row) => ({
        row,
        need: selectedSession?.ownerItems?.find((item: any) => item.itemId === row.itemId)?.need
          ?? (row.kind === 'PROMOTION_APPROVAL' && row.landingCandidateId ? row.title : null),
        ageSeconds: (() => {
          const at = Date.parse(row.escalatedAt ?? row.waitingSince);
          return Number.isFinite(at)
            ? Math.max(0, Math.floor((Date.now() - at) / 1000))
            : null;
        })(),
        above: openItemsAbove.split(' ').includes(row.itemId)
          || (!findOwnerItemCard(row.itemId, scrollRef.current ?? document)
            && isPreWindowMoment(row.escalatedAt ?? row.waitingSince, transcriptEvents, windowHasMoreOlder)),
      }))}
      // The strip states the fact and this takes the reader to the one place it can be
      // answered: the card the server delivered into this conversation. A second set of
      // buttons up here would be two faces racing for one answer.
      onOpenCriteria={(row) => revealCriteriaCard(row.intentId)}
      crossings={crossingCards.pointers.map((pointer) => ({
        ...pointer,
        above: openItemsAbove.split(' ').includes(pointer.id)
          || (!document.getElementById(pointer.id)
            && isPreWindowMoment(pointer.moment, transcriptEvents, windowHasMoreOlder)),
      }))}
      // The coordinator's open questions, from the read `CoordinatorQuestions` draws their
      // cards from at this conversation's foot, so the line and the cards cannot disagree.
      questions={coordinatedProjectId ? coordinatorQuestions(openItems.data).map((row) => ({
        itemId: row.itemId,
        question: row.question?.question ?? row.title,
        ageSeconds: (() => {
          const at = Date.parse(row.waitingSince);
          return Number.isFinite(at) ? Math.max(0, Math.floor((Date.now() - at) / 1000)) : null;
        })(),
      })) : []}
      ownerRequests={ownerRequestPointers.map((request) => ({
        ...request,
        above: openItemsAbove.split(' ').includes(`owner-request-${request.id}`)
          || (!document.getElementById(`owner-request-${request.id}`)
            && isPreWindowMoment(request.createdAt, transcriptEvents, windowHasMoreOlder)),
      }))}
      // The schedule cards this conversation put up and nobody has pressed: what puts its row in Needs you.
      scheduleCards={scheduleCardPointers(scheduleCards, undefined, t).map((card) => ({
        ...card,
        above: openItemsAbove.split(' ').includes(`schedule-card-${card.id}`)
          || (!document.getElementById(`schedule-card-${card.id}`)
            && isPreWindowMoment(
              scheduleCards?.cards.find((c) => c.id === card.id)?.createdAt,
              transcriptEvents,
              windowHasMoreOlder,
            )),
      }))}
      onJumpAround={jumpToTimelineTarget}
    />
  ) : null;

  return (
    <AnsweredBy decider={sessionDecider} work={sessionWork}>
    <div ref={setSplitEl} className={`workspace-split panel-row${selectedId || composingRoute ? ' show-conversation' : ''}${htmlColumnExpanded ? ' html-expanded' : ''}`}>
      <div className="workspace-main panel">
      {/* A machine's setup / add-workspace page has no sessions to list: it is the card alone. */}
      {!setupCardPage && !projectRowPage && <>
      <aside className={`session-col${listProjectId ? ' session-project-page' : ''}`} style={{ width: colWidth }}>
        {listProjectId ? projectPageHead(
          isMobile && (storedProjectPage?.drawer || projectDrawerNav) && openMobileNav ? openMobileNav : leaveProjectSessions,
          isMobile && (storedProjectPage?.drawer || projectDrawerNav) && openMobileNav ? t('common.openMenu') : folderWords.back(headWorkspaceName),
          isMobile && (storedProjectPage?.drawer || projectDrawerNav) && openMobileNav ? <MenuOutlined /> : <LeftOutlined />,
        ) : openFolder ? (
          // A folder's page: back to the workspace's list, and the folder (and the workspace it is in).
          // The folder's own entries are in the view menu. It lists the view it was opened from.
          // A row dragged onto the head — the back control or the title — leaves the folder (No Folder).
          <div
            className={`session-col-head session-folder-head${isMobile ? ' session-phone-bar' : ''}${dropHover === null ? ' drop-target' : ''}`}
          >
            <Tooltip side="bottom" align="start" content={folderWords.back(headWorkspaceName)}>
              <button
                type="button"
                className="session-folder-back"
                aria-label={folderWords.back(headWorkspaceName)}
                onClick={() => leaveFolder()}
              >
                <LeftOutlined />
              </button>
            </Tooltip>
            <span className="session-folder-titles">
              {folderEdit?.id === openFolder.id ? (
                <input
                  className={`folder-name-input${folderEdit.error ? ' error' : ''}`}
                  autoFocus
                  maxLength={60}
                  aria-label={t('sessions.folderDialogName')}
                  value={folderEdit.draft}
                  readOnly={folderEdit.saving}
                  onFocus={(e) => e.currentTarget.select()}
                  onChange={(e) => setFolderEdit({ ...folderEdit, draft: e.target.value, error: null })}
                  onKeyDown={folderEditKeys}
                  onBlur={() => void saveFolderEdit()}
                />
              ) : (
                <span className="session-folder-title">{openFolder.name}</span>
              )}
              <span className="session-folder-workspace">
                {isMobile && shownScope ? `${headWorkspaceName} · ${shownScope}` : headWorkspaceName}
              </span>
            </span>
            {waitingChip}
            {isMobile ? folderEdit?.id !== openFolder.id && phoneBarActions
              : compactHeader ? newSessionButton : scopeMenu}
          </div>
        ) : (
          <div className={`session-col-head${isMobile ? ' session-phone-bar' : ''}`}>
            {isMobile && openMobileNav && (
              <button type="button" className="session-phone-button" aria-label={t('common.openMenu')} onClick={openMobileNav}>
                <MenuOutlined />
              </button>
            )}
            {managedHeadRow ? (
              // The managed runner's dot is its shared state: grey asleep, never the dot of an offline runner.
              <Tooltip content={managedHeadRow.detail ? `${managedHeadRow.label} · ${managedHeadRow.detail}` : managedHeadRow.label} side="bottom" align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
                <span
                  className={`workspace-status-dot managed-mark--${managedHeadRow.tone}`}
                  role="img"
                  aria-label={managedHeadRow.label}
                  data-managed-kind={managedHeadRow.kind}
                />
              </Tooltip>
            ) : (
              <span className={`workspace-status-dot ${runner.online ? 'online' : ''}`} />
            )}
            {isMobile && shownScope ? (
              <span className="session-folder-titles">
                <span className="session-folder-title">{headWorkspaceName}</span>
                <span className="session-folder-workspace">{shownScope}</span>
              </span>
            ) : <span className="session-col-title" title={headWorkspaceName}>{headWorkspaceName}</span>}
            {waitingChip}
            {isMobile ? phoneBarActions : compactHeader ? newSessionButton : scopeMenu}
          </div>
        )}
        {openFolder && folderEdit?.id === openFolder.id && folderEdit.error && (
          <div className="session-folder-error">{folderEdit.error}</div>
        )}
        {!listProjectId && inTeam && (
          <div className="session-scope"><MineTeam scope={whose} onChange={setWhose} /></div>
        )}
        {!isMobile && !compactHeader && newSessionButton}
        {/* The palette's click target, shaped like the field it opens rather than a bare glyph in
            the header. ⌘K stays the primary way in. A phone has the icon in its bar instead. */}
        {/* Rows picked with Shift/⌘-click: the field gives way to what can be done to them all. */}
        {!listProjectId && pickedIds.length > 0 && (
          <div className="session-picked-bar" role="toolbar" aria-label={t('sessions.consoleSelectedSessions')}>
            {/* Gmail's select-all: "—" while some loaded rows are picked, a tick once all are; a press
                picks all, or lets go of all. */}
            <Checkbox
              className="session-picked-all"
              checked={pickedIds.length === pickableIds.length}
              indeterminate={pickedIds.length < pickableIds.length}
              aria-label={pickedIds.length === pickableIds.length ? pickedWords.clear : pickedWords.selectAll}
              onCheckedChange={() => {
                if (pickedIds.length === pickableIds.length) clearPicked();
                else setPicked(new Set(pickableIds));
              }}
            />
            <span className="session-picked-count">
              {renderSegments(segments('sessions.consolePickedCount', { count: String(pickedIds.length) }), {
                0: (word) => <span className="session-picked-word">{word}</span>,
              })}
            </span>
            {effectiveView === 'trash' ? (
              <>
                <Button size="small" onClick={() => runPicked('restore')}>{t('sessions.listMoveToOpen')}</Button>
                <Button size="small" variant="primary" danger onClick={() => runPicked('purge')}>{t('sessions.listDeleteEllipsis')}</Button>
              </>
            ) : (
              <>
                {effectiveView === 'all' ? (
                  <>
                    {pickedHas('OPEN') && <Button size="small" onClick={() => runPicked('complete')}>{t('sessions.listComplete')}</Button>}
                    {pickedHas('COMPLETED') && <Button size="small" onClick={() => runPicked('restore')}>{t('sessions.listMoveToOpen')}</Button>}
                  </>
                ) : effectiveView === 'completed'
                  ? <Button size="small" onClick={() => runPicked('restore')}>{t('sessions.listMoveToOpen')}</Button>
                  : <Button size="small" onClick={() => runPicked('complete')}>{t('sessions.listComplete')}</Button>}
                <Button size="small" variant="primary" danger onClick={() => runPicked('delete')}>{t('sessions.listMoveToTrash')}</Button>
              </>
            )}
            <Tooltip content={pickedWords.clear} side="bottom" delay={TEXT_TOOLTIP_DELAY_MS}>
              <Button size="small" variant="text" icon={<CloseOutlined />} aria-label={pickedWords.clear} onClick={clearPicked} />
            </Tooltip>
          </div>
        )}
        {!isMobile && pickedIds.length === 0 && (
          <div className="session-search-row">
            <div
              className="session-search"
              role="button"
              tabIndex={0}
              onClick={openSessionSearch}
              onKeyDown={(e) => {
                if (e.key !== 'Enter' && e.key !== ' ') return;
                e.preventDefault();
                openSessionSearch();
              }}
            >
              <SearchOutlined />
              {/* On a folder's page the palette opens scoped to it, and the field says so. */}
              <span className="session-search-label">{openFolder ? folderWords.searchIn(openFolder.name) : t('common.searchSessions')}</span>
              <kbd className="session-search-kbd">{SEARCH_HINT}</kbd>
            </div>
            {compactHeader && scopeMenu}
          </div>
        )}
        {/* Trash says what it holds and offers to empty it, behind a confirmation. */}
        {!listProjectId && effectiveView === 'trash' && !listEmpty && !loadingSessions && (
          <div className="session-trash-line">
            <span>{pickedWords.retention}</span>
            <button type="button" className="session-trash-empty" onClick={emptyTrash}>{t('sessions.listEmptyTrashEllipsis')}</button>
          </div>
        )}
        {/* A folder's page names its tag filter under the field too, with one click to clear it: the
            trigger names only the view. */}
        {openFolder && activeTag && (
          <div className="session-tag-chips">
            <Tooltip content={folderWords.clearTag(activeTag.name)} side="bottom" align="start">
              <button
                type="button"
                className="session-tag-chip"
                aria-label={folderWords.clearTag(activeTag.name)}
                onClick={() => setTagFilter(null)}
              >
                <span className="session-section-dot" style={{ background: activeTag.color }} />
                <span className="session-tag-chip-name">{activeTag.name}</span>
                <CloseOutlined />
              </button>
            </Tooltip>
          </div>
        )}
        <div
          className={`workspace-sessions session-col-list autohide-scrollbar${draggedSession ? ' dragging-session' : ''}${pickedIds.length ? ' picking' : ''}`}
          ref={listRef}
        >
          {/* Everything the column draws, windowed: the rows near the viewport are mounted, the rest are
              measured space (SessionListWindow). The top block holds a terminal asking to be approved — one
              Needs you row over the list, to its machine's page (board 02 ③) — a project page's cards, and
              the empty list's note. The workspace's folders come next (§3.3), New Folder…'s field above them
              while it is open: a folder row reports for the sessions filed in it, which the time sections
              below leave out. */}
          <SessionListWindow
            handle={listWindowRef}
            scrollRef={listRef}
            items={listItems}
            // A phone shows the list or a conversation, not both.
            hidden={isMobile && (!!selectedId || !!composingRoute)}
            keepMounted={listKeepMounted}
            onScrolled={onSessionListScroll}
            renderItem={(item) => columnItem(item, listProjectId, () => (
              <>
                {listProjectId && projectPageTop(listProjectId)}
                {listProjectId
                  ? projectPageEmpty
                  : openFolder
                  ? listedSessions.length === 0 &&
                    !loadingSessions && (
                      <div className="chat-note">
                        {folderPageEmpty(effectiveView, activeTag?.name ?? null, undefined, t)}
                        {activeTag && (
                          <button type="button" className="chat-note-action" onClick={() => setTagFilter(null)}>
                            {folderWords.clearFilter}
                          </button>
                        )}
                      </div>
                    )
                  : listEmpty &&
                    !loadingSessions && (
                      <div className="chat-note">
                        {tagFilter
                          ? t('sessions.consoleNoneWithTag')
                          : drawnAsOpen(view)
                            ? whose === 'team' ? `Nobody has shared a session in ${account?.name} yet.` : t('sessions.listSearchEmpty')
                            : view === 'completed'
                              ? t('sessions.consoleNoneCompleted')
                              : t('sessions.consoleTrashEmpty')}
                      </div>
                    )}
              </>
            ))}
          />
          {/* Foot of the loaded window while a page is in flight, so a scroll that outruns the
              fetch (or a switch to a workspace not yet cached) shows progress rather than an
              abrupt end of list. */}
          {loadingSessions && (
            <div className="session-list-more">
              <Spinner size="small" />
            </div>
          )}
        </div>
        {draggedSession && typeof document !== 'undefined' && createPortal(
          <div
            ref={dragCardRef}
            className="session-drag-card floating"
            aria-hidden="true"
            style={{ transform: `translate3d(${draggedSession.x + DRAG_CARD_OFFSET}px, ${draggedSession.y + DRAG_CARD_OFFSET}px, 0)` }}
          >
            {draggedSession.label}
          </div>,
          document.body,
        )}
      </aside>

      <PanelResizer
        {...listHandle}
        aria-label={t('sessions.consoleResizeList')}
        className={`session-resizer${listResizing ? ' resizing' : ''}`}
      />
      </>}

      <div
        className="workspace-view"
        // A landing takes no files: it has no engine and no composer to attach one to (LS6).
        onDragEnter={onSessionDragEnter}
        onDragOver={onSessionDragOver}
        onDragLeave={onSessionDragLeave}
        onDrop={onSessionDrop}
      >
        {/* Drop-to-upload hint covering the whole session pane while files are dragged over it. */}
        {dragging && (
          <div className="workspace-dropzone">
            <PaperClipOutlined /> {t('sessions.consoleDropFiles')}
          </div>
        )}
        {/* A machine's setup / add-workspace card says whose it is, so no session title above it. A phone keeps the
            header for its way back. */}
        {(!setupCardPage || isMobile) && !draftHeaderless && <div className={`workspace-header${headerJumpShown ? ' has-jump' : ''}`}>
          {isMobile && (storedProjectPage?.drawer ? (
            <button
              type="button"
              className="workspace-back-mobile"
              aria-label={t('common.openMenu')}
              onClick={() => openMobileNav?.()}
            >
              <MenuOutlined />
            </button>
          ) : (
            <button
              type="button"
              className="workspace-back-mobile"
              aria-label={t('sessions.consoleBackToSessions')}
              onClick={() => {
                const a = scopeWorkspaceId ?? workspacesForRunner[0]?.id;
                const list = a ? `/workspaces/${encodeId(a)}${listSearch}` : `/settings/machines/${encodeId(runner.id)}${listSearch}`;
                // A real back when the list is the entry behind this one, so returning unwinds
                // the push instead of stacking a third entry on top of it. A deep-linked
                // conversation has no such entry: replace it, which still lands on the list —
                // and, unlike a bare back, never steps out of the app.
                navigateWithPaneSlide('pop', () =>
                  arrivedFromList() ? navigate(-1) : navigate(list, { replace: true }),
                );
              }}
            >
              <ArrowLeftOutlined />
            </button>
          ))}
          <div className="workspace-header-main">
            <div className={`workspace-title-line${isMobile && capsuleMounted && topPillShown ? ' shows-jump' : ''}`}>
              {/* Off the tail, a phone's capsule takes this row — the iOS console's nav-bar principal —
                  and the title and its badges step aside (`.shows-jump`), so the header is one row in
                  both states. It stays mounted whether or not it shows: the strip's line inside it is
                  what tells the capsule when something waits. */}
              {isMobile && capsuleMounted && (
                <div className="workspace-title-jump" hidden={!topPillShown}>{topPill(decisionStrip('line'))}</div>
              )}
              {selected && !selectedTrashed && !composing ? (
                // A click opens the session's settings, and again closes them (docs/mocks/session-settings-column ③);
                // it is renamed there, in the Name field.
                // It looks the same hovered as at rest: no ground, no ›, no tooltip (docs/mocks/session-title-hover).
                <button
                  type="button"
                  className="workspace-name workspace-name-button"
                  aria-label={t('sessions.consoleSessionSettings')}
                  aria-expanded={isMobile ? settingsOpen : slot.top?.id === 'settings'}
                  onClick={() => {
                    if (settingsOpen && !isMobile && slot.top?.id !== 'settings' && rightSlot.resume('settings')) return;
                    setSettingsOpen((open) => !open);
                  }}
                >
                  <span className="workspace-name-text">{selected.title}</span>
                </button>
              ) : (
                <div className="workspace-name">
                  {addsWorkspace
                    ? t('settings.newWorkspace')
                    : composing
                      ? t('sessions.newSession')
                      : (selected?.title ?? (selectedMissing ? t('sessions.consoleSessionNotFound') : selectedId ? t('common.menuBarStarting') : headWorkspaceName))}
                </div>
              )}
              <PageAccountChip />
              {!composing && !selectedTrashed && sessionWork && (
                <WorkAccessMenu
                  work={sessionWork}
                  includes={
                    sessionWork.kind === 'task'
                      ? `This session and its task, “${sessionWork.title}”`
                      : sessionWork.kind === 'project'
                        ? `This session and its project, “${sessionWork.title}”`
                        : undefined
                  }
                />
              )}
              {/* docs/mocks/session-header-project-link (C): a coordinator session is named after its project, so the
                  way to the project page is the Coordinator badge itself, not a second line repeating the title. */}
              {!composing && projectBack && (
                <Tooltip content={projectBack.title ? t('sessions.consoleOpenProjectTitled', { title: projectBack.title }) : t('sessions.consoleOpenProject')} side="bottom" align="start">
                  <button
                    type="button"
                    className="coordinator-badge coordinator-badge-link"
                    aria-label={projectBack.title ? t('sessions.consoleCoordinatorOpenTitled', { title: projectBack.title }) : t('sessions.consoleCoordinatorOpen')}
                    onClick={() => navigate(projectBack.path)}
                  >
                    {t('sessions.listCoordinator')}
                    <RightOutlined aria-hidden />
                  </button>
                </Tooltip>
              )}
              {/* As the Coordinator badge does for a project: a task's session is named after its task, so the way to
                  the task is a Task badge beside the title, not a second line repeating it. */}
              {!composing && selected?.taskId && (
                <Tooltip content={selected.taskTitle ? t('sessions.consoleOpenTaskTitled', { title: selected.taskTitle }) : t('sessions.consoleOpenTask')} side="bottom">
                  <button
                    type="button"
                    className="coordinator-badge coordinator-badge-link"
                    aria-label={selected.taskTitle ? t('sessions.consoleTaskOpenTitled', { title: selected.taskTitle }) : t('sessions.consoleTaskOpen')}
                    // A second press closes the task beside the conversation (docs/mocks/session-task-column);
                    // opening it takes the column session settings had.
                    aria-pressed={selectedTaskOpen}
                    onClick={() => {
                      // Closed or opened here, the choice is this conversation's (lib/taskRunSidebar).
                      if (selectedTaskOpen) {
                        rememberTaskRunSidebar(selected.id, true);
                        closeTaskOverPage();
                        return;
                      }
                      rememberTaskRunSidebar(selected.id, false);
                      openTaskOverPage(encodeId(selected.taskId));
                    }}
                  >
                    {t('sessions.composerRefTask')}
                    <RightOutlined aria-hidden />
                  </button>
                </Tooltip>
              )}
              {!isMobile && !composing && chatBadge && <span className="session-chat-badge" title={chatBadge}>{chatBadge}</span>}
              {/* docs/mocks/session-header-compact: a wide window says Shared on the Share button beside ⋯. */}
              {isMobile && !composing && selected && selectedShared && (
                <Tooltip content={t('sessions.consoleSharedSettings')} side="bottom">
                  <button
                    type="button"
                    className="session-shared-pill"
                    onClick={() => setShareOpen(true)}
                  >
                    <GlobalOutlined /> {t('sessions.consoleSharedLive')}
                  </button>
                </Tooltip>
              )}
              {!composing && selectedId && !selectedTrashed && !selectedMissing && (
                // Follow is a ⋯ item on every width now: the phone header has no line to carry the pill.
                <SessionWatchBadges sessionId={selectedId} follow={false} />
              )}
              {/* The status line is gone from a wide header, so a handoff in flight says so beside the title. */}
              {!isMobile && !composing && handingOver && (
                <span className="coordinator-badge">{t('sessions.consoleHandoffBadge')}</span>
              )}
              {/* Only a failed connection is said here; Connected, Starting and Not reported stay on the ⋯ row. */}
              {!composing && selected && !selectedTrashed && selectedAgentToolsStatus.tone === 'bad' && (
                <Tooltip content={t('sessions.consoleAgentToolsDown')} side="bottom">
                  <button
                    type="button"
                    className="session-agent-tools-pill"
                    onClick={() => setAgentToolsOpen(true)}
                  >
                    <span className="session-agent-tools-pill-dot" aria-hidden />
                    {t('sessions.consoleAgentToolsNotConnected')}
                  </button>
                </Tooltip>
              )}
            </div>
            {/* A session's header is the title's row alone (owner, 2026-11-26): the run word, the lifecycle,
                the time and the tags that sat under it on a phone are in ⋯ and the session's settings now.
                A header with no session row keeps its line — a machine draft says where it will run. */}
            {!selected && !(composing && !machineDraft) && <div className="workspace-sub">
              {headSub}
            </div>}
            {/* A run of a task forked from a session says where its checkout came from, in the
                server's own words (docs/task-fork-from-session-design.md §2.3). */}
            {!composing && detailForSelected?.forkSource && (
              <div className="workspace-sub" data-fork-source="">{detailForSelected.forkSource}</div>
            )}
          </div>
          {/* docs/mocks/runner-update-indicator: this runner drains for its update with the reader's work waiting (D3). */}
          <RunnerUpdateIndicator runner={runner} machine={runnerShownName} />
          {selected && !composing && (
            <>
              {titleBarProjectId && !selectedTrashed && (
                <Tooltip content={t('sessions.projectSessionsButton')} side="bottom" align="end">
                  <Button variant="text" className="workspace-header-project"
                    icon={titleBarActive
                      ? <LoadingOutlined spin style={{ color: 'var(--brand)' }} />
                      : <SidebarNavIcon name="projects" />}
                    aria-label={t('sessions.projectSessionsButton')}
                    aria-pressed={titleBarPageShown}
                    onClick={isMobile ? () => setSheetProjectId(titleBarProjectId) : toggleProjectColumn}>
                    {titleBarSessionCount ?? undefined}
                  </Button>
                </Tooltip>
              )}
              {/* docs/mocks/session-header-share-more: ⋯ then Share, one tight pair at the header's right edge. Their own
                  group, so the focus guards the open menu puts after its trigger take no gap and move nothing. */}
              <div className="workspace-header-actions">
              <Menu
                side="bottom"
                align="end"
                popupClassName="workspace-header-menu"
                open={headerMenuOpen}
                onOpenChange={(open) => {
                  setHeaderMenuOpen(open);
                  if (!open) setHeaderTagsOpen(false);
                }}
                items={
                  selectedTrashed
                    ? [
                        {
                          key: 'restore',
                          icon: <UndoOutlined />,
                          label: t('sessions.consoleRestoreToOpen'),
                          disabled: !selectedCanRestore,
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            requestRestore(selected);
                          },
                        },
                        { key: 'divider-1', type: 'separator' },
                        {
                          key: 'purge',
                          icon: <DeleteOutlined />,
                          danger: true,
                          label: t('sessions.consoleDeletePermanently'),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            confirmPurge({ id: selected.id, title: selected.title }, headerMore);
                          },
                        },
                      ]
                    : [
                        // docs/mocks/session-header-menu: organize, share, inspect, delete — a menu as tall
                        // however many tags the owner has. The lifecycle move leads, in one place either way.
                        ...(selectedCompleted
                          ? [{
                              key: 'restore',
                              icon: <UndoOutlined />,
                              label: t('sessions.listMoveToOpen'),
                              disabled: !selectedCanRestore,
                              onSelect: () => {
                                setHeaderMenuOpen(false);
                                requestRestore(selected);
                              },
                            }]
                          : selectedLifecycleState === 'OPEN'
                            ? [{
                                key: 'complete',
                                icon: <CheckOutlined />,
                                label: t('sessions.listComplete'),
                                disabled: !selectedCanComplete,
                                onSelect: () => {
                                  setHeaderMenuOpen(false);
                                  requestComplete(selected);
                                },
                              }]
                            : []),
                        // The same editor a double-click on the title opens, which nothing on screen announces;
                        // then filing it, beside the other move it can make (§2). Only where the lifecycle lets it move.
                        ...(selectedCompleted || selectedLifecycleState === 'OPEN'
                          ? [
                              {
                                key: 'rename',
                                icon: <EditOutlined />,
                                label: t('sessions.listRename'),
                                // Opens the settings with their Name field selected, where a session is renamed.
                                onSelect: () => {
                                  setHeaderMenuOpen(false);
                                  setSettingsOpen(true);
                                  afterMenu(headerMore.current, () => setSettingsNameFocus((n) => n + 1));
                                },
                              },
                              {
                                key: 'move',
                                icon: <FolderOutlined />,
                                label: moveCopy(t).action,
                                onSelect: () => openMove(selectedSession ?? selected),
                              },
                            ]
                          : []),
                        // A level of its own with a search, so the library's size never sets the menu's height.
                        {
                          key: 'tags',
                          icon: <TagOutlined />,
                          textValue: t('sessions.tagTags'),
                          label: (
                            <span className="scope-menu-row">
                              {t('sessions.tagTags')}
                              {selectedSessionTagIds.length > 0 && (
                                <span className="scope-menu-value">{selectedSessionTagIds.length}</span>
                              )}
                            </span>
                          ),
                          open: headerTagsOpen,
                          onOpenChange: setHeaderTagsOpen,
                          popupClassName: 'session-tags-level',
                          children: headerTagLevel.children,
                          levelHeader: headerTagLevel.levelHeader,
                          levelFooter: headerTagLevel.levelFooter,
                        },
                        // Every width: the phone header has no second line, so the pill that used
                        // to say Follow there is this item now.
                        {
                          key: 'follow',
                          icon: <EyeOutlined />,
                          label: t('sessions.consoleFollow'),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            setFollowOpen(true);
                          },
                        },
                        { key: 'divider-share', type: 'separator' as const },
                        // Two words for two links (docs/share-links-design.md §8): Copy link is
                        // the signed-in address, for yourself; Share… is the public one. Keeping a
                        // copy needs neither: Download HTML reads the transcript as its owner.
                        {
                          key: 'copy-link',
                          icon: <LinkOutlined />,
                          label: t('settings.sharedLinksCopyLink'),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            copySessionLink(selected);
                          },
                        },
                        // A wide window has Share on its own button beside ⋯ (docs/mocks/session-header-compact).
                        ...(isMobile ? [{
                          key: 'share',
                          icon: <GlobalOutlined className={selectedShared ? 'session-share-icon-live' : undefined} />,
                          label: selectedShared ? (
                            <span className="scope-menu-row">
                              {t('sessions.listShareEllipsis')}<span className="scope-menu-value">{t('settings.shareLiveLink')}</span>
                            </span>
                          ) : (
                            t('sessions.listShareEllipsis')
                          ),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            setShareOpen(true);
                          },
                        }] : []),
                        {
                          key: 'download-html',
                          icon: <DownloadOutlined />,
                          label: t(downloadingHtml ? 'sessions.consolePreparingHtml' : 'sessions.consoleDownloadHtml'),
                          disabled: downloadingHtml,
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            void downloadHtml(selectedSession ?? selected);
                          },
                        },
                        { key: 'divider-inspect', type: 'separator' as const },
                        // Keyboard-only would leave the feature undiscoverable, and unreachable
                        // for anyone on a trackpad-and-touch device.
                        {
                          key: 'find',
                          icon: <SearchOutlined />,
                          textValue: t('sessions.consoleFindInSession'),
                          label: (
                            <span className="scope-menu-row">
                              {t('sessions.consoleFindInSession')}
                              <span className="scope-menu-value">{FIND_HINT}</span>
                            </span>
                          ),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            afterMenu(headerMore.current, openSessionFind);
                          },
                        },
                        // What the agent here can reach in Orbit and what it was told (AgentToolsDrawer), with the
                        // connection's word on the row so it is seen without opening it.
                        {
                          key: 'agent-tools',
                          icon: <ApiOutlined />,
                          label: (
                            <span className="scope-menu-row">
                              {t('sessions.consoleAgentTools')}
                              <span className={`scope-menu-value agent-tools-menu-status is-${selectedAgentToolsStatus.tone}`}>{selectedAgentToolsStatus.word}</span>
                            </span>
                          ),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            setAgentToolsOpen(true);
                          },
                        },
                        ...(selectedCompleted || selectedLifecycleState === 'OPEN'
                          ? [{
                              key: 'settings',
                              icon: <SettingOutlined />,
                              label: t('sessions.consoleSessionSettingsEllipsis'),
                              onSelect: () => {
                                setHeaderMenuOpen(false);
                                setSettingsOpen(true);
                              },
                            }]
                          : []),
                        { key: 'divider-delete', type: 'separator' },
                        {
                          key: 'delete',
                          icon: <DeleteOutlined />,
                          danger: true,
                          label: t('sessions.listDelete'),
                          onSelect: () => {
                            setHeaderMenuOpen(false);
                            requestTrash(selected, headerMore);
                          },
                        },
                      ]
                }
                tooltip={t('sessions.listMoreActions')}
                trigger={<Button ref={headerMore} variant="text" className="workspace-header-more" icon={<HeaderMoreIcon />} aria-label={t('sessions.listMoreActions')} />}
              />
              {!isMobile && !selectedTrashed && (
                // The app's tooltip, as on ⋯, not the browser's own (`title`).
                <Tooltip side="bottom" align="end" content={t(selectedShared ? 'sessions.consoleSharedLiveAnyone' : 'sessions.listShareEllipsis')}>
                  <Button
                    variant="text"
                    className={`workspace-header-share${selectedShared ? ' is-live' : ''}`}
                    icon={<HeaderShareIcon />}
                    aria-label={t(selectedShared ? 'sessions.consoleSharedLive' : 'sessions.listShareEllipsis')}
                    onClick={() => setShareOpen(true)}
                  />
                </Tooltip>
              )}
              </div>
            </>
          )}
          {/* Off the live tail, a wide window draws the transcript's top pill here, centred in the
              header row instead of floating over the messages; a phone draws it in the title's row
              (`.workspace-title-jump`). */}
          {!isMobile && capsuleMounted && (
            <div className="workspace-header-jump" hidden={!topPillShown}>
              {topPill(decisionStrip('line'))}
            </div>
          )}
        </div>}

        {followOpen && selectedId && (
          <WatchEditorModal
            targets={[{ kind: 'SESSION', id: selectedId }]}
            onClose={() => setFollowOpen(false)}
          />
        )}
        {selected && !composing && (
          <AgentToolsDrawer
            mode="session"
            open={agentToolsOpen}
            onClose={() => setAgentToolsOpen(false)}
            report={detailForSelected?.agentTools}
            engine={detailForSelected?.engine ?? selectedSession?.engine}
            // The mode the capsule says, and its gap from the intent (docs/mocks/permission-mode-actual).
            permissionMode={shownModeCapsule.mode}
            modeGap={shownModeCapsule.reason}
          />
        )}
        {selected && !selectedTrashed && !composing && (
          <ShareModal
            open={shareOpen}
            onClose={() => setShareOpen(false)}
            kind="SESSION"
            rootId={selected.id}
            guests={guestContextOf(selected, runnerShownName, managedRunnerId, accountDefaultPermissionMode, t)}
          />
        )}
        {/* On a phone the settings are a sheet over the whole screen; wider, a column (below). */}
        {isMobile && settingsProps && <SessionSettingsDrawer {...settingsProps} />}
        {shareRow && (
          <ShareModal
            open
            onClose={() => setShareRow(null)}
            kind="SESSION"
            rootId={shareRow.id}
            guests={guestContextOf(shareRow, runnerShownName, managedRunnerId, accountDefaultPermissionMode, t)}
          />
        )}
        <SessionMoveModal
          open={!!moveTarget}
          session={moveTarget}
          workspace={moveTarget?.workspace ?? (scopeWorkspaceId ? { id: scopeWorkspaceId, name: headWorkspaceName } : null)}
          folders={moveTarget?.workspace
            ? (foldersQ.data ?? []).filter((f) => f.workspaceId === moveTarget.workspace!.id)
            : workspaceFolders}
          onClose={() => setMoveTarget(null)}
        />

        {/* Flush under the header, above everything that scrolls or that the conversation pushes
            around: what this session is being asked to decide is STATE — recomputed from the ledger
            on every read — and state that sat in the transcript's vertical flow read as a message
            nobody sent. One line until it is asked to be more. */}
        {/* What waits on the reader goes in the top capsule now (the line); the one fold it has
            left, the submissions this session is the one to fix, stays a bar of its own here. */}
        {selectedId && !selectedTrashed && !isMobile && (
          <div className={`composer-strips${stripsHidden ? ' strips-held' : ''}`}>{decisionStrip('fold')}</div>
        )}


        <div className="workspace-scroll-wrap">
          {selectedMissing ? (
            <div className="workspace-sessions" ref={scrollRef}>
              <div className="chat-note">{t('sessions.consoleSessionNotFoundSentence')}</div>
            </div>
          ) : selectedId ? (
            <>
            {revealHeld && (
              <div className="transcript-reveal-cover">
                <TranscriptSkeleton />
              </div>
            )}
            <div className={`workspace-sessions${revealHeld ? ' reveal-held' : ''}`} ref={scrollRef}>
              <GuideSession.Provider value={selectedId}>
              <TranslationCtx.Provider value={translationActions}>
              <WatchWakeNamesCtx.Provider value={wakeTargetName}>
              <ExchangeTreeCtx.Provider value={exchangeTree}>
              {/* The way back up and the way to the person's last message live in the header's
                  capsule (`.workspace-header-jump`), not floating over the transcript. */}
              {/* This conversation made its workspace: its first line says what was made and where
                  (board rule 8). First means first, so not above a window that starts later. */}
              {detailForSelected?.createdWorkspace && detailForSelected.workspace?.name && !hasMoreOlder && (
                <CreatedWorkspaceLine
                  sessionId={selectedId}
                  workspace={{ ...detailForSelected.workspace, name: detailForSelected.workspace.name }}
                  machine={runnerShownName}
                  runnerId={runner.id}
                />
              )}
              {/* A run that never became one says why, in place of the waiting notice that would
                  otherwise promise it is still coming. It takes the slot the two notices below
                  take, and suppresses them: the same empty transcript cannot be both a start that
                  is on its way and a start that was refused. Under a transcript that already has
                  content it stands where their one-line forms do, below the last turn. */}
              {shownTranscriptEvents.length === 0 && failureCard}
              {selected && !selectedTrashed && !scheduleRunCard && !failed && neverStartedForView && shownTranscriptEvents.length === 0 && (
                <RunNeverStartedCard never={neverStartedForView} actions={neverStartedActions} />
              )}
              {selected && !selectedTrashed && shownTranscriptEvents.length === 0 && <TeamMachineKeyHold session={selectedSession} />}
              {placeholder === 'queued' && showQueuedNotice && !neverStarted && !scheduleRunCard && !accountPausedHold && !managedOfflineHold && (
                dshQueueRepair ? <DshRepairCard repair={dshQueueRepair} help={authErrorHelp} /> : antigravityQueueRepair ? <AntigravityRepairCard repair={antigravityQueueRepair} help={authErrorHelp} /> : <div className="chat-queued-state" data-help-error={waitError}>
                  <div className="chat-queued-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  {runnerUpdatingGate ? (
                    <RunnerUpdatingQueued
                      gate={runnerUpdatingGate}
                      machine={runnerShownName}
                      onOpenSession={(id) => navigate(sessionPath(id))}
                      actions={isRunnerStopping(runnerUpdatingGate) ? undefined : <div className="runner-update-actions"><RunnerUpdateLaterMenu runnerId={runner.id} />{runnerTakesUpdateNow(runner) && <RunnerUpdateNowButton runner={runner} machine={runnerShownName} />}</div>}
                    />
                  ) : (
                    cloneWait ? (
                      <CloneWaitNotice clone={cloneWait} machine={runnerShownName} />
                    ) : (
                      <>
                        <div className="chat-queued-title">{waitedStory ? waitedTitle(waitedStory.full, t) : queuedTitle(selectedSession ?? selected, undefined, t)}</div>
                        <div className="chat-queued-desc">{waitedStory ? waitedDescription(waitedStory.full, t) : slotWaitDescription}</div>
                        {waitedStory && <OtherMachines others={waitedStory.others} />}
                        {startAnywayAction}
                      </>
                    )
                  )}
                  <HelpForError error={waitError} />
                </div>
              )}
              {placeholder === 'starting' && showStartingNotice && !neverStarted && !scheduleRunCard && (
                <div className="chat-queued-state">
                  <div className="chat-queued-dots" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                  </div>
                  <div className="chat-queued-title">
                    {startingTitle(selectedStartingSession, t)}
                    <WaitElapsed since={selectedWaiting?.since} />
                  </div>
                  <div className="chat-queued-desc">{startingDescription(selectedStartingSession, t)}</div>
                </div>
              )}
              {/* An unvisited session's history is still in flight: hold the shape of a
                  conversation instead of a blank pane. */}
              {placeholder === 'skeleton' && <TranscriptSkeleton />}
              {/* The successor opens with its predecessor's note and the waits that moved here (board
                  02-3): the conversation's first lines, so drawn once its first page is. */}
              {selected && !selectedTrashed && coordinatorHandoffReceived && !hasMoreOlder && placeholder !== 'skeleton' && (
                <CoordinatorHandoffReceivedCard
                  received={coordinatorHandoffReceived}
                  history={handoffHistory}
                  onOpenPrevious={() => navigate(sessionPath(coordinatorHandoffReceived.handoffFromSessionId))}
                />
              )}
              {/* A phone's header is the title's row alone, so the badge tops the conversation there. */}
              {isMobile && chatBadge && <div className="session-chat-badge-row"><span className="session-chat-badge">{chatBadge}</span></div>}
              {me.data?.role === 'ADMIN' && openingNamesNoReport && <SessionFeedbackCard sessionId={selectedId} />}
              {/* The transcript, in the contexts its cards read (SessionConversation). */}
              <MainCheckoutCtx.Provider value={mainCheckout.host}>
              <TurnStatusFootCtx.Provider value={turnFoot}>
              <AcceptedTurnCancelCtx.Provider value={acceptedTurnCancels}>
              <ResolutionTurnsCtx.Provider value={resolutionTurns}>
              <FailureCardShownCtx.Provider value={failureShown}>
              <StepsIncompleteContinueCtx.Provider value={stepsIncompleteContinue}>
              <SessionConversation
                sessionId={selectedId}
                stream={shownTranscriptEvents === transcriptEvents ? stream : { ...stream, transcriptEvents: shownTranscriptEvents }}
                // Held for the region or by its runner's update, or not claimed by any runner yet:
                // nothing is working on its message, which waits under the Queued state. Nor on a runner that
                // stopped cleanly: its turn's foot says so instead of "Working…".
                live={live && !selectedRegionHeld && !runnerUpdatingGate && !selectedIsQueued && !selectedRunnerStopped}
                turnImages={turnImages}
                inserts={transcriptInserts}
                authErrorHelp={authErrorHelp}
                autoRetryHelp={autoRetryHelp}
                freeModelHelp={freeModelHelp}
                sandboxFixHelp={sandboxFixHelp}
                restoreUndelivered={restoreUndelivered}
                steerWithdrawal={steerWithdrawal}
                pendingSend={pendingSend}
                linkStateWord={linkStateWord}
                linkRefreshKey={sessionDetailQ.dataUpdatedAt}
                answeredQuestions={answeredQuestions}
                startConfirmation={startConfirmation}
                wikiChat={wikiChatCards}
                subagentWaiting={subagentWaiting}
                subagentRuns={subagentRuns}
                subagentQueuedWakes={subagentQueuedWakes}
                onStopSubagent={onStopSubagent}
                jobQueuedWakes={jobQueuedWakes}
                jobWhere={shownWorkspaceName ?? null}
                projectId={coordinatedProjectId ?? selectedSession?.projectMembership?.projectId ?? null}
                onClaimLandingCandidate={coordinatedProjectId ? handleClaimLandingCandidate : null}
              />
              </StepsIncompleteContinueCtx.Provider>
              </FailureCardShownCtx.Provider>
              </ResolutionTurnsCtx.Provider>
              </AcceptedTurnCancelCtx.Provider>
              </TurnStatusFootCtx.Provider>
              </MainCheckoutCtx.Provider>
              {/* The conversation's last row while it is at rest: its recap whole, the line its list
                  row reads in one (SessionRecapCard). Above the cards that ask the owner something,
                  which stay nearest the composer, and only once the transcript it sums up is drawn.
                  Keyed by the session like its siblings. */}
              {selected && selectedId && selectedRecap && transcriptEvents.length > 0 && (
                <SessionRecapCard
                  key={`recap:${selectedId}`}
                  text={selectedRecap}
                  recapAt={selectedSession?.recapAt ?? null}
                  onHide={hideSelectedRecap}
                />
              )}
              {/* The delivered card, in the conversation it was delivered to and scrolling with
                  it: the server's own ask about this project's ruler. Its content is re-derived on
                  every render — the frame keeps the proposal's address and nothing else — so a
                  proposal answered in another window goes stale here rather than staying pressable
                  or silently vanishing mid-read. Keyed by the session, because this view outlives
                  navigation and those addresses belong to the conversation they were shown in:
                  unkeyed, the ones shown in one project's conversation are looked up in the next
                  project's read, found nowhere, and drawn there as proposals already answered. */}
              {selected && !selectedTrashed && (
                <SessionCriteriaDecisionCard
                  key={selectedId}
                  projectId={coordinatedProjectId}
                  onDecided={(result) =>
                    setCriteriaReplies((previous) => ({
                      ...previous,
                      [result.intentId]: result.reply ?? null,
                    }))
                  }
                />
              )}
              {/* The merge this project is asking its owner to make, as one line in the conversation
                  that is coordinating it: the card's home is the project's sessions view (owner
                  decision 2026-10-06), and the line opens that same card — what would land on main,
                  what the checks came to, and while it is under way why nobody is being asked to
                  press anything yet. Read from the candidate itself rather than from any turn.
                  ASKING, NOT RECORDING: what already has a moment is drawn at that moment instead —
                  a merge as its receipt (`mergedPromotions` above), a candidate a check blocked as
                  the card itself (`blockedPromotionCard` above) — rather than kept here under
                  everything that came afterwards. Keyed apart from its siblings for the reason the
                  evidence card's note gives below. */}
              {/* Unanchored live Agent-First Landing candidate tail fallback: renders a single
                  InlineLandingCard above the composer when the project's active candidate is not
                  claimed by any mounted `landing_submit_candidate` tool call (CLI/REST submission
                  or >30 turns up in unloaded scrollback). Zero duplication when already mounted. */}
              {selected && selectedId && !selectedTrashed && coordinatedProjectId && unanchoredLiveCandidate && (
                <div
                  key={`live-landing:${selectedId}:${unanchoredLiveCandidate.id}`}
                  data-unanchored-landing-tail={unanchoredLiveCandidate.id}
                >
                  <InlineLandingCard
                    projectId={coordinatedProjectId}
                    candidateId={unanchoredLiveCandidate.id}
                    initialCandidate={unanchoredLiveCandidate}
                    onOpenSession={(sid) => navigate(sessionPath(sid))}
                  />
                </div>
              )}
              {selected && selectedId && !selectedTrashed && !coordinatedHasSealedLandingPolicy && !liveActiveCandidate && (
                <ProjectPromotion
                  key={`promotion:${selectedId}`}
                  projectId={coordinatedProjectId}
                  drawRecords={false}
                  onChat={chatAboutThis}
                  asLine
                />
              )}
              {/* A question THIS conversation put to the account owner, drawn where it was asked
                  (mock 5, §5.2): the coordinator asks and goes on working, and the card is what the
                  owner answers — so the conversation shows what it is waiting on rather than only
                  the sentence it wrote when it asked. Drawn from the open items and not from any
                  turn, so it is the same card the project page shows. Once it is answered or
                  withdrawn it is drawn above as the record it became (`questionRecords`). Keyed
                  apart from its siblings for the reason the evidence card's note gives below. */}
              {selected && selectedId && !selectedTrashed && (
                <CoordinatorQuestions
                  key={`coordinator-question:${selectedId}`}
                  projectId={coordinatedProjectId}
                  onChat={chatAboutThis}
                />
              )}
              {/* The same kind of card for the evidence this session may confirm or send back:
                  drawn from the pending read and pressed straight at the decision door. Keyed by
                  the session because this view outlives navigation and the card remembers which
                  versions it has shown — those belong to this conversation, not the next one. Not
                  by the bare session id, though: the criteria card above is its sibling and has
                  that key, and React loses the first of two siblings sharing a key on every render
                  without removing its DOM — copies of that card that never re-derive, stay
                  pressable after the answer, and are left behind in the pane New session reuses. */}
              {selected && selectedId && !selectedTrashed && (
                <SessionEvidenceDecisionCard
                  key={`evidence:${selectedId}`}
                  sessionId={selectedId}
                  projectId={selectedSession?.projectId ?? null}
                  onSendBack={startEvidenceSendBack}
                />
              )}
              {/* An OWNER_CONFIRMED task's confirmation card, in the task's own session — in any
                  project or none — once a run of it has ended its turn: the one place the owner
                  confirms it done or sends it back. The list row only lights and the pinned line
                  only points here. Keyed apart from its siblings for the reason the evidence card's
                  note gives. */}
              {selected && selectedId && !selectedTrashed && (
                <SessionOwnerConfirmationCard
                  key={`owner-confirmation:${selectedId}`}
                  sessionId={selectedId}
                  taskId={selectedSession?.taskId ?? null}
                  onSendBack={startOwnerSendBack}
                />
              )}
              {/* The settlement question — whether this project's criteria, together, are what
                  done means — as whichever of its three cards is asking: "Start this project?" once
                  the coordinator asks to start it, "Confirm the new criteria?" once a started
                  project's criteria move, or the older confirmation card for a started project
                  nobody ever confirmed. Pressed straight at the start door or the confirmation
                  door. Keyed by the session like the two cards above, because whether it was
                  delivered belongs to this conversation, and by a key neither of them carries, for
                  the reason the evidence card's note gives. It reports which question is on screen
                  and still asking, and that report is what the pinned strip points at. */}
              {selected && selectedId && !selectedTrashed && (
                <SessionAcceptanceConfirmationCard
                  key={`confirmation:${selectedId}`}
                  projectId={selectedSession?.projectId ?? null}
                  onOpenQuestion={reportSettlementQuestion}
                  onChatAbout={startPlanChangeChat}
                  onViewTasks={(createdTasks.data?.total ?? 0) > 0 ? viewCreatedTasks : undefined}
                />
              )}
              {/* The owner's end of the close-out, and the only card this slot draws since the
                  owner's ruling of 2026-10-07 04:20Z took "Why is this project not done?" out of
                  the conversation: "Is this project done?" while the coordinator has asked (or the
                  row says Record as done…), and this press's receipt until the project reads DONE —
                  from then on the record is drawn in the transcript at its `doneAt`. A
                  project nobody has asked about draws nothing here — its gaps and the entries that
                  act on them are the project page's Open items row and the Needs you hint — and
                  nor does a DONE Orbit recorded itself (owner, 2026-10-25): the project page draws
                  its ending. Keyed
                  by the session, because whether it was delivered belongs to this conversation,
                  and by a key none of its siblings carries, for the reason the evidence card's
                  note above gives. */}
              {selected && selectedId && !selectedTrashed && (
                <SessionProjectSettlementCard
                  key={`settlement:${selectedId}`}
                  projectId={selectedSession?.projectId ?? null}
                  coordinator={settlementCoordinator}
                  waitingKind={selectedSession?.waitingKind ?? null}
                />
              )}
              {/* A conversation that has talked, whose next message waits on something only the
                  reader or the machine can change (P9 §8.1): the card, in place of the queued
                  note, which would read as an ordinary wait for a slot. */}
              {shownTranscriptEvents.length > 0 && failureCard}
              {selected && !selectedTrashed && !scheduleRunCard && !failed && neverStartedForView && !transcriptCoversNeverStarted && shownTranscriptEvents.length > 0 && (
                <RunNeverStartedCard never={neverStartedForView} actions={neverStartedActions} />
              )}
              {selected && !selectedTrashed && shownTranscriptEvents.length > 0 && <TeamMachineKeyHold session={selectedSession} />}
              {selected &&
                !selectedTrashed &&
                !scheduleRunCard &&
                showQueuedNotice &&
                !neverStarted &&
                !accountPausedHold &&
                !managedOfflineHold &&
                // The foot row of the waiting message says it instead (board 2 ⑤).
                !queuedFoot &&
                !tailHeld &&
                transcriptEvents.length > 0 && (
                dshQueueRepair ? <DshRepairCard repair={dshQueueRepair} help={authErrorHelp} /> : antigravityQueueRepair ? <AntigravityRepairCard repair={antigravityQueueRepair} help={authErrorHelp} /> : cloneWait ? (
                  <div className="chat-note chat-slot-wait chat-clone-wait">
                    <CloneWaitNotice clone={cloneWait} machine={runnerShownName} />
                  </div>
                ) : startAnywayAction ? (
                  // Keep Free's hold is a warning with a way out: the reason on the left, the press on the right.
                  <div className="chat-note chat-slot-wait chat-disk-low">
                    <ExclamationCircleFilled className="chat-disk-low-icon" aria-hidden="true" />
                    <div className="chat-disk-low-text">
                      <span>{queuedTitle(selectedSession ?? selected, undefined, t)}</span>
                      <span>{slotWaitDescription}</span>
                    </div>
                    {startAnywayAction}
                  </div>
                ) : <div className="chat-note chat-slot-wait" data-help-error={waitError}>
                  <HelpForError error={waitError} />
                  <span>{waitedStory ? waitedTitle(waitedStory.full, t) : queuedTitle(selectedSession ?? selected, undefined, t)}</span>
                  <span>{waitedStory ? waitedDescription(waitedStory.full, t) : slotWaitDescription}</span>
                </div>
              )}
              {/* Held by its paused account: what it is and the ways out, with or without a transcript above it. */}
              {accountPausedCard && !neverStarted && !scheduleRunCard && <AccountPausedCard {...accountPausedCard} />}
              {/* The one-line form for a transcript that already has content. A run whose engine
                  never spoke has none, so this is only ever the other waits — but the gate is
                  shared with the pane above rather than left to that coincidence. */}
              {selected &&
                !selectedTrashed &&
                !scheduleRunCard &&
                showStartingNotice &&
                !neverStarted &&
                transcriptEvents.length > 0 && (
                <div className="chat-note chat-slot-wait">
                  <span>
                    {startingTitle(selectedStartingSession, t)}
                    <WaitElapsed since={selectedWaiting?.since} />
                  </span>
                  <span>{startingDescription(selectedStartingSession, t)}</span>
                </div>
              )}
              {localStatusCards.map((card) => (
                <SessionStatusCard card={card} key={card.id} />
              ))}
              {/* The outgoing coordinator writing its handoff note, handing over, or failing to (board
                  02-2, 02-5). */}
              {selected && !selectedTrashed && coordinatorHandoff && handingOver && (
                <CoordinatorHandoffProgress
                  handoff={coordinatorHandoff}
                  compacting={handoffRow?.enginePhase === 'compacting'}
                  busy={handoffAction.isPending}
                  onSkip={() => runHandoffAction('skip')}
                  onCancel={() => runHandoffAction('cancel')}
                />
              )}
              {selected && !selectedTrashed && coordinatorHandoff?.state === 'FAILED' && (
                <CoordinatorHandoffFailure
                  key={`${selectedId}:${coordinatorHandoff.startedAt}`}
                  handoff={coordinatorHandoff}
                  engines={handoffEngines}
                  busy={handoffAction.isPending}
                  onRetry={(successor) => runHandoffAction('retry', successor)}
                  onSkip={(successor) => runHandoffAction('skip', successor)}
                  onKeep={() => runHandoffAction('cancel')}
                />
              )}
              {/* The live drafts used to render here, after everything. They render inside the
                  transcript now, at the seq the stretch began — see StreamingDraftsCtx. */}
              {!selectedTrashed && (createdProjectsQ.data ?? []).filter((a) => a.toolName === 'orbit_project_create' && a.createdProject).map((a) => (
                <ApprovalPanel key={a.id} approval={a} onDecide={decide} />
              ))}
              {!selectedTrashed && approvals.map((a) => (
                // Only the first (oldest) still-answerable approval with a shortcut owns Enter;
                // once it's decided the next one becomes first, so the key walks the queue in
                // order — stepping over any card whose question is already over.
                <div key={a.id} data-waiting-card="">
                <ApprovalPanel
                  approval={a}
                  onDecide={decide}
                  untranslated={untranslatedDecisions[a.id]}
                  active={a.id === activeApprovalId}
                  answerable={answerableApprovalIds.has(a.id)}
                  onChatAbout={startChatReply}
                  onDecline={startDeclineReply}
                  rememberable={approvalRememberOffered(shownEngine)}
                  subagent={subagentCards.get(a.id)?.description ?? null}
                  work={sessionWork}
                  onHandedOver={() => {
                    if (selectedId) void listApprovals(selectedId).then(setApprovals).catch(() => undefined);
                  }}
                />
                </div>
              ))}
              <AnsweredQuestionsCtx.Provider value={answeredQuestions}>
              <StartConfirmationCtx.Provider value={startConfirmation}>
              {!selectedTrashed && queuedTailEvents.map(({ turn: q, event }) => {
                // Each row is drawn from the event its echo will be, by the transcript's own dispatch
                // (QueuedUserTurn): the card the transcript draws once a runner takes it, or the bubble
                // the reader typed — so taking the turn changes nothing about how it reads. What is the
                // queue's own is said here, in the slot each card keeps for it: how the turn stands,
                // and the way out of it.
                //
                // The reader's own messages still on their way wait in the tray instead
                // (`inPendingTray`); what is left here is what Orbit queued and what settled
                // undelivered. A wake a watch queued is withdrawn rather than cancelled, because
                // nothing sends it again; and only words the reader typed are put back in the
                // composer (`returnsToComposer`), as Cancel and Stop hand back only those.
                const wake = isQueuedWatchWake(q);
                return (
                  <QueuedUserTurn
                    key={q.turnId}
                    event={event}
                    turnImages={turnImages}
                    queued={
                      <QueuedTurnMeta
                        placement={q.placement}
                        delivery={q.delivery}
                        deliveryCode={q.deliveryCode}
                        deliveryReason={q.deliveryReason}
                        wake={wake}
                        translationHeld={heldForTranslation(q.translation)}
                        held={queuedHeldTag}
                        onCancel={() => (wake ? withdrawWake(q.turnId) : cancelQueued(q.turnId))}
                        onPutBack={
                          restoreUndelivered && returnsToComposer(q) ? () => takeBackUndelivered(q) : undefined
                        }
                      />
                    }
                  />
                );
              })}
              </StartConfirmationCtx.Provider>
              </AnsweredQuestionsCtx.Provider>
              {placeholder === 'waiting' && <div className="chat-note">{t('sessions.consoleWaitingForWorkspace')}</div>}
              {selected &&
                selectedTrashed &&
                (() => {
                  // When the reaper purges this trashed session, or what is keeping it here. Reframes
                  // the retained transcript as an honest, time-boxed Trash rather than a
                  // "delete that didn't delete", and offers a real permanent delete. Only the detail
                  // knows what holds a session, so the list row alone promises no date.
                  const when = detailForSelected
                    ? trashNoteWhen(selected.deletedAt, detailForSelected.trashHold)
                    : '';
                  return (
                    <div className="chat-note">
                      {t('sessions.consoleInTrash', { when })}{' '}
                      {selectedCanRestore ? (
                        <a onClick={() => requestRestore(selected)}>{t('sessions.consoleRestoreToOpen')}</a>
                      ) : (
                        <Tooltip content={t('sessions.consoleRestoreUnavailableNow')} delay={TEXT_TOOLTIP_DELAY_MS}>
                          <span>{t('sessions.consoleRestoreUnavailable')}</span>
                        </Tooltip>
                      )}
                      {' · '}
                      <a onClick={() => confirmPurge({ id: selected.id, title: selected.title })}>
                        {t('sessions.consoleDeletePermanently')}
                      </a>
                    </div>
                  );
                })()}
              {selected && sameSessionSendBlocked && (
                <div className="chat-note">{sameSessionSendBlockedCopy}</div>
              )}
              {selected &&
                !selectedTrashed &&
                !scheduleRunCard &&
                isSessionTerminal(selectedSession ?? selected) &&
                // A move let it go; nothing tells its reader it ended (sessionReleasedByMove).
                !sessionReleasedByMove(selectedSession ?? selected) &&
                // Under the card that says Orbit's models stopped it, a message would only stop the same way.
                !isOrbitModelsStop(failed?.failureReason?.code) && (
                <div className="chat-note">
                  {sessionEndedBanner(
                    selectedSession ?? selected,
                    !!resumable,
                    // A sleeping managed runner takes work (sending wakes it): never "Runner offline".
                    runnerTakesWork,
                    !resumable ? selectedResumeBlockedCopy : null,
                    // Orbit Cloud that takes no work (an unusable environment mid-wake, a disabled account) is never "Runner offline".
                    !!managed,
                    t,
                  )}
                </div>
              )}
              </ExchangeTreeCtx.Provider>
              </WatchWakeNamesCtx.Provider>
              </TranslationCtx.Provider>
              </GuideSession.Provider>
            </div>
            </>
          ) : setupCardPage ? (
            // A scroller of its own, not `scrollRef`: this is no conversation, and the card is read from
            // its top, where the tail pin would take a pane shorter than the card away from it.
            <div key={`machine-setup:${runner.id}`} className="workspace-sessions workspace-draft">
              <div className="msc-draft">
                <MachineSetupCard
                  key={runner.id}
                  runner={runner}
                  managed={managed}
                  onCreate={(folder, name, history, runnerIds) => createWorkspace.mutate({ folder, name, history, runnerIds })}
                  creating={createWorkspace.isPending}
                  createError={createWorkspace.error?.message ?? null}
                  runners={setupRunners.data}
                  welcome={machineWelcome}
                  fullPathHint={addsWorkspace}
                />
                {localStatusCards.map((card) => (
                  <RevealedOnArrival key={card.id}>
                    <SessionStatusCard card={card} />
                  </RevealedOnArrival>
                ))}
              </div>
            </div>
          ) : composing ? (
            // The provider hero is centered as a hero only while it's alone: .workspace-draft is a
            // centering flex row, so once /status prints a card it would sit beside the hero instead
            // of under it. With cards the pane falls back to plain transcript flow.
            <div
              // A first message waiting for its session reads where the conversation it opens will: from the top.
              className={`workspace-sessions${localStatusCards.length || draftPending ? '' : ' workspace-draft'}`}
              ref={scrollRef}
            >
              {draftPending ? (
                // The first message, waiting for its session: the conversation it opens, drawn from its
                // first bubble on, in the hero's place.
                <PendingSendCtx.Provider value={pendingSend}>
                  <Transcript events={draftPendingEvents} />
                  {heldForTrial?.key === draftPending.key && orbitOffer && (
                    <OrbitModelCard
                      model={orbitOffer.model}
                      runnerId={runner.id}
                      signInEngines={trialSignInEngines}
                      onStart={() => startOnOrbitModel(orbitOffer.model.value)}
                      onSignedIn={(engine) => releaseHeld({ signedInEngine: engine })}
                      onConnecting={(connecting) =>
                        setHeldForTrial((held) => (held ? { ...held, connecting } : held))
                      }
                    />
                  )}
                  {heldForTrial?.key === draftPending.key && trialOffer && (
                    <FreeModelCard
                      model={trialOffer}
                      runnerId={runner.id}
                      signInEngines={trialSignInEngines}
                      onUse={() => releaseHeld({ freeTrial: { model: trialOffer.id, consent: true } })}
                      onSignedIn={(engine) => releaseHeld({ signedInEngine: engine })}
                      onConnecting={(connecting) =>
                        setHeldForTrial((held) => (held ? { ...held, connecting } : held))
                      }
                    />
                  )}
                </PendingSendCtx.Provider>
              ) : !machineDraft && (
                <NewSessionProviderHero
                  current={currentDraftEngine}
                  engines={draftEngines}
                  fellBackFrom={fallback ? rememberedDraftEngine : null}
                  machine={machineName(runner, undefined, t)}
                  cantRun={draftCantRun && !trialOffer && !orbitOffer}
                  onPick={pickDraft}
                  runnerId={runner.id}
                  currentModelLabel={shownModelLabel}
                  // Nothing to choose until we know which workspace (and so which project) this runs in.
                  disabled={!pickedWorkspace}
                  note={providerSwitchNote}
                  projectIntent={projectIntent}
                  place={draftPlace}
                  audience={
                    draftVisibility && !viewsOnly
                      ? draftVisibility === 'PRIVATE'
                        ? 'A new session here is private to you until you share it.'
                        : `Everyone in ${account?.name} will see this session.`
                      : null
                  }
                />
              )}
              {localStatusCards.map((card) => (
                <SessionStatusCard card={card} key={card.id} />
              ))}
            </div>
          ) : (
            <div className="workspace-sessions" />
          )}
          {selectedId && (
            <SessionFind
              sessionId={selectedId}
              containerRef={scrollRef}
              loadOlder={loadOlder}
              hasOlder={hasOlderNow}
              oldestSeq={oldestSeqNow}
              openAround={streamOpenAround}
            />
          )}
          {selectedId && detached && loadingNewer && (
            <div className="chat-newer-bottom">
              <span className="chat-older-pill">{LOADING_NEWER}</span>
            </div>
          )}
          {selectedId && (!atBottom || stranded) && (
            <button
              className="scroll-to-bottom"
              aria-label={detached ? JUMP_TO_LATEST : t('sessions.consoleScrollToBottom')}
              onClick={detached ? backToLatest : scrollToBottom}
            >
              <ArrowDownOutlined />
            </button>
          )}
        </div>

      {/* A machine setup / add-workspace page has nothing to send to: its setup card makes the workspace. */}
      {!setupCardPage && !(scheduleRunCard && !selectedTrashed) && <div className="workspace-composer">
        {/* The reader's messages nothing has read yet: the conversation's next lines, so the band's
            first member, right under the conversation and above the parking strip below
            (docs/mocks/pending-tray-above-parking, decided 2026-10-28). */}
        <PendingTray
          rows={pendingTrayRows}
          note={selectedEngine === AgentProvider.CURSOR ? cursorQueueNote(t) : null}
        />
        <div className={`composer-strips${stripsHidden ? ' strips-held' : ''}`}>
        {selectedId && coordinatorWaitingMode && (
          <CoordinatorWaitingStrip
            key={`coord-wait:${selectedId}:${coordinatorWaitingMode}`}
            mode={coordinatorWaitingMode}
            entries={coordinatorWaitingEntries}
            onResumeCoordinator={
              !selectedTrashed && !selectedMissing
                ? () => {
                    if (retryInFlight || send.isPending) return;
                    if (coordinatorWaitingMode === 'failed' && autoRetryHelp.onRetry) {
                      autoRetryHelp.onRetry();
                      return;
                    }
                    pinToBottom();
                    send.mutate({ content: CONTINUE_MESSAGE, images: [], attachmentIds: [] });
                  }
                : undefined
            }
            resumingCoordinator={retryInFlight || send.isPending}
            // The New Session page, as the project's next coordinator, in this coordinator's workspace; it ends
            // nothing until its Send, so the strip asks nothing first.
            onStartNewCoordinator={
              coordinatedProjectId
                ? (successor) => {
                    const workspaceId = handoffRow?.workspace?.id ?? selected?.workspace?.id;
                    if (workspaceId) navigate(newCoordinatorPath(workspaceId, coordinatedProjectId));
                    else replaceCoordinatorMutation.mutate({ projectId: coordinatedProjectId, successor });
                  }
                : undefined
            }
            confirmReplace={!(handoffRow?.workspace?.id ?? selected?.workspace?.id)}
            startingCoordinator={replaceCoordinatorMutation.isPending}
            engines={handoffEngines}
            failedModel={coordinatorFailedModel}
          />
        )}
        {/* The managed runner's state while it is anything but ready: preparing, waiting, asleep,
            waking, failed (with Retry), removed. */}
        {managed && managed.display.kind !== 'available' && !(bareMachine && managedSetup)
          && !((sharedRunnerId || orbitStart) && managed.display.kind === 'modelUnavailable') && (
          // Asleep is not a fault: one calm line that sending wakes it, rather than the notice.
          managedHeadRow?.asleep && managedHeadRow.kind === 'sleeping' ? (
            <div className="managed-runner-composer-line" role="status" data-kind="sleeping">
              {t('sessions.consoleManagedAsleepComposer')}
            </div>
          ) : (
            <ManagedRunnerNotice
              managed={managed}
              sharedRunnerId={sharedRunnerId}
              onConnectModel={sharedRunnerId ? undefined : () => setConnectModelOpen(true)}
            />
          )
        )}
        <ConnectModelDialog
          open={connectModelOpen}
          onClose={() => setConnectModelOpen(false)}
          runnerId={runner.id}
          machine={runnerShownName}
          signInEngines={sharedRunnerId ? [] : installedLogins(runner.engines)}
        />
        {/* What this session is waiting on: live watches it observes. A watch waits on the server,
            not in a process, so it gets its own strip rather than a row in the tray below
            (docs/watch-contract.md §9.2). Hidden when there are none. */}
        {selectedId && !selectedTrashed && <SessionWatchStrip sessionId={selectedId} />}
        {/* Background processes the workspace launched (Bash run_in_background) — invisible
            otherwise. Derived from this session's events; hidden when there are none. */}
        {selectedId && !selectedTrashed && (
          <BackgroundShellsTray
            sessionId={selectedId}
            events={stream.backgroundEvents ?? events}
            live={live}
            serverShells={serverBgShells}
            liveProgress={scopedLiveTaskProgress}
            where={shownWorkspaceName ?? null}
          />
        )}
        {/* The tasks this session's agent created, beside the branch below: the conversation's two
            kinds of output next to each other. Hidden until it has created one. */}
        {selectedId && !selectedTrashed && (
          <SessionCreatedTasksStrip sessionId={selectedId} tasks={createdTasks.data} openRequest={createdTasksOpenRequest} />
        )}
        {/* Every Agent this session started, beside the branch below as iOS draws it: one line that opens
            their list. Hidden until it has started one. */}
        {selectedId && !selectedTrashed && <SessionAgentsStrip key={selectedId} runs={subagentRuns} parent={{ engine: selectedEngine, model: selected?.model ?? null }} />}
        {/* The open session's sandboxes with Stop and Delete (docs/sandbox-design.md §9). Hidden while it has none. */}
        {selectedId && !selectedTrashed && <SessionSandboxesStrip sessionId={selectedId} />}
        {mainCheckout.drawer}
        <MainCheckoutCtx.Provider value={mainCheckout.host}>
        <SessionOutputs
          openDiffSignal={openDiffSignal}
          // Only the open session has a worktree to show. With nothing selected (new-session
          // draft, empty list) `keepPreviousData` still holds the previously-open session's
          // detail, which would render its stale branch/diff bar over a fresh draft — so gate
          // on selectedId rather than the placeholder-backed query data.
          detail={selectedId && !selectedTrashed && !selectedMissing ? detailForSelected : null}
          committed={!live}
          // A turn in flight (live but not awaiting input) leaves the branch in a transient
          // state — hold "Merge to main" until it finishes so we never merge half-done work.
          turnActive={isSessionTurnActive(selected, !!live, idle)}
          enabling={enableIsoMut.isPending}
          onEnableIsolation={
            detailForSelected?.workspace?.id
              ? () => askEnableIsolation(detailForSelected.workspace!.id)
              : undefined
          }
          sharedFolder={sharedFolderOf(workspacesForRunner.find((a) => a.id === detailForSelected?.workspace?.id))}
          onKeepShared={
            detailForSelected?.workspace?.id
              ? () => keepSharedMut.mutate({ workspaceId: detailForSelected.workspace!.id, on: false })
              : undefined
          }
          merging={mergeMut.isPending || repairRecoveryMut.isPending}
          onMergeToMain={
            selectedId && detailForSelected?.branch
              ? (target?: string) =>
                  mergeMut.mutate({
                    id: selectedId,
                    title: selectedSession?.title ?? t('sessions.listUntitled'),
                    target,
                  })
              : undefined
          }
          onRecoverMerge={selectedId ? (recoveryAction, previewId) => mergeMut.mutate({
            id: selectedId, title: selectedSession?.title ?? t('sessions.listUntitled'),
            target: detailForSelected?.mergeRecovery?.targetBranch ?? detailForSelected?.mergeTarget ?? undefined,
            recoveryAction, previewId,
          }) : undefined}
          onRepairRecovery={(preparePr) => repairRecoveryMut.mutate(preparePr)}
          repairStarting={repairRecoveryMut.isPending}
          onOpenRepair={detailForSelected?.mergeRepairSession ? () => navigate(`/sessions/${encodeId(detailForSelected.mergeRepairSession!.id)}`) : undefined}
          resolving={resolveMut.isPending}
          onResolveInSession={
            selectedId && detailForSelected?.branch
              ? (target: string) =>
                  resolveMut.mutate({
                    id: selectedId,
                    title: selectedSession?.title ?? t('sessions.listUntitled'),
                    branch: detailForSelected.branch!,
                    target,
                  })
              : undefined
          }
          resolvingCommit={resolveCommitMut.isPending}
          onResolveCommitInSession={
            selectedId && detailForSelected?.branch
              ? () =>
                  resolveCommitMut.mutate({
                    id: selectedId,
                    title: selectedSession?.title ?? t('sessions.listUntitled'),
                    branch: detailForSelected.branch!,
                    why: commitFailureCopy(
                      detailForSelected.commitError,
                      detailForSelected.commitResultMessage,
                    ).why,
                  })
              : undefined
          }
          committing={commitMut.isPending}
          onCommit={
            selectedId && detailForSelected?.branch
              ? () =>
                  commitMut.mutate({
                    id: selectedId,
                    title: selectedSession?.title ?? t('sessions.listUntitled'),
                  })
              : undefined
          }
          onDismissMergeFailure={
            selectedId
              ? () =>
                  dismissMergeMut.mutate({
                    id: selectedId,
                    title: selectedSession?.title ?? t('sessions.listUntitled'),
                  })
              : undefined
          }
          adopting={adoptMut.isPending}
          onAdopt={
            selectedId
              ? () =>
                  adoptMut.mutate({
                    id: selectedId,
                    title: selectedSession?.title ?? t('sessions.listUntitled'),
                  })
              : undefined
          }
          // The shared checkout behind this console. Attached to the workspace (not the session):
          // it's the machine's state, and every session here fails the same way when it's stuck.
          repoHealth={consoleWorkspaceRepoHealth}
          cleaningRepo={repoCleanupMut.isPending}
          onCleanUpRepo={
            consoleWorkspaceId && consoleWorkspaceRepoHealth
              ? () => askCleanUpRepo(consoleWorkspaceId, consoleWorkspaceRepoHealth.root)
              : undefined
          }
        />
        </MainCheckoutCtx.Provider>
        </div>
        <RefusedSendBack mutation={ownerDecision} when={(press) => press.taskId === selectedTaskId} />
        <RefusedSendBack mutation={evidenceDecision} when={(press) => press.sessionId === selectedId} />
        {replyTo && (
          <div className="composer-replyto">
            <span className="composer-replyto-icon">↩</span>
            <span className="composer-replyto-text">{replyBanner(replyTo.banner, t)}</span>
            <button
              type="button"
              className="composer-replyto-cancel"
              onClick={() => setReplyTo(null)}
              aria-label={t('sessions.consoleCancelReply')}
            >
              <CloseOutlined />
            </button>
          </div>
        )}
        {coordinatorIntentProjectId && (
          <div className="composer-project-intent" role="status">
            <b>◧ {t('sessions.consoleNewCoordinatorFor', { project: coordinatorIntentProject.data?.title ?? t('sessions.consoleThisProject') })}</b>
            <span>— {t('sessions.consoleNewCoordinatorDetail')}</span>
            <button
              type="button"
              className="composer-project-intent-close"
              onClick={leaveCoordinatorIntent}
              aria-label={t('sessions.consoleKeepCoordinator')}
            >
              ✕
            </button>
          </div>
        )}
        {projectIntent && (
          <div className="composer-project-intent" role="status">
            <b>◧ {t('sessions.listNewProjectStrip')}</b>
            <span>— {t('sessions.listNewProjectStripDetail')}</span>
            <button
              type="button"
              className="composer-project-intent-close"
              onClick={dismissProjectIntent}
              aria-label={t('sessions.listNewProjectDismiss')}
            >
              ✕
            </button>
          </div>
        )}
        {/* Where this task's current run is, said above the composer rather than in a toast: a
            toast is gone by the time the reader has decided what to do about it, and every one of
            these has something to decide. */}
        {handedOverTo && (
          <TaskRunHandedOverNotice
            onDismiss={() => setHandedOverTo(null)}
            sessionId={handedOverTo}
          />
        )}
        {runConflict
          && (runConflict.vars.source !== 'autoRetry'
            || runConflict.conflict.kind === 'CONFIRM_SWITCH') && (
          <TaskRunHandoffNotice conflict={runConflict.conflict} onAction={answerRunConflict} />
        )}
        {!composing && !selectedTrashed && <SessionAnswersTo place={detailForSelected?.answersTo} />}
        {composerProviderNote && (
          <div className="composer-provider-note" role="status">
            {composerProviderNote}
          </div>
        )}
        {pendingKeyFix && draftKey === 'new' && (
          <div className="composer-provider-note is-key-fix" role="status">
            {t(pendingKeyFix.feedback ? 'sessions.consoleFeedbackReady' : 'sessions.consoleKeyFixReady', { label: pendingKeyFix.label })}{' '}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setText(pendingKeyFix.text);
                setDraftFeedback(pendingKeyFix.feedback ?? null);
                setPendingKeyFix(null);
                clearKeyFixHandoff();
                taRef.current?.focus();
              }}
            >
              {t('settings.keyFixUseIt')}
            </button>
            {' · '}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setPendingKeyFix(null);
                clearKeyFixHandoff();
              }}
            >
              {t('common.dismiss')}
            </button>
          </div>
        )}
        {shownNoModelsKey && (
          <div className="composer-provider-note is-no-models" role="status">
            ⚠ {t('settings.keyNoModelsComposerNote', { label: shownNoModelsKey.label })}{' '}
            <button type="button" className="link-button" onClick={() => navigate(keySettingsHref(shownNoModelsKey))}>
              {t('settings.keyNoModelsAddModel')}
            </button>
            {' · '}
            <button
              type="button"
              className="link-button"
              onClick={() => {
                setModelMenuOpen(true);
                setProviderMenuOpen(true);
              }}
            >
              {t('settings.claudeRegionUseAnotherProvider')}
            </button>
          </div>
        )}
        {/* A coordinator that handed over takes nothing more: its composer's place says where the
            project went (board 02-4). */}
        {coordinatorHandedOver ? (
          <CoordinatorHandedOverBanner
            onOpen={
              coordinatorHandoff?.handedOverToSessionId
                ? () => navigate(sessionPath(coordinatorHandoff.handedOverToSessionId as string))
                : undefined
            }
          />
        ) : (
        <>
        {composing && !viewsOnly && (
          <TeamMachinePrivateNotice
            visibility={machineDraft ? newWorkVisibility : draftVisibility}
            teamShared={teamShared}
            canEnsureOwnMachine={placement.teamMachine.canEnsureOwnMachine ?? runner.canEnsureOwnMachine}
          />
        )}
        <SessionComposer
          text={text}
          setText={setText}
          projectFolder={selectedSession?.projectMembership ? { id: selectedSession.projectMembership.projectId, title: selectedSession.projectMembership.projectTitle } : null}
          composerRefs={composerRefs}
          setComposerRefs={setComposerRefs}
          histIdx={histIdx}
          setHistIdx={setHistIdx}
          histDraft={histDraft}
          setHistDraft={setHistDraft}
          selectedId={selectedId ?? null}
          images={images}
          attachmentsBefore={composing && draftFeedback && <FeedbackDraftCard report={draftFeedback} onRemove={() => setDraftFeedback(null)} />}
          readyImages={readyImages}
          addImage={addImage}
          removeImage={removeImage}
          canAttach={canAttach}
          taRef={taRef}
          composerPlaceholder={composerPlaceholder}
          composerDisabled={composerDisabled}
          offeredSuggestion={offeredSuggestion}
          acceptSuggestion={acceptSuggestion}
          replyTo={replyTo}
          slashItems={slashItems}
          runner={runner}
          workspacesForRunner={workspacesForRunner}
          machinePicker={placement.machines.length > 1 && <ComposerMachinePicker placement={placement} onChange={id => {
            placement.choose(id);
            setDraftPick(null);
            setDraftAccountPick(null);
          }} />}
          audiencePicker={draftVisibility && !viewsOnly && <AudiencePill value={draftVisibility} onChange={setPickedVisibility} />}
          shellUnavailable={sameSessionSendBlocked || (!!selected && !live && !resumable)}
          workspaceReadOnly={workspaceReadOnly}
          shownWorkspaceId={shownWorkspaceId}
          setWorkspaceId={setWorkspaceId}
          lockedWorkspaceId={lockedWorkspaceId}
          live={live}
          shownMode={shownMode}
          modeCapsule={shownModeCapsule}
          autoModeNote={autoModeNote}
          configMut={configMut}
          onDraftMode={(v) => {
            modeSeedState.current = dirtyContextSeed(modelContextKey);
            setMode(v);
          }}
          permissionSemanticsFor={permissionSemanticsFor}
          shownEngine={shownEngine}
          configEditable={configEditable}
          modelMenuOpen={modelMenuOpen}
          setModelMenuOpen={setModelMenuOpen}
          setProviderMenuOpen={setProviderMenuOpen}
          modelMenuItems={modelMenuItems}
          noModel={noModel}
          onConnectModel={() => setConnectModelOpen(true)}
          smartRoute={smartRoute}
          shownModelLabel={shownModelLabel}
          freeTrialLabel={
            shownProvider === ORBIT_MODELS_PROVIDER && !orbitOffer
              ? orbitModelLabel(shownModel, shownModelLabel, t)
              : selectedSession?.freeTrial && isOpenCodeFreeModelId(shownModel) ? freeTrialPillLabel(shownModel, shownModelLabel) : null
          }
          shownEffortLabel={shownEffortLabel}
          cursorAuto={cursorAuto}
          fastModeUsable={fastModeUsable}
          shownFastMode={shownFastMode}
          cursorSettings={cursorSettings}
          shownPool={shownPool}
          shownPoolAccount={shownPoolAccount}
          shownPlanUsage={shownPlanUsage}
          shownModel={shownModel}
          // Which of the runner's Codex, Claude, Antigravity or Kimi accounts this quota is, named
          // inside the popover rather than beside the gauge, where a phone's toolbar has no room for
          // an email. A draft names the one it would start on.
          planUsageAccount={
            shownAccountEngine && shownAccountLabel
              ? {
                  label: shownAccountLabel,
                  ...(!selectedId &&
                  !draftAccountOf(shownAccountEngine) &&
                  automaticOfferedOn(shownAccountEngine, pickedWorkspace)
                    ? { note: t('sessions.composerAccountAutomaticStart') }
                    : selectedId && sessionAutomatic && accountsOffered
                      ? { note: t('sessions.composerAccountAutomaticMove') }
                      : {}),
                }
              : undefined
          }
          planUsageOthers={planUsageOthers}
          // Earned reset credits belong to the runner's own Codex sign-ins, so only a session on
          // the built-in Codex runtime is offered them: the session account's alone. The create
          // route judges the workspace.
          planUsageReset={
            shownProvider === 'codex'
              ? { runner, workspaceId: shownWorkspaceId, accountSlot: shownCodexAccount }
              : undefined
          }
          contextTokens={contextTokens}
          reportedContextWindow={reportedContextWindow}
          shownProvider={shownProvider}
          configuredProviders={configuredProviders}
          showStop={showStop}
          onStop={() => selected && !control.isPending && !awaitingStop && control.mutate(selected.id)}
          stopping={control.isPending || awaitingStop}
          canSend={canSend && !handingOver}
          // A send waiting as a bubble says Sending… there; the button need not say it too.
          sending={send.isPending && !send.variables?.pendingKey}
          onSend={onSend}
          queueOffered={queueOffered}
          defaultSendIntent={defaultSendIntent}
          contextActions={composerContextActions}
          promptOptimizer={promptOptimizerTarget}
        />
        </>
        )}
        {handoffConfirm && (
          <CoordinatorHandoffConfirm
            projectId={handoffConfirm.projectId}
            projectTitle={handoffConfirm.projectTitle}
            running={handoffConfirm.running}
            engines={handoffEngines}
            onClose={() => setHandoffConfirm(null)}
            onHandOver={async (successor) => {
              if (!selectedId) return;
              const sessionId = selectedId;
              const view = await coordinatorHandoffRequest(handoffConfirm.projectId, 'handoff', successor);
              setFollowHandoff(sessionId);
              qc.invalidateQueries({ queryKey: ['session', sessionId] });
              refreshSessionLists();
              if (view.handedOverToSessionId) navigate(sessionPath(view.handedOverToSessionId));
            }}
          />
        )}
      </div>}
      </div>
      </div>
      <SessionRightColumn
        setDetailHost={setDetailHost}
        html={{
          file: htmlFile,
          crowds: htmlColumnCrowds,
          expanded: htmlExpanded,
          onExpandedChange: setHtmlExpanded,
          width: htmlWidthShown,
          resizing: htmlResizing,
          handleProps: htmlHandle,
          onClose: slot.closeAll,
        }}
        settings={{
          props: settingsProps,
          width: settingsColWidth,
          resizing: settingsResizing,
          handleProps: settingsHandle,
          crowds: settingsColumnCrowds,
        }}
        project={{
          open: projectColumnOpen,
          projectId: columnProjectId,
          onDemand: projectColumnOnDemand,
          onClose: () => foldProjectColumn(true),
          width: projectColWidth,
          resizing: projectResizing,
          handleProps: projectHandle,
          canHostTask: taskColumnRoomy,
          setSlotHost,
          label: t('sessions.projectSessionsButton'),
          renderHead: () => projectPageHead(projectColumnOnDemand ? () => foldProjectColumn(true) : null, t('sessions.projectHideSessions'), <CloseOutlined />, true),
          renderItems: () => (columnProjectId ? projectPageItems(columnProjectId) : null),
          loading: loadingProjectSessions,
        }}
      />
      {isMobile && (
        <ProjectSessionsSheet open={!!sheetProjectId && sheetProjectId === openProjectId}
          onClose={() => setSheetProjectId(null)} title={pageProjectTitle}>
          {sheetProjectId && (
            <div className="session-col project-sessions-sheet-page">
              {projectPageHead(() => setSheetProjectId(null), t('sessions.projectHideSessions'), <CloseOutlined />, true)}
              <div className="workspace-sessions session-col-list autohide-scrollbar">
                {projectPageItems(sheetProjectId)}
                {loadingProjectSessions && (
                  <div className="session-list-more">
                    <Spinner size="small" />
                  </div>
                )}
              </div>
            </div>
          )}
        </ProjectSessionsSheet>
      )}
      {confirmation}
    </div>
    </AnsweredBy>
  );
}

/**
 * The session page's composer, and the wiki chat panel's (docs/wiki-chat-design.md §4.1, board 43): the box a message
 * is written in. Its attachment row, the words with their `/`, `#` and `@` menus and the engine's offered suggestion,
 * and the toolbar under them: `+` (a file, a picture, the shell, a skill or a command), the workspace while a draft can
 * still pick one, the mode, the model with its effort and speed, the quota and context gauges, and Send — which is
 * Stop while a turn runs and nothing is typed. While a turn runs, a message goes into it, or, held or with ⌥Enter,
 * waits for the next one.
 *
 * WHAT IT KEEPS AND WHAT IT IS GIVEN. It keeps what only the box reads: the menus' cursors, its dragged height, the
 * hold on Send that offers the queue, the last tap on a touch screen. The draft — the words, their references, the
 * history cursor and the staged files — is the page's, because the page stashes it per session, sends it and puts
 * messages back into it; so is every fact the toolbar shows and every door a press goes through (`onSend`, `onStop`,
 * `configMut`, `onDraftMode`).
 *
 * It lives in this module, not a file of its own, because tests on two clients read its words and its toolbar here —
 * WorkspaceView.projectIntent.test.tsx, steerDeliveryParity.test.ts, and OrbitKit's ComposerMenuCopyParityTests and
 * PromptSuggestionTests — and the session page's tests do not change with the move (C18).
 */
export interface SessionComposerProps {
  /** Role of the composer: defaults to `'owner'`. Pass `role="guest"` (GuestSessionComposerProps) for a guest view. */
  role?: 'owner';
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  /** The session's project, whose folder under Files the picker opens on (D22). */
  projectFolder?: { id: string; title: string } | null;
  composerRefs: ReferenceMap;
  setComposerRefs: Dispatch<SetStateAction<ReferenceMap>>;
  histIdx: number;
  setHistIdx: Dispatch<SetStateAction<number>>;
  histDraft: string;
  setHistDraft: Dispatch<SetStateAction<string>>;
  /** Whose sent messages Up and Down recall (`loadHistory`): a session's, or null for a new one. */
  selectedId: string | null;
  /** Optional override for Up/Down message history recall; defaults to `loadHistory(selectedId)`. */
  recallHistory?: () => readonly string[];
  images: ComposerImage[];
  readyImages: ComposerImage[];
  addImage: (file: File) => Promise<void>;
  removeImage: (uid: string) => void;
  canAttach: boolean | undefined;
  taRef: RefObject<HTMLTextAreaElement | null>;
  /** Drawn first in the attachment row, before the staged pictures and files: a wiki chat's page and selection. */
  attachmentsBefore?: ReactNode;
  composerPlaceholder: string;
  composerDisabled: boolean;
  offeredSuggestion: string | null;
  acceptSuggestion: () => void;
  /** An armed reply (the session page's `replyTo`): no shell mode while one is, and Enter is this box's. */
  replyTo: unknown;
  slashItems: ComposerSlashItem[];
  runner: Pick<Runner, 'online' | 'runsAsRoot' | 'modelCatalog'>;
  /** The `@` menu's workspaces, and a draft's workspace picker's. */
  workspacesForRunner: ReadonlyArray<{ id: string; name: string }>;
  machinePicker?: ReactNode;
  /** A new session in a team: who will see it. */
  audiencePicker?: ReactNode;
  /** Whether a leading `!` makes the draft a shell command. A wiki chat opens with the owner's words, so its first
   *  message is never one. */
  shellOffered?: boolean;
  /** Fit the empty field to its placeholder again when that changes (the wiki chat's: its draft's words replace the
   *  first ones once a card loads). The session page keeps the field's own rule: a value or width change. */
  measureOnPlaceholder?: boolean;
  /** The `+` menu's Shell cannot run here now, and says so. */
  shellUnavailable: boolean;
  workspaceReadOnly: boolean;
  shownWorkspaceId?: string;
  setWorkspaceId: (id: string | undefined) => void;
  lockedWorkspaceId?: string | null;
  live: boolean;
  /** The intent, which the Mode menu's check sits on. */
  shownMode: string;
  /** What the Mode capsule says: the mode running (or the one it will start in) and any gap from the intent.
   *  Without one the capsule says the intent, as a composer that reads no session's mode does. */
  modeCapsule?: ModeCapsule;
  /** The Auto row's note where the model has no Auto (C1). */
  autoModeNote?: string | null;
  /** A live session's config door (`PATCH /sessions/:id/config`); a draft keeps its mode by `onDraftMode`. */
  configMut: { mutate: (config: { permissionMode: string }) => void };
  onDraftMode: (mode: string) => void;
  permissionSemanticsFor: (label: string) => { shortNote?: string } | null | undefined;
  shownEngine: AgentProvider;
  configEditable: boolean | undefined;
  modelMenuOpen: boolean;
  setModelMenuOpen: (open: boolean) => void;
  setProviderMenuOpen: (open: boolean) => void;
  modelMenuItems: MenuItem[];
  /** No model can run here (board free-model-trial/04 ②): the chip reads No model and opens Connect a model. */
  noModel?: boolean;
  onConnectModel?: () => void;
  /** A task run's smart-selection pick, while the chip still shows it: the chip carries its ✦. */
  smartRoute: object | null;
  shownModelLabel: string;
  /** A free-trial session's pill, "<label> · Free trial", while it runs a free model (board free-model-trial/01 ③). */
  freeTrialLabel?: string | null;
  shownEffortLabel: string;
  cursorAuto: boolean;
  fastModeUsable: boolean;
  shownFastMode: boolean;
  cursorSettings: Parameters<typeof cursorChipSettings>[0];
  shownPool: Parameters<typeof poolAccountHelp>[0] | null;
  shownPoolAccount: (Parameters<typeof poolAccountHelp>[1] & { member: { id: string } }) | null;
  shownPlanUsage: ComponentProps<typeof PlanUsageIndicator>['usage'] | null;
  shownModel: string;
  planUsageAccount: ComponentProps<typeof PlanUsageIndicator>['account'];
  planUsageOthers?: ComponentProps<typeof PlanUsageIndicator>['others'];
  planUsageReset: ComponentProps<typeof PlanUsageIndicator>['reset'];
  contextTokens: number;
  reportedContextWindow?: number;
  shownProvider: string;
  configuredProviders: ConfiguredProvider[];
  showStop: boolean;
  onStop: () => void;
  /** Stop was pressed and the server has not answered yet. */
  stopping?: boolean;
  canSend: boolean;
  sending: boolean;
  onSend: (intentOverride?: SessionTurnIntent) => void;
  queueOffered: boolean;
  defaultSendIntent: SessionTurnIntent;
  /** Compact and Start a new coordinator in the Context popover (board 01). */
  contextActions?: Omit<ContextActionsProps, 'pct' | 'onPicked'>;
  /** The prompt optimizer's ✦ Optimize (docs/prompt-optimizer-design.md): where the draft's context
   *  comes from. Absent, the composer offers no optimizer. */
  promptOptimizer?: PromptOptimizerTarget;
}

/**
 * The guest role of `SessionComposer` (project 3504qZwKVUy7ccEQYo3HR, D1 & D3): intent tools on (text, images,
 * ✦ Optimize, reply-to, ↑ recall of the guest's own messages, queue/steer send), limit-setting controls off (no
 * permission mode, model, effort, fast, provider, account, `!` shell, `/` commands, context actions, Stop, plan-usage
 * or context meters, non-image files, or `@`/`#` references), and one read-only limits line in the toolbar.
 */
export interface GuestSessionComposerProps {
  role: 'guest';
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  histIdx: number;
  setHistIdx: Dispatch<SetStateAction<number>>;
  histDraft: string;
  setHistDraft: Dispatch<SetStateAction<string>>;
  selectedId: string | null;
  /** Returns the guest's OWN earlier messages, oldest first, for Up/Down recall. */
  recallHistory: () => readonly string[];
  images: ComposerImage[];
  readyImages: ComposerImage[];
  addImage: (file: File) => Promise<void>;
  removeImage: (uid: string) => void;
  taRef: RefObject<HTMLTextAreaElement | null>;
  composerPlaceholder: string;
  composerDisabled: boolean;
  /** An armed reply-to quote: Enter is this box's, Esc cancels it when no optimizer card is open. */
  replyTo?: unknown;
  onCancelReply?: () => void;
  /** The one read-only limits line (D3), e.g. "Lin Wei’s agent · Auto · Lin Wei approves risky steps". */
  guestLimitsLine: string;
  canSend: boolean;
  sending: boolean;
  onSend: (intentOverride?: SessionTurnIntent) => void;
  queueOffered: boolean;
  defaultSendIntent: SessionTurnIntent;
  promptOptimizer?: PromptOptimizerTarget;
}

/**
 * The Assistant's limited role of `SessionComposer` (docs/guide-in-ask-design.md §4.8; board
 * docs/mocks/guide-in-ask/07 part 5): text, the optional context chip in the attachment row, the
 * read-only line in the toolbar, images pasted or dropped on it (board 09 part 3), and Send — no model, mode, effort,
 * attachment picker, `!` shell, `/` commands, `@`/`#` references, ✦ Optimize, Stop, queue/steer or usage meters.
 */
export interface AssistantSessionComposerProps {
  role: 'assistant';
  text: string;
  setText: Dispatch<SetStateAction<string>>;
  taRef: RefObject<HTMLTextAreaElement | null>;
  onSelectionChange?: (selection: { start: number; end: number; direction: 'forward' | 'backward' | 'none' }) => void;
  onFocus?: () => void;
  /** The optional context chip (current page, article or failed object) at the top of the card. */
  attachmentsBefore?: ReactNode;
  images: ComposerImage[];
  addImage: (file: File) => Promise<void>;
  removeImage: (uid: string) => void;
  composerPlaceholder: string;
  composerDisabled: boolean;
  /** The Assistant's 4,000-character question cap (`HELP_ASK_QUESTION_CHARS`). */
  maxLength: number;
  /** The notice beside Send: "Reads only · asks before changing", or that it cannot see the images staged. */
  readOnlyLine: string;
  canSend: boolean;
  sending: boolean;
  onSend: () => void;
}

const EMPTY_COMPOSER_REFS: ReferenceMap = {};
const EMPTY_HISTORY = (): readonly string[] => [];
const EMPTY_SLASH_ITEMS: ComposerSlashItem[] = [];
const EMPTY_WORKSPACES: ReadonlyArray<{ id: string; name: string }> = [];
const EMPTY_CURSOR_SETTINGS: Parameters<typeof cursorChipSettings>[0] = [];
const GUEST_RUNNER_STUB: Pick<Runner, 'online' | 'runsAsRoot' | 'modelCatalog'> = {
  online: false,
  runsAsRoot: false,
  modelCatalog: undefined,
};
const NOOP = () => {};
const NOOP_CONFIG_MUT = { mutate: NOOP };

/** The title a link preview answers with, or null when the object cannot be shown. */
function previewTitle(preview: LinkPreview | undefined): string | null {
  if (!preview || preview.state !== 'ok') return null;
  if (preview.kind === 'session') return preview.session.title;
  if (preview.kind === 'project') return preview.project.title;
  if (preview.kind === 'task') return preview.task.title;
  return null;
}

export function SessionComposer(props: AssistantSessionComposerProps): ReactElement;
export function SessionComposer(props: GuestSessionComposerProps): ReactElement;
export function SessionComposer(props: SessionComposerProps): ReactElement;
export function SessionComposer(
  props: SessionComposerProps | GuestSessionComposerProps | AssistantSessionComposerProps,
): ReactElement {
  const { t, resolved } = useLocale();
  const isGuest = props.role === 'guest';
  const isAssistant = props.role === 'assistant';
  const onAssistantSelectionChange = props.role === 'assistant' ? props.onSelectionChange : undefined;
  const onAssistantFocus = props.role === 'assistant' ? props.onFocus : undefined;
  const owner = isGuest || isAssistant ? null : props;
  const {
    text,
    setText,
    taRef,
    composerPlaceholder,
    composerDisabled,
    canSend,
    sending,
    onSend,
  } = props;
  const histIdx = isAssistant ? -1 : props.histIdx;
  const setHistIdx = isAssistant ? NOOP : props.setHistIdx;
  const histDraft = isAssistant ? '' : props.histDraft;
  const setHistDraft = isAssistant ? NOOP : props.setHistDraft;
  const selectedId = isAssistant ? null : props.selectedId;
  const recallHistory = isAssistant ? EMPTY_HISTORY : props.recallHistory;
  const { images, addImage, removeImage } = props;
  const replyTo = isAssistant ? undefined : props.replyTo;
  const queueOffered = isAssistant ? false : props.queueOffered;
  const defaultSendIntent: SessionTurnIntent = isAssistant ? 'NEXT_TURN' : props.defaultSendIntent;
  const promptOptimizer = isAssistant ? undefined : props.promptOptimizer;
  const maxLength = isAssistant ? props.maxLength : MAX_PROMPT_CHARS;
  const projectFolder = owner?.projectFolder;
  const composerRefs = owner?.composerRefs ?? EMPTY_COMPOSER_REFS;
  const setComposerRefs = owner?.setComposerRefs ?? NOOP;
  const attachmentsBefore = isAssistant ? props.attachmentsBefore : owner?.attachmentsBefore;
  const offeredSuggestion = owner?.offeredSuggestion ?? null;
  const acceptSuggestion = owner?.acceptSuggestion ?? NOOP;
  const slashItems = owner?.slashItems ?? EMPTY_SLASH_ITEMS;
  const runner = owner?.runner ?? GUEST_RUNNER_STUB;
  const workspacesForRunner = owner?.workspacesForRunner ?? EMPTY_WORKSPACES;
  const shellOffered = isGuest || isAssistant ? false : (owner?.shellOffered ?? true);
  const measureOnPlaceholder = owner?.measureOnPlaceholder ?? false;
  const shellUnavailable = owner?.shellUnavailable ?? true;
  const workspaceReadOnly = owner?.workspaceReadOnly ?? true;
  const shownWorkspaceId = owner?.shownWorkspaceId;
  const setWorkspaceId = owner?.setWorkspaceId ?? NOOP;
  const lockedWorkspaceId = owner?.lockedWorkspaceId;
  const live = owner?.live ?? false;
  const shownMode = owner?.shownMode ?? 'Default';
  const shownCapsule = owner?.modeCapsule;
  const autoModeNote = owner?.autoModeNote ?? null;
  const configMut = owner?.configMut ?? NOOP_CONFIG_MUT;
  const onDraftMode = owner?.onDraftMode ?? NOOP;
  const permissionSemanticsFor = owner?.permissionSemanticsFor;
  const shownEngine = owner?.shownEngine ?? AgentProvider.CLAUDE;
  const configEditable = owner?.configEditable;
  const modelMenuOpen = owner?.modelMenuOpen ?? false;
  const setModelMenuOpen = owner?.setModelMenuOpen ?? NOOP;
  const setProviderMenuOpen = owner?.setProviderMenuOpen ?? NOOP;
  const modelMenuItems = owner?.modelMenuItems ?? [];
  const noModel = owner?.noModel ?? false;
  const onConnectModel = owner?.onConnectModel;
  const smartRoute = owner?.smartRoute ?? null;
  const shownModelLabel = owner?.shownModelLabel ?? '';
  const freeTrialLabel = owner?.freeTrialLabel;
  const shownEffortLabel = owner?.shownEffortLabel ?? '';
  const cursorAuto = owner?.cursorAuto ?? false;
  const fastModeUsable = owner?.fastModeUsable ?? false;
  const shownFastMode = owner?.shownFastMode ?? false;
  const cursorSettings = owner?.cursorSettings ?? EMPTY_CURSOR_SETTINGS;
  const shownPool = owner?.shownPool ?? null;
  const shownPoolAccount = owner?.shownPoolAccount ?? null;
  const shownPlanUsage = owner?.shownPlanUsage ?? null;
  const shownModel = owner?.shownModel ?? '';
  const planUsageAccount = owner?.planUsageAccount;
  const planUsageOthers = owner?.planUsageOthers;
  const planUsageReset = owner?.planUsageReset;
  const contextTokens = owner?.contextTokens ?? 0;
  const reportedContextWindow = owner?.reportedContextWindow;
  const shownProvider = owner?.shownProvider ?? '';
  const configuredProviders = owner?.configuredProviders ?? [];
  const showStop = isGuest || isAssistant ? false : (owner?.showStop ?? false);
  const onStop = owner?.onStop ?? NOOP;
  const stopping = owner?.stopping ?? false;
  const contextActions = owner?.contextActions;
  const onCancelReply = isGuest ? props.onCancelReply : undefined;
  const capsule: ModeCapsule = shownCapsule ?? {
    mode: MODE_TO_PERMISSION[shownMode] ?? shownMode,
    gap: 'none',
    label: permissionModeLabel(MODE_TO_PERMISSION[shownMode] ?? shownMode, t),
    to: null,
    reason: null,
    switchingUntil: null,
  };
  // `shownModelLabel` is this sentence, in English, where a key has no model: compared as it is, said in the UI language.
  const modelText = shownModelLabel === NO_MODELS_CONFIGURED ? t('settings.providersNoModelsConfigured') : shownModelLabel;
  // Settings › Translation (6A): the account's switch and language, for the composer's tag.
  // In the guest role, translation follows the OWNER's settings, not the guest's, so never draw the guest's own tag.
  const navigate = useNavigate();
  const me = useQuery(meQuery());
  const translationIsOn = isGuest || isAssistant ? false : translationOn(me.data);
  // A failing translator being skipped (policy board frame 6): warned here, before the send.
  const translationUnavailable = useTranslationUnavailable(isGuest || isAssistant ? undefined : me.data);
  // Settings › Translation (6A), drawn the way the Apple clients draw it: the "<Language> → <agent
  // language>" capsule sits at the composer's top-right on the empty box's first line, and gives that
  // line up to a suggestion — the tag is about the words being typed, and a guess needs the width
  // (Apple: ComposerView.showsTranslationTag, ComposerTranslationTag). Its width is kept off the line
  // so neither the guess nor a placeholder runs under it.
  const translationTagText = translationIsOn
    ? (translationUnavailable
        ? unavailableTranslationTag(translationLanguageOf(me.data), agentLanguageOf(me.data), t)
        : translationTag(translationLanguageOf(me.data), agentLanguageOf(me.data), t))
    : null;
  const showsTranslationTag = translationTagText !== null && text === ''
    && (!offeredSuggestion || translationUnavailable);
  const translationTagRef = useRef<HTMLButtonElement>(null);
  const [translationTagWidth, setTranslationTagWidth] = useState(0);
  useLayoutEffect(() => {
    setTranslationTagWidth(showsTranslationTag ? (translationTagRef.current?.offsetWidth ?? 0) + 8 : 0);
  }, [showsTranslationTag, translationTagText]);
  // The textarea's scroll offset, mirrored so the chip layer stays in step once the draft passes
  // its auto-grow cap.
  const [composerScroll, setComposerScroll] = useState(0);
  const [queueOffer, setQueueOffer] = useState(false);
  const queueOfferRef = useRef<HTMLDivElement>(null);
  // The press now on the translation tag, and whether it was held long enough to open Settings
  // instead of focusing the input box.
  const translationTagHold = useRef<{ timer: ReturnType<typeof setTimeout>; fired: boolean } | null>(null);
  const releaseTranslationTagHold = () => {
    const hold = translationTagHold.current;
    if (hold && !hold.fired) {
      clearTimeout(hold.timer);
      translationTagHold.current = null;
    }
  };
  useEffect(() => () => releaseTranslationTagHold(), []);
  const openTranslationSettings = () => navigate('/settings/general', { state: { settingsAnchor: 'translationEnabled' } });
  // The press now on Send, and whether it was held long enough to open the offer instead of sending.
  const sendHold = useRef<{ timer: ReturnType<typeof setTimeout>; fired: boolean } | null>(null);
  const releaseSendHold = () => {
    const hold = sendHold.current;
    if (hold && !hold.fired) {
      clearTimeout(hold.timer);
      sendHold.current = null;
    }
  };
  useEffect(() => {
    if (!queueOffer) return undefined;
    const close = (event: PointerEvent | KeyboardEvent) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !queueOfferRef.current?.contains(event.target as Element | null)) {
        setQueueOffer(false);
      }
    };
    document.addEventListener('pointerdown', close, true);
    document.addEventListener('keydown', close, true);
    return () => {
      document.removeEventListener('pointerdown', close, true);
      document.removeEventListener('keydown', close, true);
    };
  }, [queueOffer]);
  // Nothing to send that way any more (sent, emptied, the turn ended): the offer goes too.
  useEffect(() => {
    if (!queueOffered) setQueueOffer(false);
  }, [queueOffered]);
  // A Send pressed while a chip is still uploading is held, not refused (macOS
  // `ConsoleModel.send` → `waitingForUploads`): the button spins, the box keeps what it holds,
  // and the host's `onSend` runs once the last upload settles, so it reads the composer then and
  // text typed during the wait goes too. A failed upload has already dropped its chip, so what
  // goes out is whatever is left. Kept against the session it was pressed in: opening another one
  // drops the wait rather than sending there. A local command (`/status`) carries no attachments
  // and runs at once. Every host of this composer gets this; none gates Send on an upload itself.
  const [heldSend, setHeldSend] = useState<{ sessionId: string | null; intent?: SessionTurnIntent } | null>(null);
  const uploading = images.some((im) => im.status === 'uploading');
  const pressSend = (intent?: SessionTurnIntent): void => {
    if (heldSend) return;
    const command = isAssistant ? null : slashCommandName(text.trim());
    if (uploading && !(command !== null && isLocalSlashCommand(command))) {
      setHeldSend({ sessionId: selectedId, intent });
      return;
    }
    onSend(intent);
  };
  useEffect(() => {
    if (!heldSend) return;
    if (heldSend.sessionId !== selectedId) {
      setHeldSend(null);
      return;
    }
    if (uploading) return;
    setHeldSend(null);
    onSend(heldSend.intent);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- fires on the upload settling, with this render's onSend
  }, [heldSend, uploading, selectedId]);
  const suggestionHintId = useId();
  const optimizeHintId = useId();
  // The composer's last tap on a touch screen, to tell a double-tap from two taps; `held` is the
  // timer that hands a held first tap on as the box's focus.
  const lastComposerTap = useRef<{ at: number; x: number; y: number; held?: number } | null>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  // The `+` menu's Drive picker (board docs/mocks/drive, 02-web frame 8).
  const [drivePickerOpen, setDrivePickerOpen] = useState(false);
  // No Drive item on a server without Drive (ORBIT_DRIVE_ENABLED), nor until that is read, nor in limited roles.
  const driveEnabled = useDriveEnabled(!isGuest && !isAssistant).enabled && !isGuest && !isAssistant;
  // Manual composer height (px). null = autoSize auto-grow (up to maxRows); once the user
  // drags the top handle, that height wins over autoSize until they double-click to reset.
  const [composerHeight, setComposerHeight] = useState<number | null>(null);
  // Drag the top handle to set an explicit composer height. Drag up = taller; the height is
  // clamped so it can't collapse away or swallow the transcript.
  const startComposerResize = useCallback((e: ReactMouseEvent): void => {
    e.preventDefault();
    const ta = taRef.current;
    const startY = e.clientY;
    const startH = ta?.offsetHeight ?? composerHeight ?? 120;
    const onMove = (ev: MouseEvent): void => {
      setComposerHeight(Math.min(Math.max(startH + (startY - ev.clientY), 44), 640));
    };
    const onUp = (): void => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.userSelect = '';
    };
    document.body.style.userSelect = 'none';
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, [composerHeight]);
  // The resize handle only earns its keep once auto-grow has hit its maxRows cap (the box is
  // scrolling) or the user already dragged an explicit height — a short/empty box has nothing
  // worth resizing, so we hide the handle until then. Re-measure whenever the text or the
  // manual height changes (a double-click reset drops us back to auto-grow).
  const [composerCapped, setComposerCapped] = useState(false);
  useEffect(() => {
    const ta = taRef.current;
    if (!ta) return;
    // Measure on the next frame: the Textarea's autoSize pass has set this value's height before paint.
    const id = requestAnimationFrame(() => {
      setComposerCapped(ta.scrollHeight > ta.clientHeight + 1);
    });
    return () => cancelAnimationFrame(id);
  }, [text, composerHeight]);
  // ── `/` command, skill, and local command autocomplete ─────────────────────
  // The runner reports its on-disk slash commands/skills via heartbeat (runner.commands
  // / runner.skills). Show them as a hint menu while the cursor sits on a `/token`
  // at the start of input or right after whitespace/newline, like the Claude Code TUI;
  // picking one replaces just that token with `/<name> ` (the trailing space drops the
  // regex match, so the menu auto-hides).
  const [slashIndex, setSlashIndex] = useState(0);
  const [slashDismissed, setSlashDismissed] = useState<string | null>(null);
  // The `+` menu opens the picker scoped to one asset kind; null (manual `/` typing) shows both.
  const [slashScope, setSlashScope] = useState<'command' | 'skill' | null>(null);
  const slashToken = isGuest || isAssistant ? null : getSlashToken(text);
  const slashMatches = useMemo(() => {
    const items = runner.online ? slashItems : slashItems.filter((it) => it.type === 'local');
    return getSlashMatches(items, slashToken, slashScope);
  }, [slashItems, slashToken, slashScope, runner.online]);
  useEffect(() => {
    setSlashIndex(0);
    if (slashToken === null) setSlashScope(null);
  }, [slashToken]);
  const showSlash =
    slashToken !== null &&
    slashToken !== slashDismissed &&
    !composerDisabled &&
    slashMatches.length > 0;
  const slashIdx = slashMatches.length ? Math.min(slashIndex, slashMatches.length - 1) : 0;
  const pickSlash = (name: string): void => {
    // Replace only the trailing `/token` ($1 preserves the start-or-whitespace before
    // it), so picking a command mid-message doesn't clobber text typed earlier.
    setText(replaceSlashToken(text, name));
    setSlashDismissed(null);
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // ── `@` sessions ──────────────────────────────────────────────────────────────────────
  // `@` names one of your sessions — what people point at in a message far more than anything else
  // (413 messages on production, 2026-11-28; docs/composer-references-design.md rev. 3). A blank `@`
  // lists your most recent sessions across every workspace and runner, newest activity first (the
  // ⌘K switcher's recents); typing searches titles, branches and ids. Picking one inserts
  // `@<title>` and records its id; send materialises `[title](orbit-session:<id>)`, which the server
  // expands into that session's facts at delivery. This conversation is left out: nobody points a
  // session at itself.
  const [mentionIndex, setMentionIndex] = useState(0);
  const [mentionDismissed, setMentionDismissed] = useState<string | null>(null);
  const mentionToken = isGuest || isAssistant ? null : referenceToken(text, '@', composerRefs);
  // Typed queries wait out a pause, as the ⌘K palette does: every keystroke was its own server search
  // (each up to a few hundred ms once it reaches conversation text), and each one blanked the list to
  // skeletons. A bare `@` asks at once. The previous rows stay up while the next search is in flight.
  const mentionSearchFor = useSearchText(mentionToken?.trim() ?? '');
  const mentionSearchQ = useQuery({
    ...sessionSearchQuery(mentionSearchFor),
    enabled: mentionToken !== null && !composerDisabled,
    placeholderData: keepPreviousData,
  });
  // Typing also finds your workspaces and machines by name (board docs/mocks/at-workspace-machine): a
  // few each, above the sessions, from the lists the console already reads. A blank `@` stays recents.
  const mentionTyped = !!mentionToken?.trim() && !composerDisabled;
  const mentionWorkspacesQ = useQuery({ ...workspacesQuery(), enabled: mentionTyped });
  const mentionRunnersQ = useQuery({ ...runnersQuery(), enabled: mentionTyped });
  const mentionCountsQ = useQuery({ ...workspaceSessionCountsQuery(), enabled: mentionTyped });
  const mentionInfra = useMemo(
    () =>
      mentionTyped
        ? infraMentions(mentionToken ?? '', mentionWorkspacesQ.data ?? [], mentionRunnersQ.data ?? [])
        : { workspaces: [], machines: [] },
    [mentionTyped, mentionToken, mentionWorkspacesQ.data, mentionRunnersQ.data],
  );
  type MentionPick = AtPick<SessionSearchHit>;
  const mentionMatches = useMemo((): MentionPick[] => {
    if (mentionToken === null) return [];
    const infra: MentionPick[] = [
      ...mentionInfra.workspaces.map((w) => ({ kind: 'workspace' as const, id: w.id, title: w.name, workspace: w })),
      ...mentionInfra.machines.map((r) => ({ kind: 'machine' as const, id: r.id, title: runnerTitle(r), runner: r })),
    ];
    // Your own conversations and project coordinators: a task run is the agents' work, reached
    // by pasting its link (owner, 2026-11-28; board 07). Landings never come back from search.
    const sessions = (mentionSearchQ.data?.hits ?? [])
      .filter((hit) => hit.id !== selectedId && hit.title && !hit.taskId)
      .slice(0, 8 - infra.length)
      .map((hit) => ({ kind: 'session' as const, id: hit.id, title: hit.title, hit }));
    return [...infra, ...sessions];
  }, [mentionToken, mentionInfra, mentionSearchQ.data, selectedId]);
  useEffect(() => {
    setMentionIndex(0);
  }, [mentionToken]);
  const showMention =
    mentionToken !== null &&
    mentionToken !== mentionDismissed &&
    !composerDisabled &&
    (mentionMatches.length > 0 || mentionSearchQ.isLoading || showsEmpty(mentionToken));
  const mentionIdx = mentionMatches.length ? Math.min(mentionIndex, mentionMatches.length - 1) : 0;
  const pickMention = (pick: MentionPick): void => {
    const next = applyReferencePick(text, pick.title, { kind: pick.kind, id: pick.id }, composerRefs);
    setText(next.text);
    setComposerRefs(next.refs);
    setMentionDismissed(null);
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // ── `#` projects (and tasks) ──────────────────────────────────────────────────────────────
  // `#` names the piece of work a message is about: a project. Projects recur (317 references to 77
  // of them, against 413 to 308 sessions), which is where a menu beats pasting. A blank `#` lists
  // this conversation's own project first, then open projects by latest activity; typing also
  // searches tasks, which people reach far less often (agents create 99.7% of them). Picking inserts
  // `#<title>` and records which id it meant; send materialises the link the server expands at
  // delivery — the box never holds a uuid, because the chip layer that hides one cannot keep the
  // caret aligned with it.
  const [refIndex, setRefIndex] = useState(0);
  const [refDismissed, setRefDismissed] = useState<string | null>(null);
  const refToken = isGuest || isAssistant ? null : referenceToken(text, '#', composerRefs);
  const refProjectsQ = useQuery({
    ...openProjectsQuery(),
    // Only once the user reaches for the menu: most drafts never contain a reference.
    enabled: refToken !== null && !composerDisabled,
  });
  // Projects filter locally on every keystroke; the task search waits out a pause (as `@` does) and
  // keeps the tasks it found while the next search is in flight, so they don't drop out per letter.
  const refTaskSearchFor = useSearchText(refToken ?? '');
  const refTasksQ = useQuery({
    queryKey: ['tasks', 'ref-picker', refTaskSearchFor],
    meta: { entities: ['task'] },
    queryFn: () =>
      api<{ items: Array<{ id: string; title: string }> }>(
        `/tasks/page?limit=8&counts=none&q=${encodeURIComponent(refTaskSearchFor)}`,
      ).then((p) => p.items),
    // A blank `#` lists projects only; the search is what makes tasks reachable at 115k rows.
    enabled: !!refToken?.trim() && !!refTaskSearchFor.trim() && !composerDisabled,
    staleTime: 10_000,
    placeholderData: keepPreviousData,
  });
  // A task search still waiting out the pause or in flight: the menu shows skeletons, not "Nothing matches".
  const refTasksPending = !!refToken?.trim() && (refTaskSearchFor !== refToken || refTasksQ.isFetching);
  const refMatches = useMemo(() => {
    if (refToken === null) return [];
    const q = refToken.trim().toLowerCase();
    const own = projectFolder ?? null;
    // The sidebar read also lists a closed project whose landing is still running; `#` offers open ones.
    const projects = (refProjectsQ.data ?? []).filter((p) => p.status === 'OPEN')
      .sort((a, b) =>
        (a.id === own?.id ? -1 : 0) - (b.id === own?.id ? -1 : 0) ||
        (b.lastActivityAt ?? b.createdAt).localeCompare(a.lastActivityAt ?? a.createdAt),
      )
      .filter((p) => p.title.toLowerCase().includes(q))
      .slice(0, 6)
      .map((p) => ({
        kind: 'project' as const,
        id: p.id,
        title: p.title,
        own: p.id === own?.id,
        running: (p.buckets?.running ?? 0) > 0,
        counts: p.taskCounts ?? null,
        at: p.lastActivityAt ?? p.createdAt,
      }));
    const tasks = q
      ? (refTasksQ.data ?? []).slice(0, 4).map((task) => ({
          kind: 'task' as const,
          id: task.id,
          title: task.title,
          own: false,
          running: false,
          counts: null,
          at: null,
        }))
      : [];
    return [...projects, ...tasks];
  }, [refToken, refProjectsQ.data, refTasksQ.data, projectFolder]);
  useEffect(() => {
    setRefIndex(0);
  }, [refToken]);
  const showRef =
    refToken !== null &&
    refToken !== refDismissed &&
    !composerDisabled &&
    // A blank `#` with no open project shows nothing: there is nothing to pick and nothing typed.
    (refMatches.length > 0 || refProjectsQ.isLoading || (!!refToken.trim() && showsEmpty(refToken)));
  const refIdx = refMatches.length ? Math.min(refIndex, refMatches.length - 1) : 0;
  // The popup sits under the sigil being typed: the mirror marks its offset, and the menu reads where
  // that mark landed. Clamped inside the composer so a sigil near the right edge keeps the menu whole.
  const boxRef = useRef<HTMLDivElement>(null);
  const menuToken = showMention ? mentionToken : showRef ? refToken : null;
  const menuAnchorAt = menuToken === null ? null : text.length - menuToken.length - 1;
  const [menuLeft, setMenuLeft] = useState(8);
  useLayoutEffect(() => {
    const box = boxRef.current;
    const mark = box?.querySelector('.composer-mirror-anchor');
    if (!box || !mark) return;
    const boxRect = box.getBoundingClientRect();
    const width = Math.min(480, boxRect.width - 16);
    const x = mark.getBoundingClientRect().left - boxRect.left - 16;
    setMenuLeft(Math.max(8, Math.min(x, boxRect.width - width - 8)));
  }, [menuAnchorAt, text]);
  const now = Date.now();
  const mentionGrouped = mentionMatches.some((m) => m.kind !== 'session');
  const mentionRows: RefMenuRow[] = mentionMatches.map((m) => {
    if (m.kind === 'workspace') {
      const runner = (mentionRunnersQ.data ?? []).find((r) => r.id === m.workspace.runnerId);
      const running = (mentionCountsQ.data ?? []).find((c) => c.workspaceId === m.id)?.running ?? 0;
      const where = runner
        ? t(runner.online ? 'sessions.composerRefOnRunner' : 'sessions.composerRefOnRunnerOffline', { runner: runnerTitle(runner) })
        : t('sessions.composerRefNoMachine');
      return {
        key: `workspace:${m.id}`,
        shape: 'workspace',
        group: t('common.navWorkspaces'),
        tone: !runner ? 'idle' : runner.online ? 'ok' : 'fail',
        title: m.title,
        sub: [where, m.workspace.workDir].filter(Boolean).join(' · '),
        state: running > 0 ? t('common.runningCount', { count: String(running) }) : null,
        stateTone: 'run',
        time: null,
      };
    }
    if (m.kind === 'machine') {
      const r = m.runner;
      const names = (mentionWorkspacesQ.data ?? []).filter((w) => workspaceUsesRunner(w, r.id)).map((w) => w.name as string);
      const runs = names.length === 0
        ? t('common.noWorkspaces')
        : names.length === 1
          ? t('sessions.composerRefRuns', { name: names[0] })
          : t('sessions.composerRefRunsMore', { name: names[0], count: String(names.length - 1) });
      const os = OS_LABEL[machineOs(r) ?? ''];
      return {
        key: `machine:${m.id}`,
        shape: 'machine',
        group: t('sessions.composerMentionMachines'),
        tone: r.online ? 'ok' : 'fail',
        title: m.title,
        sub: [runs, os].filter(Boolean).join(' · '),
        state: t(r.online ? 'common.online' : 'common.offline'),
        time: r.online
          ? typeof r.maxConcurrent === 'number'
            ? t('sessions.composerRefSlots', { active: String(r.activeSessions ?? 0), total: String(r.maxConcurrent) })
            : null
          : rowTime(r.lastHeartbeatAt, now, t, resolved),
      };
    }
    const hit = m.hit;
    const [tone, state]: [RefMenuTone, string | null] =
      hit.waitingOn === 'PERSON'
        ? ['wait', t('sessions.ownerRequestWaitingOnYou')]
        : hit.lastTurnOutcome === 'FAILED'
          ? ['fail', t('common.statusFailed')]
          : hit.phase === 'RUNNING'
            ? ['run', t('common.running')]
            : ['idle', null];
    return {
      key: hit.id,
      shape: 'round',
      group: mentionGrouped ? t('sessions.title') : undefined,
      tone,
      title: hit.title,
      // A match on the branch says so, or nothing on the row explains why it is here.
      sub: hit.matchField === 'branch' && hit.snippet ? t('sessions.composerRefBranch', { branch: hit.snippet }) : (hit.agent?.name ?? ''),
      state,
      time: rowTime(hit.lastTurnAt ?? hit.listedAt ?? hit.createdAt, now, t, resolved),
    };
  });
  const refRows: RefMenuRow[] = refMatches.map((m) => ({
    key: `${m.kind}:${m.id}`,
    shape: 'square',
    tone: m.running ? 'run' : 'idle',
    title: m.title,
    sub:
      m.kind === 'task'
        ? t('sessions.composerRefTask')
        : [
            t(m.own ? 'sessions.composerRefOwnProject' : 'common.project'),
            m.counts ? t('sessions.composerRefTasksDone', { done: String(m.counts.done), total: String(m.counts.total) }) : null,
          ]
            .filter(Boolean)
            .join(' · '),
    state: m.running ? t('common.running') : null,
    time: m.at ? rowTime(m.at, now, t, resolved) : null,
  }));
  const pickRef = (m: { kind: 'project' | 'task'; id: string; title: string }): void => {
    const next = applyReferencePick(text, m.title, { kind: m.kind, id: m.id }, composerRefs);
    setText(next.text);
    setComposerRefs(next.refs);
    setRefDismissed(null);
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // A pasted page URL of this deployment naming a session, project or task becomes the same chip a
  // pick makes — half of all session references are pasted URLs. The URL goes in as pasted, and is
  // swapped for the chip once its title is read; if it cannot be read, the URL stays, and the server
  // still recognises it at delivery.
  const chipPastedUrl = (pasted: string): void => {
    const url = pasted.trim();
    if (/\s/.test(url)) return;
    const target = targetForPageURL(url, window.location.host);
    if (!target || (target.kind !== 'session' && target.kind !== 'project' && target.kind !== 'task')) return;
    const kind = target.kind;
    void api<LinkPreviewsResponse>('/link-previews', { method: 'POST', body: { refs: [target] } })
      .then((res) => {
        const title = previewTitle(res.previews[0])?.trim();
        if (!title) return;
        const id = publicId(target);
        setText((draft) => replacePastedUrl(draft, url, chipText(kind, title)));
        setComposerRefs((r) => ({ ...r, [title]: { kind, id } }));
      })
      .catch(() => undefined);
  };

  // Open the autocomplete from the `+` menu scoped to one asset kind: drop a `/` (prefixed
  // with a space when mid-message) so slashToken matches and the menu pops.
  const insertSlash = (scope: 'command' | 'skill'): void => {
    setSlashScope(scope);
    setText(openSlash);
    setSlashDismissed(null);
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // The draft is a `!cmd` shell command, not a message: onSend routes it raw to the runner,
  // bypassing the workspace. Mirrors that branch's condition exactly (it reads the trimmed text,
  // and a reply-to-question draft resolves an approval instead), so the composer only turns
  // red when the send really would be a shell turn.
  const shellMode = shellOffered && !replyTo && text.trim().startsWith('!');
  // ✦ Optimize (board docs/mocks/prompt-optimizer, frames 2–6).
  const optimizer = usePromptOptimizer({
    target: promptOptimizer,
    text,
    setText,
    taRef,
    shellMode,
    // A reply armed by a card's "Chat about this" is still a draft the owner writes, so ✦ stays (as on
    // macOS/iOS and Android): what Use puts in the box goes to the card's door like any typed reply.
    disabled: !!composerDisabled,
    resetKey: selectedId,
  });
  // The `+` menu "Shell" entry: prefix the draft with `!` so onSend routes it as a raw
  // shell command (run on the runner, bypassing claude). The user types the command after.
  // Files the drive picker returned go into the draft as chips (`#name`, like a `#` reference) that are sent as their
  // `/home/orbit/Drive/…` paths, so the box shows names and the agent gets paths (board 02-web frame 8).
  const insertDriveFiles = (files: { id: string; name: string; path: string }[]): void => {
    let refs = composerRefs;
    let chips = '';
    for (const file of files) {
      const taken = refs[file.name];
      const parent = file.path.split('/').slice(-2, -1)[0] ?? '';
      const token = taken && taken.path !== file.path ? `${parent}/${file.name}` : file.name;
      refs = { ...refs, [token]: { kind: 'drive', id: file.id, path: file.path } };
      chips += `${chipText('drive', token)} `;
    }
    setComposerRefs(refs);
    setText((draft) => `${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${chips}`);
    setDrivePickerOpen(false);
    setTimeout(() => taRef.current?.focus(), 0);
  };
  const insertShell = (): void => {
    setText((draft) => (draft.startsWith('!') ? draft : `!${draft}`));
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // The exact inverse: drop the `!` so the draft goes back to being a message for the workspace.
  // This is what the `❯` replacing the `+` does in shell mode — a mode you can enter needs a
  // way out that isn't "select the character and delete it". Leading whitespace goes too,
  // since shellMode reads the trimmed text (`  !ls` is shell mode just as much as `!ls`).
  const exitShell = (): void => {
    setText((draft) => draft.replace(/^\s*!/, ''));
    setTimeout(() => taRef.current?.focus(), 0);
  };
  // A touch screen has no Tab: two taps on the box take the suggestion, as on the iPhone. The second
  // tap is kept from the box, so it neither zooms the page nor drops the caret into the words it just
  // received. The first is held too while the box is not focused yet: the keyboard it would raise
  // lifts the page, and the second tap would land on the keyboard instead. A lone tap is handed on as
  // the box's focus once the double-tap window passes (a timer this short keeps the tap's user
  // activation, so the keyboard still comes up). A focused box keeps its first tap.
  const onComposerTouchEnd = (e: ReactTouchEvent<HTMLTextAreaElement>): void => {
    const touch = e.changedTouches[0];
    const last = lastComposerTap.current;
    if (!offeredSuggestion || !touch) {
      lastComposerTap.current = null;
      return;
    }
    const tap = { at: e.timeStamp, x: touch.clientX, y: touch.clientY };
    if (
      last &&
      tap.at - last.at <= DOUBLE_TAP_MS &&
      Math.hypot(tap.x - last.x, tap.y - last.y) <= DOUBLE_TAP_SLOP_PX
    ) {
      window.clearTimeout(last.held);
      lastComposerTap.current = null;
      e.preventDefault();
      acceptSuggestion();
      return;
    }
    const box = e.currentTarget;
    let held: number | undefined;
    if (document.activeElement !== box) {
      e.preventDefault();
      held = window.setTimeout(() => box.focus(), DOUBLE_TAP_MS);
    }
    lastComposerTap.current = { ...tap, held };
  };

  return (
    <div
      ref={boxRef}
      className={shellMode ? 'composer-box composer-box-shell' : 'composer-box'}
      onDragOver={isAssistant ? (e) => {
        if (Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
          e.preventDefault();
          e.dataTransfer.dropEffect = composerDisabled ? 'none' : 'copy';
        }
      } : undefined}
      onDrop={isAssistant ? (e) => {
        if (e.dataTransfer?.files?.length || Array.from(e.dataTransfer?.types ?? []).includes('Files')) {
          e.preventDefault();
          if (!composerDisabled) Array.from(e.dataTransfer.files ?? []).forEach((f) => void addImage(f));
        }
      } : undefined}
    >
      {optimizer.card}
      {/* Drag to set an explicit height (overrides auto-grow); double-click to reset.
          Only shown once the box has hit its auto-grow cap or the user set a manual
          height — an empty/short composer has nothing worth resizing. */}
      {(composerHeight != null || composerCapped) && (
        <Tooltip content={t('sessions.composerResizeTip')} delay={TEXT_TOOLTIP_DELAY_MS}>
          <div
            className="composer-resize-handle"
            onMouseDown={startComposerResize}
            onDoubleClick={() => setComposerHeight(null)}
            aria-label={t('sessions.composerResizeTip')}
          />
        </Tooltip>
      )}
      {showSlash && (
        <div className="composer-slash-menu" role="listbox">
          {slashMatches.map((it, i) => (
            <div
              key={`${it.type}:${it.name}`}
              role="option"
              aria-selected={i === slashIdx}
              className={`composer-slash-item${i === slashIdx ? ' is-active' : ''}`}
              // mousedown (not click) + preventDefault keeps focus in the textarea.
              onMouseDown={(e) => {
                e.preventDefault();
                pickSlash(it.name);
              }}
              onMouseEnter={() => setSlashIndex(i)}
            >
              <span className="composer-slash-name">/{it.name}</span>
              <span className="composer-slash-type">
                {t(it.type === 'skill' ? 'sessions.composerSlashSkill' : it.type === 'local' ? 'sessions.composerSlashLocal' : 'sessions.composerSlashCommand')}
              </span>
              {it.workspaceId && <span className="composer-slash-type">{t('sessions.composerSlashProject')}</span>}
              {it.description && <span className="composer-slash-desc">{it.description}</span>}
            </div>
          ))}
        </div>
      )}
      {showRef && (
        <ComposerRefMenu
          heading={t(refToken?.trim() ? 'sessions.composerRefProjectsAndTasks' : 'common.navProjects')}
          query={refToken ?? ''}
          rows={refRows}
          activeIndex={refIdx}
          loading={refProjectsQ.isLoading || refTasksPending}
          left={menuLeft}
          hint={t('sessions.composerRefPasteHint')}
          onPick={(i) => pickRef(refMatches[i])}
          onHover={setRefIndex}
        />
      )}
      {showMention && (
        <ComposerRefMenu
          heading={
            mentionGrouped
              ? t('sessions.composerMentionMatching', { query: mentionToken?.trim() ?? '' })
              : t(mentionToken?.trim() ? 'sessions.title' : 'sessions.listRecentSessions')
          }
          query={mentionToken ?? ''}
          rows={mentionRows}
          activeIndex={mentionIdx}
          loading={mentionSearchQ.isLoading}
          left={menuLeft}
          hint={t(mentionToken?.trim() ? 'sessions.composerMentionPasteHint' : 'sessions.composerMentionTypeHint')}
          onPick={(i) => pickMention(mentionMatches[i])}
          onHover={setMentionIndex}
        />
      )}
      {/* Hidden picker the `Image` menu item triggers; we upload via addImage
          ourselves and reset value so re-picking the same file fires onChange again. */}
      {!isAssistant && (
      <input
        ref={imageInputRef}
        type="file"
        accept="image/png,image/jpeg,image/webp,image/gif"
        multiple
        hidden
        onChange={(e) => {
          Array.from(e.target.files ?? []).forEach((f) => void addImage(f));
          e.target.value = '';
        }}
      />
      )}
      {/* Hidden picker for the `File` menu item — any type (the runner routes by
          MIME: images/PDFs inline, everything else into the worktree). Same upload path.
          Not drawn in the guest role (D1: images only) or the assistant role. */}
      {!isGuest && !isAssistant && (
      <input
        ref={fileInputRef}
        type="file"
        multiple
        hidden
        onChange={(e) => {
          Array.from(e.target.files ?? []).forEach((f) => void addImage(f));
          e.target.value = '';
        }}
      />
      )}
      {/* Staged attachments sit inside the card, above the text they go out with, so a
          screenshot reads as part of the message you're about to send — not as one more strip
          of the band above, separated from the text by the watch, tray and branch bars. */}
      {(attachmentsBefore || images.length > 0) && (
        <div className="composer-attachments">
          {attachmentsBefore}
          {images.map((im) =>
            // An image picked here draws from its local object URL (instant); one handed back out
            // of a sent message has no blob and draws from the bytes the control plane holds.
            im.previewUrl || (im.id && im.mime.startsWith('image/')) ? (
              <span key={im.uid} className="composer-pill composer-attach">
                {im.previewUrl ? (
                  <Image
                    className="composer-attach-thumb"
                    src={im.previewUrl}
                    alt=""
                    // The thumbnail is the button that opens the picture in the viewer, named by its file; the
                    // picture itself stays decorative (`alt=""`).
                    label={im.name || t('sessions.composerPreviewImage')}
                    cover={<EyeOutlined className="composer-attach-eye" />}
                  />
                ) : (
                  <AttachmentImage id={im.id as string} variant="chip" />
                )}
                {im.status === 'uploading' && (
                  <span className="composer-attach-spin">
                    <LoadingOutlined spin />
                  </span>
                )}
                <button
                  type="button"
                  className="composer-attach-remove"
                  onClick={() => removeImage(im.uid)}
                  aria-label={t('sessions.composerRemoveImage')}
                >
                  <CloseOutlined />
                </button>
              </span>
            ) : (
              <ComposerFileChip
                key={im.uid}
                file={im.file}
                name={im.name}
                mime={im.mime}
                size={im.size === undefined ? undefined : fmtBytes(im.size)}
                uploading={im.status === 'uploading'}
                onRemove={() => removeImage(im.uid)}
              />
            ),
          )}
        </div>
      )}
      <div
        className="composer-field"
        style={{ '--composer-tag-reserve': `${translationTagWidth}px` } as CSSProperties}
      >
      {/* Behind the input, drawing its text and chips. Same characters, same metrics — see the
          `.composer-field` block in index.css for why that is not negotiable (the textarea text is transparent). */}
      <ComposerMirror text={text} refs={composerRefs} scrollTop={composerScroll} anchorAt={menuAnchorAt} />
      <Textarea
        ref={taRef}
        onFocus={onAssistantFocus}
        onSelect={onAssistantSelectionChange ? (e) => onAssistantSelectionChange({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd, direction: e.currentTarget.selectionDirection }) : undefined}
        onKeyUp={onAssistantSelectionChange ? (e) => onAssistantSelectionChange({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd, direction: e.currentTarget.selectionDirection }) : undefined}
        onMouseUp={onAssistantSelectionChange ? (e) => onAssistantSelectionChange({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd, direction: e.currentTarget.selectionDirection }) : undefined}
        onScroll={(e) => setComposerScroll(e.currentTarget.scrollTop)}
        onTouchEnd={onComposerTouchEnd}
        className={shellMode ? 'composer-shell' : undefined}
        variant="borderless"
        // Auto-grow up to 12 rows, then scroll — unless the user has dragged the handle to
        // a fixed height, which takes over (autoSize off + explicit height).
        autoSize={composerHeight == null ? { minRows: 1, maxRows: 12 } : false}
        style={composerHeight == null ? undefined : { height: composerHeight }}
        // Hard-cap input length: an oversized prompt freezes the composer (autoSize
        // remeasures the whole value on every keystroke) and the transcript. Pasting past
        // the cap truncates; very large content should go through File instead.
        maxLength={maxLength}
        aria-label={isAssistant ? composerPlaceholder : undefined}
        placeholder={offeredSuggestion ? '' : composerPlaceholder}
        measureKey={measureOnPlaceholder ? composerPlaceholder : undefined}
        aria-describedby={offeredSuggestion ? suggestionHintId : optimizer.tabOptimizes ? optimizeHintId : undefined}
        value={text}
        disabled={composerDisabled}
        // Typing exits history recall: the next Up starts fresh from this draft.
        onChange={(e) => {
          const raw = e.target.value;
          setText(isAssistant && raw.length > maxLength ? raw.slice(0, maxLength) : raw);
          onAssistantSelectionChange?.({ start: e.currentTarget.selectionStart, end: e.currentTarget.selectionEnd, direction: e.currentTarget.selectionDirection });
          if (histIdx !== -1) setHistIdx(-1);
        }}
        // Paste a file straight from the clipboard — a screenshot, or a file copied in the
        // OS file manager (best-effort: only where the browser exposes it as a clipboard
        // file). Only swallow the paste when it carries files, so pasting text is untouched.
        onPaste={(e) => {
          // A pasted session, project or task link becomes its chip once its title is read (owner role only).
          const pastedText = typeof e.clipboardData?.getData === 'function' ? e.clipboardData.getData('text/plain') : '';
          if (!isGuest && !isAssistant && pastedText) chipPastedUrl(pastedText);
          const files = Array.from(e.clipboardData?.items ?? [])
            .filter((it) => it.kind === 'file')
            .map((it) => it.getAsFile())
            .filter((f): f is File => !!f);
          if (files.length) {
            e.preventDefault();
            // addImage refuses with a toast where attaching is not possible, rather than the paste vanishing.
            files.forEach((f) => void addImage(f));
          }
        }}
        // One keydown handler: drive the menu while open, else Up/Down recall
        // history (when it doesn't fight cursor movement), Enter=send / Shift+Enter=newline.
        onKeyDown={(e) => {
          if (isAssistant && (e.nativeEvent.isComposing || e.keyCode === 229)) return;
          // One keystroke takes a whole chip: Backspace at (or just after) its end, Delete at its start.
          // Through the browser's own delete command, so ⌘Z puts the chip back as it was.
          if ((e.key === 'Backspace' || e.key === 'Delete') && !e.nativeEvent.isComposing && !e.altKey && !e.metaKey && !e.ctrlKey) {
            const area = e.currentTarget;
            const range =
              area.selectionStart === area.selectionEnd
                ? chipDeletionRange(text, composerRefs, area.selectionStart, e.key)
                : null;
            if (range) {
              e.preventDefault();
              area.setSelectionRange(range.start, range.end);
              if (!document.execCommand?.('delete')) {
                setText(text.slice(0, range.start) + text.slice(range.end));
                setTimeout(() => area.setSelectionRange(range.start, range.start), 0);
              }
              return;
            }
          }
          if (showRef && !e.nativeEvent.isComposing && (refMatches.length > 0 || e.key === 'Escape')) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setRefIndex((i) => (i + 1) % refMatches.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setRefIndex((i) => (i - 1 + refMatches.length) % refMatches.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pickRef(refMatches[refIdx]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setRefDismissed(refToken);
              return;
            }
          }
          if (showMention && !e.nativeEvent.isComposing && (mentionMatches.length > 0 || e.key === 'Escape')) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setMentionIndex((i) => (i + 1) % mentionMatches.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setMentionIndex((i) => (i - 1 + mentionMatches.length) % mentionMatches.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pickMention(mentionMatches[mentionIdx]);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setMentionDismissed(mentionToken);
              return;
            }
          }
          if (showSlash && !e.nativeEvent.isComposing) {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setSlashIndex((i) => (i + 1) % slashMatches.length);
              return;
            }
            if (e.key === 'ArrowUp') {
              e.preventDefault();
              setSlashIndex((i) => (i - 1 + slashMatches.length) % slashMatches.length);
              return;
            }
            if (e.key === 'Enter' || e.key === 'Tab') {
              e.preventDefault();
              pickSlash(slashMatches[slashIdx].name);
              return;
            }
            if (e.key === 'Escape') {
              e.preventDefault();
              setSlashDismissed(slashToken);
              return;
            }
          }
          if (optimizer.onKeyDown(e)) return;
          if (isGuest && e.key === 'Escape' && replyTo && onCancelReply && !e.nativeEvent.isComposing) {
            e.preventDefault();
            onCancelReply();
            return;
          }
          // Esc with nothing above left to dismiss lets go of the box. The draft stays; a second
          // Esc, now outside the box, reaches the page's own Esc (a side panel's close, say).
          if (
            e.key === 'Escape' &&
            !e.shiftKey &&
            !e.altKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            e.currentTarget.blur();
            return;
          }
          // Tab takes the offered suggestion. An open menu above has already had the key, and
          // with no suggestion on offer Tab moves focus as it always has.
          if (
            e.key === 'Tab' &&
            offeredSuggestion &&
            !e.shiftKey &&
            !e.altKey &&
            !e.ctrlKey &&
            !e.metaKey &&
            !e.nativeEvent.isComposing
          ) {
            e.preventDefault();
            acceptSuggestion();
            return;
          }
          // Shell-style history recall. Up only fires on the first line and Down on
          // the last line (with no text selected), so navigating within a multi-line
          // draft still moves the caret normally. After recall the caret is parked at
          // the start (Up) / end (Down) so a repeat keeps stepping through history.
          if (
            (e.key === 'ArrowUp' || e.key === 'ArrowDown') &&
            !e.nativeEvent.isComposing &&
            !e.metaKey &&
            !e.ctrlKey &&
            !e.altKey &&
            !e.shiftKey
          ) {
            const ta = e.currentTarget;
            const noSelection = ta.selectionStart === ta.selectionEnd;
            const onFirstLine = !ta.value.slice(0, ta.selectionStart).includes('\n');
            const onLastLine = !ta.value.slice(ta.selectionEnd).includes('\n');
            const setCaret = (pos: number): void => {
              // setText re-renders the textarea; restore the caret on the next tick.
              setTimeout(() => {
                ta.selectionStart = ta.selectionEnd = pos;
              }, 0);
            };
            if (e.key === 'ArrowUp' && noSelection && onFirstLine) {
              const list = recallHistory ? recallHistory() : loadHistory(selectedId);
              if (list.length) {
                e.preventDefault();
                if (histIdx === -1) setHistDraft(text);
                const idx = histIdx === -1 ? list.length - 1 : Math.max(0, histIdx - 1);
                setHistIdx(idx);
                setText(list[idx]);
                setCaret(0);
                return;
              }
            }
            if (e.key === 'ArrowDown' && noSelection && onLastLine && histIdx !== -1) {
              e.preventDefault();
              const list = recallHistory ? recallHistory() : loadHistory(selectedId);
              if (histIdx < list.length - 1) {
                const idx = histIdx + 1;
                setHistIdx(idx);
                setText(list[idx]);
                setCaret(list[idx].length);
              } else {
                setHistIdx(-1);
                setText(histDraft);
                setCaret(histDraft.length);
              }
              return;
            }
          }
          if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
            e.preventDefault();
            // An Enter with something to send is the send's alone. The send empties the box
            // before the key reaches the window, where a waiting card answers Enter on an
            // empty field (CardHotkey) — so the same press also started a project. An Enter on
            // an empty box still goes on to the card.
            //
            // While a reply is armed the keys are this composer's, empty or not: the box is
            // where that sentence is typed, and what the press would otherwise reach is either
            // another card's door — on the chord, a READY candidate merges main
            // (`ProjectPromotionCard`) — or the arming card's own, pressed from a box the
            // reader is still composing in (the settlement card's Start the project, the
            // confirmation card's Confirm done).
            if (text.trim() || images.length > 0 || replyTo) e.stopPropagation();
            // ⌥Enter sends it the other way while a turn runs: queued for the next turn instead
            // of into this one (decided 2026-10-16, docs/mocks/steer-tray).
            pressSend(e.altKey ? 'NEXT_TURN' : undefined);
          }
        }}
      />
      {offeredSuggestion && (
        <div className="composer-suggestion">
          {/* Drawn for the eye; a screen reader hears the box's description below instead. */}
          <Tooltip content={offeredSuggestion} truncatedOnly align="start">
            <span className="composer-suggestion-text" aria-hidden="true">
              {offeredSuggestion}
            </span>
          </Tooltip>
          {/* The grey line itself says how to take it, and there is no button to see: Tab with a
              keyboard, a double-tap on the box on a touch screen. Which shows is CSS's call. Drawn in
              docs/mocks/prompt-suggestions-web-tab and docs/mocks/prompt-suggestion-double-tap. */}
          <kbd className="composer-suggestion-key" aria-hidden="true">
            Tab
          </kbd>
          <span className="composer-suggestion-tap" aria-hidden="true">
            {t('sessions.composerSuggestionDoubleTap')}
          </span>
          {/* For a screen reader on a touch screen, whose own double-tap is "activate": hidden
              from the eye there, and gone with a keyboard, which has Tab. */}
          <Tooltip content={t('sessions.composerSuggestionUseThis')} align="end">
            <button
              type="button"
              className="composer-suggestion-use"
              // Fill without blurring the box first: the click's focus change would land the
              // caret somewhere before the text arrives.
              onMouseDown={(e) => e.preventDefault()}
              onClick={acceptSuggestion}
              aria-label={t('sessions.composerSuggestionUseNamed', { text: offeredSuggestion })}
            >
              {t('sessions.composerSuggestionUse')}
            </button>
          </Tooltip>
          <span id={suggestionHintId} className="sr-only">
            {t('sessions.composerSuggestionReply', { text: offeredSuggestion })}
            <span className="composer-suggestion-tab-hint"> {t('sessions.composerSuggestionTab')}</span>
          </span>
        </div>
      )}
      {/* The box's description while Tab optimizes; a touch screen, with no Tab, hears nothing. */}
      {optimizer.tabOptimizes && (
        <span id={optimizeHintId} className="sr-only">
          <span className="composer-suggestion-tab-hint">{t('sessions.optimizerTabHint')}</span>
        </span>
      )}
      {/* Settings › Translation is on (6A): what is typed here is translated into the agent language
          when it is sent, never while it is typed. Drawn on the empty box's first line, at its right
          edge, as the Apple clients draw it; tapping focuses the box instead of jumping away, and
          holding opens the setting. */}
      {showsTranslationTag && (
        <button
          ref={translationTagRef}
          type="button"
          className={`composer-translation-tag${translationUnavailable ? ' is-unavailable' : ''}`}
          title={
            translationUnavailable
              ? t('sessions.translationTagUnavailableHint', { tag: translationTagText })
              : t('sessions.translationTagTitle')
          }
          onClick={() => {
            if (translationTagHold.current?.fired) {
              translationTagHold.current = null;
              return;
            }
            taRef.current?.focus();
          }}
          onPointerDown={(e) => {
            if (e.pointerType === 'mouse' && e.button !== 0) return;
            releaseTranslationTagHold();
            const hold = {
              fired: false,
              timer: setTimeout(() => {
                hold.fired = true;
                openTranslationSettings();
              }, TRANSLATION_TAG_HOLD_MS),
            };
            translationTagHold.current = hold;
          }}
          onPointerUp={releaseTranslationTagHold}
          onPointerLeave={releaseTranslationTagHold}
          onPointerCancel={releaseTranslationTagHold}
          onContextMenu={(e) => e.preventDefault()}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              openTranslationSettings();
            }
          }}
        >
          {translationTagText}
        </button>
      )}
      </div>
      <div className="composer-toolbar">
        {isAssistant ? (
          <Tooltip content={props.readOnlyLine} truncatedOnly align="start">
            <span className="composer-guest-limits help-ask-readonly">{props.readOnlyLine}</span>
          </Tooltip>
        ) : isGuest ? (
          <>
            <Tooltip content={t('sessions.composerAttachImage')}>
              <Button
                className="composer-attach-btn"
                variant="text"
                icon={<PictureOutlined />}
                onClick={() => imageInputRef.current?.click()}
                disabled={composerDisabled}
                aria-label={t('sessions.composerAttachImage')}
              />
            </Tooltip>
            <Tooltip content={props.guestLimitsLine} truncatedOnly align="start">
              <span className="composer-guest-limits">{props.guestLimitsLine}</span>
            </Tooltip>
          </>
        ) : (
        <>
        {/* In shell mode this stops being a menu: the `❯` below is a button on its own that leaves
            shell mode, instead of opening the attachment menu. Nothing in that menu applies to a
            raw command anyway — and a mode you can enter needs a visible way out. */}
        {shellMode ? (
          <Tooltip content={t('sessions.composerLeaveShell')}>
            <Button
              className="composer-attach-btn composer-shell-btn"
              variant="text"
              onClick={exitShell}
              disabled={composerDisabled}
              aria-label={t('sessions.composerLeaveShell')}
            >
              ❯
            </Button>
          </Tooltip>
        ) : (
        <Menu
          side="top"
          align="start"
          disabled={composerDisabled}
          // On a phone it takes the native menu's density (`variant="attachment"`, ui/Floating.css).
          variant="attachment"
          popupClassName="composer-attach-menu"
          // Written in the order it is DRAWN, top to bottom. This menu opens upward, so the
          // array's last entry is the one beside the `+` — while the native menu
          // (ComposerView.swift `addMenu`) hands its items to the system with the first one
          // nearest the button and gets them back reversed. Hence the native source reads
          // Command…Drive and this reads Drive…Command: both clients put Command under the
          // thumb and Drive at the far end, and a divider between the two groups. Pinned by
          // WorkspaceView.composerMenu.test.tsx, drawn in
          // docs/mocks/composer-attach-menu-phone.html.
          items={[
              // The account's Drive, then this device's File and Image.
              ...(driveEnabled
                ? [
                    {
                      key: 'drive',
                      icon: <FolderOpenOutlined />,
                      label: t('sessions.composerMenuDrive'),
                      onSelect: () => setTimeout(() => setDrivePickerOpen(true), 0),
                    },
                  ]
                : []),
              {
                key: 'file',
                icon: <PaperClipOutlined />,
                label: t('sessions.composerMenuFile'),
                onSelect: () => fileInputRef.current?.click(),
              },
              {
                key: 'image',
                icon: <PictureOutlined />,
                // Offered unconditionally: a state the upload can't work in says so on pick,
                // rather than greying the item out.
                label: t('sessions.composerMenuImage'),
                onSelect: () => imageInputRef.current?.click(),
              },
              { key: 'divider', type: 'separator' },
              {
                key: 'shell',
                // The terminal box, as native Shell draws it — not `ConsoleSqlOutlined`, whose
                // SQL monitor appeared in neither client.
                icon: <CodeOutlined />,
                // Works on a live session, a brand-new draft (sent as the first turn), and
                // an ended-but-resumable session (sent as the revive turn — the runner
                // --resumes claude, runs the command, and buffers its output for the next
                // message). Only an unresumable ended session blocks it (never started, or
                // its runner is offline) — there's no claude context to wake.
                label: t(shellUnavailable ? 'sessions.composerMenuShellUnavailable' : 'sessions.composerMenuShell'),
                disabled: shellUnavailable,
                onSelect: insertShell,
              },
              {
                key: 'skill',
                icon: <ThunderboltOutlined />,
                label: t('sessions.composerMenuSkill'),
                disabled: !runner.online || !slashItems.some((it) => it.type === 'skill'),
                onSelect: () => insertSlash('skill'),
              },
              {
                key: 'command',
                icon: <SlashCommandIcon />,
                label: t('sessions.composerMenuCommand'),
                disabled: !runner.online || !slashItems.some((it) => it.type === 'command'),
                onSelect: () => insertSlash('command'),
              },
            ]}
          trigger={
            <Button
              className="composer-attach-btn"
              variant="text"
              icon={<PlusOutlined />}
              disabled={composerDisabled}
              aria-label={t('sessions.composerAddAttachment')}
            />
          }
        />
        )}
        {!shellMode && driveEnabled && (
          <Popover
            side="top"
            align="start"
            arrow={false}
            title={null}
            open={drivePickerOpen}
            onOpenChange={setDrivePickerOpen}
            disabled={composerDisabled}
            popupClassName="drive-picker-popover"
            // No chip of its own: the picker opens from the `+` menu's Drive, and this
            // zero-width, unfocusable button only anchors it beside the `+`.
            trigger={<button type="button" className="composer-drive-anchor" tabIndex={-1} aria-hidden="true" />}
          >
            <DriveFilePicker projectFolder={projectFolder} onClose={() => setDrivePickerOpen(false)} onPick={insertDriveFiles} />
          </Popover>
        )}
        {/* The workspace is only a Select when it can actually be picked (new, unlocked
            session); once read-only it shows as a static pill left of Model below. */}
        {!workspaceReadOnly && (
          <span className="composer-pill composer-pill-workspace">
            <Select
              size="small"
              variant="borderless"
              showArrow={false}
              value={shownWorkspaceId ?? null}
              onValueChange={(v) => setWorkspaceId(v ?? undefined)}
              options={workspacesForRunner.map((a) => ({ value: a.id, label: a.name }))}
              placeholder={t('sessions.pickerEffortDefault')}
              disabled={live || !!lockedWorkspaceId}
              matchTriggerWidth={false}
            />
          </span>
        )}
        {/* Mode: the mode the engine actually runs in, as the server recorded it, and the gap from the
            intent the menu's check stays on (docs/mocks/permission-mode-actual, A1 and C1). The reason
            for a gap is said on hover and at the head of the menu. */}
        <Tooltip content={capsule.reason ? `${capsule.reason.lead} ${capsule.reason.rest}` : null} popupClassName="composer-mode-tip">
        <span className="composer-pill">
          <Select
            size="small"
            variant="borderless"
            showArrow={false}
            value={shownMode}
            renderValue={() => <ModeCapsuleValue capsule={{ ...capsule, mode: permissionModeLabel(capsule.mode, t) }} />}
            renderOption={(option) => <ModeOptionLabel label={option.label} />}
            header={capsule.reason ? <ModeReason reason={capsule.reason} /> : undefined}
            popupClassName="composer-mode-popup"
            onValueChange={(v) => {
              if (v === null) return;
              if (live) {
                configMut.mutate({ permissionMode: MODE_TO_PERMISSION[v] });
              } else {
                onDraftMode(v);
              }
            }}
            options={MODE_OPTIONS.map((m) => {
              // A mode this ENGINE cannot honor is still offered, and never disabled: it is the
              // user's stored intent, and it starts being enforced the moment the session moves
              // to an engine that can — it just must not read as a guarantee it isn't, so the
              // option carries the caveat. The wording comes from the shared table rather than
              // being rebuilt here: a picker that re-derives it is a picker that can contradict
              // what dispatch will do.
              //
              // A mode this RUNNER cannot run is the one exception, and disabled rather than
              // annotated, because the premise above does not hold for it: a session cannot move
              // to another machine, so Bypass on a root runner is not a mode awaiting its moment
              // — claude exits during startup and the session never produces anything. Disabled
              // and not hidden, so the reason is visible instead of the option silently missing.
              //
              // A mode the RUNTIME refuses outright (DeepSeek Harness outside Default, Auto and
              // Don't Ask) is disabled for the same reason: the server rejects the session rather
              // than run it as something else, so it is not an intent that can wait.
              const semantics = permissionSemanticsFor?.(m);
              const runnable =
                permissionModeAvailableOnRunner(MODE_TO_PERMISSION[m], runner.runsAsRoot) &&
                permissionModeSupported(MODE_TO_PERMISSION[m], shownEngine);
              // Auto on a model with no Auto names the model and what the session does instead (C1).
              const shortNote = m === 'Auto' && autoModeNote ? autoModeNote : permissionNote(semantics?.shortNote, t);
              const name = permissionModeLabel(MODE_TO_PERMISSION[m], t);
              return {
                value: m,
                label: shortNote ? `${name} — ${shortNote}` : name,
                disabled: !runnable,
              };
            })}
            disabled={!configEditable}
            matchTriggerWidth={false}
          />
        </span>
        </Tooltip>
        {owner?.machinePicker}
        {owner?.audiencePicker}
        <span className="composer-pill-spacer" />
        {/* Provider, model, effort and — on a model with a fast lane — speed are one control, the
            way a reference composer writes "model · effort" as one button: the model in the
            label's colour, the effort after it in the secondary one. The menu behind it
            (`modelMenuItems`) keeps each field's own rules. */}
          <span className="composer-pill composer-model-pill">
            {noModel ? (
              <button type="button" className="composer-model-chip is-no-model" onClick={onConnectModel}>
                <span className="composer-model-name">{t('settings.modelRoutingNoModel')}</span>
              </button>
            ) : (
            <Menu
              side="top"
              align="end"
              disabled={!configEditable}
              open={modelMenuOpen}
              onOpenChange={(open) => {
                setModelMenuOpen(open);
                if (!open) setProviderMenuOpen(false);
              }}
              // Rows that open a level down open on hover where the pointer can hover, the way
              // the browser's own menus do — and on a tap where it cannot, because a phone has
              // no hover to give: one row, two gestures, decided by the pointer.
              // They open to the right — and on a phone, where the control sits near the
              // right edge, there is no right: shift the level back inside the screen rather
              // than let it hang off the edge (and widen the page with it).
              submenuOverflow="slide"
              popupClassName="composer-model-menu"
              items={modelMenuItems}
              trigger={
                <button
                  type="button"
                  className={`composer-model-chip${smartRoute ? ' is-smart' : ''}${freeTrialLabel ? ' is-free-trial' : ''}${shownProvider === ORBIT_MODELS_PROVIDER ? ' is-orbit-model' : ''}${
                    shownModelLabel === NO_MODELS_CONFIGURED ? ' is-key-no-models' : ''
                  }`}
                  disabled={!configEditable}
                  aria-label={freeTrialLabel
                    ? t('sessions.pickerModelNamed', { model: freeTrialLabel })
                    : `${t('sessions.pickerModelEffort', { model: modelText, effort: shownEffortLabel })}${
                        smartRoute ? t('sessions.pickerPickedBySmart') : ''
                      }`}
                >
                  {smartRoute && (
                    <span className="composer-model-spark" aria-hidden="true">
                      ✦
                    </span>
                  )}
                  <span className="composer-model-name">{freeTrialLabel ?? (shownModelLabel === NO_MODELS_CONFIGURED ? `⚠ ${modelText}` : modelText)}</span>
                  {/* Auto on Cursor CLI has no effort to name; a Cursor model names its context and fast
                      lane after it ("Claude Opus 5.5 High · 1M · Fast", board Web 5 ⑤). A free trial names
                      only its model and that it is a trial. */}
                  {!cursorAuto && !freeTrialLabel && (
                    <span className="composer-model-effort">
                      {fastModeUsable && shownFastMode
                        ? `${shownEffortLabel} · ${t('sessions.pickerFast')}`
                        : [shownEffortLabel, ...cursorChipSettings(cursorSettings)].join(' · ')}
                    </span>
                  )}
                </button>
              }
            />
            )}
          </span>
        {shownPool && shownPoolAccount && (
          <Tooltip content={poolAccountHelp(shownPool, shownPoolAccount, t)}>
            <span className="composer-pill composer-account" data-pool-account={shownPoolAccount.member.id}>
              <span className="composer-account-name">{shownPoolAccount.member.label}</span>
            </span>
          </Tooltip>
        )}
        {shownPlanUsage && (
          <PlanUsageIndicator
            usage={shownPlanUsage}
            // The pill's number is the quota the model the control names spends, not another model's.
            model={shownModel}
            account={planUsageAccount}
            others={planUsageOthers}
            reset={planUsageReset}
          />
        )}
        {/* Context stays visible even before the first turn reports tokens — a New Session reads
            "—". Rightmost pill, to the right of plan usage. */}
        {!(shownEngine === AgentProvider.OPENCODE && shownModel === '') && (
          <ContextWindowIndicator
            tokens={contextTokens}
            reportedWindow={reportedContextWindow}
            model={shownModel}
            provider={shownProvider}
            modelCatalog={runner.modelCatalog}
            configured={configuredProviders}
            unavailable={shownEngine === AgentProvider.CURSOR ? cursorContextUnavailable(t) : undefined}
            actions={contextActions}
          />
        )}
        </>
        )}
        {/* A 32px icon like `+` and Send, there whenever the optimizer is on and only disabled with
            nothing to optimize: a button that came and went with the draft moved every control to
            its left. Busy, the spinner takes the same slot. */}
        {optimizer.buttonShown && (
          <Tooltip content={optimizer.busy ? t('sessions.optimizerOptimizingCancel') : t('sessions.optimizerOptimizeDraftKeys', { shortcut: OPTIMIZE_SHORTCUT })}>
            <button
              type="button"
              className="composer-optimize"
              onClick={optimizer.press}
              disabled={!optimizer.buttonEnabled}
              aria-label={t(optimizer.busy ? 'sessions.optimizerOptimizingCancel' : 'sessions.optimizerOptimizeDraft')}
            >
              {optimizer.busy ? (
                <span className="composer-optimize-spin" aria-hidden="true" />
              ) : (
                <span aria-hidden="true">✦</span>
              )}
            </button>
          </Tooltip>
        )}
        {showStop ? (
          <Button
            className="composer-send"
            variant="primary"
            icon={<StopSquareIcon />}
            onClick={onStop}
            disabled={stopping}
            loading={stopping}
            aria-label={t('sessions.composerStop')}
          />
        ) : (
          <span className="composer-send-hold">
            <Tooltip content={queueOffered ? t('sessions.composerSendTip', { shortcut: `${IS_MAC ? '⌥' : 'Alt+'}Enter` }) : undefined}>
              <Button
                className="composer-send"
                variant="primary"
                icon={<ArrowUpOutlined />}
                disabled={!canSend || !!heldSend}
                loading={sending || !!heldSend}
                onClick={() => {
                  // The press that opened the offer is not a send as well.
                  if (sendHold.current?.fired) {
                    sendHold.current = null;
                    return;
                  }
                  pressSend();
                }}
                onPointerDown={() => {
                  sendHold.current = null;
                  if (!queueOffered || !canSend) return;
                  const hold = {
                    fired: false,
                    timer: setTimeout(() => {
                      hold.fired = true;
                      setQueueOffer(true);
                    }, QUEUE_OFFER_HOLD_MS),
                  };
                  sendHold.current = hold;
                }}
                onPointerUp={releaseSendHold}
                onPointerLeave={releaseSendHold}
                onPointerCancel={releaseSendHold}
                onContextMenu={(e) => {
                  if (queueOffered) e.preventDefault();
                }}
                aria-label={t(defaultSendIntent === 'CURRENT_WORK' ? 'sessions.composerAddToCurrentWork' : 'sessions.composerSend')}
              />
            </Tooltip>
            {queueOffer && (
              <div ref={queueOfferRef} className="composer-queue-offer" role="menu" aria-label={t('sessions.composerSend')}>
                <button
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setQueueOffer(false);
                    pressSend('NEXT_TURN');
                  }}
                >
                  {t('sessions.trayQueueForNextTurn')}
                </button>
              </div>
            )}
          </span>
        )}
      </div>
    </div>
  );
}

/**
 * What the composer's `/` menu offers (`SessionComposer`): Orbit's own local commands, then — on an engine with a
 * runner slash registry — the runner's commands and skills for that engine, host-level ones and the composer's
 * workspace's own.
 */
export function composerSlashItems(
  commands: Runner['commands'],
  skills: Runner['skills'],
  codexComposer: boolean,
  shownEngine: AgentProvider,
  composerWorkspaceId: string | undefined,
): ComposerSlashItem[] {
  return [
    ...LOCAL_SLASH_ITEMS,
    ...(codexComposer ? [] : [
      ...(commands ?? []).map((c) => ({
        name: c.name,
        description: c.description,
        type: 'command' as const,
        provider: c.provider,
        workspaceId: c.agentId,
        builtin: c.builtin,
      })),
      ...(skills ?? []).map((s) => ({
        name: s.name,
        description: s.description,
        type: 'skill' as const,
        provider: s.provider,
        workspaceId: s.agentId,
        builtin: s.builtin,
      })),
    ].filter(
      (it) =>
        slashAssetMatchesEngine(it.provider, shownEngine) &&
        (!it.workspaceId || it.workspaceId === composerWorkspaceId),
    )),
  ];
}

/**
 * The model chip's menu (`SessionComposer`): the engine it runs on as its title, the provider's models and Effort — and,
 * where they apply, the Provider row and its accounts above them, a Cursor model's own settings and Speed below, and a
 * task run's smart-selection note. Every pick is the caller's: the session page's moves a draft, a live session or an
 * ended one (`pickModel`, `pickEffort`, …); the wiki chat panel's a new chat, or the chat's session.
 */
/** Why the free-model trial is not offered that also means OpenCode's free models cannot run on that machine: Orbit
 *  Cloud while its switch is off, or no working OpenCode. The reasons about the owner (a sign-in, a key, a pool, a
 *  workspace credential) mean a real model, beside which the free ones still run. */
const FREE_MODELS_CANT_RUN: ReadonlySet<string> = new Set(['MANAGED_RUNNER', 'OPENCODE_NOT_INSTALLED', 'OPENCODE_INSTALLATION_ERROR']);

/** Whether a model menu offers only OpenCode's free models: its heading then says so, and a link to connect a model
 *  of one's own ends them. */
const freeModelsOnly = (options: ReadonlyArray<ModelOption>): boolean =>
  options.some((option) => option.group) && options.every((option) => option.group === 'safe' || option.group === 'unsafe');

/** A model menu's model rows. OpenCode's own models come grouped (board
 *  docs/mocks/free-model-trial/03-opencode-picker.png): the free ones that keep nothing, then, in amber, those that
 *  may keep or train on code, then a link to connect a model of one's own. Orbit's models take the free ones' place in a
 *  group with their price (docs/orbit-models-design.md §3). Where its config brings models of its
 *  own, those lead and the free ones fold behind one row. Every other engine's rows come as they are. */
function modelRows(
  options: ReadonlyArray<ModelOption>,
  row: (option: ModelOption) => MenuItem,
  connectModel: (() => void) | undefined,
  t: Translator['t'],
): MenuItem[] {
  if (!options.some((option) => option.group)) return options.map(row);
  const of = (group: 'own' | 'orbit' | 'safe' | 'unsafe') => options.filter((option) => (option.group ?? 'own') === group);
  const own = of('own');
  const free: MenuItem[] = (['orbit', 'safe', 'unsafe'] as const)
    .filter((group) => of(group).length > 0)
    .map((group) => ({ key: `models-${group}`, type: 'group' as const, label: <ModelGroupLabel group={group} />, children: of(group).map(row) }));
  if (own.length > 0) {
    const freeCount = of('safe').length + of('unsafe').length;
    return [
      { key: 'models-own', type: 'group' as const, label: <ModelGroupLabel group="own" />, children: own.map(row) },
      ...(freeCount > 0
        ? [{ key: 'models-free', label: <span className="scope-menu-row">{t('sessions.pickerFreeModels')}{menuValue(String(freeCount))}</span>, children: free }]
        : []),
    ];
  }
  return [
    ...free,
    {
      key: 'connect-own-model',
      label: <span className="model-connect-link">{t('sessions.pickerConnectOwnModel')}</span>,
      onSelect: connectModel ?? (() => window.open(inAccount(CONNECT_OWN_MODEL_HREF), '_blank', 'noopener')),
    },
  ];
}

export function composerModelMenuItems({
  shownEngine,
  engineTitle,
  smartRoute,
  providerRowShown,
  providerMenuOpen,
  setProviderMenuOpen,
  shownKeyGone,
  shownProviderValue,
  providerMenuGroups,
  shownModelOptions,
  shownProviderCapabilitiesResolved,
  shownModelName,
  pickModel,
  cursorAuto,
  shownEffortLabel,
  shownEffortOptions,
  shownEffort,
  pickEffort,
  cursorSettings,
  pickCursorSetting,
  fastModeUsable,
  shownFastMode,
  pickFastMode,
  addModel,
  openTask,
  connectModel,
  t = englishT,
}: {
  shownEngine: AgentProvider;
  /** The menu's title: the engine the session runs on (`engineTitleFor`). */
  engineTitle: ReturnType<typeof engineTitleFor>;
  smartRoute: Pick<TaskRunRoute, 'level' | 'reasons'> | null;
  /** There is another credential or account to switch to, or the only credential is a key, which the row names. */
  providerRowShown: boolean;
  providerMenuOpen?: boolean;
  setProviderMenuOpen?: (open: boolean) => void;
  shownKeyGone: { status: string } | null;
  shownProviderValue: string;
  providerMenuGroups: MenuItem[];
  shownModelOptions: ReadonlyArray<ModelOption>;
  shownProviderCapabilitiesResolved: boolean;
  shownModelName: string;
  pickModel: (model: string) => void;
  cursorAuto: boolean;
  shownEffortLabel: string;
  shownEffortOptions: ReadonlyArray<{ value: string; label: string }>;
  shownEffort: string;
  pickEffort: (effort: string) => void;
  cursorSettings: ReturnType<typeof cursorSettingRows>;
  pickCursorSetting: (id: string, value: string) => void;
  fastModeUsable: boolean;
  shownFastMode: boolean;
  pickFastMode: (fast: boolean) => void;
  /** Set on a key with no model (docs/mocks/provider-key-no-models): the model rows become a line saying
   *  so and this, which opens the key's page to add one. */
  addModel?: () => void;
  openTask: () => void;
  /** Opens Connect a model where the host has it; else the free models' link opens a new key in a tab. */
  connectModel?: () => void;
  /** The UI language's words; English where the caller gives none. */
  t?: Translator['t'];
}): MenuItem[] {
  const engineTitleGlyph = engineTitle.glyphKey ? PROVIDER_GLYPHS[engineTitle.glyphKey] : undefined;
  const modelMenuItems: MenuItem[] = [
    // The menu's own title, and not a control: the one fact none of the rows below states is which
    // CLI executes at all. It is never picked here — a run keeps its engine for its whole life, and
    // moving it is the Provider row's job — so the row carries no onClick, no chevron, and the
    // class drops the item's pointer and hover fill.
    {
      key: 'engine-title',
      className: 'composer-engine-title',
      label: (
        <span className="composer-engine-title-row">
          {/* In the brand's colour — except Cursor's, xAI's and Pi's, which are black and would vanish on a dark
              menu: the text's own colour carries its mark. */}
          <span
            className="composer-engine-title-glyph"
            style={{ color: shownEngine === AgentProvider.CURSOR || shownEngine === AgentProvider.GROK || shownEngine === AgentProvider.PI ? 'var(--text-1)' : engineTitle.brand.from }}
          >
            {engineTitleGlyph ? (
              <svg
                viewBox="0 0 24 24"
                width={14}
                height={14}
                fill="currentColor"
                aria-hidden="true"
                dangerouslySetInnerHTML={{ __html: engineTitleGlyph }}
              />
            ) : (
              <span className="composer-engine-title-mono">{engineTitle.brand.mono}</span>
            )}
          </span>
          <span className="composer-engine-title-name">{engineTitle.name}</span>
          {freeModelsOnly(shownModelOptions) && <span className="composer-engine-title-note">{t('sessions.pickerFreeModelsNote')}</span>}
        </span>
      ),
    },
    ...(smartRoute
      ? [
          {
            key: 'smart-route',
            type: 'group' as const,
            label: (
              <div className="composer-route-note">
                <div className="composer-route-head">
                  <span className="composer-model-spark">✦</span>
                  {t('sessions.pickerSmartTier', { level: String(smartRoute.level) })}
                </div>
                {smartRoute.reasons[0] && <div className="composer-route-reason">{smartRoute.reasons[0]}</div>}
                <div className="composer-route-reason">
                  {t('sessions.pickerSmartNote')}
                </div>
              </div>
            ),
          },
          { key: 'smart-route-divider', type: 'separator' as const },
        ]
      : []),
    // When there is somewhere to go: another credential the session's engine runs — a key, a pool, its
    // own sign-in — or another of the runner's accounts. A lone sign-in is left out rather than shown
    // inert; a lone key is named, since nothing else here says which key the session spends (DeepSeek
    // Harness has no sign-in, so one DeepSeek key is all it lists).
    ...(providerRowShown
      ? [
          {
            key: 'provider',
            // Opened by the region card's Use another provider, as well as by hover and press.
            open: providerMenuOpen,
            onOpenChange: setProviderMenuOpen,
            label: (
              <span className="scope-menu-row">
                {t('sessions.pickerProvider')}
                {shownKeyGone ? (
                  <span className="scope-menu-value is-warning">
                    <span className="scope-menu-value-text">{shownKeyGone.status}</span>
                  </span>
                ) : (
                  menuValue(shownProviderValue)
                )}
              </span>
            ),
            children: providerMenuGroups,
          },
          { key: 'provider-divider', type: 'separator' as const },
        ]
      : []),
    ...(addModel
      ? [
          {
            key: 'model-none',
            type: 'group' as const,
            label: (
              <div className="composer-route-note">
                <div className="composer-route-reason">{t('settings.keyNoModelsMenuNote')}</div>
              </div>
            ),
          },
          {
            key: 'model-add',
            label: <span className="scope-menu-row">{t('settings.keyNoModelsMenuAddModel')}</span>,
            onSelect: addModel,
          },
        ]
      : modelRows(shownModelOptions, (option) => ({
          key: `model:${option.value}`,
          disabled: !shownProviderCapabilitiesResolved,
          label: (
            <span className="scope-menu-row">
              <ModelOptionName option={option} />
              {checkSlot(option.value === shownModelName)}
            </span>
          ),
          onSelect: () => pickModel(option.value),
        }), connectModel, t)),
    { key: 'effort-divider', type: 'separator' as const },
    // Cursor CLI's Auto takes no parameters (contract §10): no Effort to offer, and a line on what it
    // does instead. Every other Cursor model offers the efforts it takes, by their own values.
    ...(cursorAuto
      ? [
          {
            key: 'cursor-auto-note',
            type: 'group' as const,
            label: (
              <div className="composer-route-note">
                <div className="composer-route-reason">{cursorAutoNote(t)}</div>
              </div>
            ),
          },
        ]
      : [
          {
            key: 'effort',
            label: (
              <span className="scope-menu-row">
                {t('sessions.pickerEffort')}
                {menuValue(shownEffortLabel)}
              </span>
            ),
            children: shownEffortOptions.map((option) => ({
              key: `effort:${option.value}`,
              label: (
                <span className="scope-menu-row">
                  {effortName(option, t)}
                  {checkSlot(option.value === shownEffort)}
                </span>
              ),
              onSelect: () => pickEffort(option.value),
            })),
          },
        ]),
    // A Cursor model's own settings (board Web 5 ① ③ ④): its context size, and Speed, its fast lane —
    // a setting of the model, unlike the engine-level fast mode below, which Cursor CLI does not have.
    // Each row offers the values the runner's catalogue lists for the model, under their own names.
    ...cursorSettings.map((setting) => ({
      key: `cursor-setting:${setting.id}`,
      label: (
        <span className="scope-menu-row">
          {setting.title}
          {menuValue(setting.label)}
        </span>
      ),
      children: setting.values.map((option) => ({
        key: `cursor-setting:${setting.id}:${option.value}`,
        label: (
          <span className="scope-menu-row">
            {option.label}
            {checkSlot(option.value === setting.value)}
          </span>
        ),
        onSelect: () => pickCursorSetting(setting.id, option.value),
      })),
    })),
    // Fast mode, and only where there is one to offer: Claude's `/fast` and Codex's "Fast" tier
    // both exist on some models and not others. A row offered to a session that cannot have it
    // would be a control whose only outcome is being ignored — the server clamps it at dispatch
    // either way. A session that stored `true` and then moved to a model without a fast lane keeps
    // the stored value while the row is away, so going back to a model that has one restores what
    // was asked for rather than silently dropping it.
    ...(fastModeUsable
      ? [
          {
            key: 'speed',
            label: (
              <span className="scope-menu-row">
                {t('sessions.pickerSpeed')}
                {menuValue(t(shownFastMode ? 'sessions.pickerFast' : 'sessions.pickerStandard'))}
              </span>
            ),
            children: [
              { value: false, label: t('sessions.pickerStandard') },
              { value: true, label: t('sessions.pickerFast') },
            ].map((option) => ({
              key: `speed:${option.value ? 'fast' : 'standard'}`,
              label: (
                <span className="scope-menu-row">
                  {option.label}
                  {checkSlot(option.value === shownFastMode)}
                </span>
              ),
              onSelect: () => pickFastMode(option.value),
            })),
          },
        ]
      : []),
    ...(smartRoute
      ? [
          { key: 'smart-route-open-divider', type: 'separator' as const },
          {
            key: 'open-task',
            label: <span className="composer-route-open">{t('sessions.pickerOpenTask')}</span>,
            onSelect: openTask,
          },
        ]
      : []),
  ];
  return modelMenuItems;
}

// Selection reads on the trailing edge, not in a leading icon column. The tag names already
// need a swatch in front of them, and a leading check on top of that pushed every label so
// far off the left edge that the menu read as right-heavy. Always rendered (blank when off)
// so a row's width doesn't change as the selection moves.
function checkSlot(on: boolean): ReactNode {
  return <span className="scope-menu-check">{on ? <CheckOutlined /> : null}</span>;
}

/** A menu row's current value, at its trailing edge. */
function menuValue(value: string): ReactNode {
  return (
    <span className="scope-menu-value">
      <span className="scope-menu-value-text">{value}</span>
    </span>
  );
}

/**
 * The tray above the composer (`PendingTray`), and what its rows and the conversation's steers offer: the reader's
 * messages nothing has read yet — sent into the running turn, or queued for the next — each with Withdraw, a queued one
 * with Steer while a turn runs. The session page and the wiki chat panel each draw it over their own composer.
 */
export function usePendingTray({
  selectedId,
  selectedTrashed,
  selectedMissing,
  queued,
  setQueued,
  visibleQueuedTurns,
  transcriptEvents,
  turnImages,
  restoreUndelivered,
  shownEngine,
  steerOffered,
  queuedHeldTag = null,
}: {
  selectedId: string | null;
  selectedTrashed: boolean;
  selectedMissing: boolean;
  queued: QueuedTurn[];
  setQueued: Dispatch<SetStateAction<QueuedTurn[]>>;
  visibleQueuedTurns: QueuedTurn[];
  transcriptEvents: RunEvent[];
  turnImages: Record<string, TurnImage[]>;
  restoreUndelivered: ((text: string, attachments?: readonly { id: string; mime?: string; mimeType?: string; name?: string }[]) => void) | null;
  shownEngine: AgentProvider;
  steerOffered: boolean;
  /** What holds the session's waiting messages from their turn (a runner's update, a full runner, run or
   *  batch), as the tag each queued row says in place of `Queued for next turn`. Null where nothing does. */
  queuedHeldTag?: ReactNode;
}) {
  const message = useToast();
  const { t } = useLocale();
  // The reader's steers the engine has not read yet: the transcript leaves them out, and the tray
  // above the composer holds them (Transcript `UnreadSteer`).
  const unreadSteers = useMemo(
    () => unreadSteersOf(transcriptEvents, turnImages),
    [transcriptEvents, turnImages],
  );
  // Withdraw a queued message. Optimistically remove it; if the runner already leased
  // it (it's no longer cancellable) it'll arrive in the transcript via its `user` event.
  const cancelQueued = async (turnId: string): Promise<void> => {
    if (!selectedId) return;
    const withdrawn = queued.find((x) => x.turnId === turnId);
    setQueued((q) => q.filter((x) => x.turnId !== turnId));
    try {
      await cancelQueuedTurn(selectedId, turnId);
      // Withdrawing shouldn't silently eat what the user typed (interrupt parity): fold the
      // message back into the composer so it can be edited and resent. Only restored once the
      // DELETE succeeds — a rejected withdraw means the runner already leased it, so it lands
      // in the transcript and restoring would duplicate it. Withdrawn from the tray it comes back
      // as a withdrawn steer does (decided 2026-10-16, docs/mocks/steer-tray): an explicit press,
      // so a draft keeps its place above the words rather than losing them to it. Nor does a turn
      // nobody typed come back (`returnsToComposer`). Translated, it comes back as the owner wrote it,
      // not as the English delivered (Settings › Translation).
      if (withdrawn && returnsToComposer(withdrawn)) {
        const body = (withdrawn.translation?.original ?? withdrawn.content).trim();
        restoreUndelivered?.(body && withdrawn.shell ? `!${body}` : body, withdrawn?.attachments);
      }
    } catch {
      message.info(t('sessions.trayAlreadyProcessingWeb'));
    }
  };
  // Steers asked for back and not yet answered — drawn "Withdrawing…" — and those the server has
  // confirmed, hidden before the runner's own `withdrawn` delivery reaches the transcript.
  const [withdrawingSteers, setWithdrawingSteers] = useState<ReadonlySet<string>>(() => new Set());
  const [withdrawnSteers, setWithdrawnSteers] = useState<ReadonlySet<string>>(() => new Set());
  // Take back a message sent into the running turn while nothing has read it (lib/steerDelivery).
  // Only the engine's word that it dropped the message unread removes it, so nothing is hidden or
  // handed back until the server says so. Then the words and their files go back into the composer
  // the way "Put back in the composer" puts them: an explicit press, so a draft keeps its place
  // above them instead of winning over them.
  const withdrawSteer = async (
    turnId: string,
    text: string,
    attachments?: readonly { id: string; mime?: string; mimeType?: string; name?: string }[],
  ): Promise<void> => {
    const sessionId = selectedId;
    if (!sessionId || withdrawingSteers.has(turnId)) return;
    setWithdrawingSteers((s) => new Set(s).add(turnId));
    try {
      await cancelQueuedTurn(sessionId, turnId);
      setWithdrawnSteers((s) => new Set(s).add(turnId));
      setQueued((q) => q.filter((x) => x.turnId !== turnId));
      restoreUndelivered?.(text, attachments);
    } catch (e) {
      if (e instanceof ApiError && e.code === STEER_WITHDRAW_ERRORS.ALREADY_READ) {
        // Said in the reader's terms; the server's longer sentence is for the API's own callers.
        const engine = shownEngine === AgentProvider.CODEX ? 'Codex' : shownEngine === AgentProvider.CLAUDE ? 'Claude' : null;
        message.info(t('sessions.trayTooLate'), engine ? t('sessions.trayAlreadyRead', { engine }) : t('sessions.trayAlreadyReadAgent'));
      } else {
        message.error(t('sessions.trayCouldNotWithdraw'), e instanceof Error ? e.message : undefined);
      }
    } finally {
      setWithdrawingSteers((s) => {
        const next = new Set(s);
        next.delete(turnId);
        return next;
      });
    }
  };
  const withdrawSteerRef = useRef(withdrawSteer);
  withdrawSteerRef.current = withdrawSteer;
  // What the transcript's steers offer (SteerWithdrawCtx). Kept stable between the sets' changes, so
  // a streaming reply does not redraw every bubble; nothing to take back where nothing can be sent.
  const steerWithdrawal: SteerWithdrawHandle | null = useMemo(
    () =>
      selectedTrashed || selectedMissing
        ? null
        : {
            withdraw: (turnId, text, attachments) => void withdrawSteerRef.current(turnId, text, attachments),
            withdrawing: withdrawingSteers,
            withdrawn: withdrawnSteers,
          },
    [selectedTrashed, selectedMissing, withdrawingSteers, withdrawnSteers],
  );
  // Queued messages a Steer is out for: drawn as on their way into the turn until the server answers.
  const [steeringTurns, setSteeringTurns] = useState<ReadonlySet<string>>(() => new Set());
  // The tray's Steer: send a message queued for the next turn into the one running now. The server
  // makes it the steer it would have been (POST …/steer), and the row moves on from there as a steer
  // does; with no turn left to join it stays queued, and is told so.
  const steerQueued = async (turnId: string): Promise<void> => {
    const sessionId = selectedId;
    if (!sessionId || steeringTurns.has(turnId)) return;
    setSteeringTurns((s) => new Set(s).add(turnId));
    try {
      const res = await steerQueuedTurn(sessionId, turnId);
      setQueued((current) =>
        current.map((turn) =>
          turn.turnId === turnId
            ? { ...turn, placement: 'steer', ...(res.targetTurnId ? { targetTurnId: res.targetTurnId } : {}) }
            : turn,
        ),
      );
    } catch (e) {
      if (isCurrentWorkUnavailable(e)) {
        const reason = e instanceof ApiError ? e.body?.reason : undefined;
        message.info(
          t('sessions.traySteerRefused'),
          reason === 'STEER_UNSUPPORTED'
            ? t('sessions.traySteerUnsupported')
            : reason === 'ANOTHER_MEMBERS_TURN'
              ? ANOTHER_MEMBERS_TURN
              : t('sessions.trayTurnOver'),
        );
      } else {
        message.error(t('sessions.traySteerRefused'), e instanceof Error ? e.message : undefined);
      }
    } finally {
      setSteeringTurns((s) => {
        const next = new Set(s);
        next.delete(turnId);
        return next;
      });
    }
  };
  // The tray's rows, in the order they were sent: the reader's steers nothing has read (from the
  // transcript's events) and their messages still on the queue (`inPendingTray`).
  const pendingTrayRows = ((): PendingTrayRow[] => {
    if (selectedTrashed || selectedMissing) return [];
    const steerRow = (steer: UnreadSteer): PendingTrayRow => {
      // Missed the turn it was aimed at and handed back to run as the next turn: queued now, and
      // shortly the message that opens that turn.
      const requeued = steer.delivery === 'requeued';
      const withdrawing = withdrawingSteers.has(steer.turnId);
      return {
        key: steer.turnId,
        heading: requeued ? 'next' : 'current',
        // Translated (Settings › Translation): the words the owner wrote, not the English delivered.
        text: steer.translation?.original ?? steer.text,
        ...trayPictures(steer.images, steer.attachmentRefs),
        state: withdrawing
          ? t('sessions.trayWithdrawing')
          : requeued
            ? t('sessions.trayQueued')
            : steerDeliveryState(steer.delivery, t).label,
        busy: withdrawing,
        onWithdraw:
          !requeued && steerWithdrawal && offersSteerWithdraw(steer.delivery, steer.withdrawable)
            ? () => steerWithdrawal.withdraw(steer.turnId, steer.translation?.original ?? steer.text, steer.attachmentRefs)
            : undefined,
      };
    };
    const queuedRow = (turn: QueuedTurn): PendingTrayRow => {
      const steering = steeringTurns.has(turn.turnId);
      const intoTurn = turn.placement === 'steer' || steering;
      const withdrawing = withdrawingSteers.has(turn.turnId);
      const refs: TurnAttachmentRef[] | undefined = turn.attachments?.map((a) => ({ id: a.id, mime: a.mimeType || undefined, name: a.name }));
      return {
        key: turn.turnId,
        heading: intoTurn ? 'current' : 'next',
        // Translated (Settings › Translation): the words the owner wrote, not the English delivered.
        text: turn.translation?.original ?? turn.content,
        shell: turn.shell,
        ...trayPictures(turnImages[turn.turnId], refs),
        // Held by its runner's update or by a full runner, run or batch: the tag says which, as it does
        // on every other waiting item (boards queued-card-runner-updating ⑤, queued-card-runner-full ②).
        state: withdrawing
          ? t('sessions.trayWithdrawing')
          : intoTurn
            ? steerDeliveryState(undefined, t).label
            : queuedHeldTag ?? t('sessions.trayQueued'),
        busy: withdrawing || steering,
        // Not handed to a runner yet, either way: the server takes it back alone.
        onWithdraw: turn.placement === 'steer'
          ? steerWithdrawal ? () => steerWithdrawal.withdraw(turn.turnId, turn.translation?.original ?? turn.content, refs) : undefined
          : () => void cancelQueued(turn.turnId),
        onSteer: !intoTurn && !turn.shell && steerOffered ? () => void steerQueued(turn.turnId) : undefined,
      };
    };
    return [
      ...unreadSteers
        .filter((steer) => !withdrawnSteers.has(steer.turnId))
        .map((steer) => ({ at: steer.ts, row: steerRow(steer) })),
      ...visibleQueuedTurns.filter(inPendingTray).map((turn) => ({ at: turn.createdAt, row: queuedRow(turn) })),
    ]
      // A row this tab just sent has no receipt time yet: it is the newest.
      .sort((a, b) => (a.at ?? '\uffff').localeCompare(b.at ?? '\uffff'))
      .map(({ row }) => row);
  })();
  return { cancelQueued, steerWithdrawal, pendingTrayRows, steerQueued, steeringTurns };
}

/**
 * The composer's pictures and files (`SessionComposer`'s attachment row): checked, uploaded at once as staged chips —
 * to the session when there is one, unscoped for a message that makes one — and handed back out of a sent message by
 * their ids. The session page and the wiki chat panel each stage into a list of their own; the guest view stages
 * pictures only (`imagesOnly`) and uploads them through the guest door (`upload`).
 */
export function useComposerImages(
  canAttach: boolean | undefined,
  sessionId: string | undefined,
  setImages: Dispatch<SetStateAction<ComposerImage[]>>,
  opts?: { upload?: (file: File) => Promise<{ id: string }>; imagesOnly?: boolean },
) {
  const upload = opts?.upload;
  const imagesOnly = opts?.imagesOnly === true;
  const message = useToast();
  const { t } = useLocale();
  const imageUid = useRef(0);
  // Validate, then upload an attachment as a staged chip. Uploaded eagerly (not on send) so
  // the turn carries only the id and a slow upload doesn't block typing. When composing
  // there's no session yet, so it's uploaded unscoped; create scopes it to the new session.
  // An inline-image type gets a thumbnail preview and the tighter image cap; any other type
  // is a generic file (no preview, 25MB cap) that the runner drops into the worktree.
  const addImage = useCallback(
    async (file: File): Promise<void> => {
      if (!canAttach) {
        message.error(t('sessions.composerAttachNeedsRunner'));
        return;
      }
      const isInlineImage = ALLOWED_IMAGE_TYPES.includes(file.type);
      if (imagesOnly && !isInlineImage) {
        message.error(t('sessions.composerImagesOnly'));
        return;
      }
      const cap = isInlineImage ? MAX_IMAGE_BYTES : MAX_FILE_BYTES;
      if (file.size <= 0) {
        message.error(t('sessions.composerAttachEmpty', { name: file.name || t('sessions.composerMenuFile') }));
        return;
      }
      if (file.size > cap) {
        message.error(t(isInlineImage ? 'sessions.composerAttachImageTooLarge' : 'sessions.composerAttachFileTooLarge'));
        return;
      }
      const uid = `att-${imageUid.current++}`;
      const previewUrl = isInlineImage ? URL.createObjectURL(file) : undefined;
      setImages((prev) => [
        ...prev,
        { uid, file, name: file.name, mime: file.type, size: file.size, previewUrl, status: 'uploading' },
      ]);
      try {
        const copy = await inMemoryCopy(file, t);
        const { id } = await (upload ? upload(copy) : uploadAttachment(copy, sessionId));
        setImages((prev) => prev.map((im) => (im.uid === uid ? { ...im, status: 'done', id } : im)));
      } catch (e) {
        // Drop the failed chip and free its preview; the toast explains why.
        setImages((prev) => prev.filter((im) => im.uid !== uid));
        if (previewUrl) URL.revokeObjectURL(previewUrl);
        message.error(
          t(isInlineImage ? 'sessions.composerUploadImageFailed' : 'sessions.composerUploadFileFailed'),
          uploadFailureReason(e, t),
        );
      }
    },
    [canAttach, sessionId, setImages, message, upload, imagesOnly, t],
  );
  // Hand attachments already on the control plane back to the composer as staged chips. There is no
  // blob to make and none is wanted: the bytes are under `id`, which is all a send references, so a
  // message put back carries its files without the reader finding them a second time. A queue
  // snapshot reports id and mime only, so a file chip drawn from one shows no size and an image is
  // drawn from the stored bytes rather than a local object URL.
  const composerImagesFromRefs = (
    refs: readonly { id: string; mime?: string; mimeType?: string; name?: string }[],
  ): ComposerImage[] =>
    refs.map((ref) => ({
      uid: `att-${imageUid.current++}`,
      name: ref.name ?? t('sessions.composerAttachmentName'),
      mime: ref.mime ?? ref.mimeType ?? '',
      status: 'done' as const,
      id: ref.id,
    }));
  // Appended, never replacing: put-back is explicitly user-initiated and must not discard chips
  // already staged for the message being typed. Anything already staged by id stays once.
  const stageRestored = (
    refs: readonly { id: string; mime?: string; mimeType?: string; name?: string }[] | undefined,
  ): void => {
    if (!refs?.length) return;
    setImages((prev) => {
      const held = new Set(prev.map((im) => im.id).filter(Boolean));
      return [...prev, ...composerImagesFromRefs(refs.filter((ref) => !held.has(ref.id)))];
    });
  };
  const removeImage = (uid: string): void => {
    setImages((prev) => {
      const target = prev.find((im) => im.uid === uid);
      if (target?.previewUrl) URL.revokeObjectURL(target.previewUrl);
      return prev.filter((im) => im.uid !== uid);
    });
  };
  return { addImage, stageRestored, removeImage };
}

/** What the no-branch notice needs from the session's workspace row: the folder, whether the runner
 *  found a repository there, and whether the workspace already answered the notice (isolation off,
 *  or git initialization queued). */
function sharedFolderOf(ws: any): { path?: string | null; isGit?: boolean | null; settled?: boolean } | null {
  if (!ws) return null;
  return { path: ws.workDir, isGit: ws.workDirIsGit, settled: ws.enableWorktree === false || ws.autoInitGit === true };
}
