import { renderSegments, useLocale } from '../lib/locale';
import { HelpForError, WhyFailure } from './help/HelpLearnMore';
import {
  ApartmentOutlined,
  ApiOutlined,
  CheckCircleFilled,
  CheckOutlined,
  CheckSquareOutlined,
  ClockCircleFilled,
  CloseCircleFilled,
  CodeOutlined,
  ConsoleSqlOutlined,
  CopyOutlined,
  DownOutlined,
  EditOutlined,
  ExpandOutlined,
  EyeOutlined,
  DownloadOutlined,
  FileAddOutlined,
  FileTextOutlined,
  FolderAddOutlined,
  FolderOpenOutlined,
  FolderOutlined,
  GlobalOutlined,
  LoadingOutlined,
  MessageFilled,
  MinusCircleOutlined,
  PaperClipOutlined,
  PartitionOutlined,
  QuestionCircleOutlined,
  RightOutlined,
  SearchOutlined,
  ToolOutlined,
  WarningFilled,
  ZoomInOutlined,
  ZoomOutOutlined,
} from '@ant-design/icons';
import { Image } from './ui/Image';
import { Badge } from './ui/Badge';
import { ImagePreview, type ImagePreviewItem } from './ui/ImagePreview';
import { rehypeCodeWords } from '../lib/codeWords';
import { ReferenceLink, gapClass, loneSettingsPlace, referenceUrlTransform, rehypeReferenceGaps } from '../lib/markdownLinks';
import { formatThinkingDuration, formatThinkingSize } from '../lib/thinkingDraft';
import { checkDuration } from '../lib/checkDuration';
import { dateLocales, spanWords } from '../lib/timeWords';
import { quotaWindowKind } from '../lib/quotaWindow';
import { Fragment, createContext, isValidElement, memo, useCallback, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import type { ComponentProps, ContextType, CSSProperties, ReactNode } from 'react';
import { trackLoad } from '../lib/loadsInFlight';
import { UNTITLED_FILE, fileKind } from '../lib/fileKind';
import {
  AgentProvider,
  apiErrorRetryAt,
  askedQuestions,
  CONTINUE_MESSAGE,
  ENGINE_CLI_NAMES,
  isAntigravityExitedErrorText,
  isApiErrorText,
  isAuthErrorText,
  isBenignEngineStderr,
  isCheckoutInspectErrorText,
  isDroppedConnectionErrorText,
  isNetworkIssueErrorText,
  isRetryableApiErrorText,
  isUsageLimitErrorText,
  quotaLimitModel,
  MAX_API_ERROR_RETRIES,
  parseQuotaResetAt,
  isAsyncAgentLaunchAck,
  delegateLaunchReceipt,
  ORBIT_WORKFLOW_TOOL,
  orbitWorkflowLaunchReceipt,
  progressBadge,
  COORDINATOR_HANDOFF_PROMPT_HEAD,
  questionAnswerLine,
  questionLead,
  questionOutcome,
  questionReplyLine,
  ownerChatWords,
  parseToolReceiptError,
  writtenReceiptLinks,
  workflowLaunchReceipt,
  workflowTitle,
  type AskedQuestion,
  type OrbitModelsStopCode,
  type QuestionOutcome,
  type SubagentRunView,
  type TaskProgress,
  type ToolReceiptError,
  FREE_MODEL_UNAVAILABLE,
  openCodeFreeModelFallback,
  t as englishT,
  type createTranslator,
  type UiLanguage,
} from '@orbit/shared';
import { DELEGATE_TOOL, delegateResultText, delegateRunId, delegateStatusesOf, subagentIsQueued, subagentMeta, subagentWhy, subagentWhyDetails } from '../lib/subagentRuns';
import type { LoginEngine } from '@orbit/shared';
import { contentDispositionFileName, fetchAttachment, fetchSessionArtifactObjectUrl, type AttachmentFolder } from '../api';
import { ExpiredAttachmentError, evidenceExpiryDate } from '../lib/evidenceFiles';
import { isRasterImage, playableVideoUrl, saveUserFile, userFileUrl } from '../lib/userFile';
import { stripAnsi } from '../lib/ansi';
import { Diff, ExportCtx, KeyVals, Pre, relPath, safeJson, type ExportMode } from './ToolBlocks';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
// Re-exported for the modules that have always read them from the transcript.
export { ExportCtx, Pre, relPath, type ExportMode };
import { copyText } from '../lib/clipboard';
import { isOrbitModelsStop } from '../lib/orbitModels';
import { OrbitModelsStopCard } from './OrbitModelsStopCard';
import { PENDING_SEND_DELIVERY } from '../lib/acceptedUserTurn';
import { splitRecordedNote } from '../lib/deliveredMessage';
import { offersSteerWithdraw, steerDeliveryState, WITHDRAWN_DELIVERY } from '../lib/steerDelivery';
import { FailureCardFrame, FailureCardShownCtx, type FailureCardFacts, type FailureCardPresses } from './FailureCardFrame';
import { BatchGraph } from './BatchGraph';
import { buildBatchGraph, describeShape, validBatchTasks, type BatchTaskInput } from '../lib/batchGraph';
import { ENGINE_NAME, RunnerSignIn } from './RunnerSignIn';
import { AppLink } from './AppLink';
import { Button } from './ui/Button';
import { Dialog } from './ui/Dialog';
import {
  FilePreviewBody,
  MissingStylesNote,
  previewFileKind,
  savePreviewFile,
  usePreviewFile,
  type FilePreviewKind,
} from './HtmlFileView';
import { closeHtmlFile, openHtmlFile, useHtmlFilePanelAvailable, useOpenHtmlFile } from '../lib/htmlFilePanel';
import { sandboxFixView } from '../lib/agentFix';
import { agentFixFixed, agentFixFixing, runnerUpdateInterruptedTo } from '../lib/runnerCopy';
import type { RunnerAgentFix } from '@orbit/shared';
import { SameOriginLink } from './SameOriginLink';
import { TaskRunHandoffNotice } from './TaskRunHandoffNotice';
import { MainCheckoutCard, MainCheckoutResultRow } from './MainCheckout';
import { MainCheckoutResultsCtx, isMainCheckoutChanged, isMainCheckoutResult } from '../lib/mainCheckout';
import type { MainCheckoutChangedNotice, MainCheckoutResultNotice } from '@orbit/shared';
import type { TaskRunConflict } from '../lib/taskRunHandoff';
import { WatchWakeCard, WatchWakeNamesCtx, watchWakeTitle } from './WatchWakeCard';
import { BackgroundWakeCard, backgroundWakeName, backgroundWakeTitle } from './BackgroundWakeCard';
import {
  SubagentEndBlock,
  type SubagentEndedRun,
  SubagentEndStatus,
  subagentEnded,
  SubagentFoldedEnd,
  SubagentQueuedDetail,
  SubagentQueuedLine,
  SubagentQueuedStatus,
  SubagentQueuedWakesCtx,
  SubagentWakeQueued,
  type SubagentWakeSeen,
  SubagentWakesCtx,
} from './SubagentCardEnd';
import { OrbitEventLine, orbitWrittenName } from './OrbitEventLine';
import { orbitWrittenTone, parseOrbitWrittenNotice, type SandboxLiveStatus } from '../lib/orbitWrittenNotice';
import { SANDBOX_REVEAL_EVENT } from '../lib/sandboxRows';
import { useNow } from './WatchParts';
import { encodeId, routeId } from '../lib/idCodec';
import { decisionReceiptTime } from './EvidenceDecisionCard';
import { LandingFixCard } from './LandingFixCard';
import { InlineLandingCard } from './InlineLandingCard';
import { isLandingSubmitCandidateTool, parseLandingSubmitCandidateCall } from '../lib/landingPolicy';
import { parseLandingFixTurn } from '../lib/landingFix';
import { OrbitExchangeGroup, OrbitExchangeSolo } from './OrbitExchangeFold';
import { foldsAtLength, parseRunNotice, replyGist, type OrbitExchangeSummary } from '../lib/orbitExchangeFold';
import { WikiDraftCard, WikiDraftCardCtx } from './WikiDraftCard';
import { wikiChatDraftIdOf, wikiChatDraftingCall } from '../lib/wikiChat';
import { EMPTY_LIVE_TOOL_OUTPUTS, type LiveToolOutputs } from '../lib/liveToolOutputs';
import { EMPTY_LIVE_TASK_PROGRESS, endedTaskProgress, type LiveTaskProgress } from '../lib/liveTaskProgress';
import { TaskProgressBlock } from './TaskProgressBlock';
import { parseWatchWake } from '../lib/watches';
import { resolutionTurnLabel } from '../lib/ownerRequests';
import { RUNNER_UPDATE_INTERRUPT_REASON } from '@orbit/shared';
import { eventImageSizes, type ImageSize } from '@orbit/shared';
import { isRunnerUpdateResume } from '../lib/runnerUpdateNow';
import { parseBackgroundWake } from '../lib/backgroundWake';
import { BG_RUN_TOOL, bgRunReceipt, isRunnerJobLaunch, jobWakesOf, wakeupsOnly } from '../lib/bgJobCard';
import { deriveBackgroundShells, mergeBackgroundShells, type BgShell } from '../lib/backgroundShells';
import { BgJobHostCtx, JobCard, JobShellsCtx, JobWakesCtx } from './JobCard';
import { parseSubagentFinished, type SubagentEnd } from '../lib/subagentFinished';
import { parseWorkflowFinished, workflowFinishedTitle } from '../lib/orbitWorkflow';
import { WorkflowRunsCtx } from '../lib/workflowRuns';
import { OrbitWorkflowBlock, WorkflowFinishedStrip } from './OrbitWorkflowBlock';
import { parseOpenItemDelivery } from '../lib/openItemDelivery';
import type { OpenItemDeliveryCard as OpenItemDelivery, ProjectStartedCard as Started } from '@orbit/shared';
import { OpenItemDeliveryCard } from './OpenItemDeliveryCard';
import { parseOwnerAnswer } from '../lib/ownerAnswer';
import type { OwnerAnswerCard as OwnerAnswer } from '@orbit/shared';
import { OwnerAnswerLine } from './OwnerAnswerLine';
import { parseCoordinatorDelivery } from '../lib/coordinatorDelivery';
import type { CoordinatorDeliveryCard as CoordinatorDelivery } from '@orbit/shared';
import { CoordinatorDeliveryLine } from './CoordinatorDeliveryLine';
import { coordinatorDeliverySentence } from '../lib/coordinatorDelivery';
import { parseTaskStartCard } from '../lib/taskStartCard';
import type { TaskStartCard as TaskStart } from '@orbit/shared';
import type { ScheduledRunCard as ScheduledRunCardData } from '@orbit/shared';
import { TaskStartCard } from './TaskStartCard';
import { ScheduledRunCard } from './ScheduledRunCard';
import { parseScheduledRunOpening } from '../lib/scheduledRunOpening';
import { parseProjectStarted } from '../lib/projectStarted';
import { ProjectStartedCard } from './ProjectStartedCard';
import { parseSessionMessage, parseSessionMessageNarrower } from '../lib/sessionMessage';
import { externalSenderLabel, parseExternalSender } from '../lib/externalSender';
import { plainPreview } from '../lib/plainPreview';
import { useClampHides } from '../lib/useClampHides';
import {
  parseConfirmationAnswers,
  parseConfirmationReturn,
  parseConfirmationReviewRequest,
} from '../lib/confirmationReviewTurns';
import type {
  ConfirmationAnswersCard,
  ConfirmationReturnCard,
  ConfirmationReviewRequestCard,
  EvidenceReviewCard,
  EvidenceSendBackCard,
  RunNoticeCard,
  RunQuestionCard,
  SessionOpeningCard,
  TaskFailureCard,
} from '@orbit/shared';
import { ReviewRequestedCard, SentBackByReviewerCard, YouConfirmedCard } from './ConfirmationReviewTurnCards';
import {
  EvidenceSentBackCard,
  EvidenceToReviewCard,
  RunNoticeTurnCard,
  RunQuestionTurnCard,
  SessionOpeningLine,
  TaskFailureTurnCard,
} from './OrbitTurnCards';
import {
  parseEvidenceReview,
  parseEvidenceSendBack,
  parseRunNotice as parseRunNoticeCard,
  parseRunQuestion,
  parseSessionOpening,
  parseTaskFailure,
} from '../lib/orbitTurnCards';
import type { ExternalMessageFrom, SessionMessageCard as SessionMessage, SessionReplyCard as SessionReply } from '@orbit/shared';
import { SessionMessageCard } from './SessionMessageCard';
import { parseSessionReplies } from '../lib/sessionRequest';
import { SessionReplyCards } from './SessionReplyCard';

// How a surface fetches an attachment's bytes (as an object URL), defined in its own module so the
// cards that draw attachments need not import the transcript. Re-exported here because the pages
// and tests import it with the transcript's other contexts.
import { AttachmentFolderContext, AttachmentResolverContext, defaultAttachmentResolver } from '../lib/attachmentResolver';
export { AttachmentFolderContext, AttachmentResolverContext };

export const ArtifactResolverContext =
  createContext<((artifactPath: string) => Promise<string>) | null>(null);

// Where the transcript's links to tasks, projects and sessions go on a public page, which is read
// signed out: the page's resolver answers for every AppLink and SameOriginLink in the tree.
export { PublicLinkResolverCtx, type PublicLinkResolver } from '../lib/publicLinks';
import Markdown from './Markdown';
import { WikiDiagram } from './WikiDiagram';
import {
  canonicalId,
  linkKey,
  loneReference,
  orbitLinkGroupRemarkPlugin,
  orbitLinkRemarkPlugin,
  targetForReference,
  type OrbitLinkRef,
} from '../lib/orbitLink';
import { readFeedbackReference } from '../lib/feedbackReference';
import { FeedbackStartCard } from './help/FeedbackCard';
import { OrbitCreatedToolCard, OrbitLinkCardsCtx, orbitLinkCardComponents } from './OrbitLinkCard';
import { remarkHardBreaks } from '../lib/remarkHardBreaks';
import { dshRepair, type DshRepair } from '../lib/dshRuntime';
import { claudeRegionErrorLine } from '../lib/claudeRegion';
import remarkGfm from 'remark-gfm';
import rehypeHighlight from 'rehype-highlight';
import 'highlight.js/styles/github.css';
import type { ReplyTranslation, TurnTranslation } from '@orbit/shared';
import {
  BILINGUAL_COLLAPSE_LINES,
  bilingualEnglish,
  bilingualLineCount,
  bilingualPairs,
  DEFAULT_AGENT_LANGUAGE,
  type BilingualPair,
} from '@orbit/shared';
import { replyTranslationOf, shownQuestions, showEnglishLabel, translationUnchanged, turnTranslationOf } from '../lib/translation';
import {
  QuestionTranslationsCtx,
  ReplyTranslationFoot,
  ShownOriginalProvider,
  TranslationCtx,
  UserTranslationFoot,
  replyOriginalHiddenKey,
  replyTranslationKey,
  useReplyShownOriginal,
  useShownOriginal,
  userOriginalHiddenKey,
  userTranslationKey,
} from './TranslationParts';

/** What `Markdown` accepts as `remarkPlugins`: the array `MD` builds is annotated with it so that
 *  the plugins written into its literal cannot narrow its element type and refuse the next one. */
type RemarkPlugins = NonNullable<ComponentProps<typeof Markdown>['remarkPlugins']>;
type MarkdownComponents = NonNullable<ComponentProps<typeof Markdown>['components']>;
type TranslateFn = ReturnType<typeof createTranslator>['t'];

// One normalized run event (subset the transcript cares about). Mirrors the SSE
// payload the runner emits; see src/runner-go/claude.go + @orbit/shared enums.
export interface RunEvent {
  seq: number;
  type: string;
  payload: any;
  turnId?: string | null;
  ts?: string;
  /** The server clipped this tool call/result to a preview (api.ts MAX_EVENT_PAYLOAD). Expanding
   *  the card refetches the payload whole through EventFullCtx. */
  truncated?: boolean;
}

/** A locally-known image attachment for a user turn, keyed by turnId. The bytes are the
 *  browser's own object URL from the just-sent upload — the runner echoes only the text,
 *  so the composer hands these in to show the sent image inside the user's bubble. */
/** One durable attachment ref echoed on a `user` turn: the id its bytes live under on the control
 *  plane, plus what it is, for telling an inline image from a downloadable file. The id alone is
 *  what a re-send references — nothing has to be uploaded again. */
export interface TurnAttachmentRef {
  id: string;
  mime?: string;
  name?: string;
}

export interface TurnImage {
  url: string;
  mime: string;
}


// Jump-to-session for the "session created" card (mcp__orbit__session_create result). WorkspaceView
// provides a navigator; the shared/public page and static export leave it null so the card
// renders non-clickable there (a logged-out or offline viewer can't open another session).
export const SessionNavCtx = createContext<((rawId: string) => void) | null>(null);

// Session's bound project id, used as fallback for `landing_submit_candidate` inline cards when
// the tool input was clipped and an older response did not carry `projectId`.
export const SessionProjectIdCtx = createContext<string | null>(null);

// Notifies Coordinator chat when a mounted inline landing card follows Smart Catch-Up lineage
// to a descendant candidate id so the unanchored tail fallback never duplicates it.
export const LandingCandidateClaimCtx = createContext<((candidateId: string) => void) | null>(null);

// Refetch one event's untrimmed payload by seq. WorkspaceView provides it, and so does the shared
// page, over the share's own route (its pages are clipped the same way).
export const EventFullCtx = createContext<((seq: number) => Promise<any>) | null>(null);

/**
 * What a sign-in failure card should tell this session's viewer, and how to act on it. The
 * remedy depends on where the credentials live, which the transcript can't know: a built-in
 * provider runs on the runner's own runtime login (fix it on that machine), any
 * other slug is a configured API key (fix it in Infrastructure). WorkspaceView supplies this; the
 * shared/public page and the static export leave it null, so the card there degrades to the
 * diagnosis alone — a logged-out viewer can neither sign that runner in nor retry.
 */
export interface AuthErrorHelp {
  /** Session's provider slug — an engine's own sign-in on the runner, or a key or pool. */
  provider: string;
  /** The session's key as a sentence names it, lowercase — `the DeepSeek key “DeepSeek 2”`: its
   *  vendor and the name its owner gave it, never its slug or an engine (one key runs on several).
   *  Absent when the session runs on no key this account still has. */
  keyName?: string;
  /** Runner display name, so the card names the machine to fix. */
  runnerName?: string;
  /** Runner id, which unlocks signing in from the browser instead of on that machine. */
  runnerId?: string;
  /** The runner's account the session is on, while the runner reports it signed out: the one the card
   *  signs in. Absent: the runner's own login. */
  account?: string;
  /** That account's name, so the card says which one to sign in. */
  accountLabel?: string | null;
  /** The engine the session runs on — its own, fixed for its life. */
  runtime?: string;
  googleLogin?: 'available' | 'needs_update';
  runnerVersion?: string | null;
  onConnectGemini?: () => void;
  onSwitchToGemini?: () => void;
  onOpenProviders?: () => void;
  onInstall?: () => void;
  installDisabled?: boolean;
  /** DeepSeek Harness: open this session's own key (its provider's edit page). */
  onEditDshKey?: () => void;
  /** DeepSeek Harness: install the pinned CLI on this session's runner. */
  onInstallDsh?: () => void;
  /** Re-send the last user message, once the user has signed back in. */
  onRetry?: () => void;
  /** A re-send is already in flight, so the button offers none: one failure, one attempt. */
  retryDisabled?: boolean;
  /** What that re-send would say, so the card can show it rather than make the user trust it. */
  retryText?: string;
  /**
   * Go and find out what it would say, when what the card holds is not the reader's own to send.
   * Another session's words are re-sent by the server's own chooser — see `AutoRetryHelp`'s, whose
   * rule and reason this is a second instance of — and only its answer can promise what the press
   * carries, or that it carries anything at all.
   */
  onNeedRetryText?: () => void;
  /** Whether the window holds words of the reader's to send, like `AutoRetryHelp`'s. */
  retryWordsAreTheReaders?: boolean;
  /** Open Infrastructure — the other way back in, and the only one when the rejected credential is
   *  a configured key rather than a login on the runner. */
  onUseApiKey?: () => void;
  /** The provider the failed run actually executed on, when the reader picked another for the next turn. */
  failedProvider?: string;
  /** When the session's failed run ended, fallback for an auth error event without its own `ts`. */
  failedAt?: string | null;
  /** The non-Default account name to show once that account is signed back in (`accountLabel` clears once `auth` is `yes`). */
  readyAccountLabel?: string | null;
  /** Nothing of anybody's waits to be re-sent: the failure landed on a wake or reply turn, so the press sends Continue. */
  nothingToResend?: boolean;
  /** Whether this failure's engine/account (or the credential picked to replace it) is now signed in and ready. */
  isSignedIn?: (ts?: string, message?: string) => boolean;
}
export const AuthErrorCtx = createContext<AuthErrorHelp | null>(null);

/**
 * Try the next free model under a free-model failure. WorkspaceView supplies it; the shared page, the standalone
 * export and a wiki chat leave it null, where the line is history with no action.
 */
export interface FreeModelHelp {
  /** Move the session onto this model and continue the conversation on it. Absent where it can take no message. */
  onTry?: (model: string) => void;
  /** A send is already on its way, so the button holds. */
  disabled?: boolean;
  /** Ask the server what a retry would re-send when the loaded window holds no bubble of the reader's. */
  onNeedRetryText?: () => void;
  /** Whether the window holds words of the reader's own bubble to send. */
  retryWordsAreTheReaders?: boolean;
  /** Connect a model of one's own, under a turn Orbit's own models stopped. */
  onConnectOwn?: () => void;
}
export const FreeModelCtx = createContext<FreeModelHelp | null>(null);

/**
 * Fix with an agent for the missing-bubblewrap warning a transcript caught
 * (docs/mocks/codex-sandbox-fix-with-agent): this machine's agent-fix state and the press.
 * WorkspaceView supplies it; the shared page, the standalone export and a wiki chat leave it null,
 * where the row is history with no action.
 */
export interface SandboxFixHelp {
  fix: RunnerAgentFix | null | undefined;
  /** One press; the runners are re-read, which is what turns the row into its fixing line. */
  start: () => void;
  /** A press is on its way, so the button holds. */
  starting: boolean;
}
export const SandboxFixCtx = createContext<SandboxFixHelp | null>(null);

const NO_SESSION_SANDBOXES: ReadonlyMap<string, SandboxLiveStatus> = new Map();
/** The session's live sandboxes by public id, used so a "Sandbox running" notice reflects when it stopped. */
export const SessionSandboxesCtx = createContext<ReadonlyMap<string, SandboxLiveStatus>>(NO_SESSION_SANDBOXES);

function OrbitWrittenNoticeLine({
  text,
  note,
  seq,
  ts,
  undelivered,
  steer,
  queued,
}: {
  text: string;
  note?: string;
  seq?: number;
  ts?: string;
  undelivered?: boolean;
  steer?: string;
  queued?: ReactNode;
}) {
  const { t, resolved } = useLocale();
  const sandboxes = useContext(SessionSandboxesCtx);
  const now = useNow(60_000);
  // A notice names its sandbox by the id the agent was told, the list by its public id.
  const listedId = (id: string): string | undefined => {
    if (sandboxes.has(id)) return id;
    const normalized = routeId(id);
    return normalized && sandboxes.has(normalized) ? normalized : undefined;
  };
  const parsed = parseOrbitWrittenNotice(
    text,
    (iso) => {
      const at = new Date(iso);
      return Number.isNaN(at.getTime()) ? '' : decisionReceiptTime(iso, undefined, dateLocales(resolved));
    },
    sandboxes.size > 0
      ? (id) => {
          const listed = listedId(id);
          return listed ? sandboxes.get(listed) : undefined;
        }
      : undefined,
    now,
  );
  const fallbackName = parsed ? undefined : orbitWrittenName(text, t);
  return (
    <OrbitEventLine
      note={note ? `${text}${note}` : text}
      title={parsed?.title}
      name={parsed ? parsed.summary : fallbackName}
      tone={parsed ? parsed.tone : orbitWrittenTone(fallbackName!)}
      kind={parsed ? parsed.kind : 'orbit'}
      facts={parsed?.facts}
      badge={parsed?.badge}
      openSandbox={(id) => {
        const listed = listedId(id);
        return listed ? () => window.dispatchEvent(new CustomEvent(SANDBOX_REVEAL_EVENT, { detail: { id: listed } })) : undefined;
      }}
      seq={seq}
      ts={ts}
      undelivered={undelivered}
      steer={steer}
      queued={queued}
    />
  );
}

/** The action under the sandbox warning: the agent at work, the one that finished, or the button. */
function SandboxFixAction({ seq }: { seq: number }) {
  const { t } = useLocale();
  const help = useContext(SandboxFixCtx);
  if (!help) return null;
  const view = sandboxFixView(help.fix);
  if (!view) return null;
  if (view.state === 'fixing' || view.state === 'handled') {
    return (
      <div className={`chat-sandbox-fix ${view.state}`} data-seq={seq}>
        <div className="chat-sandbox-fix-line">
          {view.state === 'fixing' && <span className="agent-fix-dot" aria-hidden />}
          {view.state === 'fixing' ? agentFixFixing(view.workspaceName, t) : agentFixFixed(view.workspaceName, t)}
          <AppLink to={`/sessions/${encodeURIComponent(view.sessionId)}`}>{t('settings.agentFixOpenSession')}</AppLink>
        </div>
      </div>
    );
  }
  return (
    <div className={`chat-sandbox-fix ${view.state}`} data-seq={seq}>
      <Button
        size="small"
        disabled={view.state === 'blocked' || help.starting}
        loading={help.starting}
        onClick={help.start}
      >
        {t('settings.agentFixButton')}
      </Button>
      {view.line ? <div className="chat-sandbox-fix-line">{view.line}</div> : null}
    </div>
  );
}

export type AntigravityRepair = 'needsKey' | 'updateRunner' | 'notInstalled';

/**
 * A DeepSeek Harness session that could not run, as the remedy rather than the runner's sentence.
 * Its credential is a DeepSeek key — the same key Claude Code and OpenCode run on — never a sign-in on
 * the runner, so every key problem is fixed on that key's own page; everything else is about the
 * machine (dshRepair says which).
 */
export function DshRepairCard({ repair, help, seq }: { repair: DshRepair; help: AuthErrorHelp; seq?: number }) {
  const { t } = useLocale();
  const machine = help.runnerName || t('sessions.transcriptThisRunner');
  const keyProblem = repair === 'needsKey' || repair === 'invalidKey';
  const helpError = repair === 'invalidKey' ? 'provider.key-invalid'
    : repair === 'updateRunner' ? 'runner.outdated' : repair === 'notInstalled' ? 'engine.not-installed' : undefined;
  const needsRetryText = keyProblem && !!help.onNeedRetryText && help.retryWordsAreTheReaders === false;
  const onNeedRetryText = help.onNeedRetryText;
  useEffect(() => {
    if (needsRetryText) onNeedRetryText?.();
  }, [needsRetryText, onNeedRetryText]);
  return (
    <div className="chat-authfix" data-seq={seq} data-dsh-repair={repair} data-help-error={helpError}>
      <HelpForError error={helpError} />
      <div className="chat-authfix-head">
        <WarningFilled className="chat-authfix-icon" />
        <div className="chat-authfix-title">
          {repair === 'needsKey'
            ? t('sessions.transcriptDshNeedsKeyTitle')
            : repair === 'invalidKey'
              ? t('sessions.transcriptDshInvalidKeyTitle')
              : repair === 'updateRunner'
                ? t('sessions.transcriptWaitingNewerRunner')
                : repair === 'notInstalled'
                  ? t('sessions.transcriptDshNotInstalledTitle', { machine })
                  : t('sessions.transcriptDshCantRunTitle', { machine })}
        </div>
      </div>
      <div className="chat-authfix-desc">
        {repair === 'needsKey'
          ? t('sessions.transcriptDshNeedsKeyDesc')
          : repair === 'invalidKey'
            ? t('sessions.transcriptDshInvalidKeyDesc', { key: help.keyName ?? t('sessions.transcriptDshTheKey') })
            : repair === 'updateRunner'
              ? t('sessions.transcriptDshOldRunnerDesc', {
                  machine,
                  version: help.runnerVersion || t('sessions.transcriptUnknownVersion'),
                })
              : repair === 'notInstalled'
                ? t('sessions.transcriptInstallFromMachines')
                : t('sessions.transcriptDshUnsupportedDesc')}
      </div>
      <div className="chat-authfix-actions">
        {keyProblem && help.onEditDshKey && (
          <button className="chat-authfix-go" type="button" onClick={help.onEditDshKey}>
            {t('sessions.transcriptUpdateApiKey')}
          </button>
        )}
        {repair === 'notInstalled' && help.onInstallDsh && (
          <button className="chat-authfix-go" type="button" onClick={help.onInstallDsh} disabled={help.installDisabled}>
            {t('sessions.transcriptInstall')}
          </button>
        )}
        {keyProblem && help.onRetry && (
          <button className="chat-authfix-retry" type="button" onClick={help.onRetry} disabled={help.retryDisabled}>
            {t('sessions.transcriptRetryResend')}
          </button>
        )}
      </div>
    </div>
  );
}

export function antigravityRepair(message: string): AntigravityRepair | null {
  if (message.startsWith('Failed to authenticate: Antigravity runs on an API key (GEMINI_API_KEY), and neither this session nor the runner has one')) return 'needsKey';
  if (message === 'Antigravity requires a newer Orbit runner; update this runner first') return 'updateRunner';
  if (/Antigravity(?: CLI)? isn't installed|Antigravity CLI \("agy"\) not found/.test(message)) return 'notInstalled';
  return null;
}

/**
 * Whether `Transcript` already draws an unsettled repair or retry card (`AuthErrorCard`, `DshRepairCard`,
 * `AntigravityRepairCard`, or `AutoRetryCard`) at the tail of `events`, so `WorkspaceView` does not draw
 * a second `RunNeverStartedCard` underneath it for the same failure.
 */
export function hasOpenTranscriptRepairCard(
  events: readonly { type: string; payload?: unknown }[],
  runtime?: string,
): boolean {
  let openAuth = false;
  let openRepair = false;
  let openAutoRetry = false;
  for (const ev of events) {
    const p = (ev.payload ?? {}) as Record<string, unknown>;
    if (p.parentToolUseId) continue;
    if (ev.type === 'user') {
      openAuth = false;
      openRepair = false;
      openAutoRetry = false;
    } else if (ev.type === 'assistant') {
      if (!p.text) continue;
      const text = String(p.text);
      if (isAuthErrorText(text)) openAuth = true;
      else if (isUsageLimitErrorText(text) || isRetryableApiErrorText(text)) openAutoRetry = true;
      else if (!isApiErrorText(text)) {
        openAuth = false;
        openRepair = false;
      }
    } else if (ev.type === 'error') {
      if ((p.code === FREE_MODEL_UNAVAILABLE && typeof p.model === 'string') || isOrbitModelsStop(p.code)) {
        openAutoRetry = false;
        continue;
      }
      const msg = stripAnsi(String(p.message ?? 'error'));
      const region = claudeRegionErrorLine(msg);
      if (region !== undefined) continue;
      if (isAuthErrorText(msg)) openAuth = true;
      else if (isUsageLimitErrorText(msg) || isRetryableApiErrorText(msg)) openAutoRetry = true;
      else if ((runtime === 'dsh' && dshRepair(msg) !== null) || (runtime === 'antigravity' && antigravityRepair(msg) !== null)) {
        openRepair = true;
      }
    }
  }
  return openAuth || openRepair || openAutoRetry;
}

export function AntigravityRepairCard({ repair, help, seq, ts }: {
  repair: AntigravityRepair;
  help: AuthErrorHelp;
  seq?: number;
  ts?: string;
}) {
  const { t } = useLocale();
  const machine = help.runnerName || t('sessions.transcriptThisRunner');
  const helpError = repair === 'updateRunner' ? 'runner.outdated'
    : repair === 'notInstalled' ? 'engine.not-installed' : 'engine.signed-out';
  const needsRetryText = repair === 'needsKey' && !!help.onNeedRetryText && help.retryWordsAreTheReaders === false;
  const onNeedRetryText = help.onNeedRetryText;
  useEffect(() => {
    if (needsRetryText) onNeedRetryText?.();
  }, [needsRetryText, onNeedRetryText]);
  return (
    <div className="chat-authfix" data-seq={seq} data-help-error={helpError}>
      <HelpForError error={helpError} />
      <div className="chat-authfix-head">
        <WarningFilled className="chat-authfix-icon" />
        <div className="chat-authfix-title">
          {repair === 'needsKey' ? t('sessions.transcriptAgyNeedsAuthTitle')
            : repair === 'updateRunner' ? t('sessions.transcriptWaitingNewerRunner')
              : t('sessions.transcriptAgyNotInstalledTitle', { machine })}
        </div>
      </div>
      <div className="chat-authfix-desc">
        {repair === 'needsKey'
          ? t('sessions.transcriptAgyNeedsKeyDesc')
          : repair === 'updateRunner'
            ? t('sessions.transcriptAgyOldRunnerDesc', {
                machine,
                version: help.runnerVersion || t('sessions.transcriptUnknownVersion'),
              })
            : t('sessions.transcriptInstallFromMachines')}
      </div>
      {repair === 'needsKey' && help.provider === 'antigravity' && (
        help.googleLogin === 'available' && help.runnerId
          ? <RunnerSignIn runnerId={help.runnerId} engine="antigravity" since={ts ?? help.failedAt} onDone={help.onRetry} />
          : <div className="chat-authfix-desc">{t('sessions.transcriptAgyUpdateToSignIn')}</div>
      )}
      <div className="chat-authfix-actions">
        {repair === 'needsKey' ? (
          <>
            {help.onConnectGemini && <button className="chat-authfix-go" type="button" onClick={help.onConnectGemini}>{t('sessions.transcriptConnectGemini')}</button>}
            <button className="chat-authfix-retry" type="button" onClick={help.onSwitchToGemini} disabled={!help.onSwitchToGemini}>{t('sessions.transcriptSwitchToGemini')}</button>
          </>
        ) : (
          <>
            {repair === 'notInstalled' && help.onInstall && <button className="chat-authfix-go" type="button" onClick={help.onInstall} disabled={help.installDisabled}>{t('sessions.transcriptInstall')}</button>}
            {help.onOpenProviders && <button className="chat-authfix-retry" type="button" onClick={help.onOpenProviders}>{t('sessions.transcriptOpenInMachines')}</button>}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * Put an undelivered message back into the composer, so a message the engine never received can
 * be sent again without being retyped from a bubble the reader can only copy by hand.
 *
 * A new send, not a replay of the old one: it gets its own clientTurnId, because the old turn is
 * settled and re-using its id would be answered with that settled turn instead of sending
 * anything. WorkspaceView supplies this; the shared/public page and the static export leave it
 * null, where the mark stands alone — a reader who cannot send cannot resend either.
 */
export const UndeliveredCtx = createContext<
  ((text: string, attachments?: readonly TurnAttachmentRef[]) => void) | null
>(null);

/**
 * A message this tab sent that the server has not taken yet: drawn as its bubble from the press on,
 * `Sending…` and then, when no answer came or the answer was a refusal, `Not sent` with a way to send
 * it again or to take it back into the composer (docs/mocks/composer-sending-bubble). Keyed by the
 * bubble's turn id, which for a pending send is its local key. WorkspaceView supplies it; a reader
 * who cannot send has no pending sends, so the shared page and the static export leave it null.
 */
export interface PendingSendHandle {
  retry: (key: string) => void;
  putBack: (key: string) => void;
}
export const PendingSendCtx = createContext<PendingSendHandle | null>(null);

/**
 * Take back a message sent into the running turn while nothing has read it yet: a steer whose runner
 * said its engine can drop it unread (`withdrawable` on its user event — claude, whose CLI can take
 * it out of its queue and says whether it did). The bubble offers it beside its state. `withdrawing`
 * holds the ones asked for and not yet answered, drawn as "Withdrawing…"; `withdrawn` the ones the
 * server has confirmed, hidden before the runner's own `withdrawn` delivery reaches this transcript.
 * WorkspaceView supplies it; a reader who cannot send has nothing to take back, so the shared page
 * and the static export leave it null.
 */
export interface SteerWithdrawHandle {
  withdraw: (turnId: string, text: string, attachments?: readonly TurnAttachmentRef[]) => void;
  withdrawing: ReadonlySet<string>;
  withdrawn: ReadonlySet<string>;
}
/** A tag for one user bubble's foot row, by its seq: what holds the turn or how it is running. */
export const TurnStatusFootCtx = createContext<{ seq: number; tag: ReactNode; running?: boolean } | null>(null);

export const ANTIGRAVITY_STEPS_INCOMPLETE_NOTICE_KIND = 'antigravity-steps-incomplete';

export interface StepsIncompleteContinueHandle {
  onContinue: () => void;
  disabled?: boolean;
}

/** Continue a turn Antigravity ended while steps were still marked in progress. Null where nothing can be sent. */
export const StepsIncompleteContinueCtx = createContext<StepsIncompleteContinueHandle | null>(null);

export const SteerWithdrawCtx = createContext<SteerWithdrawHandle | null>(null);

/**
 * Take back a message the server accepted as the next turn while its runner's echo has not come: the
 * bubble stands in the transcript, and its queue row with it, so the bubble offers the queue's Cancel.
 * Keyed by turn id. The server refuses once a runner has taken the turn. WorkspaceView supplies it.
 */
export const AcceptedTurnCancelCtx = createContext<ReadonlyMap<string, () => void> | null>(null);

/** Quote a message from the transcript into the composer (project 3504qZwKVUy7ccEQYo3HR, D1). Null when the host
 *  does not offer message quoting (the owner's view and public links keep their existing transcript unchanged). */
export interface TranscriptReplyQuote {
  text: string;
  author?: string;
}
export const TranscriptReplyCtx = createContext<((quote: TranscriptReplyQuote) => void) | null>(null);

/**
 * The untrimmed payload of a clipped event, fetched the first time its card is opened (`want`).
 * A folded card costs nothing: the whole point of the server-side clip is that a big Read output
 * or Write body only crosses the network if someone actually looks at it. Returns null until it
 * lands (and forever if the fetch fails), so callers fall back to the preview they already have.
 */
function useFullPayload(seq: number, truncated: boolean | undefined, want: boolean): any {
  const fetchFull = useContext(EventFullCtx);
  const [full, setFull] = useState<any>(null);
  useEffect(() => {
    if (!want || !truncated || full || !fetchFull) return;
    let alive = true;
    fetchFull(seq)
      .then((e) => {
        if (alive) setFull(e?.payload ?? null);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [want, truncated, full, fetchFull, seq]);
  return full;
}

// ── session-wide image preview ──────────────────────────────────────────────
// Every image the transcript draws (user-sent, durable attachment, tool result, a
// reply's own Markdown picture) registers here so one full-screen lightbox can page
// across all of them with the left/right arrows — clicking any thumbnail opens the
// group at that image. Order is where each is drawn on the page, read at click
// time, not mount order: durable attachments resolve their blobs asynchronously
// and scroll-up paging prepends older turns, so registration order ≠ visual order.
// Reading the page also spares a picture knowing which event it belongs to, which
// a Markdown picture does not. A thumbnail registers only once its src is ready (an
// attachment registers after its blob resolves), so the pager never shows a blank
// slide. When this context is absent (the composer's unsent previews, a queued
// turn, the static HTML export) ChatImage falls back to its own standalone
// single-image preview.
type PreviewRegistry = {
  register: (key: string, element: Element, src: string, alt: string) => void;
  unregister: (key: string) => void;
  open: (key: string) => void;
};
const ImagePreviewContext = createContext<PreviewRegistry | null>(null);

// The pixel size of each attachment image the loaded events state (a message's `attachments[]`, a reply's
// `imageSizes`), by id: what lets a picture's placeholder take the picture's own size while its bytes load, so
// nothing below it moves when they arrive. Empty outside a transcript, where every placeholder is the fixed one.
export const ImageSizesContext = createContext<ReadonlyMap<string, ImageSize>>(new Map());

/** Every image size `events` state, by attachment id. */
export function imageSizesOf(events: readonly RunEvent[]): Map<string, ImageSize> {
  const sizes = new Map<string, ImageSize>();
  for (const event of events) for (const [id, size] of eventImageSizes(event.payload)) sizes.set(id, size);
  return sizes;
}

// `Node` here is the transcript's own type, so the DOM's constant is read off the element.
const drawnBefore = (a: Element, b: Element) => (a.compareDocumentPosition(b) & a.DOCUMENT_POSITION_FOLLOWING) !== 0;

function ImagePreviewProvider({ children }: { children: ReactNode }) {
  const entries = useRef(new Map<string, { element: Element; item: ImagePreviewItem }>());
  const [state, setState] = useState<{ open: boolean; current: number; items: ImagePreviewItem[] }>({
    open: false,
    current: 0,
    items: [],
  });
  const registry = useMemo<PreviewRegistry>(
    () => ({
      register: (key, element, src, alt) => {
        entries.current.set(key, { element, item: { src, alt } });
      },
      unregister: (key) => {
        entries.current.delete(key);
      },
      // Snapshot the images in page order at click time and open the group at the
      // clicked one; images arriving mid-preview needn't join the frozen set.
      open: (key) => {
        const sorted = [...entries.current.entries()].sort((a, b) => (drawnBefore(a[1].element, b[1].element) ? -1 : 1));
        const current = sorted.findIndex(([k]) => k === key);
        if (current < 0) return;
        setState({ open: true, current, items: sorted.map(([, v]) => v.item) });
      },
    }),
    [],
  );
  return (
    <ImagePreviewContext.Provider value={registry}>
      {children}
      <ImagePreview
        group
        open={state.open}
        items={state.items}
        current={state.current}
        onCurrentChange={(current) => setState((s) => ({ ...s, current }))}
        onClose={() => setState((s) => ({ ...s, open: false }))}
      />
    </ImagePreviewContext.Provider>
  );
}

// ── grouped transcript tree ────────────────────────────────────────────────
// The raw event stream is flat. Two relationships have to be reconstructed to
// render like Claude Code: a tool_result belongs to its tool_use, and every
// event a sub-workspace produced (Task tool) carries the spawning call's id in
// payload.parentToolUseId and must nest under that call.

type ToolNode = {
  kind: 'tool';
  seq: number;
  id: string;
  name: string;
  input: any;
  // Set when the server clipped `input` to a preview; opening the card refetches it by `seq`.
  truncated?: boolean;
  // `seq` is the *result* event's own seq (≠ the call's), which is what refetches its content.
  result?: { content: any; isError?: boolean; seq: number; truncated?: boolean; ts?: string };
  children: Node[];
  // When the call was made; with the result's, how long a drive transfer took (DriveTransferCard).
  ts?: string;
};
type TextNode = {
  kind: 'user' | 'assistant' | 'thinking';
  seq: number;
  text: string;
  // Settings › Translation (@orbit/shared translation.ts). A user message: what the owner typed and
  // how far its translation got, `text` being the English the engine got. An agent reply: its
  // translation into the owner's language, and — none yet in a turn whose message was translated —
  // that one is coming (`awaitsTranslation`).
  translation?: TurnTranslation;
  replyTranslation?: ReplyTranslation;
  awaitsTranslation?: boolean;
  // Thinking only: how long the stretch took, and how many adjacent blocks were folded into this
  // one row. The duration is the one the runner stored on each block (see lib/thinkingDraft); a
  // block an older runner stored has none, and its row states its size alone.
  thinkingMs?: number;
  blocks?: number;
  // Wall-clock of the source event — carried for user turns to show a relative
  // timestamp ("1w ago") under the bubble.
  ts?: string;
  // Local previews of images the composer just sent (object URLs, shown instantly).
  images?: TurnImage[];
  // Durable refs from the persisted `user` event — fetched on demand so a turn's
  // attachments survive a reload (and show on the seeded first turn, which has no local
  // preview). Images render inline; non-image files render as a downloadable chip.
  attachmentRefs?: TurnAttachmentRef[];
  // How far this message got on its way into the engine's conversation: the state its
  // `user` event opened with, patched by each `user_delivery` that followed. Absent on
  // events recorded before the runner reported delivery at all, and on every runtime that
  // does not — which is why nothing is shown for it unless it says the message failed.
  delivery?: string;
  deliveryReason?: string;
  // Filed as a steer: written into the turn that was already running rather than queued
  // behind it. A steer has no reply of its own — the turn it joined answers — so how far it
  // got is the only thing that reports it, and the states above are shown for it alone. On
  // the event itself so a reload still knows which bubble that was.
  steer?: boolean;
  // The runner's word, on a steer's own `user` event, that its engine can drop it unread — so the
  // bubble may offer to take it back while it waits (lib/steerDelivery `offersSteerWithdraw`).
  withdrawable?: boolean;
  // The conversation turn a user message was filed under: what a withdrawal names it by.
  turnId?: string;
  // A `!cmd` still on the queue (`queuedTurnEvent`): drawn verbatim as the command it will run, since
  // Markdown would mangle its shell syntax. No echo carries it — the runner runs one as a Bash card.
  shell?: boolean;
  // What the control plane recorded, when it stored this `user` event, as appended at delivery
  // (`controlPlaneNote`). Already taken out of `text`; drawn under it, in the same bubble.
  note?: string;
  // An exception item's delivery, when the control plane recorded the item's own fields beside the
  // echo (`openItemDelivery`, lib/openItemDelivery). This is nobody's message: the card is drawn
  // instead of a bubble, and the text below is the paragraph the agent was handed, folded. NOT the
  // `delivery` above, which is how far a message got on its way into the engine.
  itemCard?: OpenItemDelivery;
  // The owner's answer handed to the coordinator, when the control plane recorded which item and when
  // this conversation was told beside the echo (`ownerAnswer`, lib/ownerAnswer). Nobody typed it
  // either: drawn as one line, `Sent to the coordinator · 08:29`, that opens to the words the agent
  // read.
  ownerAnswer?: OwnerAnswer;
  // A turn telling this session about a committed fact — a fact the coordinator is told, or the answer
  // to its criteria proposal — when the control plane recorded what it says and when it was sent beside
  // the echo (`coordinatorDelivery`, lib/coordinatorDelivery). Nobody typed it either: drawn as one
  // line, `Evidence revision 1 submitted: <task> · Sent to the coordinator · 07:30 PM`, that opens to
  // the words the agent read.
  coordinatorDelivery?: CoordinatorDelivery;
  // The turn that starts a task's run, when the control plane recorded the task its brief was built
  // from beside the echo (`taskStart`, lib/taskStartCard), or the same snapshot carried onto an
  // exact retry. Drawn as the task instead of a bubble, with `text` — the brief written for the
  // agent — folded inside it.
  taskStart?: TaskStart;
  // A scheduled run's opening turn: the control plane's `<scheduled-run>` block, then the schedule's
  // prompt (lib/scheduledRunOpening). Drawn as the run it starts, with `text` folded inside it.
  scheduledRun?: ScheduledRunCardData;
  // The message telling the coordinator its project was started, when the control plane recorded
  // the facts beside the echo (`projectStarted`, lib/projectStarted). Nobody's message either.
  startedCard?: Started;
  // Another Orbit session's message, when the control plane recorded which session sent it beside
  // the echo (`sessionMessage`, lib/sessionMessage). Somebody's words, but not the reader's: drawn
  // as "From [that session]" instead of the owner's bubble.
  sessionMessage?: SessionMessage;
  // Somebody outside Orbit sent it — a connected Feishu group's member — as the control plane recorded
  // beside the echo (`externalSender`, lib/externalSender): still a bubble, headed `From Feishu · <name>`
  // so it does not read as the owner's own.
  externalSender?: ExternalMessageFrom;
  // The start of the message a Feishu reply was made to, as the control plane recorded it beside the echo
  // (`repliedTo`, apiserver sessions/turn-cards.ts): quoted at the top of the bubble.
  repliedTo?: string;
  // The reader's own words on a page where the conversation is somebody else's — the guest page
  // (pages/GuestSessionPage), which marks the guest's own echoes `sentByReader`: headed `You`.
  sentByReader?: boolean;
  // The outcomes of this session's own requests the turn handed back, when the control plane
  // recorded them beside the echo (`sessionReplies`, lib/sessionRequest). Drawn as reply cards.
  sessionReplies?: SessionReply[];
  // A confirmation request handed to this conversation to review, and a reviewer's return handed to
  // the run (lib/confirmationReviewTurns). Orbit's turns, drawn as their cards.
  reviewRequest?: ConfirmationReviewRequestCard;
  reviewReturn?: ConfirmationReturnCard;
  /** The owner's answers handed to the reviewer (§7 Q5): drawn as `You confirmed`. */
  reviewAnswers?: ConfirmationAnswersCard;
  /** Five more of Orbit's own turns, each drawn as its card (OrbitTurnCards.tsx). */
  evidenceReview?: EvidenceReviewCard;
  evidenceSendBack?: EvidenceSendBackCard;
  runQuestion?: RunQuestionCard;
  runNotice?: RunNoticeCard;
  taskFailure?: TaskFailureCard;
  sessionOpening?: SessionOpeningCard;
  /** Orbit wrote this turn (apiserver orbit-message.ts `orbitMessageOf`, stored on the echo; the queue's
   *  `authoredByOrbit`): when nothing above draws it as a card or a line of its own, it is still nobody's
   *  message, so it is the From Orbit line (OrbitEventLine), never the reader's bubble. */
  authoredByOrbit?: true;
  // This message opens a turn, so the turn's head row (TurnHead) is drawn under it and over
  // whatever the turn goes on to write — with the `turn_end` that closed the turn once it has one.
  // Only a top-level message opens one: a steer joins the turn already running, and a message
  // inside a sub-workspace is that sub-agent's, which never gets a `turn_end` of its own.
  turnHead?: { endTs?: string };
};
type ResultNode = { kind: 'result'; seq: number; content: any; isError?: boolean; truncated?: boolean };
// `runnerRestart`: nobody pressed Stop — the runner cut the turn short while restarting.
type MarkerNode = {
  kind: 'interrupt';
  seq: number;
  runnerRestart?: boolean;
  /** The owner's Update Now cut it (`reason: runner_update`): the release it updated to, or null when unnamed. */
  runnerUpdate?: string | null;
};
// The end of a finished turn (TurnFoot): when it ended, and the reply its copy button hands back —
// the turn's last top-level assistant text, absent when it wrote none inside the loaded window.
// `replySeq` / `replyTranslation`: the reply's own event and its translation (Settings › Translation),
// so the foot copies the version of it on screen.
type DividerNode = {
  kind: 'divider';
  seq: number;
  ts?: string;
  reply?: string;
  replySeq?: number;
  replyTranslation?: ReplyTranslation;
};
// `repeats` counts the identical lines folded into this one (see `engineStderr`); absent or 1
// means the line was seen once.
type ErrorNode = { kind: 'error'; seq: number; message: string; repeats?: number };
/** A structured runtime diagnostic. Unlike an unclassified stderr line, its impact is known: a
 * recoverable/degraded diagnostic is a warning about an auxiliary path (for example the Codex
 * model catalog or an optional MCP worker), not evidence that the session turn failed. */
type DiagnosticNode = {
  kind: 'diagnostic';
  seq: number;
  message: string;
  component?: string;
  phase?: string;
  severity?: string;
  impact?: string;
  recoverable?: boolean;
  code?: string;
  repeats?: number;
};
// `settled`: the session moved past this failure, so the card is history rather than a remedy —
// 'resolved' once the agent did work after it, 'superseded' once a later message or failure came
// first. Only an unsettled card offers sign-in and Retry: its Retry re-sends the session's latest
// message, which above a later bubble is no longer the message this failure ate.
type AuthErrorNode = { kind: 'authError'; seq: number; message: string; ts?: string; settled?: 'resolved' | 'superseded' };
/** A runner-side heads-up that isn't a failure: the turn worked, but something about WHERE it
 *  worked needs saying — today, edits it left in the machine's shared checkout instead of this
 *  session's worktree. Rendered as a calm note, not an error: nothing is broken yet. */
type NoticeNode = {
  kind: 'notice';
  seq: number;
  message: string;
  /** The main checkout's card (board 01) or an action's result line (board 03), drawn instead of the text. */
  mainCheckout?: MainCheckoutChangedNotice | MainCheckoutResultNotice;
  /** An account switch the session has since moved past (see `settleAccountSwitches`). */
  settled?: boolean;
  /** How many of a runner's per-file "diff withheld" notices this row stands for (`legacyWithheldMessage`). */
  withheldFiles?: number;
  /** The owner's own yes, reported back (a trusted .agents/hooks.json): drawn with a check, not a warning. */
  confirmed?: boolean;
  /** A session this one created, which the line is about: linked after it (@orbit/shared AGY_REFUSAL_NOTICE_KINDS). */
  childSessionId?: string;
  /** Antigravity ended the turn while `update_steps` still left steps `in_progress`. */
  stepsIncomplete?: boolean;
  /** The session went on from here on another engine (docs/limit-engine-switch-design.md). */
  engineSwitch?: { from: AgentProvider; to: AgentProvider; model: string | null };
};
// A failure that fixes itself, so the card carries a pending retry rather than a remedy: the
// account's quota spent, or the provider briefly unable to answer. `stale` marks every such
// card but the most recent one — the armed retry is a single value on the session, so an older
// outage's card must not claim it; it reads as history.
type AutoRetryNode = {
  kind: 'autoRetry';
  seq: number;
  message: string;
  variant: AutoRetryVariant;
  stale?: boolean;
  // The message a retry would re-send is the bubble directly above this card, so the card
  // needn't quote it back.
  afterUserMsg?: boolean;
  /** Event timestamp (ISO), used to anchor relative reset durations like "Resets in 40m27s." */
  ts?: string;
  /** How many identical failures in a row this card stands for (agy says its network sentence up to three times a turn). */
  times?: number;
};
/** A turn an OpenCode free model could not run (the runner's FREE_MODEL_UNAVAILABLE). `stale` once the
 *  conversation has moved on, as on AutoRetryNode: the line stays, the offer does not. */
type FreeModelNode = {
  kind: 'freeModel';
  seq: number;
  /** OpenCode's own words, kept behind the line. */
  message: string;
  /** The id of the model that failed. */
  model: string;
  stale?: boolean;
};
/** A turn on Orbit's own models that the free use or the day's limit stopped. `stale` as on FreeModelNode. */
type OrbitModelsStopNode = {
  kind: 'orbitModelsStop';
  seq: number;
  code: OrbitModelsStopCode;
  message: string;
  stale?: boolean;
};
type Node =
  | ToolNode
  | FreeModelNode
  | OrbitModelsStopNode
  | TextNode
  | ResultNode
  | MarkerNode
  | DividerNode
  | ErrorNode
  | DiagnosticNode
  | AuthErrorNode
  | NoticeNode
  | AutoRetryNode;

// The RFC3339 stamp a tracing-style logger opens each stderr line with ("2026-08-12T15:31:40.112363Z
// ERROR codex_core::util: …"). Dropped when deciding whether two lines say the same thing.
const LEADING_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T[\d:.]+Z?\s*/;

// The whole of that preamble: stamp, level, and the module that logged it. Only what follows is
// written for a person — the rest is the engine's own bookkeeping, and at ~60 characters it pushes
// the actual sentence off the row. Split off so the row can lead with the message and keep the
// original one hover away.
const TRACING_LINE = /^(\d{4}-\d{2}-\d{2}T[\d:.]+Z?)\s+(TRACE|DEBUG|INFO|WARN|ERROR)\s+([\w:]+):\s+([\s\S]+)$/;

type EngineLogLine = { level: string; source: string; text: string };

function parseEngineLogLine(line: string): EngineLogLine | undefined {
  const m = TRACING_LINE.exec(line);
  return m ? { level: m[2], source: m[3], text: m[4] } : undefined;
}

type RunDiagnostic = Omit<DiagnosticNode, 'kind' | 'seq' | 'repeats'>;

/**
 * Normalize the optional structured diagnostic attached by a current runner. Older runners only
 * send `stderr`, so this deliberately returns undefined for anything that is not an object. Keeping
 * the parser here makes the transcript tolerant of rolling runner upgrades and preserves the old
 * stderr path for events that have no diagnostic metadata.
 */
function parseRunDiagnostic(raw: unknown, fallbackMessage: string): RunDiagnostic | undefined {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return undefined;
  const value = raw as Record<string, unknown>;
  const stringField = (name: string): string | undefined => {
    const field = value[name];
    return typeof field === 'string' && field.trim() !== '' ? field.trim() : undefined;
  };
  const message = stringField('message') ?? fallbackMessage;
  if (!message) return undefined;
  return {
    message,
    component: stringField('component'),
    phase: stringField('phase'),
    severity: stringField('severity'),
    impact: stringField('impact'),
    recoverable: value.recoverable === true ? true : value.recoverable === false ? false : undefined,
    code: stringField('code'),
  };
}

/** Recognize the auxiliary Codex errors emitted by runners before structured diagnostics existed,
 * by the rules and codes of runner-go's `codexStderrDiagnostic`. This keeps already-persisted
 * sessions from changing meaning when the UI is upgraded. */
function legacyRecoverableDiagnostic(line: string): RunDiagnostic | undefined {
  const lower = line.toLowerCase();
  // Codex's sandbox setup asks for the system bubblewrap and falls back to its bundled copy
  // (docs/mocks/codex-sandbox-fix-with-agent). A current runner sends this structured; events
  // stored before it did are recognized here so the warning and its action survive.
  if (lower.includes('could not find bubblewrap on path')) {
    return {
      message: line,
      component: 'sandbox',
      phase: 'startup',
      severity: 'WARN',
      impact: 'degraded',
      recoverable: true,
      code: 'bubblewrap_missing',
    };
  }
  const tokenInvalidated = lower.includes('token_invalidated') || lower.includes('token has been invalidated');
  if (lower.includes('codex_models_manager') && lower.includes('failed to refresh available models')) {
    if (lower.includes('401') && tokenInvalidated) {
      return {
        message: line,
        component: 'model_catalog',
        phase: 'startup',
        severity: 'WARN',
        impact: 'degraded',
        recoverable: true,
        code: 'token_invalidated',
      };
    }
    // A failed refresh is non-fatal whatever its cause: Codex keeps the catalog it had. The refresh
    // also runs mid-turn, so these carry no phase.
    return {
      message: line,
      component: 'model_catalog',
      severity: 'WARN',
      impact: 'degraded',
      recoverable: true,
      code: lower.includes('timed out') || lower.includes('timeout') ? 'timeout' : 'refresh_failed',
    };
  }
  if (lower.includes('rmcp::transport::worker') && lower.includes('401') && tokenInvalidated) {
    return {
      message: line,
      component: 'mcp_transport',
      phase: 'startup',
      severity: 'WARN',
      impact: 'degraded',
      recoverable: true,
      code: 'token_invalidated',
    };
  }
  return undefined;
}

/** Whether a structured diagnostic describes a degraded auxiliary path rather than a fatal run. */
function diagnosticIsWarning(diagnostic: RunDiagnostic): boolean {
  const impact = diagnostic.impact?.toLowerCase();
  const severity = diagnostic.severity?.toLowerCase();
  return (
    diagnostic.recoverable === true ||
    severity === 'warn' ||
    severity === 'warning' ||
    impact === 'recoverable' ||
    impact === 'degraded' ||
    impact === 'warning' ||
    impact === 'warn' ||
    impact === 'non-fatal' ||
    impact === 'nonfatal'
  );
}

type ToolFailureSummary = { tool: string; path?: string; reason: string };

// Tool failures arrive on stderr because the runner could not persist a normal tool result. Keep
// the first screen useful by extracting the small part a reader needs, while leaving the complete
// line (including any continuation lines) behind the disclosure control.
function parseToolFailureSummary(message: string, t: TranslateFn = englishT): ToolFailureSummary | undefined {
  const clean = stripAnsi(message);
  const text = parseEngineLogLine(clean)?.text ?? clean;
  const marker = /error=/i.exec(text);
  if (!marker) return undefined;
  const tail = text.slice(marker.index);
  const match = /^error=([\w.-]+)\s+verification failed:\s*([\s\S]*)/i.exec(tail);
  if (!match) {
    // Codex reports malformed tool input without naming the tool in the line. The caller can still
    // associate it with the most recent unresolved tool_use; if there is no such call, keep the
    // message as a generic folded failure card instead of exposing a raw red log row.
    const generic = /^error=(failed to parse function arguments\b[\s\S]*)$/i.exec(tail.trim());
    if (generic) return { tool: '', reason: generic[1].trim() };

    // Some runtime/tool-router failures do not use the verification wording above, but still
    // identify the tool immediately after `error=` (for example `view_image.detail ...`). Keep
    // these failures on the same compact tool row so a long tracing line never becomes a red
    // paragraph in the transcript.
    const detail = tail.replace(/^error=/i, '').trim();
    const token = /^([\w.-]+)/.exec(detail)?.[1];
    if (token) return { tool: token.split('.')[0], reason: detail };

    return undefined;
  }

  const detail = match[2].trim();
  const pathMatch = /(?:^|\s)(\/[^\s:]*\/worktrees\/[^/\s]+\/([^:\n]+?))(?::|\n|$)/.exec(detail);
  const path = pathMatch?.[2]?.trim() || undefined;
  const lower = detail.toLowerCase();
  let reason: string;
  if (lower.startsWith('invalid patch:')) {
    const tail = detail
      .slice('invalid patch:'.length)
      .replace(pathMatch?.[1] ?? '', '')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/[.:]+$/, '');
    reason = tail
      ? t('sessions.transcriptInvalidPatchDetail', { detail: tail })
      : t('sessions.transcriptInvalidPatch');
  } else if (lower.startsWith('failed to find expected lines')) {
    reason = t('sessions.transcriptExpectedLinesNotFound');
  } else {
    reason = t('sessions.transcriptPatchVerificationFailed');
  }
  return { tool: match[1], path, reason };
}

function canStartStderrContinuation(line: string): boolean {
  return /verification failed:/i.test(line) && line.trimEnd().endsWith(':');
}

// A bare URL in an engine's log line ("See the sandbox prerequisites: https://…") is advice you
// are meant to follow, so make it followable. Only http(s) is linked, and the line is rendered as
// plain text otherwise — a log line is not Markdown, and running it through a Markdown renderer
// would eat the punctuation engines log in.
const URL_IN_TEXT = /https?:\/\/[^\s<>"')\]]+/g;

function linkifyLogText(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(URL_IN_TEXT)) {
    const start = m.index ?? 0;
    // The full stop that ends the sentence is not part of the URL: engines log "See https://…/x."
    // and linking the dot too gives a 404. What is trimmed stays in the text.
    const url = m[0].replace(/[.,;:!?]+$/, '');
    if (!url) continue;
    if (start > at) out.push(text.slice(at, start));
    out.push(
      <SameOriginLink key={start} href={url}>
        {url}
      </SameOriginLink>,
    );
    at = start + url.length;
  }
  if (at < text.length) out.push(text.slice(at));
  return out;
}

/**
 * What the transcript says for a turn that ended without answering.
 *
 * The engine's own word for it (`error_during_execution`) is a diagnosis, not something to show a
 * reader — so this says what happened and what to do about it. The words are the catalog's, which
 * OrbitKit's `TurnOutcome.endedWithoutReply` and Android read too; a node carries the English ones, and
 * NodeView draws them in the reader's language.
 */
export const TURN_ENDED_WITHOUT_REPLY = englishT('sessions.transcriptTurnEndedWithoutReply');

// Stated the way round that survives a failure nobody has thought of yet: these are the four
// runners' words for a turn that FINISHED — `success` (claude/anthropic/deepseek/opencode) and
// `completed` (codex/kimi) — and anything else is a turn that did not.
const TURN_FINISHED_SUBTYPES = new Set(['success', 'completed']);

/**
 * A message the reader sent into the running turn that the engine has not read yet. It is not part
 * of the conversation until it is read, so the transcript leaves it out and the tray above the
 * composer holds it instead (WorkspaceView's PendingTray, which also offers the way to take it
 * back). Once its delivery settles it is drawn here, where it settled: read into the turn after the
 * output that came before the reading, or not delivered where that became known.
 */
export interface UnreadSteer {
  turnId: string;
  seq: number;
  ts?: string;
  /** The reader's words: what was typed, without what delivery appended to it. */
  text: string;
  /** This tab's local previews of the images it was sent with (composer object URLs). */
  images?: TurnImage[];
  attachmentRefs?: TurnAttachmentRef[];
  /** The latest delivery state (lib/steerDelivery): absent, `enqueued`, `written` or `requeued`. */
  delivery?: string;
  withdrawable?: boolean;
  /** Settings › Translation: `text` is the English delivered; `original` is what the reader wrote. */
  translation?: TurnTranslation;
}

// The deliveries a steer waits for: it was read into the turn, or it provably or possibly never was.
// `withdrawn` ends the wait too, with nothing to draw.
const SETTLED_STEER_DELIVERY = new Set(['acknowledged', 'failed', 'unconfirmed']);

// Words the reader typed and nothing else's (lib/queuedTurnRestore `returnsToComposer`, read off the
// echo): not another session's message, not a turn Orbit drew as its card, not a wake. Only these
// wait in the tray; a steer Orbit filed (a job's exit, a request's outcome) stays where its echo lands.
const readersOwnWords = (node: TextNode): boolean =>
  !node.sessionMessage
  && !node.sessionReplies
  && !node.itemCard
  && !node.ownerAnswer
  && !node.coordinatorDelivery
  && !node.taskStart
  && !node.scheduledRun
  && !node.startedCard
  && !node.reviewRequest
  && !node.reviewReturn
  && !node.reviewAnswers
  && !node.evidenceReview
  && !node.evidenceSendBack
  && !node.runQuestion
  && !node.runNotice
  && !node.taskFailure
  && !node.sessionOpening
  && !parseWatchWake(node.text)
  && !resolutionTurnLabel(node.text)
  && !isRunnerUpdateResume(node.text)
  && !parseLandingFixTurn(node.text)
  && !parseBackgroundWake(node.note)
  && !parseSubagentFinished(node.note)
  && !parseWorkflowFinished(node.note)
  && !orbitOnlyTurn(node)
  && !orbitWrittenTurn(node);

// A turn whose typed text is empty and whose recorded note holds Orbit's blocks, with nothing the
// person attached: Orbit opened it, so it never draws as the person's bubble (OrbitEventLine).
const orbitOnlyTurn = (node: TextNode): boolean =>
  node.text.trim() === ''
  && !!node.note?.trim()
  && !node.images?.length
  && !node.attachmentRefs?.length;

// A turn Orbit wrote, words and all, that nothing the reader attached rides on: no card or line of its
// own knows it, and it is still not the reader's message (owner 2026-12-05: a platform notice, a
// sandbox's state, a file the reply could not attach — never on the reader's side).
const orbitWrittenTurn = (node: TextNode): boolean =>
  node.authoredByOrbit === true
  && node.text.trim() !== ''
  && !node.images?.length
  && !node.attachmentRefs?.length;

function buildNodes(events: RunEvent[], turnImages?: Record<string, TurnImage[]>): Node[] {
  return buildTranscript(events, turnImages).nodes;
}

// The last build, for the second reader of the same events: the Transcript draws the nodes and the
// tray reads the unread steers, both from WorkspaceView's one `transcriptEvents`.
const lastBuild = new WeakMap<
  RunEvent[],
  { turnImages?: Record<string, TurnImage[]>; built: { nodes: Node[]; unread: UnreadSteer[] } }
>();

function transcriptOf(events: RunEvent[], turnImages?: Record<string, TurnImage[]>) {
  const cached = lastBuild.get(events);
  if (cached && cached.turnImages === turnImages) return cached.built;
  const built = buildTranscript(events, turnImages);
  lastBuild.set(events, { turnImages, built });
  return built;
}

/** The reader's steers these events leave unread, in the order they were sent. */
export function unreadSteersOf(events: RunEvent[], turnImages?: Record<string, TurnImage[]>): UnreadSteer[] {
  return transcriptOf(events, turnImages).unread;
}

/** One row for a run of legacy per-file "diff withheld while a removal scan ran" notices. */
function legacyWithheldMessage(count: number, t: TranslateFn = englishT): string {
  return t('sessions.transcriptDiffsWithheld', { count });
}

/** The runner's key for a Claude workflow agent's call: `<Workflow call id>:workflow-agent:<agent id>`
 *  (runner-go claude_workflow_transcript.go). */
const WORKFLOW_AGENT_KEY = ':workflow-agent:';

function buildTranscript(
  events: RunEvent[],
  turnImages?: Record<string, TurnImage[]>,
): { nodes: Node[]; unread: UnreadSteer[] } {
  const roots: Node[] = [];
  const byId = new Map<string, ToolNode>();
  // Stderr failures are emitted without a tool_use id by some runners. Keep the unresolved calls
  // in arrival order so a verification/parser failure can still be folded into the call it names
  // (or, for parser errors that omit the name, the most recent unresolved call).
  const openTools: Array<{ node: ToolNode; parent?: string }> = [];
  // Legacy transcripts (pre-id) carry no tool_use id / tool_result toolUseId, so a
  // result can't be matched by id. Fall back to the most recently opened tool that
  // still has no result — results arrive right after their call in those streams.
  let lastOpenTool: ToolNode | undefined;
  // The event being read: where a stand-in call is drawn (standInCall).
  let seqNow = 0;
  // Stand-in calls not yet met by their own tool_use, which takes the stand-in's place when it comes.
  const standIns = new Set<ToolNode>();
  // A sub-agent's events whose call is older than the loaded window (a tail page that starts in the
  // middle of a long workflow or Agent run) nest under a stand-in for that call, drawn where the
  // first of them is. Without it, the agent's replies and steps read as the session's own, and the
  // result it handed back drew as a raw JSON dump. Loading the older page rebuilds the transcript
  // with the real call. `childId` is the call being nested, if it is one: a Claude workflow agent's
  // key is its Workflow call's id + WORKFLOW_AGENT_KEY, which says what the missing call was.
  const standInCall = (id: string, childId?: string): ToolNode => {
    const node: ToolNode = {
      kind: 'tool',
      seq: seqNow,
      id,
      name: childId?.startsWith(id + WORKFLOW_AGENT_KEY) ? 'Workflow' : 'Agent',
      input: {},
      children: [],
    };
    byId.set(id, node);
    standIns.add(node);
    const cut = id.indexOf(WORKFLOW_AGENT_KEY);
    (cut > 0 ? into(id.slice(0, cut), id) : roots).push(node);
    return node;
  };
  // Sub-workspace events land inside their spawning Task's children; top-level events go to the top level.
  const into = (parentId?: string, childId?: string): Node[] => {
    if (!parentId) return roots;
    return (byId.get(parentId) ?? standInCall(parentId, childId)).children;
  };
  // A task retry re-sends the exact brief that opened the run, but its new user event has no
  // `taskStart` payload of its own. Keep the control-plane snapshot from that run only while a
  // retryable failure is waiting, so the re-sent brief keeps the same card shape without treating
  // an arbitrary message that happens to contain the brief as a task start.
  type TaskStartReplay = { text: string; card: TaskStart };
  const taskStartByParent = new Map<string, TaskStartReplay>();
  const taskStartRetryByParent = new Map<string, TaskStartReplay>();
  const parentKey = (parentId?: string): string => parentId ?? '';
  const armTaskStartRetry = (parentId?: string) => {
    const start = taskStartByParent.get(parentKey(parentId));
    if (start) taskStartRetryByParent.set(parentKey(parentId), start);
  };
  const taskStartForRetry = (parentId: string | undefined, text: string): TaskStart | undefined => {
    const key = parentKey(parentId);
    const retry = taskStartRetryByParent.get(key);
    // Any next user turn closes the retry window. Only an exact replay of the recorded brief gets
    // the card; a new message remains an ordinary user bubble.
    taskStartRetryByParent.delete(key);
    return retry?.text === text ? retry.card : undefined;
  };
  // A sign-in failure is reported once per dispatch, so a session that is picked up again
  // reports the identical one seconds later. That card is a remedy, not a log line: stacking
  // two says nothing new and puts two live copies of a sign-in there is only one of — with two
  // codes to read and two Cancels for the same relay. A repeat folds into the card above it.
  const authError = (parentId: string | undefined, seq: number, message: string, ts?: string) => {
    armTaskStartRetry(parentId);
    const list = into(parentId);
    const prev = list[list.length - 1];
    if (prev?.kind === 'authError' && prev.message === message) return;
    if (openAuth) openAuth.settled ??= 'superseded';
    openAuth = { kind: 'authError', seq, message, ts };
    list.push(openAuth);
  };
  // The latest sign-in card whose outcome is still open. A next message supersedes it (its Retry
  // would re-send that message, not the one the failure ate); the agent doing work afterwards
  // resolves it — even past a later message, since that work is what the sign-in was for.
  let openAuth: AuthErrorNode | undefined;
  // "Switched to … — … is signed out" lines not yet followed by anything. Once the conversation
  // moves on, the switch is history and drops to the muted tone with the card it came with.
  let openSwitches: NoticeNode[] = [];
  const settleAccountSwitches = () => {
    for (const n of openSwitches) n.settled = true;
    openSwitches = [];
  };
  const agentWorked = () => {
    if (openAuth) openAuth.settled = 'resolved';
    openAuth = undefined;
    settleAccountSwitches();
  };
  // Only the latest auto-retry card is live; the ones above it describe outages that are over.
  // "Over" is decided by the next user message, whoever sent it: the retry firing, the user
  // retrying by hand, and the user typing something else all land as one. Without this, a
  // session that recovered would keep the card of the outage it recovered from, and — since
  // the armed retry is cleared once it fires — render it as "nothing pending".
  let liveRetry: AutoRetryNode | undefined;
  const autoRetry = (
    parentId: string | undefined,
    seq: number,
    message: string,
    variant: AutoRetryVariant,
    ts?: string,
  ) => {
    armTaskStartRetry(parentId);
    const list = into(parentId);
    // The same failure again, straight after the last one, is the same outage: one card, counted
    // (docs/mocks/agy-network-issue-retry). It takes the newer seq and time, so it is still the live card.
    const last = list[list.length - 1];
    if (last?.kind === 'autoRetry' && !last.stale && last.message === message && last.variant === variant) {
      last.seq = seq;
      last.times = (last.times ?? 1) + 1;
      if (ts) last.ts = ts;
      liveRetry = last;
      return;
    }
    if (liveRetry) liveRetry.stale = true;
    // A quota is usually spent on the message that just went out, which puts that bubble
    // directly above the card — quoting it there is the same sentence twice, and it is the
    // tallest thing in the card. A textless bubble (image-only turn) is not what
    // `lastUserMessageText` would re-send, so it doesn't count as the message being above.
    const prev = list[list.length - 1];
    const afterUserMsg = prev?.kind === 'user' && !!prev.text.trim();
    liveRetry = { kind: 'autoRetry', seq, message, variant, afterUserMsg, ...(ts ? { ts } : {}) };
    list.push(liveRetry);
  };
  // The latest free-model failure still offering the next model.
  let liveFreeModel: FreeModelNode | OrbitModelsStopNode | undefined;
  const outageOver = () => {
    if (liveRetry) liveRetry.stale = true;
    liveRetry = undefined;
    if (liveFreeModel) liveFreeModel.stale = true;
    liveFreeModel = undefined;
  };
  // An engine's stderr is its own running log, not this turn's. Codex re-reports
  // "codex_core::util: Custom tool call output is missing for call id: …" on every request for
  // the rest of a conversation whose history lost one tool result — 217 identical red lines in
  // one observed session, one per turn, interleaved with the work being done. The line is still
  // worth showing (a runtime's only account of why it failed to come up arrives on stderr), so a
  // repeat folds into the first one's row as a count instead of taking a row of its own.
  //
  // Keyed on the line minus its leading timestamp: the engines that log at all stamp every line,
  // so raw text is unique per occurrence and nothing would ever fold. Folding across parents
  // (rather than per sub-workspace) is deliberate — one process writes the stderr, and which tool
  // call happened to be open when it flushed is incidental.
  const stderrSeen = new Map<string, ErrorNode>();
  const diagnosticSeen = new Map<string, DiagnosticNode>();
  let lastStderr:
    | { error: ErrorNode; seq: number; continuing: boolean }
    | { tool: ToolNode; seq: number; continuing: boolean }
    | undefined;
  const removeOpenTool = (tool: ToolNode) => {
    const index = openTools.findIndex((entry) => entry.node === tool);
    if (index >= 0) openTools.splice(index, 1);
  };
  const unresolvedTool = (name: string, parentId?: string): ToolNode | undefined => {
    const wanted = name.trim().toLowerCase();
    for (let i = openTools.length - 1; i >= 0; i--) {
      const entry = openTools[i];
      if (entry.parent !== parentId || entry.node.result) continue;
      if (!wanted || entry.node.name.toLowerCase() === wanted) return entry.node;
    }
    return undefined;
  };
  const structuredDiagnostic = (
    parentId: string | undefined,
    seq: number,
    raw: unknown,
    fallbackMessage: string,
  ): boolean => {
    const diagnostic = parseRunDiagnostic(raw, fallbackMessage);
    if (!diagnostic) return false;
    // The tracing timestamp belongs to the log record, not to the diagnosis. Strip it before
    // folding repeated startup reports from retries into one row, as the legacy stderr path does.
    // A model refresh includes a fresh request/cf-ray id on every attempt. When the runner gives
    // us a stable diagnostic code, that volatile suffix must not turn one incident into two rows.
    // For older structured producers without a code, normalize the common ids while retaining the
    // rest of the message so genuinely different diagnostics stay separate.
    const stableMessage = diagnostic.code
      ? ''
      : diagnostic.message
          .replace(/request id:\s*\S+/gi, 'request id: <id>')
          .replace(/cf-ray:\s*\S+/gi, 'cf-ray: <id>');
    const key = [
      diagnostic.component ?? '',
      diagnostic.phase ?? '',
      diagnostic.severity ?? '',
      diagnostic.impact ?? '',
      diagnostic.recoverable === true ? 'true' : diagnostic.recoverable === false ? 'false' : '',
      diagnostic.code ?? '',
      stableMessage.replace(LEADING_TIMESTAMP, ''),
    ].join('\u0000');
    const previous = diagnosticSeen.get(key);
    if (previous) {
      previous.repeats = (previous.repeats ?? 1) + 1;
      return true;
    }
    const node: DiagnosticNode = { kind: 'diagnostic', seq, ...diagnostic };
    diagnosticSeen.set(key, node);
    into(parentId).push(node);
    return true;
  };
  const engineStderr = (parentId: string | undefined, seq: number, line: string) => {
    // apply_patch writes the explanation over several stderr events. Once the first line is tied to
    // a tool call, keep un-timestamped continuation lines on that card even if another tool_use was
    // interleaved or the event sequence has a gap. A timestamp starts a new logger record.
    if (lastStderr && 'tool' in lastStderr && lastStderr.continuing && !LEADING_TIMESTAMP.test(line)) {
      const result = lastStderr.tool.result;
      if (result) {
        const previous = resultText(result.content);
        lastStderr.tool.result = { ...result, content: `${previous}\n${line}` };
        lastStderr.seq = seq;
        return;
      }
      lastStderr = undefined;
    }
    if (
      lastStderr &&
      'error' in lastStderr &&
      seq > 0 &&
      lastStderr.seq + 1 === seq &&
      lastStderr.continuing &&
      !LEADING_TIMESTAMP.test(line)
    ) {
      lastStderr.error.message += `\n${line}`;
      lastStderr.seq = seq;
      return;
    }
    const failure = parseToolFailureSummary(line);
    if (failure) {
      const tool = unresolvedTool(failure.tool, parentId);
      if (tool) {
        tool.result = { content: line, isError: true, seq };
        removeOpenTool(tool);
        lastStderr = { tool, seq, continuing: canStartStderrContinuation(line) };
        return;
      }
    }
    const key = line.replace(LEADING_TIMESTAMP, '');
    const prev = stderrSeen.get(key);
    if (prev) {
      prev.repeats = (prev.repeats ?? 1) + 1;
      lastStderr = { error: prev, seq, continuing: canStartStderrContinuation(line) };
      return;
    }
    const node: ErrorNode = { kind: 'error', seq, message: line };
    stderrSeen.set(key, node);
    lastStderr = { error: node, seq, continuing: canStartStderrContinuation(line) };
    into(parentId).push(node);
  };

  // User bubbles by turn, so a delivery report that lands after one can amend it. A
  // message is never re-rendered as sent by a later event — only ever as failed.
  const userByTurn = new Map<string, TextNode>();
  // The reader's steers not drawn yet, by turn: each waits here, with the parent its echo named,
  // until its delivery settles and it is drawn at that point (UnreadSteer).
  const unreadSteers = new Map<string, { node: TextNode; parent: string | undefined }>();
  const drawSettledSteer = (turnId: string) => {
    const waiting = unreadSteers.get(turnId);
    if (!waiting) return;
    unreadSteers.delete(turnId);
    into(waiting.parent).push(waiting.node);
  };
  // Whether this turn has already put a row on screen that accounts for how it went: a reply, the
  // runner's own error (or the sign-in / auto-retry card it earns), or the user's own interrupt.
  // `turn_end` speaks only when none of them did — in the recorded corpus every codex `failed`
  // turn already carries its own error, usually "You've hit your usage limit", where "send the
  // message again" would be wrong advice; and 190 of the 200 `error_during_execution` turns are
  // the user pressing stop, already drawn as "⊘ interrupted".
  //
  // An engine's stderr deliberately does NOT count. It is a diagnosis, not an account of the turn:
  // it never says the turn produced no reply, nor what to do about it. All ten of the observed
  // silent-evaporation turns carry one ("No conversation found with session ID: …") and nothing
  // else, so letting stderr stand as the turn's account would leave this fix doing nothing for the
  // very case that asked for it.
  let turnAccountedFor = false;
  // The turn's last top-level assistant text so far: what its foot copies once `turn_end` arrives.
  // Narration between tool calls is overwritten by whatever follows it, so what is left when the
  // turn ends is the answer the turn ended on.
  let turnReply: string | undefined;
  let turnReplySeq: number | undefined;
  let turnReplyTranslation: ReplyTranslation | undefined;
  // Whether the turn now open was opened by a message the owner wrote with translation on: its
  // replies are translated by the server, so one without a translation yet is waiting for it.
  let turnTranslated = false;
  // The `turnHead` the turn now open is drawn from — the message that opened it, until its
  // `turn_end` closes it. What says how long that turn worked once the end arrives.
  let turnHead: TextNode['turnHead'];
  let legacyWithheld: { node: NoticeNode; count: number; turn: string | null | undefined } | undefined;
  // The runner's launch pair for a bg_run job (lib/bgJobCard `isRunnerJobLaunch`): the job's card is its
  // bg_run call, so neither half draws, and its result must not fall to whichever call is still open.
  const runnerJobLaunches = new Set<string>();
  for (const ev of events) {
    seqNow = ev.seq;
    const p = ev.payload ?? {};
    const parent: string | undefined = p.parentToolUseId;
    const legacy =
      ev.type === 'system' &&
      p.subtype === 'secret_patch_withheld' &&
      typeof p.path === 'string' &&
      [
        "Orbit is still checking this runner's checkouts for a secret the owner removed, so it left this diff out of what it reports for now. Nothing in the file is known to hold a secret; its diff shows again with the session's next report.",
        "Orbit could not read its record of files that held a secret's value on this runner, so it left this diff out of what it reports. Nothing in the file is known to hold a secret.",
      ].some((template) => p.notice === `${p.path}: ${template}`);
    if (!legacy || legacyWithheld?.turn !== ev.turnId) legacyWithheld = undefined;

    // A tool_use/tool_result can sit between the first stderr line and its un-timestamped
    // continuation. Other transcript events are a hard boundary for the pending log.
    if (ev.type !== 'system' && ev.type !== 'tool_use' && ev.type !== 'tool_result') lastStderr = undefined;
    switch (ev.type) {
      case 'user': {
        outageOver();
        if (openAuth) openAuth.settled ??= 'superseded';
        settleAccountSwitches();
        // The composer's just-sent previews join in by turnId (instant, local object URLs);
        // the runner also echoes durable image refs in the event payload, used when there's
        // no local preview (after a reload, or the server-seeded first turn). An image-only
        // turn has empty text, so still render a bubble when there are images for it.
        const imgs = ev.turnId ? turnImages?.[ev.turnId] : undefined;
        // New events echo `attachments` (id+mime+name, any type); older ones echo `images`
        // (id only, all images). Carry mime/name through so the bubble can tell an inline
        // image from a downloadable file.
        const rawRefs: any[] | undefined = Array.isArray(p.attachments)
          ? p.attachments
          : Array.isArray(p.images)
            ? p.images
            : undefined;
        const refs = rawRefs
          ?.filter((a) => a && typeof a.id === 'string')
          .map((a) => ({
            id: String(a.id),
            mime: typeof a.mime === 'string' ? a.mime : undefined,
            name: typeof a.name === 'string' ? a.name : undefined,
          }));
        // One message, one bubble. A steer the engine provably never read is handed back and
        // re-delivered as the ordinary message it would have been — same row, same turn id — so
        // its second `user` event is the same message arriving, not another one. Amend the bubble
        // that is already there, in the place the person typed it, instead of showing what they
        // sent twice. Only steer → message: nothing else re-announces a turn this way, and a
        // re-leased message turn (which arrives as a continuation nudge) must keep its own line.
        // Where the person's words end is what the apiserver recorded when it stored the event,
        // never a guess from the text (see lib/deliveredMessage).
        const recorded = splitRecordedNote(p);
        // The item an exception delivery is about, when the control plane recorded one (see
        // lib/openItemDelivery). Read off the event rather than out of the text, so a delivery that
        // carries no card keeps the reading it has always had.
        const itemCard = parseOpenItemDelivery(p) ?? undefined;
        // And for the owner's answer handed to the coordinator (lib/ownerAnswer).
        const ownerAnswer = parseOwnerAnswer(p) ?? undefined;
        // And for a fact told to this session, or the answer to its criteria proposal (lib/coordinatorDelivery).
        const coordinatorDelivery = parseCoordinatorDelivery(p) ?? undefined;
        // The same for a task run's opening turn (lib/taskStartCard): use the payload, or the
        // opening payload's snapshot for an exact retry, never infer a new card from text alone.
        const text = recorded ? recorded.text : p.text ? String(p.text) : '';
        // The platform's ask for a coordinator's handoff note is not a message anyone sent: the
        // conversation shows the handoff's own row instead (docs/coordinator-handoff.md).
        if (text.startsWith(COORDINATOR_HANDOFF_PROMPT_HEAD)) break;
        const taskStartFromPayload = parseTaskStartCard(p);
        const retriedTaskStart = taskStartForRetry(parent, text);
        const taskStart = taskStartFromPayload ?? retriedTaskStart;
        const scheduledRun = !parent && !taskStart ? parseScheduledRunOpening(p, text) ?? undefined : undefined;
        const startedCard = parseProjectStarted(p) ?? undefined;
        const sessionMessage = parseSessionMessage(p) ?? undefined;
        const externalSender = parseExternalSender(p.externalSender) ?? undefined;
        const sessionReplies = parseSessionReplies(p) ?? undefined;
        const reviewRequest = parseConfirmationReviewRequest(p) ?? undefined;
        const reviewReturn = parseConfirmationReturn(p) ?? undefined;
        const reviewAnswers = parseConfirmationAnswers(p) ?? undefined;
        const evidenceReview = parseEvidenceReview(p) ?? undefined;
        const evidenceSendBack = parseEvidenceSendBack(p) ?? undefined;
        const runQuestion = parseRunQuestion(p) ?? undefined;
        const runNotice = parseRunNoticeCard(p) ?? undefined;
        const taskFailure = parseTaskFailure(p) ?? undefined;
        const sessionOpening = parseSessionOpening(p) ?? undefined;
        const priorSteer = ev.turnId ? userByTurn.get(ev.turnId) : undefined;
        if (priorSteer?.steer && p.steer !== true) {
          priorSteer.steer = false;
          priorSteer.withdrawable = undefined;
          priorSteer.delivery = typeof p.delivery === 'string' ? p.delivery : undefined;
          priorSteer.deliveryReason = undefined;
          if (p.text) {
            priorSteer.text = recorded ? recorded.text : String(p.text);
            priorSteer.note = recorded?.note;
          }
          if (refs && refs.length) priorSteer.attachmentRefs = refs;
          // Still in the tray — the engine never read it — so it is drawn now, where it arrived as
          // the message that opens a turn of its own.
          if (unreadSteers.has(ev.turnId!)) {
            if (!parent) {
              priorSteer.turnHead = {};
              turnHead = priorSteer.turnHead;
            }
            drawSettledSteer(ev.turnId!);
          }
          break;
        }
        const translation = turnTranslationOf(p.translation);
        if (!parent && !p.steer && translation) {
          turnTranslated = translation.state === 'DONE' || translation.state === 'SENT_AS_WRITTEN';
        }
        if (p.text || (imgs && imgs.length) || (refs && refs.length)) {
          const node: TextNode = {
            kind: 'user',
            seq: ev.seq,
            text,
            ...(translation ? { translation } : {}),
            note: recorded?.note,
            itemCard,
            ownerAnswer,
            coordinatorDelivery,
            taskStart,
            scheduledRun,
            startedCard,
            sessionMessage,
            externalSender,
            repliedTo: typeof p.repliedTo === 'string' && p.repliedTo.trim() ? p.repliedTo : undefined,
            sentByReader: p.sentByReader === true || undefined,
            sessionReplies,
            reviewRequest,
            reviewReturn,
            reviewAnswers,
            evidenceReview,
            evidenceSendBack,
            runQuestion,
            runNotice,
            taskFailure,
            sessionOpening,
            authoredByOrbit: p.authoredByOrbit === true || undefined,
            ts: ev.ts,
            images: imgs,
            attachmentRefs: refs,
            delivery: typeof p.delivery === 'string' ? p.delivery : undefined,
            deliveryReason: typeof p.deliveryReason === 'string' ? p.deliveryReason : undefined,
            steer: p.steer === true,
            withdrawable: p.withdrawable === true ? true : undefined,
            turnId: ev.turnId ?? undefined,
            shell: p.shell === true,
          };
          if (taskStart) {
            taskStartByParent.set(parentKey(parent), { text, card: taskStart });
          }
          if (ev.turnId) userByTurn.set(ev.turnId, node);
          if (!parent && !node.steer) {
            node.turnHead = {};
            turnHead = node.turnHead;
          }
          if (
            node.steer
            && ev.turnId
            && node.delivery !== WITHDRAWN_DELIVERY
            && !SETTLED_STEER_DELIVERY.has(node.delivery ?? '')
            && readersOwnWords(node)
          ) {
            unreadSteers.set(ev.turnId, { node, parent });
          } else {
            into(parent).push(node);
          }
        }
        break;
      }
      case 'user_delivery': {
        // The runner's own account of what happened to a message it was given. It names its
        // turn in the payload because a delivery settles on the writer's schedule, not the
        // conversation's — the turn in progress when it settles is often a different one.
        const turnId = typeof p.turnId === 'string' ? p.turnId : ev.turnId;
        const node = turnId ? userByTurn.get(turnId) : undefined;
        if (node && typeof p.delivery === 'string') {
          node.delivery = p.delivery;
          node.deliveryReason = typeof p.reason === 'string' ? p.reason : undefined;
          // A steer waiting in the tray leaves it here: drawn at the point it was read (or found
          // undelivered), or — dropped unread by the engine — never drawn at all.
          if (turnId && p.delivery === WITHDRAWN_DELIVERY) unreadSteers.delete(turnId);
          else if (turnId && SETTLED_STEER_DELIVERY.has(p.delivery)) drawSettledSteer(turnId);
        }
        break;
      }
      case 'assistant':
        if (p.text) {
          const text = String(p.text);
          // Every branch below leaves a row — a reply, an error line, or a card — so the turn has
          // spoken for itself either way.
          turnAccountedFor = true;
          // A Claude API error (e.g. content filtering) comes back as an assistant text
          // block, not an `error` event — render it as an error so the failed turn is
          // unmistakable instead of looking like a normal reply. An expired sign-in arrives
          // the same way but gets its own card: the fix is a human action, so a bare error
          // line would leave the user staring at a diagnosis with no remedy.
          if (isAuthErrorText(text)) authError(parent, ev.seq, text, ev.ts);
          // A spent account quota arrives the same way again, and so does the provider simply
          // being unable to answer right now. Those two fix themselves: their card carries the
          // pending auto-retry rather than an action for the user. Everything else keeps the
          // bare error line — an API error we cannot place is one a re-send would reproduce.
          else if (isUsageLimitErrorText(text)) autoRetry(parent, ev.seq, text, 'quota', ev.ts);
          else if (isRetryableApiErrorText(text)) autoRetry(parent, ev.seq, text, 'apiError', ev.ts);
          else if (isApiErrorText(text)) into(parent).push({ kind: 'error', seq: ev.seq, message: text });
          else {
            const siblings = into(parent);
            agentWorked();
            // A sub-agent's report to its caller is never translated (parentToolUseId).
            const translation = parent ? undefined : replyTranslationOf(p.translation);
            // Already in the owner's language: the translation is the reply, so draw the reply alone.
            const replyTranslation = translationUnchanged(translation, text) ? undefined : translation;
            siblings.push({
              kind: 'assistant',
              seq: ev.seq,
              text,
              ...(replyTranslation ? { replyTranslation } : {}),
              ...(!parent && !translation && turnTranslated ? { awaitsTranslation: true } : {}),
            });
            if (siblings === roots) {
              turnReply = text;
              turnReplySeq = ev.seq;
              turnReplyTranslation = replyTranslation;
            }
          }
        }
        break;
      case 'thinking': {
        // A run of blocks folds into one row. A provider closes a block per tool call — DeepSeek
        // writes 10 per turn at the median, 51 at p90, 115 at the worst — and folded, those were
        // that many identical "Thinking" lines, which is noise rather than a record. Only
        // ADJACENT blocks merge: one either side of a tool call stays its own row, where it is
        // what explains that call. ⌘F still resolves a hit inside a merged row, because a lookup
        // takes the last `data-seq` at or before the target (see SessionFind's elementForSeq).
        if (!p.text) break;
        const text = String(p.text);
        const ms = typeof p.thinkingMs === 'number' ? p.thinkingMs : undefined;
        const siblings = into(parent);
        const prev = siblings[siblings.length - 1];
        if (prev && prev.kind === 'thinking') {
          prev.text += `\n\n${text}`;
          prev.blocks = (prev.blocks ?? 1) + 1;
          if (ms !== undefined) prev.thinkingMs = (prev.thinkingMs ?? 0) + ms;
        } else {
          siblings.push({ kind: 'thinking', seq: ev.seq, text, thinkingMs: ms });
        }
        break;
      }
      case 'tool_use': {
        if (isRunnerJobLaunch(String(p.name ?? ''), String(p.id ?? ''), p.input)) {
          runnerJobLaunches.add(String(p.id));
          break;
        }
        const id = String(p.id ?? '');
        const standIn = byId.get(id);
        const node: ToolNode = {
          kind: 'tool',
          seq: ev.seq,
          id,
          name: String(p.name ?? 'tool'),
          input: p.input,
          truncated: ev.truncated,
          children: [],
          ts: ev.ts,
        };
        agentWorked();
        if (standIn && standIns.has(standIn)) {
          // A call its own events got here before: it is the stand-in, from now on with its name and input.
          standIns.delete(standIn);
          Object.assign(standIn, { name: node.name, input: node.input, truncated: node.truncated, ts: node.ts });
          openTools.push({ node: standIn, parent });
          lastOpenTool = standIn;
          break;
        }
        if (id) byId.set(id, node);
        openTools.push({ node, parent });
        into(parent, id).push(node);
        lastOpenTool = node;
        break;
      }
      case 'tool_result': {
        if (p.toolUseId && runnerJobLaunches.has(String(p.toolUseId))) break;
        const toolUseId = p.toolUseId ? String(p.toolUseId) : '';
        // Only a result that names no call (a legacy stream) falls to the call still open: one that
        // names a call older than the loaded window belongs to that call, not to whichever is open.
        // A workflow agent's is drawn in a stand-in for its call, as the agent's other events are.
        const t = toolUseId
          ? byId.get(toolUseId) ??
            (parent && toolUseId.startsWith(parent + WORKFLOW_AGENT_KEY) ? standInCall(toolUseId) : undefined)
          : lastOpenTool && !lastOpenTool.result
            ? lastOpenTool
            : undefined;
        if (t) {
          t.result = { content: p.content, isError: !!p.isError, seq: ev.seq, truncated: ev.truncated, ts: ev.ts };
          removeOpenTool(t);
          if (lastStderr && 'tool' in lastStderr && lastStderr.tool === t) lastStderr = undefined;
          if (t === lastOpenTool) lastOpenTool = undefined;
        } else {
          into(parent).push({
            kind: 'result',
            seq: ev.seq,
            content: p.content,
            isError: !!p.isError,
            truncated: ev.truncated,
          });
        }
        break;
      }
      // turn_end is emitted only for the top-level turn (never inside a sub-workspace).
      case 'turn_end': {
        // The turn is over, and this is the last chance to say it never answered. What used to be
        // here was a divider whose entire style is `margin: 12px 0` — so a turn that failed
        // contributed twelve pixels of blank, and if the engine happened to write to stderr the
        // reader got one raw line ("No conversation found with session ID: …") and no statement
        // that the turn had failed at all. The runner has always reported it: every `turn_end`
        // carries the engine's `subtype`. But a runner too old to send one says nothing about how
        // the turn went, and a failure invented out of that silence is the same lie facing the
        // other way.
        const subtype = typeof p.subtype === 'string' ? p.subtype : '';
        const failed = subtype !== '' && !TURN_FINISHED_SUBTYPES.has(subtype) && !turnAccountedFor;
        // However the turn went, it was working until now: the head row states that span. A
        // failure is still an end — the answer above the error line took that long to not arrive.
        if (turnHead) {
          turnHead.endTs = ev.ts;
          turnHead = undefined;
        }
        if (failed) armTaskStartRetry(parent);
        roots.push(
          failed
            ? { kind: 'error', seq: ev.seq, message: TURN_ENDED_WITHOUT_REPLY }
            : {
                kind: 'divider',
                seq: ev.seq,
                ts: ev.ts,
                reply: turnReply,
                ...(turnReplyTranslation ? { replySeq: turnReplySeq, replyTranslation: turnReplyTranslation } : {}),
              },
        );
        turnAccountedFor = false;
        turnReply = undefined;
        turnReplySeq = undefined;
        turnReplyTranslation = undefined;
        turnTranslated = false;
        break;
      }
      case 'interrupt':
        turnAccountedFor = true;
        // A Stop's interrupt carries its `requestId` (or nothing, from engines without one); the
        // runner marks a turn it tore down on its way out with `reason: runner_restart`
        // (runner-go's watchShutdownDrain).
        into(parent).push({
          kind: 'interrupt',
          seq: ev.seq,
          runnerRestart: p.reason === 'runner_restart',
          ...(p.reason === RUNNER_UPDATE_INTERRUPT_REASON
            ? { runnerUpdate: typeof p.targetVersion === 'string' && p.targetVersion ? p.targetVersion : null }
            : {}),
        });
        break;
      case 'error': {
        // The runner reports a signed-out engine as an error event rather than assistant text
        // (there is no model in the loop yet — it never got to spawn), but the remedy is the
        // same human action, so it earns the same card instead of a bare error line.
        // stripAnsi: an engine that colours its output reaches here through the runner verbatim,
        // and the ESC byte is invisible in HTML — what would show is literal "[31m" garbage.
        const msg = stripAnsi(String(p.message ?? 'error'));
        turnAccountedFor = true;
        // A SubAgent's stays a plain line: the offer would move this session's model, not the child's.
        if (p.code === FREE_MODEL_UNAVAILABLE && typeof p.model === 'string' && !parent) {
          outageOver();
          liveFreeModel = { kind: 'freeModel', seq: ev.seq, message: msg, model: p.model };
          into(parent).push(liveFreeModel);
          break;
        }
        if (isOrbitModelsStop(p.code) && !parent) {
          outageOver();
          liveFreeModel = { kind: 'orbitModelsStop', seq: ev.seq, code: p.code, message: msg };
          into(parent).push(liveFreeModel);
          break;
        }
        // The Claude region check (docs/claude-region-check-contract.md §9, §10): a refusal is the held
        // session's card's to say, with its ways out, so it draws no line here; a turn stopped by a
        // confirmed flip has no card, and says its sentence without the code.
        const region = claudeRegionErrorLine(msg);
        if (region === null) break;
        if (region !== undefined) into(parent).push({ kind: 'error', seq: ev.seq, message: region });
        else if (isAuthErrorText(msg)) authError(parent, ev.seq, msg, ev.ts);
        // Codex reports quota failures as `error` events. Give them the same card as quota
        // assistant text so they carry the session's pending retry.
        else if (isUsageLimitErrorText(msg)) autoRetry(parent, ev.seq, msg, 'quota', ev.ts);
        // A provider too busy to answer is the same pause here as in a reply (Codex reports it as
        // the turn's error): the server has armed the re-send, so it earns the card that says so.
        else if (isRetryableApiErrorText(msg)) autoRetry(parent, ev.seq, msg, 'apiError', ev.ts);
        else into(parent).push({ kind: 'error', seq: ev.seq, message: msg });
        break;
      }
      case 'system':
        // A deliberate heads-up from the runner (see NoticeNode) — the turn itself was fine.
        if (p.notice) {
          lastStderr = undefined;
          if (legacyWithheld) {
            legacyWithheld.count++;
            legacyWithheld.node.message = legacyWithheldMessage(legacyWithheld.count);
            legacyWithheld.node.withheldFiles = legacyWithheld.count;
            break;
          }
          const notice: NoticeNode = {
            kind: 'notice',
            seq: ev.seq,
            message: String(p.notice),
            ...(isMainCheckoutChanged(p) || isMainCheckoutResult(p) ? { mainCheckout: p } : {}),
            ...(p.subtype === 'agy_hooks_trusted' ? { confirmed: true } : {}),
            ...(typeof p.childSessionId === 'string' ? { childSessionId: p.childSessionId } : {}),
            ...(p.noticeKind === ANTIGRAVITY_STEPS_INCOMPLETE_NOTICE_KIND ? { stepsIncomplete: true } : {}),
            ...(p.noticeKind === 'engine-switched' && p.fromEngine in ENGINE_CLI_NAMES && p.toEngine in ENGINE_CLI_NAMES
              ? { engineSwitch: { from: p.fromEngine, to: p.toEngine, model: p.model ?? null } }
              : {}),
          };
          if (legacy) {
            notice.message = legacyWithheldMessage(1);
            notice.withheldFiles = 1;
            legacyWithheld = { node: notice, count: 1, turn: ev.turnId };
          }
          if (p.noticeKind === 'pool-member-switched' || p.noticeKind === ANTIGRAVITY_STEPS_INCOMPLETE_NOTICE_KIND) {
            openSwitches.push(notice);
          }
          into(parent).push(notice);
          break;
        }
        // Runner stderr (e.g. "No conversation found with session ID: …") — surface as
        // an error so the user sees why the turn failed instead of a silent blank turn.
        // Except for the lines that are noise from Orbit's own env injection.
        //
        // Stripped of ANSI on the way in: codex colours its stderr, and the codes have to be gone
        // before two lines can be compared for folding, not just before they are displayed. The
        // runner strips them at the source now (runner-go/ansi.go), but every event already
        // stored carries them.
        // Keep the legacy truthiness/String conversion for old payloads whose stderr was not a
        // string; current runners always send text, but older persisted events must render the
        // same way after a reload.
        const line = p.stderr ? stripAnsi(String(p.stderr)).trim() : '';
        // New runners annotate startup/auxiliary stderr with its impact. A recoverable or
        // degraded diagnostic is deliberately kept out of the legacy red error path; if the
        // annotation is absent or malformed, retain the old behavior for rolling compatibility.
        const diagnostic = p.diagnostic ?? legacyRecoverableDiagnostic(line);
        if (diagnostic && structuredDiagnostic(parent, ev.seq, diagnostic, line)) {
          lastStderr = undefined;
        } else if (line && !isBenignEngineStderr(line)) engineStderr(parent, ev.seq, line);
        else lastStderr = undefined;
        // A `resumed` begins a new engine run: a retry loop prints the same refusal per
        // attempt, and each attempt's failure is its own error row. The fold is per run,
        // not per session — reset it so the next identical line starts a new row.
        if (p.subtype === 'resumed') {
          stderrSeen.clear();
          diagnosticSeen.clear();
          lastStderr = undefined;
        }
        break;
      default:
        break;
    }
  }
  const unread = [...unreadSteers.values()].map(({ node }): UnreadSteer => ({
    turnId: node.turnId!,
    seq: node.seq,
    ts: node.ts,
    text: node.text,
    images: node.images,
    attachmentRefs: node.attachmentRefs,
    delivery: node.delivery,
    withdrawable: node.withdrawable,
    ...(node.translation ? { translation: node.translation } : {}),
  }));
  return { nodes: roots, unread };
}

/**
 * The half-written reply: `text_delta` / `thinking_delta` chunks, which are broadcast but never
 * persisted, so they have no event of their own to be ordered by.
 *
 * Carried on a context rather than as a prop because `Transcript` is memo'd and a chunk arrives
 * every few ms: a prop would rebuild the whole transcript on each one. A context re-renders only
 * `StreamingDrafts` itself, leaving the memo intact.
 */
export const StreamingDraftsCtx = createContext<{
  text: string;
  think: string;
  /** When this stretch of reasoning began, for the live row's clock. Absent on a page opened
   *  mid-block: the deltas carry no time of their own, so a duration is knowable only from having
   *  watched it arrive. */
  thinkStartedAt?: number;
} | null>(null);

/**
 * Whole-output snapshots for user-run foreground shells. Like streaming drafts, these events are
 * broadcast-only and can update frequently, so the context lets the tiny output leaf re-render
 * without invalidating the memoized transcript tree.
 */
export const LiveToolOutputsCtx = createContext<LiveToolOutputs>(EMPTY_LIVE_TOOL_OUTPUTS);

/**
 * The workspace's background sub-agents and workflows as the console sees them: the live progress
 * frames (broadcast-only `task_progress`) and which launching calls are still running (the tray's
 * list). The share page and the export mount none, and draw the ended progress alone.
 */
export type TaskActivity = { live: LiveTaskProgress; running: ReadonlySet<string> };
export const TaskActivityCtx = createContext<TaskActivity>({ live: EMPTY_LIVE_TASK_PROGRESS, running: new Set() });

/** One call's progress — live while it runs, then what its end carried — and whether it runs. */
type TaskLookup = {
  progress: (id: string) => TaskProgress | null;
  running: (id: string) => boolean;
  /** A background SubAgent's end as the transcript tells it, for a call whose run this page has not read. */
  subagentEnd: (id: string) => SubagentEnd | null;
};
const TaskLookupCtx = createContext<TaskLookup>({ progress: () => null, running: () => false, subagentEnd: () => null });

/** The session's SubAgent runs by `delegate` call (lib/subagentRuns.ts). Empty where nothing reads them: a
 *  share page, an export. */
export const SubagentRunsCtx = createContext<ReadonlyMap<string, SubagentRunView>>(new Map());

/** What each SubAgent is waiting for a person to approve, by its `delegate` call: the action of the card it asked
 *  in the parent's approval area (docs/subagent-design.md §5.3). Empty where no card can be answered. */
export const SubagentWaitingCtx = createContext<ReadonlyMap<string, string>>(new Map());

function StreamingDrafts({ lastTurnEnd }: { lastTurnEnd: number }) {
  const drafts = useContext(StreamingDraftsCtx);
  const translating = useContext(TranslationCtx)?.on === true;
  // Whether the reader opened the reasoning, held here rather than in the row: the row unmounts
  // each time a block settles, and a reader who opened one wants the next block of the same turn
  // open too. A turn's end puts it back to folded. Read off the transcript's last `turn_end` rather
  // than off `live`: a reply sent right after a turn ends starts the next one before the session's
  // status says it ever stopped. Its seq, not a count, so loading older pages changes nothing.
  const [thinkOpen, setThinkOpen] = useState(false);
  useEffect(() => {
    setThinkOpen(false);
  }, [lastTurnEnd]);
  if (!drafts) return null;
  return (
    <>
      {drafts.think && (
        <ThinkingStream
          text={drafts.think}
          startedAt={drafts.thinkStartedAt}
          open={thinkOpen}
          onToggle={() => setThinkOpen((o) => !o)}
        />
      )}
      {drafts.text && (translating ? (
        // Settings › Translation (2A): the English is all there is until the block completes.
        <div className="chat-translated-reply is-pending">
          <StreamingMessage text={drafts.text} />
          <ReplyTranslationFoot pending flipped={false} onFlip={() => {}} />
        </div>
      ) : (
        <StreamingMessage text={drafts.text} />
      ))}
    </>
  );
}

/**
 * Reasoning as it streams, folded to one row by default: the row that a settled block shows, with
 * a clock and a character count that keep moving, so the reader sees it working without a box of
 * italic text scrolling at the tail of every turn (owner, 2026-11-11;
 * docs/mocks/thinking-fold-live).
 *
 * Opened, it is a viewport about ten lines tall that keeps itself at the newest line,
 * rather than an unbounded block. Unbounded, a stretch of it pushed the answer — and the tool
 * calls on the way to it — out of a pane pinned to the tail, and the fold at the end then took
 * back a page of height at once, moving whatever the reader was looking at.
 *
 * The follow is sticky, not forced: a reader who scrolls up inside it to re-read something stays
 * where they put themselves until they return to the bottom.
 */
function ThinkingStream({
  text,
  startedAt,
  open,
  onToggle,
}: {
  text: string;
  startedAt?: number;
  open: boolean;
  onToggle: () => void;
}) {
  const { t } = useLocale();
  const port = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  useEffect(() => {
    const el = port.current;
    if (el && follow.current) el.scrollTop = el.scrollHeight;
    // The top edge fades only over text scrolled past, so a block that fits, or a reader who
    // scrolled back to its start, reads its first line whole.
    if (el) el.classList.toggle('is-scrolled', el.scrollTop > 0);
  }, [text, open]);
  return (
    <div className="chat-think-live">
      <button
        type="button"
        className="chat-think-live-head"
        aria-expanded={open}
        onClick={() => {
          // Opening lands on the newest line, whatever the last opening was scrolled to.
          follow.current = true;
          onToggle();
        }}
      >
        {open ? <DownOutlined /> : <RightOutlined />} 💭 <span className="chat-think-live-word">{t('sessions.transcriptThinking')}</span>
        <span className="chat-think-meta">
          <LiveSeconds startedAt={startedAt} />
          {startedAt !== undefined ? ' · ' : ''}
          {thinkingSize(text.length, t)}
        </span>
      </button>
      {open && (
        <div
          className="chat-think-port"
          ref={port}
          onScroll={(e) => {
            const el = e.currentTarget;
            follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 8;
            el.classList.toggle('is-scrolled', el.scrollTop > 0);
          }}
        >
          <div className="chat-think-stream chat-streaming">{text}</div>
        </div>
      )}
    </div>
  );
}

/** How much a stretch of reasoning holds: `640 chars`, `1.2k chars`. */
const thinkingSize = (chars: number, t: TranslateFn): string =>
  t('sessions.transcriptThinkingSize', { size: formatThinkingSize(chars).replace(/ chars$/, '') });

/** The running clock on a stretch still being written, ticking once a second. */
function LiveSeconds({ startedAt }: { startedAt?: number }) {
  const { t } = useLocale();
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (startedAt === undefined) return;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [startedAt]);
  if (startedAt === undefined) return null;
  return <>{spanWords(formatThinkingDuration(Date.now() - startedAt), t)}</>;
}

// `live` indicates the session is still streaming, so a tool_use without a
// result yet renders a spinner rather than a (misleading) terminal marker.
//
// memo'd on (events, live, streamingAfterSeq): streaming text/thinking deltas and the 4s/15s
// status polls all live in sibling state on WorkspaceView and don't touch `events`, so the
// whole transcript subtree is skipped on those re-renders — it only rebuilds when an actual
// event is appended (or when a stretch of generation starts/ends, which moves the drafts).
export const Transcript = memo(function Transcript({
  events,
  live,
  turnImages,
  artifactSessionId,
  streamingAfterSeq,
  inserts,
}: {
  events: RunEvent[];
  live?: boolean;
  turnImages?: Record<string, TurnImage[]>;
  artifactSessionId?: string;
  /**
   * Where the live drafts belong: the seq the stream was at when this stretch of generation
   * began. The drafts render straight after the last event at or before it, so anything that
   * arrives DURING the generation — a message typed mid-turn, which the runner echoes with a
   * higher seq — lands below the half-written reply instead of above it, where a growing bubble
   * and a viewport pinned to the tail would push it out of sight the moment it was sent.
   *
   * Null (nothing streaming, or a seed that failed and left no cursor) keeps the drafts at the
   * end, exactly where they used to render.
   */
  streamingAfterSeq?: number | null;
  /** Drawn among the events instead of after them — or above all of them, when the record's own
   *  moment is older than every event loaded — see `TranscriptInsert`. Pass a stable array: this
   *  component is memo'd, and a new one on every render rebuilds the whole conversation. */
  inserts?: readonly TranscriptInsert[];
}) {
  const nodes = useMemo(() => transcriptOf(events, turnImages).nodes, [events, turnImages]);
  const imageSizes = useMemo(() => imageSizesOf(events), [events]);
  // Each SubAgent end turn loaded, by run id: its card draws the end, so the turn itself draws nothing.
  const subagentWakes = useMemo(() => subagentWakesOf(nodes), [nodes]);
  // Each bg_run job's wake turns and its runner reports, by job id: its card draws them (JobCard).
  const jobWakes = useMemo(
    () =>
      jobWakesOf(
        nodes.flatMap((node) =>
          node.kind === 'user'
            ? [{ note: node.note, ts: node.ts, delivered: node.delivery !== 'failed' && node.delivery !== 'unconfirmed' }]
            : [],
        ),
      ),
    [nodes],
  );
  const jobHost = useContext(BgJobHostCtx);
  const jobShells = useMemo(() => {
    const out = new Map<string, BgShell>();
    const shells = mergeBackgroundShells([...(jobHost?.serverShells ?? [])], deriveBackgroundShells(events, { sessionLive: !!live }));
    for (const shell of shells) if (shell.kind === 'job') out.set(shell.shellId, shell);
    return out;
  }, [events, live, jobHost]);
  // Only the Agent and Workflow cards read this (TaskBadgeAndStatus, TaskProgressDetail), so a
  // progress frame re-renders those and nothing else.
  const activity = useContext(TaskActivityCtx);
  const ended = useMemo(() => endedTaskProgress(events), [events]);
  // A SubAgent runs for as long as its run says so: a background one's call answered at once. Where the page has no
  // run for it (a share link), the transcript says so instead: its launch receipt, then its end.
  const subagentRuns = useContext(SubagentRunsCtx);
  const delegateStatuses = useMemo(() => delegateStatusesOf(events, subagentEndsOf(nodes)), [events, nodes]);
  const taskLookup = useMemo<TaskLookup>(() => {
    const told = (id: string) => (subagentRuns.has(id) ? undefined : delegateStatuses.get(id));
    return {
      progress: (id) => activity.live.get(id) ?? ended.get(id) ?? null,
      running: (id) => activity.running.has(id) || subagentRuns.get(id)?.status === 'RUNNING' || told(id) === 'RUNNING',
      subagentEnd: (id) => {
        const status = told(id);
        return status && status !== 'RUNNING' ? status : null;
      },
    };
  }, [activity, ended, subagentRuns, delegateStatuses]);
  // Where each insert goes: strictly by its server-projected `afterSeq` (`anchor: number | 'head'`),
  // placed after the last top-level card at or before `anchor`. Whichever half of the streaming split
  // holds the card draws it, so nothing is drawn twice. An insert at a seq within the loaded `events`
  // slice that precedes the first rendered top-level `Node` (e.g. a leading non-rendering `system`
  // event) leads at `head` rather than being dropped.
  const { head, at: placed } = useMemo(() => {
    let minEventSeq: number | null = null;
    for (const ev of events) {
      if (Number.isFinite(ev.seq) && (minEventSeq === null || ev.seq < minEventSeq)) {
        minEventSeq = ev.seq;
      }
    }
    const at = new Map<number, TranscriptInsert[]>();
    const head: TranscriptInsert[] = [];
    for (const insert of inserts ?? []) {
      if (insert.anchor === 'head') {
        head.push(insert);
        continue;
      }
      let seq: number | null = null;
      for (const node of nodes) {
        if (Number.isFinite(node.seq) && node.seq <= insert.anchor) seq = node.seq;
      }
      if (seq !== null) {
        at.set(seq, [...(at.get(seq) ?? []), insert]);
      } else if (minEventSeq !== null && insert.anchor >= minEventSeq) {
        head.push(insert);
      }
    }
    // Prologue inserts (`moment === ''`) lead in insertion order, followed by timestamped `'head'`
    // markers ordered oldest-first so page 1's head reads top-down in chronological order.
    head.sort((a, b) => {
      const timeA = Date.parse(a.moment);
      const timeB = Date.parse(b.moment);
      const validA = Number.isFinite(timeA);
      const validB = Number.isFinite(timeB);
      if (!validA && !validB) return 0;
      if (!validA) return -1;
      if (!validB) return 1;
      return timeA - timeB;
    });
    return { head, at };
  }, [events, nodes, inserts]);
  const artifactResolve = useMemo(
    () =>
      artifactSessionId ? (artifactPath: string) => fetchSessionArtifactObjectUrl(artifactSessionId, artifactPath) : null,
    [artifactSessionId],
  );
  // Split only while something is actually streaming: the two halves are grouped separately
  // (see groupToolRuns), so an idle transcript must stay one list or a run of tool calls
  // spanning the seam would stop folding.
  const [before, after] = useMemo(() => {
    if (streamingAfterSeq == null) return [nodes, [] as Node[]];
    let at = -1;
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (Number.isFinite(nodes[i].seq) && nodes[i].seq <= streamingAfterSeq) {
        at = i + 1;
        break;
      }
    }
    return at < 0 || at >= nodes.length ? [nodes, [] as Node[]] : [nodes.slice(0, at), nodes.slice(at)];
  }, [nodes, streamingAfterSeq]);
  const lastTurnEnd = useMemo(() => {
    for (let i = events.length - 1; i >= 0; i--) if (events[i].type === 'turn_end') return events[i].seq;
    return 0;
  }, [events]);
  // The main-checkout cards read the result lines written after them (MainCheckoutCard's handled state).
  const mainCheckoutResults = useMemo(() => {
    const results: Array<{ seq: number; result: MainCheckoutResultNotice['result'] }> = [];
    const writtenAt = new Map<number, string>();
    for (const ev of events) {
      if (ev.type !== 'system') continue;
      if (isMainCheckoutResult(ev.payload)) results.push({ seq: ev.seq, result: ev.payload.result });
      else if (isMainCheckoutChanged(ev.payload) && ev.ts) writtenAt.set(ev.seq, ev.ts);
    }
    return { results, writtenAt };
  }, [events]);
  // The tasks the create rows draw (CreatedLinksCtx): read off the loaded results, plus whatever a
  // row adds once it has its whole one.
  const [lateCreated, setLateCreated] = useState<ReadonlySet<string>>(() => new Set());
  const addCreated = useCallback((keys: string[]) => {
    setLateCreated((prev) => (keys.every((key) => prev.has(key)) ? prev : new Set([...prev, ...keys])));
  }, []);
  const createdLinksValue = useMemo(() => {
    const shown = createdKeysOf(nodes);
    for (const key of lateCreated) shown.add(key);
    return { shown, add: addCreated };
  }, [nodes, lateCreated, addCreated]);
  const body = (
    <CreatedLinksCtx.Provider value={createdLinksValue}>
    <MainCheckoutResultsCtx.Provider value={mainCheckoutResults}>
      <SubagentWakesCtx.Provider value={subagentWakes}>
      <JobWakesCtx.Provider value={jobWakes}>
      <JobShellsCtx.Provider value={jobShells}>
      <TaskLookupCtx.Provider value={taskLookup}>
        <ShownOriginalProvider>
        <ImagePreviewProvider>
        <ImageSizesContext.Provider value={imageSizes}>
          {head.map((insert) => (
            <Fragment key={insert.key}>{insert.element}</Fragment>
          ))}
          <NodeList nodes={before} live={live} placed={placed} />
          <StreamingDrafts lastTurnEnd={lastTurnEnd} />
          {after.length > 0 && <NodeList nodes={after} live={live} placed={placed} />}
        </ImageSizesContext.Provider>
        </ImagePreviewProvider>
        </ShownOriginalProvider>
      </TaskLookupCtx.Provider>
      </JobShellsCtx.Provider>
      </JobWakesCtx.Provider>
      </SubagentWakesCtx.Provider>
    </MainCheckoutResultsCtx.Provider>
    </CreatedLinksCtx.Provider>
  );
  return artifactResolve ? (
    <ArtifactResolverContext.Provider value={artifactResolve}>{body}</ArtifactResolverContext.Provider>
  ) : (
    body
  );
});

/** The SubAgent end turns among `nodes`, by run id: the block the agent read and, once delivered, when. */
/** How each SubAgent ended, by run id, as its end turn says. */
function subagentEndsOf(nodes: Node[]): ReadonlyMap<string, SubagentEnd> {
  const out = new Map<string, SubagentEnd>();
  for (const node of nodes) {
    if (node.kind !== 'user') continue;
    for (const run of parseSubagentFinished(node.note)?.runs ?? []) out.set(run.runId, run.status);
  }
  return out;
}

function subagentWakesOf(nodes: Node[]): ReadonlyMap<string, SubagentWakeSeen> {
  const out = new Map<string, SubagentWakeSeen>();
  for (const node of nodes) {
    if (node.kind !== 'user') continue;
    const wake = parseSubagentFinished(node.note);
    if (!wake) continue;
    const read = node.delivery !== 'failed' && node.delivery !== 'unconfirmed';
    for (const run of wake.runs) out.set(run.runId, { text: wake.text, readAt: read ? node.ts : undefined });
  }
  return out;
}

/**
 * Something drawn into the conversation that is not a `run_event`: a server-projected timeline
 * marker (`page.markers`) or session prologue row.
 *
 * `anchor` is the server-computed `afterSeq` (`number | 'head'`) — after the row holding that seq,
 * or `'head'` on page 1 when the marker precedes the first event.
 */
export interface TranscriptInsert {
  anchor: number | 'head';
  /** An actionable card remains available when its original page is not loaded. */
  live?: boolean;
  /** The door's clock. Read only to order the inserts that all lead at the head — oldest first. */
  moment: string;
  key: string;
  element: ReactNode;
  /** True when this insert is an open/actionable card that needs the reader and must not fold. */
  needsReader?: boolean;
}

type NodeListItem =
  | { kind: 'node'; node: Node }
  | { kind: 'steps'; key: string; nodes: Node[] }
  | { kind: 'drive'; key: string; transfer: DriveTransferKind; nodes: ToolNode[] };

function NodeList({
  nodes,
  live,
  placed,
}: {
  nodes: Node[];
  live?: boolean;
  /** Only the conversation's own lists carry inserts; a sub-workspace's nested list has none. */
  placed?: ReadonlyMap<number, TranscriptInsert[]>;
}) {
  // In a wiki chat a drafting call is its card, which no run summary may fold away (`isGroupableTool`).
  const chat = useContext(WikiDraftCardCtx) !== null;
  const items = useMemo(() => groupToolRuns(nodes, chat), [nodes, chat]);
  const exporting = useContext(ExportCtx) !== null;
  const wakeName = useContext(WatchWakeNamesCtx);
  const { t } = useLocale();
  const renderItem = (item: NodeListItem) => {
    const seqs = item.kind === 'node' ? [item.node.seq] : item.nodes.map((node) => node.seq);
    // The row a turn opens with, under its message and over everything the turn writes. A message
    // the server has not taken (Sending… / Not sent) has opened no turn yet, so nothing is working.
    const head =
      item.kind === 'node' && item.node.kind === 'user' && item.node.turnHead
        && item.node.delivery !== PENDING_SEND_DELIVERY.sending
        && item.node.delivery !== PENDING_SEND_DELIVERY.notSent
        && item.node.delivery !== PENDING_SEND_DELIVERY.held ? (
        <TurnHead key={`head-${item.node.seq}`} startTs={item.node.ts} endTs={item.node.turnHead.endTs} live={live} />
      ) : null;
    return [
      item.kind === 'steps' ? (
        <StepsLine key={item.key} nodes={item.nodes} live={live} />
      ) : item.kind === 'drive' ? (
        <DriveTransferItem key={item.key} transfer={item.transfer} nodes={item.nodes} live={!!live} />
      ) : (
        <NodeView key={item.node.seq} node={item.node} live={live} />
      ),
      head,
      ...seqs
        .flatMap((seq) => placed?.get(seq) ?? [])
        .map((insert) => <Fragment key={insert.key}>{insert.element}</Fragment>),
    ];
  };
  // A static export has no way to open a fold, so it draws every turn as it always has.
  const blocks = useMemo(
    () => (exporting ? items.map((item) => ({ kind: 'item' as const, item })) : foldOrbitExchanges(items, wakeName, t, placed)),
    [items, exporting, wakeName, t, placed],
  );
  return (
    <>
      {blocks.flatMap((block) => {
        if (block.kind === 'item') return renderItem(block.item);
        const withBody = block.exchanges.map((ex) => ({
          ...ex.summary,
          body: () => <>{ex.items.flatMap(renderItem)}</>,
        }));
        return [
          withBody.length === 1 ? (
            <OrbitExchangeSolo key={`exchange-${withBody[0].seq}`} ex={withBody[0]} />
          ) : (
            <OrbitExchangeGroup key={`exchanges-${withBody[0].seq}`} exchanges={withBody} />
          ),
        ];
      })}
    </>
  );
}

// ── Turns Orbit opened, folded (components/OrbitExchangeFold, lib/orbitExchangeFold) ─────────────

type WakeName = ContextType<typeof WatchWakeNamesCtx>;
type FoldedExchange = { summary: OrbitExchangeSummary; items: NodeListItem[] };
type FoldBlock = { kind: 'item'; item: NodeListItem } | { kind: 'exchanges'; exchanges: FoldedExchange[] };

/**
 * Facts a coordinator is told that are bad news: they stay in view, as they always were drawn. A
 * stopped run is not one of them: in real coordinators every such notice was a run waiting on
 * purpose, and what needs the owner reaches them as a card of its own.
 */
const LOUD_DELIVERIES: ReadonlySet<string> = new Set(['TASK_DISPATCH_REFUSED', 'PROJECT_BLOCKER_RAISED']);

/**
 * What a turn's opening node says happened, when Orbit opened the turn and it is one the reader
 * can be spared: a fact told to a coordinator, a watch or a background job coming back, another session's reply. Null for everything else, and for those that went wrong — a refused start, a
 * blocker, a stopped run, a failed target or job, a delivery nobody confirmed — which stay drawn.
 */
function orbitTurnOf(
  node: Node,
  wakeName: WakeName,
  t: TranslateFn,
): Omit<OrbitExchangeSummary, 'seq' | 'lastSeq' | 'reply'> | null {
  if (node.kind !== 'user' || !node.turnHead || node.steer) return null;
  if (node.delivery === 'failed' || node.delivery === 'unconfirmed') return null;
  if (node.itemCard || node.ownerAnswer || node.taskStart || node.scheduledRun || node.startedCard) return null;
  if (node.reviewRequest || node.reviewReturn || node.taskFailure) return null;
  const ts = node.ts;
  // Another session's message: a task's run reporting to its coordinator, folded under that task.
  // The agent's answer under it says what it did; anything the owner must decide comes as a card.
  if (node.sessionMessage) {
    const card = node.sessionMessage;
    const task = card.fromTaskId ? card.fromTitle.replace(/^Task: /, '') : null;
    return {
      ts,
      what: t('sessions.exchangeMessageFrom', { title: task ?? card.fromTitle }),
      whatInTask: t('sessions.exchangeMessage'),
      category: 'message',
      target: card.fromTaskId
        ? { kind: 'TASK', id: card.fromTaskId, title: task ?? undefined }
        : { kind: 'SESSION', id: card.fromSessionId, title: card.fromTitle },
    };
  }
  // A task run's notify that could not reach the owner, handed to the coordinator (lib/orbitExchangeFold).
  const notice = parseRunNotice(node.note ?? node.text);
  if (notice) {
    return {
      ts,
      what: notice.taskTitle ? t('sessions.exchangeRunNoticeNamed', { title: notice.taskTitle }) : t('sessions.exchangeRunNotice'),
      whatInTask: t('sessions.exchangeRunNotice'),
      category: 'notice',
      target: notice.taskId ? { kind: 'TASK', id: notice.taskId, title: notice.taskTitle ?? undefined } : null,
    };
  }
  if (node.sessionReplies) {
    if (node.text.trim() !== '' || node.sessionReplies.length !== 1) return null;
    const reply = node.sessionReplies[0];
    return {
      ts,
      what: t('sessions.exchangeReplyFrom', { title: reply.fromTitle }),
      category: 'reply',
      target: { kind: 'SESSION', id: reply.fromSessionId, title: reply.fromTitle },
    };
  }
  const delivery = node.coordinatorDelivery;
  if (delivery) {
    if (LOUD_DELIVERIES.has(delivery.kind)) return null;
    const what = coordinatorDeliverySentence(delivery);
    const task = delivery.task;
    return {
      ts,
      what,
      whatInTask: task ? what.replace(`: ${task.title}`, '') : undefined,
      category: delivery.kind.startsWith('EVIDENCE_') ? 'evidence' : delivery.kind === 'DEPENDENT_READY' ? 'ready' : 'project',
      target: task ? { kind: 'TASK', id: task.id, title: task.title } : null,
    };
  }
  const wake = parseWatchWake(node.text);
  if (wake) {
    if (wake.changedTargets.some((target) => target.status === 'FAILED')) return null;
    const one = wake.changedTargets.length === 1 ? wake.changedTargets[0] : null;
    const name = one ? wakeName?.(wake.watchId, one) : undefined;
    const title = watchWakeTitle(wake.kind, t);
    return {
      ts,
      what: name ? `${title}: ${name}` : title,
      whatInTask: title,
      category: 'watch',
      target: one && (one.kind === 'TASK' || one.kind === 'SESSION') ? { kind: one.kind, id: one.id, title: name } : null,
    };
  }
  // A workflow's end folds like a job's news. A SubAgent's end itself draws no separate line because
  // its card owns the end; any background job news carried beside it still folds normally.
  const workflow = parseWorkflowFinished(node.note);
  if (workflow) {
    if (workflow.runs.some((run) => run.status !== 'DONE')) return null;
    const title = workflowFinishedTitle(workflow.runs[0]);
    const name = workflow.runs.length === 1 ? workflow.runs[0].name : null;
    return { ts, what: name ? `${title}: ${name}` : title, category: 'job', target: null };
  }
  // A job's news draws nothing either (its card says it, JobCard): only a wakeup coming due beside it folds.
  const subagent = parseSubagentFinished(node.note);
  const background = wakeupsOnly(parseBackgroundWake(subagent ? subagent.rest : node.note));
  if (background) {
    const title = backgroundWakeTitle(background, t);
    const name = backgroundWakeName(background);
    return { ts, what: name ? `${title}: ${name}` : title, category: 'job', target: null };
  }
  return null;
}

/** A turn that asks the reader something, submits a landing candidate, has a live actionable insert, or went wrong, stays in view whatever opened it. */
export function turnNeedsReader(
  items: NodeListItem[],
  placed?: ReadonlyMap<number, TranscriptInsert[]>,
): boolean {
  return items.some((item) =>
    (item.kind === 'node' ? [item.node] : item.nodes).some(
      (node) =>
        node.kind === 'error'
        || node.kind === 'authError'
        || (node.kind === 'tool' && (
          /(^|__|\.)(ask_owner|request_owner_action)$/.test(node.name)
          || isLandingSubmitCandidateTool(node.name)
        ))
        || (placed?.get(node.seq)?.some((insert) => insert.needsReader) ?? false),
    ),
  );
}

/**
 * The list cut into turns — each opens at a top-level message — with the turns Orbit opened folded,
 * runs of them together. The last turn never folds: it is what the reader opened the conversation
 * to see, and it may still be running.
 */
function foldOrbitExchanges(
  items: NodeListItem[],
  wakeName: WakeName,
  t: TranslateFn,
  placed?: ReadonlyMap<number, TranscriptInsert[]>,
): FoldBlock[] {
  const turns: NodeListItem[][] = [];
  for (const item of items) {
    const opens = item.kind === 'node' && item.node.kind === 'user' && !!item.node.turnHead;
    if (opens || turns.length === 0) turns.push([item]);
    else turns[turns.length - 1].push(item);
  }
  const out: FoldBlock[] = [];
  let run: FoldedExchange[] = [];
  const flush = () => {
    if (run.length) out.push({ kind: 'exchanges', exchanges: run });
    run = [];
  };
  turns.forEach((turn, i) => {
    const first = turn[0];
    const orbit = i < turns.length - 1 && first.kind === 'node' ? orbitTurnOf(first.node, wakeName, t) : null;
    const replies = turn.flatMap((item) =>
      item.kind === 'node' && item.node.kind === 'assistant' && item.node.text.trim() ? [item.node.text] : [],
    );
    // An exchange is the turn and its answer: one the agent has not answered yet is already the
    // single line its card draws, and folding it would only take that line away. An answer long
    // enough to say something stays drawn too (`foldsAtLength`).
    const answered = replies.reduce((n, text) => n + text.length, 0);
    if (orbit && replies.length > 0 && foldsAtLength(orbit.category, answered) && !turnNeedsReader(turn, placed)) {
      const seqs = turn.flatMap((item) => (item.kind === 'node' ? [item.node] : item.nodes).map((node) => node.seq));
      run.push({
        summary: {
          ...orbit,
          seq: (first as { node: Node }).node.seq,
          lastSeq: Math.max(...seqs.filter(Number.isFinite)),
          reply: replyGist(replies[replies.length - 1] ?? ''),
        },
        items: turn,
      });
      return;
    }
    flush();
    turn.forEach((item) => out.push({ kind: 'item', item }));
  });
  flush();
  return out;
}

/**
 * Everything a turn does between two things it says — its thinking and its tool calls, however few
 * — folds into one line of steps ("Thought for 15s, ran 2 shell commands"), so the replies read as
 * one thread and the work between them as a sentence. A call that is its own card (below) stays a
 * row of its own and ends the run.
 */
function groupToolRuns(nodes: Node[], chat = false): NodeListItem[] {
  const out: NodeListItem[] = [];
  let run: Node[] = [];
  const flush = () => {
    if (run.length) out.push({ kind: 'steps', key: `steps-${run[0].seq}`, nodes: run });
    run = [];
  };
  for (const node of nodes) {
    // An agent's drive_put or drive_get calls (documents_put / documents_get while Drive was called Documents) are one transfer card, which only thinking may sit inside: the thinking
    // is drawn under the card, so the calls stay together.
    const transfer = node.kind === 'tool' && node.children.length === 0 ? driveTransferKind(node.name) : null;
    if (transfer) {
      const last = out[out.length - 1];
      if (last?.kind === 'drive' && last.transfer === transfer && run.every((n) => n.kind === 'thinking')) {
        last.nodes.push(node as ToolNode);
        continue;
      }
      flush();
      out.push({ kind: 'drive', key: `drive-${node.seq}`, transfer, nodes: [node as ToolNode] });
      continue;
    }
    if (node.kind === 'thinking' || isGroupableTool(node, chat)) {
      run.push(node);
      continue;
    }
    flush();
    out.push({ kind: 'node', node });
  }
  flush();
  return out;
}

/** A run of drive calls as its transfer card: each call's file from its input, its result, or its live byte count. */
function DriveTransferItem({ transfer, nodes, live }: { transfer: DriveTransferKind; nodes: ToolNode[]; live: boolean }) {
  const outputs = useContext(LiveToolOutputsCtx);
  const files = nodes.map((node) =>
    driveTransferFile({
      id: node.id || String(node.seq),
      toolInput: node.input,
      result: node.result && { text: resultText(node.result.content), isError: node.result.isError },
      progress: outputs.get(node.id)?.content,
      live,
      ts: node.ts,
      resultTs: node.result?.ts,
    }),
  );
  return <DriveTransferCard kind={transfer} files={files} live={live} />;
}

// Calls that render as their own card — an approval, a plan, a spawned child session, a
// sub-workspace — are never folded into a run summary: the card *is* the point, so it stays a
// top-level row. Excluded by name rather than by what has arrived, so the row doesn't hop out of
// the group later, when the result lands (session_create) or the first child event does (Task).
//
// A picture folds like any other read (owner, 11-11: an agent reading its own screenshot is a
// step, not something to show the reader). Opening the line draws the card folded; opening the card
// draws the picture, fetching back bytes the server clipped.
function isGroupableTool(node: Node, chat = false): node is ToolNode {
  return (
    node.kind === 'tool' &&
    // A wiki chat's drafting call is its card (`WikiDraftCard`), told by its name, as the others here are.
    !(chat && wikiChatDraftingCall(node.name, node.input)) &&
    node.children.length === 0 &&
    !node.id.startsWith('shell-') &&
    node.name !== 'AskUserQuestion' &&
    node.name !== 'ExitPlanMode' &&
    node.name !== 'mcp__orbit__session_create' &&
    node.name !== 'mcp__orbit__task_create_batch' &&
    node.name !== 'mcp__orbit__task_create' &&
    node.name !== 'mcp__orbit__project_create' &&
    !isBackgroundTaskCall(node.name) &&
    node.name !== BG_RUN_TOOL &&
    !isDriveSyncTool(node.name) &&
    !isLandingSubmitCandidateTool(node.name) &&
    !ownerChatReplyOf(node)
  );
}

// The owner's words when they answered one of Orbit's own asks with "Chat about this": the runner
// hands them to the agent as the call's result (`ownerChatWords`), and the conversation draws them as
// the message they are, under the call (OwnerChatBubble), rather than inside its folded result.
function ownerChatReplyOf(node: ToolNode): string | null {
  if (!node.name.startsWith('mcp__orbit__') || !node.result || node.result.isError) return null;
  return ownerChatWords(resultText(node.result.content));
}

function OwnerChatBubble({ words }: { words: string }) {
  return (
    <div className="chat-user-wrap">
      <div className="chat-msg chat-user">
        <MD breaks>{words}</MD>
      </div>
    </div>
  );
}

// A tool_result with no call to attach to (a legacy transcript with no tool_use id, or one whose
// call sits outside the loaded window). It renders unfolded, so a clipped one is pulled whole
// straight away rather than on expand.
function StandaloneResult({ node }: { node: ResultNode }) {
  const full = useFullPayload(node.seq, node.truncated, true);
  return <ToolResult seq={node.seq} content={full ? full.content : node.content} isError={node.isError} />;
}

/**
 * A turn still waiting on the queue, drawn from the event its echo will be (`queuedTurnEvent`,
 * lib/acceptedUserTurn) by the dispatch that will draw the echo: the card or bubble the transcript
 * draws once a runner takes the turn, so taking it changes nothing but the queue's line. `queued` is
 * that line (WorkspaceView's `QueuedTurnMeta`): how the turn stands and the way out of it.
 */
export function QueuedUserTurn({
  event,
  turnImages,
  queued,
}: {
  event: RunEvent;
  turnImages?: Record<string, TurnImage[]>;
  queued: ReactNode;
}) {
  // A row with nothing to draw yet — a file-only message before the snapshot names its file — still
  // has its line, and the way out with it.
  const node = useMemo<Node>(
    () => buildNodes([event], turnImages)[0] ?? { kind: 'user', seq: event.seq, text: '' },
    [event, turnImages],
  );
  return <NodeView node={node} queued={queued} />;
}

// `data-seq` marks where each event's card starts, so ⌘F can scroll to a hit the server found by
// seq. Only these top-level roots carry it: a lookup takes the last stamp at or before the target,
// which resolves anything folded inside one (a tool_result, a grouped run, a sub-workspace's events)
// to the card that contains it.
//
// `queued` is the queue's own line for a turn still waiting to be delivered (QueuedUserTurn): the
// turn is drawn by this same dispatch, with that line in the slot each card keeps for it.
/** Whether an error line is the failure the session's card says: the stored error is the line's words, whole or clipped. */
const sameFailure = (line: string, error: string): boolean => {
  const said = line.trim();
  return said !== '' && (error.includes(said) || said.includes(error.trim()));
};

function NodeView({ node, live, queued }: { node: Node; live?: boolean; queued?: ReactNode }) {
  const { t } = useLocale();
  const carded = useContext(FailureCardShownCtx);
  const authHelp = useContext(AuthErrorCtx);
  const withdrawal = useContext(SteerWithdrawCtx);
  switch (node.kind) {
    case 'user': {
      // A message taken back before anything read it: the runner's word that the engine dropped it
      // (WITHDRAWN_DELIVERY), or the server's, ahead of that word, on the screen that asked. Nothing
      // of it is drawn — the agent never saw it, and its words went back to the composer.
      if (
        node.steer
        && (node.delivery === WITHDRAWN_DELIVERY || (node.turnId != null && withdrawal?.withdrawn.has(node.turnId)))
      ) {
        return null;
      }
      // A turn still on the queue is no event yet: nothing for ⌘F to land on, so nothing is stamped.
      const seq = queued ? undefined : node.seq;
      // Another Orbit session's message (`session_send` / `project_send`): somebody's words, but not
      // the reader's, so not the reader's bubble. Who sent it is what the control plane recorded
      // beside the echo (lib/sessionMessage), so it is asked first — before anything is read out of
      // the words themselves, which are the sending agent's to choose. No payload, the old reading.
      if (node.sessionMessage) {
        const narrower = parseSessionMessageNarrower(node.note, t);
        return (
          <SessionMessageCard
            card={node.sessionMessage}
            // Settings › Translation: the words in the owner's language when the turn was translated.
            text={node.translation?.state === 'DONE' ? node.translation.original : node.text}
            seq={seq}
            ts={node.ts}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            narrower={narrower}
            queued={queued}
          />
        );
      }
      // The outcomes of this session's requests, handed back (lib/sessionRequest): a reply turn
      // carries nobody's words, and a message of the owner's may carry outcomes that were held for
      // it — then the owner's words are their bubble, first, and the outcomes follow as cards. What
      // else delivery appended stays out of the transcript. Still queued, the queue's
      // line goes under the cards — or under the owner's words, the message it is about, when they
      // are there.
      if (node.sessionReplies) {
        const words = node.text.trim() !== '';
        return (
          <>
            {/* Outcomes can ride on the owner's answer handed to the coordinator, or on a fact told to
                this session, whose words are still nobody's message: its line, not a bubble. */}
            {words && (node.ownerAnswer ? (
              <OwnerAnswerLine
                card={node.ownerAnswer}
                text={node.text}
                seq={seq}
                undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
                queued={queued}
              />
            ) : node.coordinatorDelivery ? (
              <CoordinatorDeliveryLine
                card={node.coordinatorDelivery}
                text={node.text}
                seq={seq}
                undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
                queued={queued}
              />
            ) : <UserBubble node={{ ...node, note: undefined }} queued={queued} />)}
            <SessionReplyCards
              cards={node.sessionReplies}
              seq={seq}
              ts={node.ts}
              queued={!words && queued}
            />
          </>
        );
      }
      // The turn Orbit starts when an owner request ends: the card above says how it ended, and the
      // payload is written for the agent.
      // The turn Orbit sends a session whose turn the owner's Update Now cut (D4): Orbit's words, written
      // for the agent, so one Orbit line rather than a bubble in the reader's name (owner rule 10-27).
      // A failed landing handed to the session that wrote the work (revision 42, §12.5 W6): Orbit's card, from the
      // turn's own words, never the reader's bubble.
      const landingFix = parseLandingFixTurn(node.text);
      if (landingFix) {
        return (
          <LandingFixCard
            turn={landingFix}
            seq={seq}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      if (isRunnerUpdateResume(node.text)) {
        return <Tooltip content={node.text} delay={TEXT_TOOLTIP_DELAY_MS}><div className="chat-note runner-update-resume" data-seq={seq}>{t('sessions.transcriptRunnerUpdateResume')}</div></Tooltip>;
      }
      const ownerRequestEnding = resolutionTurnLabel(node.text, t);
      if (ownerRequestEnding) {
        return <div className="owner-request-turn-divider"><span>{ownerRequestEnding}</span></div>;
      }
      // A turn a watch queued is the watch's to show, not a message the user typed.
      const wake = parseWatchWake(node.text);
      if (wake) {
        return (
          <WatchWakeCard
            wake={wake}
            text={node.text}
            seq={seq}
            ts={node.ts}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // An exception item's delivery is the control plane's too, and for a stronger reason than the
      // wake below: nobody typed it at all. What the turn says is a paragraph written for the AGENT
      // — the tools to call, the ids to call them with — so drawing it as a message is both wrong
      // about who sent it and unreadable as a record: the item's kind, its title, the files a merge
      // conflicted on and whether the work has landed are all in the payload recorded beside it
      // (lib/openItemDelivery). With no payload the turn keeps its old reading.
      if (node.itemCard) {
        return (
          <OpenItemDeliveryCard
            card={node.itemCard}
            text={node.text}
            seq={seq}
            ts={node.ts}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // The owner's answer handed to the coordinator is the platform's message too: the question
      // replayed in full and the answer, written for the AGENT — a bubble in the reader's name asking
      // the question a second time. What the reader needs is that it was sent and when, so it is one
      // line (lib/ownerAnswer) that opens to those words. With no payload the turn keeps its old reading.
      if (node.ownerAnswer) {
        return (
          <OwnerAnswerLine
            card={node.ownerAnswer}
            text={node.text}
            seq={seq}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // A fact told to this session — what the coordinator is told about a committed fact, or the
      // answer to its criteria proposal — is the platform's message too: a headline and paragraphs of
      // protocol written for the AGENT, which drawn as the reader's bubble filled a screen with words
      // they never wrote and offered to put them back in the composer. One line (lib/coordinatorDelivery)
      // that opens to those words, and the sticky bar's anchor: the reply under it answers it. With no
      // payload the turn keeps its old reading.
      if (node.coordinatorDelivery) {
        return (
          <CoordinatorDeliveryLine
            card={node.coordinatorDelivery}
            text={node.text}
            seq={seq}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // A task run's opening turn is the brief written for the agent — the task, then four steps of
      // protocol — and nobody typed it either. With the task recorded beside it (lib/taskStartCard)
      // it is drawn as that task, with the task's inputs inside.
      if (node.taskStart) {
        return (
          <TaskStartCard
            card={node.taskStart}
            text={node.text}
            seq={seq}
            ts={node.ts}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            attachments={<TurnAttachments node={node} />}
            queued={queued}
          />
        );
      }
      // A scheduled run's opening turn: the control plane's block and the schedule's prompt, nobody's
      // typing either (lib/scheduledRunOpening). Drawn as the run it starts.
      if (node.scheduledRun) {
        return (
          <ScheduledRunCard
            card={node.scheduledRun}
            text={node.text}
            seq={seq}
            ts={node.ts}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // The message telling the coordinator its project was started: prose for the agent, drawn as
      // the card the payload recorded beside it (lib/projectStarted). No payload, the old reading.
      if (node.startedCard) {
        return (
          <ProjectStartedCard
            card={node.startedCard}
            text={node.text}
            seq={seq}
            ts={node.ts}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // A confirmation review's two turns (lib/confirmationReviewTurns): the request a reviewer is
      // handed, and the reviewer's return handed to the run. Both are Orbit's, so each draws its own card.
      if (node.reviewRequest || node.reviewReturn) {
        const undelivered = node.delivery === 'failed' || node.delivery === 'unconfirmed';
        return node.reviewRequest ? (
          <ReviewRequestedCard
            card={node.reviewRequest}
            seq={seq}
            ts={node.ts}
            undelivered={undelivered}
            queued={queued}
          />
        ) : (
          <SentBackByReviewerCard
            card={node.reviewReturn!}
            seq={seq}
            ts={node.ts}
            undelivered={undelivered}
            queued={queued}
          />
        );
      }
      // The owner's answers handed to the reviewer once they confirmed (§7 Q5): Orbit's words to the
      // agent, about the reader. Drawn as what the reader did — `You confirmed`, each question and
      // the answer they gave.
      if (node.reviewAnswers) {
        return (
          <YouConfirmedCard
            card={node.reviewAnswers}
            text={node.text}
            seq={seq}
            undelivered={node.delivery === 'failed' || node.delivery === 'unconfirmed'}
            queued={queued}
          />
        );
      }
      // Five more of Orbit's own turns (OrbitTurnCards.tsx): a revision to review, a send-back, a task
      // run's question and its notify, and the opening of a session Orbit opened. Each is drawn as
      // what happened; the block the agent read — the turn's words, or its note when the turn has
      // none — folds at the card's foot.
      if (node.evidenceReview || node.evidenceSendBack || node.runQuestion || node.runNotice || node.taskFailure) {
        const hasWords = node.text.trim() !== '';
        const told = hasWords ? node.text : node.note ?? '';
        const props = {
          seq,
          ts: node.ts,
          undelivered: node.delivery === 'failed' || node.delivery === 'unconfirmed',
          told,
          queued,
        };
        if (node.evidenceReview) return <EvidenceToReviewCard card={node.evidenceReview} {...props} />;
        if (node.evidenceSendBack) return <EvidenceSentBackCard card={node.evidenceSendBack} {...props} />;
        if (node.runQuestion) return <RunQuestionTurnCard card={node.runQuestion} {...props} />;
        if (node.taskFailure) return <TaskFailureTurnCard card={node.taskFailure} {...props} />;
        return <RunNoticeTurnCard card={node.runNotice!} {...props} />;
      }
      if (node.sessionOpening) {
        return (
          <SessionOpeningLine
            card={node.sessionOpening}
            brief={node.text}
            seq={seq}
          />
        );
      }
      // A turn the control plane opened for a background job's news, or for a wakeup coming due, is
      // nobody's message either: the block IS the turn, so it is read off the recorded note rather
      // than the person's words, which are empty. It is drawn as one event line in the agent's
      // stream, not as a card on the reader's side — the agent is carrying on with the answer, not
      // being asked something new. Only the wake blocks become the line.
      //
      // A job that ended while a turn ran is written into that turn as a steer: the same line, in
      // the running turn's stream where its echo landed, saying how far it got as a steer's bubble
      // would — never the bubble itself.
      //
      // A workflow's end is one strip (board part 2), drawn before any background job news the note
      // carried. A SubAgent's end draws nothing here: its joined card owns that end.
      const workflow = parseWorkflowFinished(node.note);
      if (workflow) {
        const others = parseSubagentFinished(workflow.rest);
        const jobs = wakeupsOnly(parseBackgroundWake(others ? others.rest : workflow.rest));
        return (
          <>
            <WorkflowFinishedStrip wake={workflow} seq={seq} queued={jobs ? undefined : queued} />
            {jobs && <BackgroundWakeCard wake={jobs} seq={seq} ts={node.ts} queued={queued} />}
            {node.text.trim() !== '' && <UserBubble node={{ ...node, note: undefined }} />}
          </>
        );
      }
      // A SubAgent's end is the same kind of turn, in a block of its own, and it draws NOTHING: like Claude
      // Code's built-in Agent, the SubAgent is one card from start to end, and that card draws how it ended
      // (SubagentCardEnd, joined by run id). The agent still reads the block unchanged. A note that carries
      // a background job's news beside it draws that line, as it always has.
      const subagent = parseSubagentFinished(node.note);
      if (subagent) {
        const undelivered = node.delivery === 'failed' || node.delivery === 'unconfirmed';
        const jobs = wakeupsOnly(parseBackgroundWake(subagent.rest));
        return (
          <>
            {jobs && (
              <BackgroundWakeCard
                wake={jobs}
                seq={seq}
                ts={node.ts}
                undelivered={undelivered}
                steer={node.steer && !undelivered ? steerDeliveryState(node.delivery, t).label : undefined}
                queued={queued}
              />
            )}
            {node.text.trim() !== '' && <UserBubble node={{ ...node, note: undefined }} />}
          </>
        );
      }
      // A background job's end, new output or stall draws NOTHING (board C1): like a SubAgent, the job is one card
      // from start to end (JobCard, joined by job id), and the agent still reads the block unchanged. A wakeup that
      // came due beside it keeps its line.
      const jobNews = parseBackgroundWake(node.note);
      if (jobNews) {
        const background = wakeupsOnly(jobNews);
        if (!background) return node.text.trim() !== '' ? <UserBubble node={{ ...node, note: undefined }} /> : null;
        const undelivered = node.delivery === 'failed' || node.delivery === 'unconfirmed';
        return (
          <>
            <BackgroundWakeCard
              wake={background}
              seq={seq}
              ts={node.ts}
              undelivered={undelivered}
              steer={node.steer && !undelivered ? steerDeliveryState(node.delivery, t).label : undefined}
              queued={queued}
            />
            {node.text.trim() !== '' && <UserBubble node={{ ...node, note: undefined }} />}
          </>
        );
      }
      // Nothing typed and only Orbit's blocks in the note: no dedicated line above knew the block, and
      // it is still nobody's message (owner rule 2026-11-16). One generic line in the agent's stream,
      // so the next new block cannot land on the reader's side as an empty bubble.
      if (orbitOnlyTurn(node)) {
        const undelivered = node.delivery === 'failed' || node.delivery === 'unconfirmed';
        return (
          <OrbitEventLine
            note={node.note!}
            seq={seq}
            ts={node.ts}
            undelivered={undelivered}
            steer={node.steer && !undelivered ? steerDeliveryState(node.delivery, t).label : undefined}
            queued={queued}
          />
        );
      }
      if (orbitWrittenTurn(node)) {
        const undelivered = node.delivery === 'failed' || node.delivery === 'unconfirmed';
        return (
          <OrbitWrittenNoticeLine
            text={node.text}
            note={node.note}
            seq={seq}
            ts={node.ts}
            undelivered={undelivered}
            steer={node.steer && !undelivered ? steerDeliveryState(node.delivery, t).label : undefined}
            queued={queued}
          />
        );
      }
      return <UserBubble node={node} queued={queued} />;
    }
    case 'assistant':
      return node.replyTranslation || node.awaitsTranslation ? (
        <TranslatedReply node={node} />
      ) : (
        <AssistantBubble text={node.text} seq={node.seq} />
      );
    case 'thinking':
      return <Thinking text={node.text} seq={node.seq} ms={node.thinkingMs} blocks={node.blocks} />;
    case 'tool':
      return <ToolView node={node} live={live} />;
    case 'result':
      return <StandaloneResult node={node} />;
    case 'divider':
      return <TurnFoot node={node} />;
    case 'interrupt':
      return (
        <div className="chat-note" data-seq={node.seq}>
          {node.runnerUpdate !== undefined
            ? node.runnerUpdate
              ? runnerUpdateInterruptedTo(node.runnerUpdate, t)
              : t('settings.runnerUpdateInterrupted')
            : `⊘ ${node.runnerRestart ? t('sessions.transcriptInterruptedRestart') : t('sessions.transcriptInterrupted')}`}
        </div>
      );
    case 'diagnostic': {
      const warning = diagnosticIsWarning(node);
      const log = parseEngineLogLine(node.message);
      const level = node.severity?.toUpperCase() || log?.level;
      const label = [
        node.phase?.toLowerCase() === 'startup' ? t('sessions.transcriptDiagnosticStartup') : node.phase,
        node.component,
        node.code,
      ]
        .filter(Boolean)
        .join(' · ');
      const className = warning ? 'chat-notice chat-diagnostic' : 'chat-error chat-diagnostic';
      const row = (
        <Tooltip content={log ? node.message : undefined} delay={TEXT_TOOLTIP_DELAY_MS}>
          <div
            className={className}
            data-diagnostic="true"
            data-impact={node.impact}
            data-phase={node.phase}
            data-level={level}
            data-seq={node.seq}
          >
            <span className="chat-diagnostic-mark">{warning ? '⚠' : !log || level === 'ERROR' ? '✖' : '·'}</span>
            {label && <span className="chat-diagnostic-label">{label}</span>}
            <span className="chat-diagnostic-text">{linkifyLogText(log?.text ?? node.message)}</span>
            {(node.repeats ?? 1) > 1 && (
              <span className={warning ? 'chat-diagnostic-repeat' : 'chat-error-repeat'}>×{node.repeats}</span>
            )}
          </div>
        </Tooltip>
      );
      // The sandbox warning offers the agent that installs what Codex wants
      // (docs/mocks/codex-sandbox-fix-with-agent); every other diagnostic stays a plain row.
      if (node.component === 'sandbox' && node.code === 'bubblewrap_missing') {
        return (
          <>
            {row}
            <SandboxFixAction seq={node.seq} />
          </>
        );
      }
      return row;
    }
    case 'error': {
      if (carded && node.seq > carded.after && sameFailure(node.message, carded.error)) return null;
      const dsh = authHelp?.runtime === 'dsh' ? dshRepair(node.message) : null;
      if (dsh && authHelp) return <DshRepairCard repair={dsh} help={authHelp} seq={node.seq} />;
      const repair = antigravityRepair(node.message);
      if (repair && authHelp && (authHelp.runtime ?? authHelp.provider) === 'antigravity') {
        return <AntigravityRepairCard repair={repair} help={authHelp} seq={node.seq} />;
      }
      const failure = parseToolFailureSummary(node.message, t);
      if (failure) return <ToolFailureCard node={node} summary={failure} />;
      // An engine's own log line is its running commentary — often advice that ends in "…in the
      // meantime", not this turn dying. Shown at the level the engine itself logged, with the
      // stamp and module it wrote for its log kept in the tooltip. Anything without that preamble
      // is the runner's own account of why a turn failed and stays loud.
      const log = parseEngineLogLine(node.message);
      return (
        <Tooltip content={log ? node.message : undefined} delay={TEXT_TOOLTIP_DELAY_MS}>
          <div className="chat-error" data-level={log?.level} data-seq={node.seq}>
            <span className="chat-error-mark">
              {!log || log.level === 'ERROR' ? '✖' : log.level === 'WARN' ? '⚠' : '·'}
            </span>
            <span className="chat-error-text">
              {log
                ? linkifyLogText(log.text)
                : node.message === TURN_ENDED_WITHOUT_REPLY
                  ? t('sessions.transcriptTurnEndedWithoutReply')
                  : node.message}
            </span>
            {!log && <WhyFailure error={null} />}
            {(node.repeats ?? 1) > 1 && <span className="chat-error-repeat">×{node.repeats}</span>}
          </div>
        </Tooltip>
      );
    }
    case 'notice':
      if (node.mainCheckout && isMainCheckoutChanged(node.mainCheckout)) {
        return <MainCheckoutCard notice={node.mainCheckout} seq={node.seq} />;
      }
      if (node.mainCheckout && isMainCheckoutResult(node.mainCheckout)) {
        return <MainCheckoutResultRow notice={node.mainCheckout} seq={node.seq} />;
      }
      if (node.stepsIncomplete) {
        return <StepsIncompleteNoticeRow node={node} />;
      }
      if (node.engineSwitch) {
        const { from, to, model } = node.engineSwitch;
        const engine = ENGINE_CLI_NAMES[to];
        return (
          <div className="chat-note" data-seq={node.seq}>
            {t('sessions.engineSwitchLine', {
              to: model ? t('sessions.engineSwitchOn', { engine, model }) : engine,
              from: ENGINE_CLI_NAMES[from],
            })}
          </div>
        );
      }
      return (
        <div className={node.settled || node.confirmed ? 'chat-notice chat-notice-settled' : 'chat-notice'} data-seq={node.seq}>
          {node.confirmed ? '✓' : '⚠'} {node.withheldFiles ? legacyWithheldMessage(node.withheldFiles, t) : node.message}
          {node.childSessionId && (
            <>
              {' '}
              <SameOriginLink href={`/sessions/${encodeId(node.childSessionId)}`}>{t('sessions.transcriptOpenSession')}</SameOriginLink>
            </>
          )}
        </div>
      );
    case 'freeModel':
      return <FreeModelCard node={node} />;
    case 'orbitModelsStop':
      if (carded && node.seq > carded.after) return null;
      return <OrbitModelsStopNodeCard node={node} />;
    case 'authError':
      if (carded && !node.settled) return null;
      return <AuthErrorCard message={node.message} seq={node.seq} ts={node.ts} settled={node.settled} />;
    case 'autoRetry':
      if (carded && !node.stale) return null;
      return (
        <AutoRetryCard
          afterUserMsg={node.afterUserMsg}
          message={node.message}
          seq={node.seq}
          stale={node.stale}
          times={node.times}
          ts={node.ts}
          variant={node.variant}
        />
      );
  }
}

function StepsIncompleteNoticeRow({ node }: { node: NoticeNode }) {
  const { t } = useLocale();
  const continueTurn = useContext(StepsIncompleteContinueCtx);
  const showContinue = !node.settled && !!continueTurn;
  return (
    <div className={node.settled ? 'chat-notice chat-notice-settled' : 'chat-notice'} data-seq={node.seq}>
      {'⚠ '}
      {t('sessions.transcriptStepsIncomplete')}
      {showContinue && (
        <button
          type="button"
          className="chat-notice-action"
          disabled={continueTurn.disabled}
          title={t('sessions.transcriptSendsMessage', { message: CONTINUE_MESSAGE })}
          onClick={continueTurn.onContinue}
        >
          {t('sessions.transcriptContinue')}
        </button>
      )}
    </div>
  );
}

/**
 * The free model a turn could not run on, in one line, with the next free model to try. OpenCode's own words are
 * the line's tooltip.
 */
function FreeModelCard({ node }: { node: FreeModelNode }) {
  const { t } = useLocale();
  const help = useContext(FreeModelCtx);
  const live = !node.stale && !!help?.onTry;
  const needsRetryText = !node.stale && !!help?.onNeedRetryText && help.retryWordsAreTheReaders === false;
  const onNeedRetryText = help?.onNeedRetryText;
  useEffect(() => {
    if (needsRetryText) onNeedRetryText?.();
  }, [needsRetryText, onNeedRetryText]);
  const next = live ? openCodeFreeModelFallback(node.model) : null;
  return (
    <div className="chat-quota" data-seq={node.seq} data-needs-you={live}>
      <Tooltip content={node.message} delay={TEXT_TOOLTIP_DELAY_MS}>
        <div className="chat-quota-head">
          <WarningFilled className="chat-quota-icon" />
          <div className="chat-quota-title">{t('sessions.transcriptFreeModelUnavailable')}</div>
        </div>
      </Tooltip>
      {next && (
        <div className="chat-quota-actions">
          <button
            type="button"
            className="chat-quota-retry"
            data-primary="true"
            disabled={help?.disabled}
            onClick={() => help?.onTry?.(next.id)}
          >
            {t('sessions.transcriptTryModel', { model: next.label })}
          </button>
        </div>
      )}
    </div>
  );
}

/** Why Orbit's own models stopped the turn (docs/mocks/orbit-models/01-first-message). */
function OrbitModelsStopNodeCard({ node }: { node: OrbitModelsStopNode }) {
  const help = useContext(FreeModelCtx);
  return <OrbitModelsStopCard code={node.code} seq={node.seq} live={!node.stale} onConnect={help?.onConnectOwn} />;
}

function ToolFailureCard({
  node,
  summary,
}: {
  node: ErrorNode;
  summary: ToolFailureSummary;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  return (
    <div className="chat-error-card" data-seq={node.seq}>
      <div
        className="chat-tool-row chat-error-card-head"
        role="button"
        tabIndex={0}
        aria-expanded={expanded}
        onClick={() => setExpanded((value) => !value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            setExpanded((value) => !value);
          }
        }}
      >
        <span className="chat-tool-caret">
          <RightOutlined rotate={expanded ? 90 : 0} />
        </span>
        <span className="chat-tool-icon chat-error-card-icon">
          <ToolOutlined />
        </span>
        <strong className="chat-tool-name">{summary.tool || t('sessions.transcriptToolCall')}</strong>
        <span className="chat-tool-summary chat-error-card-status">{t('sessions.transcriptFailed')}</span>
        <CloseCircleFilled className="chat-tool-status err" />
        {(node.repeats ?? 1) > 1 && <span className="chat-error-repeat">×{node.repeats}</span>}
      </div>
      <div className="chat-error-card-detail">
        {summary.path && <div className="chat-error-card-path">{summary.path}</div>}
        <Tooltip content={summary.reason} truncatedOnly>
          <div className="chat-error-card-reason">
            {summary.reason}
          </div>
        </Tooltip>
        <button
          className="chat-error-card-disclosure"
          type="button"
          aria-expanded={expanded}
          onClick={(event) => {
            event.stopPropagation();
            setExpanded((value) => !value);
          }}
        >
          <RightOutlined rotate={expanded ? 90 : 0} />
          {expanded ? t('sessions.transcriptHideFullLog') : t('sessions.transcriptShowFullLog')}
        </button>
      </div>
      {expanded && <pre className="chat-error-card-log">{node.message}</pre>}
    </div>
  );
}

/**
 * The providers whose credentials live on the runner itself (the engines in doctor.go), so the
 * remedy is a sign-in on that machine rather than a key to fix in Infrastructure.
 */
const LOCAL_LOGIN = new Set(['claude', 'codex', 'kimi', 'opencode', 'antigravity']);

/**
 * Of those, the ones Orbit can sign in from here. OpenCode is deliberately absent: its login
 * picks an underlying provider interactively, which the browser relay's DTO cannot express, so
 * the runner refuses such a request outright (loginFlowFor in login.go). Its card names the
 * command to run instead of offering a button that cannot work.
 */
const RELAY_LOGIN = new Set(['claude', 'codex', 'kimi', 'antigravity']);

/**
 * A sign-in failure, rendered as a remedy rather than an error line. The runtime reports it as
 * ordinary assistant text ("Failed to authenticate: OAuth session expired…"), which reads like
 * the workspace's own reply and tells the user nothing about what to do — so this card names the
 * machine, signs it back in from here, and offers to re-send once it is.
 *
 * Three shapes, because the remedy depends on where the credentials live (see AuthErrorHelp):
 * a built-in provider signs in on the runner itself, any other slug is a configured API key,
 * and with no context at all (shared/public page, static export) only the diagnosis is safe to
 * show — guessing a remedy there would send the reader to the wrong place.
 *
 * The command to run on the machine itself is deliberately not offered: signing in from here
 * needs nothing on that box, and the cases it can't cover (a CLI too old to relay, no `script`)
 * report themselves with the command to run — as does the runtime's own message above.
 */
function AuthErrorCard({
  message,
  seq,
  ts,
  settled,
}: {
  message: string;
  seq?: number;
  ts?: string;
  settled?: 'resolved' | 'superseded';
}) {
  const { t, segments } = useLocale();
  const help = useContext(AuthErrorCtx);
  const [signedInHere, setSignedInHere] = useState(false);
  // A press that would be the server's own re-send is a promise only the server makes, and the
  // window's last bubble can be somebody else's — so this card asks for the answer rather than
  // quoting the bubble (the same rule, and the same hook, as the quota card's). Above the branches
  // below, which return early.
  const retryIsTheServers = !settled && !!help?.onNeedRetryText && help?.retryWordsAreTheReaders === false;
  const onNeedRetryText = help?.onNeedRetryText;
  useEffect(() => {
    if (retryIsTheServers) onNeedRetryText?.();
  }, [retryIsTheServers, onNeedRetryText]);
  const provider = help?.failedProvider ?? help?.provider;
  const local = !!provider && LOCAL_LOGIN.has(provider);
  const relayable = !!provider && RELAY_LOGIN.has(provider);
  // A session on Pi's own configuration that holds no key (the runner's "Pi has no API key for …"): no key
  // of Orbit's was rejected, so the remedy is a key to run on, not an update to one.
  const piKeyless = provider === 'pi' && message.includes('Pi has no API key');
  const machine = help?.runnerName;
  const account = help?.accountLabel;
  const title = !help
    ? t('sessions.transcriptAuthFailed')
    : piKeyless
      ? machine
        ? t('sessions.transcriptPiNoKeyOn', { machine })
        : t('sessions.transcriptPiNoKey')
      : !local
        ? t('sessions.transcriptProviderAuthFailed')
        : account
          ? machine
            ? t('sessions.transcriptSignInExpiredForOn', { account, machine })
            : t('sessions.transcriptSignInExpiredFor', { account })
          : machine
            ? t('sessions.transcriptSignInExpiredOn', { machine })
            : t('sessions.transcriptSignInExpired');
  // The session moved past it: one muted line, the runtime's words a click away, and no actions —
  // signing in or re-sending from here would act on a failure that is over.
  if (settled) {
    return (
      <details className="chat-authfix-settled" data-seq={seq} data-settled={settled}>
        <summary>
          {settled === 'resolved' ? <span className="chat-authfix-settled-ok">✓</span> : <span>⚠</span>}
          <span>{settled === 'resolved' ? t('sessions.transcriptAuthResolved', { title }) : title}</span>
        </summary>
        <div className="chat-authfix-msg">{message}</div>
      </details>
    );
  }
  if (help && (provider === 'antigravity' || (help.runtime === 'antigravity' && antigravityRepair(message) === 'needsKey'))) {
    return <AntigravityRepairCard repair="needsKey" help={help} seq={seq} ts={ts} />;
  }
  const failureAt = ts ?? help?.failedAt ?? undefined;
  const signedIn = local && (signedInHere || !!help?.isSignedIn?.(failureAt, message));
  const engineLabel = provider && provider in ENGINE_NAME ? ENGINE_NAME[provider as LoginEngine] : 'OpenCode';
  const signedInAccount = help?.accountLabel ?? help?.readyAccountLabel;
  const signedInTitle = signedInAccount
    ? machine
      ? t('sessions.transcriptSignedInToAccountOn', { engine: engineLabel, account: signedInAccount, machine })
      : t('sessions.transcriptSignedInToAccount', { engine: engineLabel, account: signedInAccount })
    : machine
      ? t('sessions.transcriptSignedInToOn', { engine: engineLabel, machine })
      : t('sessions.transcriptSignedInTo', { engine: engineLabel });
  const continues = !help?.retryText && !!help?.nothingToResend;
  // Signed back in, the card reports no failure, so it offers no help for one either.
  const helpError = signedIn ? undefined : local ? 'engine.signed-out' : provider ? 'provider.key-invalid' : undefined;
  return (
    <div className="chat-authfix" data-seq={seq} data-signed-in={signedIn ? 'true' : undefined} data-help-error={helpError}>
      <HelpForError error={helpError} />
      <div className="chat-authfix-head">
        {signedIn ? (
          <CheckCircleFilled className="chat-authfix-settled-ok" />
        ) : (
          <WarningFilled className="chat-authfix-icon" />
        )}
        <div className="chat-authfix-title">{signedIn ? signedInTitle : title}</div>
      </div>
      {signedIn ? (
        <>
          <div className="chat-authfix-desc">
            {continues ? t('sessions.transcriptRunnerReadyContinue') : t('sessions.transcriptRunnerReady')}
          </div>
          {relayable && help?.runnerId && (
            <RunnerSignIn
              runnerId={help.runnerId}
              engine={provider as LoginEngine}
              account={help.account}
              since={failureAt}
              onSignedIn={() => setSignedInHere(true)}
              hidden
            />
          )}
        </>
      ) : (
        <>
          <div className="chat-authfix-msg">{message}</div>
          {piKeyless ? (
            <>
              <div className="chat-authfix-desc">
                {renderSegments(segments('sessions.transcriptPiNoKeyDesc'), { 0: (c) => <code>{c}</code> })}
              </div>
              {help?.onUseApiKey && (
                <button className="chat-authfix-go" onClick={help.onUseApiKey} type="button">
                  {t('sessions.transcriptUseApiKey')}
                </button>
              )}
            </>
          ) : local ? (
            relayable ? (
              help?.runnerId && (
                <RunnerSignIn
                  runnerId={help.runnerId}
                  engine={provider as LoginEngine}
                  account={help.account}
                  since={failureAt}
                  onDone={help.onRetry}
                  onSignedIn={() => setSignedInHere(true)}
                  onUseApiKey={help.onUseApiKey}
                />
              )
            ) : (
              <div className="chat-authfix-desc">
                {renderSegments(segments('sessions.transcriptOpenCodeSignInDesc'), { 0: (c) => <code>{c}</code> })}
              </div>
            )
          ) : help ? (
            <>
              {/* The key by its vendor and its own name — the same key may run on Claude Code, OpenCode and
                  DeepSeek Harness, so the engine is no way to name it, and its slug is nobody's. */}
              <div className="chat-authfix-desc">
                {t('sessions.transcriptKeyRejected', {
                  key: help.keyName
                    ? `${help.keyName.charAt(0).toUpperCase()}${help.keyName.slice(1)}`
                    : t('sessions.transcriptTheApiKey'),
                })}
              </div>
              {help.onUseApiKey && (
                <button className="chat-authfix-go" onClick={help.onUseApiKey} type="button">
                  {t('sessions.transcriptUpdateApiKey')}
                </button>
              )}
            </>
          ) : null}
        </>
      )}
      {help?.onRetry && (
        <>
          {/* "my last message" is a promise the reader can't check — by this point it has usually
              scrolled away, and on a first-run failure it was never in the transcript at all
              (the card is the whole session). Quote it, clamped, so the button is a decision
              rather than a leap of faith. */}
          {help.retryText && <div className="chat-authfix-last">{help.retryText}</div>}
          <div className="chat-authfix-actions">
            <button
              className="chat-authfix-retry"
              onClick={help.onRetry}
              disabled={help.retryDisabled}
              type="button"
            >
              {continues ? t('sessions.transcriptContinue') : t('sessions.transcriptRetryResend')}
            </button>
            {continues && (
              <span className="chat-authfix-note">
                {t('sessions.transcriptSendsMessage', { message: CONTINUE_MESSAGE })}
              </span>
            )}
          </div>
        </>
      )}
    </div>
  );
}

/** Which self-healing failure the card is about. They differ only in wording and in how long
 *  the server keeps trying; everything else about the card is identical. */
export type AutoRetryVariant = 'quota' | 'apiError';

/**
 * What an auto-retry card needs beyond the message itself: when the pending retry fires, and
 * how to take it over. WorkspaceView supplies this; the shared/public page leaves it null, so the
 * card there degrades to the diagnosis alone (a logged-out viewer can neither retry nor disarm).
 */
/**
 * A Cursor CLI session's quota card, in Orbit's words for the account rather than the engine's slug
 * (the board's Web 5 ④): Cursor says only "Upgrade your plan to continue" (contract §12), so the card
 * names whose plan that is and until when, and — since a conversation that has started can't move to
 * another account yet (D5) — where a new session could go instead.
 */
export interface CursorQuotaHelp {
  /** The account (or key) the session ran on, by its name in Orbit. */
  account: string;
  /** Its plan, as Cursor names it, when the runner read one. */
  plan?: string | null;
  /** When its included usage comes back, when Cursor said. */
  resetsAt?: string | null;
  /** Another of the runner's Cursor CLI accounts with room, by name, and how a new session on it
   *  starts. Absent when there is none. */
  elsewhere?: { label: string; start: () => void } | null;
}

export interface AutoRetryHelp {
  /** Session's provider by its display name ("Qwen (Model Studio)", "Claude Code"), for naming whose quota ran
   *  out / whose API failed. */
  provider: string;
  /** Set for a session on Cursor CLI (CursorQuotaHelp). */
  cursor?: CursorQuotaHelp | null;
  /** Runner display name, so the card names the machine whose account this is. */
  runnerName?: string;
  /** When the armed retry fires (ISO), or null when nothing is armed. */
  retryAt?: string | null;
  /** Attempts already spent on this outage — what separates "never armed" from "gave up". */
  attempts?: number;
  /** Re-send the message now, without waiting. */
  onRetry?: () => void;
  /** A re-send is already in flight, so the button offers none: one failure, one attempt. */
  retryDisabled?: boolean;
  /** What that re-send would say. */
  retryText?: string;
  /**
   * Go and find out what it would say, because the loaded transcript is not where the answer is.
   *
   * `retryText` is read off the events this page holds, which are its newest 200. A conversation
   * keeps its last message in there; a RUN does not — one task session is a single message
   * followed by thousands of tool events, so the words a retry exists to re-send sit at seq 1,
   * outside every window a client paints. Deciding from the window alone hid the button entirely
   * on exactly the sessions a provider outage kills, so a card that finds nothing asks the server,
   * which chooses with the same code the automatic retry re-sends with.
   */
  onNeedRetryText?: () => void;
  /**
   * Whether the window holds words of the reader's to send — the only ones a press may promise
   * from the window. False when it holds another session's message (whose press is the server's
   * own re-send, so the card asks for that answer instead) or none at all — the same condition
   * `onNeedRetryText` exists for.
   */
  retryWordsAreTheReaders?: boolean;
  /**
   * Nothing of anybody's waits to go out — not the person's words, and not a reply or confirmation
   * turn the sweep re-sends on its own (`getSessionRetryMessage.nothingToResend`). The card swaps
   * its verb for the platform's continue (`CONTINUE_MESSAGE`): sent by hand now, or by the server
   * at the reset through the switch, which is the arm that owns the sentence.
   */
  nothingToResend?: boolean;
  /**
   * A model's own limit (`quotaLimitModel`) leaves the account's other models running, so the card
   * offers one (docs/mocks/quota-model-limit): given the spent model's name, the model to carry on with
   * and the press that sends the same words as Retry on it, which the session then stays on. Null when
   * the composer lists nothing after the spent model.
   */
  retryOnModel?: (limited: string) => { label: string; run: () => void } | null;
  /**
   * A provider that could not answer on the session's model (an overloaded model, Antigravity's
   * "Output retries exhausted") may answer on another: the composer's next model and the press that
   * sends the same words as Retry on it, which the session then stays on (docs/mocks/agy-output-retries).
   * Null when the composer lists no other model. Not offered for a dropped connection, which no model fixes.
   */
  retryOnNextModel?: { label: string; run: () => void } | null;
  /** Open the composer's model menu, for a model other than the one `retryOnModel` names. */
  onOtherModel?: () => void;
  /** Turn the pending auto-retry off. */
  onCancelAuto?: () => void;
  /** Put it back, at the instant the card re-derived from the failing reply. */
  onArmAuto?: (at: Date) => void;
  /**
   * The answer a Retry got when the task had already moved on to another run.
   *
   * The card is the reason this is a field rather than a toast. Retry is the card's own control,
   * and a refusal that only flashed past left the card exactly as it was — still offering the
   * button, still reading as though nothing had happened, which is indistinguishable from a press
   * that did nothing. The situation belongs to the card because it is the card's claim ("this
   * failed and can be re-sent") that has stopped being true: somebody else is already doing it.
   */
  takenOver?: TaskRunConflict | null;
}
export const AutoRetryCtx = createContext<AutoRetryHelp | null>(null);

/** How many attempts the server spends before handing back. A quota is retried until its own
 *  reported reset stops moving (auto-retry.service BACKOFF_MS); a provider error gets the
 *  shorter API_ERROR_RETRY_BACKOFF_MS ladder. */
const MAX_ATTEMPTS: Record<AutoRetryVariant, number> = {
  quota: 5,
  apiError: MAX_API_ERROR_RETRIES,
};

/** The window that ran out, in the runtime's own terms (`quotaWindowKind`, which the evidence
 *  card's pause line reads too). Codex names no window at all, and falls through to the generic
 *  wording.
 *
 *  The runtime calls its 5-hour window a "session limit", but here that reads as a limit on the
 *  Orbit session the card is sitting in — the one noun this product uses for something else
 *  entirely. Titled by its length instead; the runtime's own phrasing survives in the body. */
function quotaWindow(message: string, t: TranslateFn): { title: string; what: string; model?: string } {
  // A model's own limit ("You've hit your Fable limit") leaves the account's other models running.
  const model = quotaLimitModel(message);
  if (model) {
    return {
      title: t('sessions.transcriptQuotaModelTitle', { model }),
      what: t('sessions.transcriptQuotaModelWhat', { model }),
      model,
    };
  }
  const kind = quotaWindowKind(message);
  if (kind === 'FIVE_HOUR')
    return { title: t('sessions.transcriptQuotaFiveHourTitle'), what: t('sessions.transcriptQuotaFiveHourWhat') };
  if (kind === 'WEEKLY')
    return { title: t('sessions.transcriptQuotaWeeklyTitle'), what: t('sessions.transcriptQuotaWeeklyWhat') };
  return { title: t('sessions.transcriptQuotaTitle'), what: t('sessions.transcriptQuotaWhat') };
}

/** "Oct 24": the day a plan's usage comes back. */
function formatDay(iso: string, language: UiLanguage): string {
  const at = new Date(iso);
  return Number.isNaN(at.getTime())
    ? iso
    : at.toLocaleDateString(dateLocales(language), { month: 'short', day: 'numeric' });
}

/** "6:20 PM" today, "Wed, Aug 6, 1:00 PM" beyond it — a bare time on another day misleads. */
export function formatClock(at: Date, language: UiLanguage = 'en'): string {
  const locales = dateLocales(language);
  const time = at.toLocaleTimeString(locales, { hour: 'numeric', minute: '2-digit' });
  const sameDay = at.toDateString() === new Date().toDateString();
  if (sameDay) return time;
  const day = at.toLocaleDateString(locales, { weekday: 'short', month: 'short', day: 'numeric' });
  return language === 'en' ? `${day}, ${time}` : `${day} ${time}`;
}

/** "in 27 sec" / "in 11 min" / "in 2 hr" / "in 2 days" — the felt distance, next to the absolute
 *  time. Seconds matter: a provider-error retry is 30 seconds out, and rounding that up to
 *  "in 1 min" reads as a countdown that isn't moving. */
export function formatCountdown(ms: number, t: TranslateFn = englishT): string {
  if (ms < 60_000) return t('sessions.transcriptInSeconds', { count: String(Math.max(1, Math.ceil(ms / 1000))) });
  const min = Math.ceil(ms / 60_000);
  if (min < 60) return t('sessions.transcriptInMinutes', { count: String(min) });
  const hr = Math.round(min / 60);
  if (hr < 36) return t('sessions.transcriptInHours', { count: String(hr) });
  return t('sessions.transcriptInDays', { count: String(Math.round(hr / 24)) });
}

/** What Cursor answered, and whose plan has nothing left until when: its Free plan runs out of requests, any
 *  other plan of its included usage. */
function cursorAnswer(cursor: CursorQuotaHelp, answer: string, t: TranslateFn, language: UiLanguage): string {
  if (!cursor.plan && !cursor.resetsAt) return t('sessions.transcriptCursorAnswered', { answer });
  const args = {
    answer,
    account: cursor.account,
    plan: cursor.plan
      ? t('sessions.transcriptCursorPlanNamed', { plan: cursor.plan })
      : t('sessions.transcriptCursorPlan'),
  };
  const free = cursor.plan === 'Free';
  if (!cursor.resetsAt) {
    return free ? t('sessions.transcriptCursorNoRequests', args) : t('sessions.transcriptCursorNoUsage', args);
  }
  const until = { ...args, date: formatDay(cursor.resetsAt, language) };
  return free ? t('sessions.transcriptCursorNoRequestsUntil', until) : t('sessions.transcriptCursorNoUsageUntil', until);
}

/**
 * A failure that fixes itself: not an error to act on, a pause. While a retry is armed the card
 * stays visually neutral — the situation is handled and nothing is being asked of the reader. It
 * escalates to the warning tint only when the ball is back in their court: no moment to retry at
 * could be determined, the retries ran out, or they switched it off themselves.
 *
 * Both variants share this shape because they share the situation. Only the wording differs, and
 * one detail beneath it: a quota card leads with when the window resets (a time the reader may
 * need to plan around), while a provider error leads with the error itself, since "which one"
 * is the only thing they can act on if it keeps happening.
 */
export function AutoRetryCard({
  afterUserMsg,
  failure,
  message,
  seq,
  stale,
  times,
  ts,
  variant,
}: {
  afterUserMsg?: boolean;
  /** The session failed for the provider's limit or outage: the class's card, with this card's switch and retry. */
  failure?: { facts: FailureCardFacts; presses: FailureCardPresses };
  message: string;
  seq?: number;
  stale?: boolean;
  times?: number;
  ts?: string;
  variant: AutoRetryVariant;
}) {
  const { t, segments, resolved } = useLocale();
  const help = useContext(AutoRetryCtx);
  const live = !stale && !!help;
  // Only a card with context can be taken over: a stale one and the share page's are history.
  const takenOver = live ? (help?.takenOver ?? null) : null;
  const retryAt = live && help?.retryAt ? new Date(help.retryAt) : null;
  // Re-render on a timer only while there is a countdown to move.
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!retryAt) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [retryAt?.getTime()]);

  // Asked once, and only by a card that cannot promise alone: the window has no words of the
  // reader's — none at all, or another session's. Only the server's chooser says what such a press
  // carries, and it may say "nothing at all" (which is what the Continue card is for). A stale
  // card and the share page's contextless one need nothing.
  const needsRetryText = live && !!help?.onNeedRetryText
    && help?.retryWordsAreTheReaders === false;
  useEffect(() => {
    if (needsRetryText) help?.onNeedRetryText?.();
  }, [needsRetryText]);

  const msLeft = retryAt ? retryAt.getTime() - now : 0;
  const armed = !!retryAt && msLeft > 0;
  const firing = !!retryAt && msLeft <= 0;
  const gaveUp = live && !retryAt && (help?.attempts ?? 0) >= MAX_ATTEMPTS[variant];
  const quota = variant === 'quota';
  // Nothing for a re-send to carry: the failure landed on a turn nobody sent (a background job's
  // wake, a turn the runtime started for itself) and the person's own message was answered long
  // before it. The card says that, and every verb it offers is Continue — by hand, or at the reset
  // through the switch. Read once: the body, the countdown and the two controls all branch on it.
  const continues = live && !!help?.nothingToResend;
  const window = quotaWindow(message, t);
  // Cursor CLI's card names the account and quotes Cursor; its sentence comes after the runner's lead.
  const cursor = quota && live ? help?.cursor : null;
  const cursorSaid = /Cursor said: "(.+?)\.?"/.exec(message)?.[1] ?? 'Upgrade your plan to continue';
  // The instant a re-armed retry would fire, re-derived from the same two things the server used
  // when it armed the first one: the reply's own "resets 8:20pm" (quota) or the next step of the
  // backoff ladder (provider error). Null when the runtime named no time — Codex quota messages
  // don't — and then the switch is not offered rather than offered dead.
  const rearmAt = (): Date | null => {
    if (!quota) return apiErrorRetryAt(help?.attempts ?? 0, new Date());
    const current = new Date();
    const parsedTs = ts ? new Date(ts) : null;
    const anchor = parsedTs && !Number.isNaN(parsedTs.getTime()) ? parsedTs : current;
    const at = parseQuotaResetAt(message, anchor);
    return at && at.getTime() > current.getTime() ? at : null;
  };
  // Off, but flippable: the row stays so the click has a visible result, and so the state the
  // user just chose is legible instead of vanishing with the control that set it.
  const canArm = live && !armed && !firing && !gaveUp && !!help?.onArmAuto && !!rearmAt();
  const onModel = quota && window.model ? (help?.retryOnModel?.(window.model) ?? null) : null;
  // A model's own limit with another model on offer (docs/mocks/quota-model-limit).
  const offersModel = quota && !!window.model && (!!onModel || !!help?.onOtherModel);
  // Escalate only when this outage is still open AND nothing is going to move it. A stale
  // card (the session went on) and a share-page one (no context) are history, not an alarm. Nor is a
  // model's own limit: it starts unarmed by design, and the way on is the button on the card.
  const needsYou = live && !armed && !firing && (gaveUp || !offersModel);
  // The runner's own connection broke before the provider answered (Antigravity's `request failed:`): the
  // card names the machine and its network instead of blaming the provider's API.
  const dropped = !quota && isDroppedConnectionErrorText(message);
  // Antigravity's own "network issue" sentence: Google could not be reached, but unlike a dropped
  // connection it does not say nothing ran, so the card does not promise that.
  const unreachable = !quota && isNetworkIssueErrorText(message);
  // Antigravity (`agy`) exiting abnormally mid-turn or during ACP handshake (host memory/disk pressure or crash).
  const exited = !quota && isAntigravityExitedErrorText(message);
  // Runner filesystem error while inspecting the checkout's `.agents` or project MCP config before starting.
  const checkoutInspect = !quota && isCheckoutInspectErrorText(message);
  const runner = help?.runnerName ? `“${help.runnerName}”` : null;
  // The next model runs on the same engine and checkout on this runner: no model fixes its network, process or disk.
  const runnerLocal = dropped || unreachable || exited || checkoutInspect;
  const onNextModel = !quota && !runnerLocal ? (help?.retryOnNextModel ?? null) : null;
  const canResend = !takenOver && live && !firing && !!help?.onRetry && (!!help.retryText || continues);
  const attempts = String(help?.attempts);
  const theRunner = runner ?? t('sessions.transcriptTheRunner');
  const whose = cursor
    ? `${cursor.account} (${ENGINE_CLI_NAMES[AgentProvider.CURSOR]})`
    : (help?.provider ?? t('sessions.transcriptThisProvider'));
  // Quoted for the same reason as the sign-in card's: by now it has scrolled away, and on a
  // first-turn limit it was never in the transcript at all. When the bubble is the line directly
  // above, it is neither — see `afterUserMsg`. Never for a continue: the platform's sentence is not
  // something the reader wrote.
  const willResend = !afterUserMsg && !!help?.retryText && (
    <>
      <div className="chat-quota-lastl">{t('sessions.transcriptWillResend')}</div>
      <div className="chat-quota-last">{help.retryText}</div>
    </>
  );

  if (failure) {
    const { facts, presses } = failure;
    const on = armed || firing;
    const toggle = armed ? help?.onCancelAuto : () => {
      const at = rearmAt();
      if (at) help?.onArmAuto?.(at);
    };
    const autoRetry = on || canArm ? { on, onToggle: firing ? undefined : toggle } : null;
    return (
      <FailureCardFrame
        // Nothing to switch on (no moment to retry at, or the attempts are spent): the retry is the reader's.
        facts={autoRetry ? facts : { ...facts, copy: { ...facts.copy, actions: ['TRY_AGAIN', facts.copy.actions[1]] } }}
        presses={presses}
        autoRetry={autoRetry}
        instead={takenOver ? <TaskRunHandoffNotice className="chat-quota-handoff" conflict={takenOver} /> : null}
      />
    );
  }

  return (
    <div className="chat-quota" data-seq={seq} data-needs-you={needsYou} data-help-error={quota ? 'account.quota-exhausted' : undefined}>
      {quota && <HelpForError error="account.quota-exhausted" />}
      <div className="chat-quota-head">
        {needsYou ? (
          <WarningFilled className="chat-quota-icon" />
        ) : (
          <ClockCircleFilled className="chat-quota-icon" />
        )}
        <div className="chat-quota-title">
          {gaveUp
            ? t('sessions.transcriptGaveUpTitle')
            : quota
              ? window.title
              : dropped
                ? t('sessions.transcriptDroppedTitle')
                : unreachable
                  ? t('sessions.transcriptUnreachableTitle')
                  : exited
                    ? t('sessions.transcriptExitedTitle')
                    : checkoutInspect
                      ? t('sessions.transcriptCheckoutTitle')
                      : t('sessions.transcriptProviderUnavailableTitle')}
        </div>
      </div>
      <div className="chat-quota-msg">
        {/* An unarmed card cannot tell WHY it is unarmed: "the user switched it off" and "no
            moment to retry at could be determined" are both spelled `retryAt: null`, and guessing
            wrong tells the user their own click was a system limitation. So it states only what
            is true either way, and the reason is visible in what they just did. */}
        {gaveUp
          ? quota
            ? t('sessions.transcriptGaveUpQuota', { attempts })
            : dropped
              ? t('sessions.transcriptGaveUpDropped', { attempts, runner: theRunner })
              : unreachable
                ? t('sessions.transcriptGaveUpUnreachable', { attempts, runner: theRunner })
                : exited
                  ? t('sessions.transcriptGaveUpExited', { attempts, runner: theRunner })
                  : checkoutInspect
                    ? t('sessions.transcriptGaveUpCheckout', { attempts, runner: theRunner })
                    : t('sessions.transcriptGaveUpApi', { attempts })
          : quota
            ? `${help?.runnerName
                ? t('sessions.transcriptQuotaUsedUpOn', { what: window.what, who: whose, machine: help.runnerName })
                : t('sessions.transcriptQuotaUsedUp', { what: window.what, who: whose })
              }${window.model ? t('sessions.transcriptOtherModelsHaveQuota') : ''}${continues
                ? t('sessions.transcriptNothingToResendQuota')
                : needsYou && !window.model ? t('sessions.transcriptAutoRetryOff') : ''}`
            : `${dropped
                ? t('sessions.transcriptDroppedDesc', { runner: runner ?? t('sessions.transcriptThisRunner') })
                : unreachable
                  ? t('sessions.transcriptUnreachableDesc', { runner: runner ?? t('sessions.transcriptThisRunnerCap') })
                  : exited
                    ? t('sessions.transcriptExitedDesc', { runner: runner ?? t('sessions.transcriptThisRunner') })
                    : checkoutInspect
                      ? t('sessions.transcriptCheckoutDesc', { runner: runner ?? t('sessions.transcriptThisRunnerCap') })
                      : t('sessions.transcriptApiNoAnswer', {
                          provider: help?.provider ?? t('sessions.transcriptProviderWord'),
                        })}${continues
                 ? t('sessions.transcriptNothingToResendFailure')
                 : needsYou ? t('sessions.transcriptAutoRetryOff') : ''}`}
      </div>
      {cursor && (
        <div className="chat-quota-msg">
          {cursorAnswer(cursor, cursorSaid, t, resolved)}
          {cursor.elsewhere && (
            <>
              {' '}
              {renderSegments(segments('sessions.transcriptCursorElsewhere', { account: cursor.elsewhere.label }), {
                0: (c) => (
                  <button type="button" className="chat-quota-link" onClick={cursor.elsewhere!.start}>
                    {c}
                  </button>
                ),
              })}
            </>
          )}
        </div>
      )}
      {/* The error verbatim. Which one it was is the only actionable detail if it keeps
          recurring, and unlike a quota's sentence it is not restated by anything above. */}
      {!quota && (
        <div className="chat-quota-err">
          {message}
          {times && times > 1 ? `  ×${times}` : ''}
        </div>
      )}
      {!armed && !firing && !gaveUp && live && window.model && rearmAt() && (
        <div className="chat-quota-when">
          {renderSegments(
            segments('sessions.transcriptResetsAt', {
              time: formatClock(rearmAt()!, resolved),
              countdown: formatCountdown(rearmAt()!.getTime() - Date.now(), t),
            }),
            { 0: (c) => <b>{c}</b>, 1: (c) => <span className="chat-quota-in">{c}</span> },
          )}
        </div>
      )}
      {armed && (
        <div className="chat-quota-when">
          {quota
            ? renderSegments(
                segments(continues ? 'sessions.transcriptContinuesAt' : 'sessions.transcriptResetsAt', {
                  time: formatClock(retryAt!, resolved),
                  countdown: formatCountdown(msLeft, t),
                }),
                { 0: (c) => <b>{c}</b>, 1: (c) => <span className="chat-quota-in">{c}</span> },
              )
            : renderSegments(
                segments(continues ? 'sessions.transcriptContinuingIn' : 'sessions.transcriptRetryingIn', {
                  countdown: formatCountdown(msLeft, t),
                }),
                { 0: (c) => <b>{c}</b> },
              )}
        </div>
      )}
      {/* Above the switch: carrying on with another model is the answer here, and waiting the alternative.
          The same words go out, and the session stays on that model. */}
      {offersModel && canResend && (
        <>
          {willResend}
          <div className="chat-quota-actions">
            {onModel && (
              <button
                className="chat-quota-retry"
                data-primary="true"
                onClick={onModel.run}
                disabled={help?.retryDisabled}
                type="button"
              >
                {continues
                  ? t('sessions.transcriptContinueOn', { model: onModel.label })
                  : t('sessions.transcriptRetryOn', { model: onModel.label })}
              </button>
            )}
            {help?.onOtherModel && (
              <button type="button" className="chat-quota-link" onClick={help.onOtherModel}>
                {t('sessions.transcriptOtherModel')}
              </button>
            )}
          </div>
        </>
      )}
      {(armed || canArm) && (
        <div className="chat-quota-auto">
          <div className="chat-quota-auto-txt">
            <div className="chat-quota-auto-l">
              {window.model && quota
                ? continues
                  ? t('sessions.transcriptOrWaitContinue', { model: window.model })
                  : t('sessions.transcriptOrWaitRetry', { model: window.model })
                : continues
                  ? quota
                    ? t('sessions.transcriptContinueWhenQuotaResets')
                    : t('sessions.transcriptContinueUsuallyClears')
                  : quota
                    ? t('sessions.transcriptAutoRetryWhenQuotaResets')
                    : t('sessions.transcriptAutoRetryUsuallyClears')}
            </div>
            <div className="chat-quota-auto-d">
              {armed
                ? t('sessions.transcriptRunsOnServerTab')
                : continues
                  ? t('sessions.transcriptOffContinue')
                  : t('sessions.transcriptOffResend')}
            </div>
          </div>
          {/* A real two-state switch: off is rendered, not just implied by the row disappearing,
              and flipping it back on re-arms at `rearmAt()`. `role=switch` because a bare button
              with an aria-label would announce an action, and this reports a state. */}
          {(armed ? help?.onCancelAuto : help?.onArmAuto) && (
            <button
              className="sw"
              data-on={armed}
              role="switch"
              aria-checked={armed}
              onClick={() => {
                if (armed) return help?.onCancelAuto?.();
                const at = rearmAt();
                if (at) help?.onArmAuto?.(at);
              }}
              type="button"
              aria-label={t('sessions.transcriptAutoRetry')}
            />
          )}
        </div>
      )}
      {firing && !takenOver && (
        <div className="chat-quota-run">
          <span className="spin" /> {continues
            ? t('sessions.transcriptContinuingNow')
            : t('sessions.transcriptRetryingNow')}
        </div>
      )}
      {/* Once the task has moved on, the card stops offering to re-send and says what happened
          instead. Placed where the Retry button was, so the answer arrives where the press did. */}
      {takenOver ? (
        <TaskRunHandoffNotice className="chat-quota-handoff" conflict={takenOver} />
      ) : null}
      {canResend && help && (
        <>
          {!offersModel && willResend}
          {!offersModel && (
          <div className="chat-quota-actions">
            <button
              className="chat-quota-retry"
              data-primary={!armed}
              onClick={help.onRetry}
              disabled={help.retryDisabled}
              type="button"
            >
              {armed
                ? continues ? t('sessions.transcriptContinueAnyway') : t('sessions.transcriptRetryAnyway')
                : continues ? t('sessions.transcriptContinue') : t('sessions.transcriptRetryNow')}
            </button>
            {armed ? (
              <span className="chat-quota-note">
                {quota
                  ? t('sessions.transcriptRetryNoteQuota')
                  : dropped || unreachable
                    ? t('sessions.transcriptRetryNoteConnection')
                    : exited
                      ? t('sessions.transcriptRetryNoteExited')
                      : checkoutInspect
                        ? t('sessions.transcriptRetryNoteCheckout')
                        : t('sessions.transcriptRetryNoteApi')}
              </span>
            ) : continues ? (
              // Said here rather than left to the transcript: the sentence is the platform's, and
              // this is the one place the reader is told which words the press sends in their name.
              <span className="chat-quota-note">{t('sessions.transcriptSendsMessage', { message: CONTINUE_MESSAGE })}</span>
            ) : null}
          </div>
          )}
          {(onNextModel || (!quota && !runnerLocal && help.onOtherModel)) && (
            // The provider could not answer on this model; another may (docs/mocks/agy-output-retries). The
            // same words go out on it, and the session stays on that model. A row of its own, so the note
            // beside Retry ("this could fail again") is not read as said of the other model.
            <div className="chat-quota-actions">
              <span className="chat-quota-note">{t('sessions.transcriptOrAnotherModel')}</span>
              {onNextModel && (
                <button className="chat-quota-retry" onClick={onNextModel.run} disabled={help.retryDisabled} type="button">
                  {continues
                    ? t('sessions.transcriptContinueOn', { model: onNextModel.label })
                    : t('sessions.transcriptRetryOn', { model: onNextModel.label })}
                </button>
              )}
              {help.onOtherModel && (
                <button type="button" className="chat-quota-link" onClick={help.onOtherModel}>
                  {t('sessions.transcriptOtherModel')}
                </button>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

// Collapse a user bubble past this many characters: a pasted blob would otherwise parse and lay
// out as one giant node and stall the transcript. The composer caps input well above this;
// resumed/old sessions can still carry big messages.
export const USER_BUBBLE_TRUNCATE = 6000;

// A steer's own progress, shown for a steer alone. An ordinary message is answered by the reply that
// follows it, so narrating its delivery would be noise; a steer joins a turn that answers something
// else, so without this line the sender has nothing at all to distinguish "on its way into this turn"
// from "quietly dropped". While nothing has read it, on an engine that can drop it unread, the way to
// take it back sits beside the state it would undo — the same link "Put back in the composer" is.
function SteerState({ node, typed }: { node: TextNode; typed: string }) {
  const { t } = useLocale();
  const withdrawal = useContext(SteerWithdrawCtx);
  const exporting = useContext(ExportCtx);
  const turnId = node.turnId;
  const asking = turnId != null && !!withdrawal?.withdrawing.has(turnId);
  const offer =
    !exporting && withdrawal != null && turnId != null && !asking && offersSteerWithdraw(node.delivery, node.withdrawable);
  return (
    <div className="chat-steer-state">
      {asking ? t('sessions.trayWithdrawing') : steerDeliveryState(node.delivery, t).label}
      {offer && (
        <button
          type="button"
          className="chat-undelivered-retry"
          onClick={() => withdrawal.withdraw(turnId, typed, node.attachmentRefs)}
        >
          {t('sessions.trayWithdraw')}
        </button>
      )}
    </div>
  );
}

// User message bubble. The text is Markdown-rendered by the same `MD` renderer as the assistant
// turn: the messages sent here are mostly long structured prompts (headings, lists, fenced
// commands), and reading them as raw '#'/'*' source is what this replaces. `breaks` keeps the
// composer's single newlines as line breaks (see remarkHardBreaks) so a typed message still lays
// out the way it was written, bare URLs stay clickable through remark-gfm's autolink, and the copy
// button still hands back the original source. Any images sent with the turn render above the text
// (an image-only turn has empty text) — prefer the local preview (instant), falling back to the
// durable refs when there's none. Below the bubble, one right-aligned meta row: the copy button and
// the relative time, which fade in on hover like Claude's, then the bubble's own state (a steer's
// progress, a message that did not land), always shown. The row lives inside the hover wrap so the
// pointer can travel down onto it without dismissing it (CSS :hover hits ancestors).
//
// Still on the queue (`queued`, the queue's own line), the bubble is the same one, dimmed and dashed,
// with that line at its foot — so a message does not change shape when the runner picks it up — and
// no seq, being no event yet. A queued `!cmd` shows the command verbatim.
function UserBubble({ node, queued }: { node: TextNode; queued?: ReactNode }) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const putBack = useContext(UndeliveredCtx);
  const pendingSend = useContext(PendingSendCtx);
  const foot = useContext(TurnStatusFootCtx);
  // A queued turn's held tag, or a running turn's "Running · over limit": both end the bubble's own meta row,
  // so the tag sits right under the message rather than on a second row below its (hover-only) copy and time.
  const held = foot && !queued && foot.seq === node.seq ? foot.tag : null;
  const acceptedCancels = useContext(AcceptedTurnCancelCtx);
  const onReply = useContext(TranscriptReplyCtx);
  const [copied, setCopied] = useState(false);
  // The "Copied" reset is cancelled when this goes, so it never updates a component that is gone.
  const copiedReset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedReset.current), []);
  const [expanded, setExpanded] = useState(false);
  // What the runner echoed back is what it was *given*, which includes anything delivery appended
  // — a reference expansion, a list's condition board, the background work a returning engine is
  // told about, or a promoted coordinator's standing role. Those belong to Orbit, not to the person
  // whose bubble this is. The apiserver records what it appended: `node.note` holds it, `node.text`
  // is already just the person's. The appended note is not drawn. An event with no note is the echo
  // as it came, however much of it looks like a block. Copying and the length cap follow the typed
  // text for the same reason: neither should be measured against a block nobody wrote.
  // Settings › Translation: a delivered message shows what the owner wrote, or — flipped — the English
  // the agent got (`node.text`). A held one has nothing but what they wrote. Copy follows the screen.
  const translation = node.translation;
  const [shownOriginal, flip] = useShownOriginal(userTranslationKey(node.seq, node.turnId));
  // "Show both languages": what they wrote on top, the English the agent got under it; no flip.
  // "Hide original" leaves what they wrote alone, per message and never persisted.
  const bilingual = useContext(TranslationCtx)?.bilingual === true && translation?.state === 'DONE';
  const [originalHidden, toggleHidden] = useShownOriginal(userOriginalHiddenKey(node.seq, node.turnId));
  const flipped = shownOriginal && !bilingual;
  const typed = translation?.state === 'DONE' && !flipped ? translation.original : node.text;
  const translationFoot =
    translation && translation.state !== 'SENT_AS_WRITTEN' ? (
      <UserTranslationFoot
        translation={translation}
        turnId={node.turnId}
        flipped={flipped}
        onFlip={flip}
        originalHidden={originalHidden}
        onHideOriginal={toggleHidden}
      />
    ) : null;
  // Only the Show original / Show translation link opens the row; bilingual's always-shown
  // "Sent to the agent in English" ends it, flush with the bubble (02-bilingual.png).
  const flipFoot = translation?.state === 'DONE' && !bilingual;
  // The report a session was started from is its own card above the bubble, not a link in the words.
  const report = node.shell ? null : readFeedbackReference(typed);
  const rawWords = report?.text ?? typed;
  const extractedDriveVideos = node.shell ? { videos: [] as SentDriveVideo[], text: rawWords } : extractSentDriveVideos(rawWords);
  const words = extractedDriveVideos.text;
  const driveVideos = extractedDriveVideos.videos;
  const reportAlone =
    !!report
    && !words
    && !queued
    && !node.repliedTo
    && !node.images?.length
    && !node.attachmentRefs?.length
    && !driveVideos.length;
  const longText = words.length > USER_BUBBLE_TRUNCATE;
  const shownText = longText && !expanded && !exp ? words.slice(0, USER_BUBBLE_TRUNCATE) : words;
  const copy = () => {
    void copyText(words).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(copiedReset.current);
      copiedReset.current = setTimeout(() => setCopied(false), 1600);
    });
  };
  // The bubble's own state, at the end of its meta row: it waits for no hover, where the copy
  // button and the time before it do. A message that did not land says so (the one thing a
  // bubble must never do is stand there looking sent; the reason rides in the tooltip); a steer
  // says how far it got.
  const sending = node.delivery === PENDING_SEND_DELIVERY.sending;
  const status =
    sending ? (
      <div className="chat-steer-state">{t('sessions.trayStateSending')}</div>
    ) : node.delivery === PENDING_SEND_DELIVERY.held ? (
      // Held for the free-model card under it (board free-model-trial/01): waiting for an answer, not failed.
      <div className="chat-steer-state">{t('sessions.messageNotSentYet')}</div>
    ) : node.delivery === PENDING_SEND_DELIVERY.notSent ? (
      <Tooltip
        content={node.deliveryReason === englishT('sessions.messageNotAnswered') ? t('sessions.messageNotAnswered') : node.deliveryReason}
        delay={TEXT_TOOLTIP_DELAY_MS}
      >
        <div className="chat-undelivered">
          ⚠ {t('sessions.messageNotSent')}
          {pendingSend && node.turnId && (
            <>
              <button
                type="button"
                className="chat-undelivered-retry"
                onClick={() => pendingSend.retry(node.turnId as string)}
              >
                {t('common.retry')}
              </button>
              <button
                type="button"
                className="chat-undelivered-retry"
                onClick={() => pendingSend.putBack(node.turnId as string)}
              >
                {t('sessions.trayPutBack')}
              </button>
            </>
          )}
        </div>
      </Tooltip>
    ) : node.delivery === 'failed' || node.delivery === 'unconfirmed' ? (
      <Tooltip content={node.deliveryReason} delay={TEXT_TOOLTIP_DELAY_MS}>
        <div className="chat-undelivered">
          ⚠ {steerDeliveryState(node.delivery, t).label}
          {node.delivery === 'failed' && putBack && (typed || !!node.attachmentRefs?.length) && (
            <button
              type="button"
              className="chat-undelivered-retry"
              onClick={() => putBack(typed, node.attachmentRefs)}
            >
              {t('sessions.trayPutBack')}
            </button>
          )}
        </div>
      </Tooltip>
    ) : node.steer ? (
      <SteerState node={node} typed={typed} />
    ) : null;
  // Accepted and not echoed yet: shown with copy and time, so a message that lands at once does not flash it.
  // A failed translation's foot carries its own Cancel.
  const cancelAccepted = !queued && !held && !status && translation?.state !== 'FAILED' && node.turnId
    ? acceptedCancels?.get(node.turnId)
    : undefined;
  const bubble = (
    <div className="chat-user-wrap">
      {node.externalSender && <div className="chat-user-from">{externalSenderLabel(node.externalSender, t)}</div>}
      {node.sentByReader && <div className="chat-user-from">{t('sessions.lineYou')}</div>}
      {!reportAlone && (
        <div
          className={queued ? 'chat-msg chat-user chat-queued' : sending ? 'chat-msg chat-user chat-sending' : 'chat-msg chat-user'}
          data-seq={queued ? undefined : node.seq}
          // The turn it opened: where the task run sidebar's Output lands for an acceptance round's shell turn. On the
          // queued card too, which is drawn as the same card its echo becomes.
          data-turn-id={node.turnId}
        >
          {node.repliedTo && <RepliedToQuote text={node.repliedTo} />}
          <TurnAttachments node={node} driveVideos={driveVideos} />
          {node.shell ? (
            <code className="chat-queued-cmd">!{shownText}</code>
          ) : (
            shownText && <MD breaks>{shownText}</MD>
          )}
          {bilingual && !originalHidden && !node.shell && (
            <BilingualEnglish text={extractSentDriveVideos(readFeedbackReference(node.text)?.text ?? node.text).text} />
          )}
          {queued}
        </div>
      )}
      {longText && !exp && (
        <button className="chat-more" onClick={() => setExpanded((e) => !e)}>
          {expanded
            ? t('common.showLess')
            : t('sessions.messageShowMoreCharacters', { count: (words.length - USER_BUBBLE_TRUNCATE).toLocaleString() })}
        </button>
      )}
      {(words || status || held || translationFoot || cancelAccepted) && (
        // A failed translation's line says why and can wrap (frame 7): the row then grows below the bubble.
        <div className={translation?.state === 'FAILED' ? 'chat-user-meta has-failure-foot' : 'chat-user-meta'}>
          {/* A delivered translation's flip opens the row; copy and the time stay together at its
              end (docs/mocks/translation-user-hover). */}
          {flipFoot && translationFoot}
          {flipFoot && words && <span className="chat-meta-sep">·</span>}
          {words && (
            <Tooltip content={copied ? t('sessions.transcriptCopied') : t('sessions.messageCopy')}>
              <button
                type="button"
                className="chat-copy"
                onClick={copy}
                aria-label={copied ? t('sessions.transcriptCopied') : t('sessions.messageCopy')}
              >
                {copied ? <CheckOutlined /> : <CopyOutlined />}
              </button>
            </Tooltip>
          )}
          {words && !queued && onReply && (
            <Tooltip content={t('sessions.messageReply')}>
              <button
                type="button"
                className="chat-copy chat-reply-btn"
                onClick={() => onReply({ text: shownText, author: node.sentByReader ? 'You' : (node.externalSender?.name ?? undefined) })}
                aria-label={t('sessions.messageReplyTo')}
              >
                ↩
              </button>
            </Tooltip>
          )}
          {words && node.ts && <span className="chat-time">{relTime(node.ts, t)}</span>}
          {words && node.ts && (status || held || (!flipFoot && translationFoot)) && (
            <span className="chat-meta-sep">·</span>
          )}
          {!flipFoot && translationFoot}
          {status}
          {held}
          {cancelAccepted && (
            <>
              {((words && node.ts) || (!flipFoot && translationFoot)) && <span className="chat-meta-sep">·</span>}
              <button type="button" className="chat-accepted-cancel" onClick={cancelAccepted}>
                {t('common.cancel')}
              </button>
            </>
          )}
        </div>
      )}
    </div>
  );
  if (!report) return bubble;
  return (
    <>
      <FeedbackStartCard id={report.id} title={report.title} {...(reportAlone && { seq: node.seq, turnId: node.turnId })} />
      {bubble}
    </>
  );
}

// The message a Feishu reply answers, at the top of the reply's bubble: two lines, and a press shows the rest
// when there is more. Plain text, as a session row previews a message; the message itself is in the transcript.
function RepliedToQuote({ text }: { text: string }) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const [open, setOpen] = useState(!!exp);
  const box = useRef<HTMLSpanElement>(null);
  const shown = plainPreview(text) || text;
  const hides = useClampHides(box, null, shown);
  return (
    <button
      type="button"
      className="chat-replied-to"
      disabled={!!exp || !(hides || open)}
      aria-expanded={hides || open ? open : undefined}
      onClick={() => setOpen((was) => !was)}
    >
      <span className="chat-replied-to-head">{t('sessions.repliedToHeading')}</span>
      <span ref={box} className={open ? 'chat-replied-to-text is-open' : 'chat-replied-to-text'}>{shown}</span>
    </button>
  );
}

function sentImageGridClass(count: number): string {
  if (count <= 1) return 'chat-images';
  return count === 2 || count === 4
    ? 'chat-images chat-images-grid chat-images-grid-2'
    : 'chat-images chat-images-grid chat-images-grid-3';
}

// A user turn's images and files: the instant local previews when present, else the durable refs
// (fetched on demand); non-image files always render as a downloadable chip. Shared by the bubble and
// by the task-start card, which carries the task's inputs the same turn was delivered with.
function TurnAttachments({ node, driveVideos = [] }: { node: TextNode; driveVideos?: SentDriveVideo[] }) {
  const localImgs = node.images && node.images.length ? node.images : undefined;
  const refs = node.attachmentRefs ?? [];
  const imgRefs = localImgs ? [] : refs.filter((r) => !r.mime || r.mime.startsWith('image/'));
  const videoRefs = refs.filter((r) => r.mime?.startsWith('video/'));
  const fileRefs = refs.filter((r) => r.mime && !r.mime.startsWith('image/') && !r.mime.startsWith('video/'));
  return (
    <>
      {localImgs && (
        <div className={sentImageGridClass(localImgs.length)}>
          {localImgs.map((im, i) => (
            <ChatImage key={i} src={im.url} />
          ))}
        </div>
      )}
      {imgRefs.length > 0 && (
        <div className={sentImageGridClass(imgRefs.length)}>
          {imgRefs.map((r) => (
            // A grid's tiles are fixed squares already; a lone image is drawn at its own size, so it reserves it.
            <AttachmentImage key={r.id} id={r.id} reserve={imgRefs.length === 1} />
          ))}
        </div>
      )}
      {(videoRefs.length > 0 || driveVideos.length > 0) && (
        <div className="chat-images">
          {videoRefs.map((r) => (
            <AttachmentVideo key={r.id} id={r.id} mime={r.mime!} name={r.name} />
          ))}
          {driveVideos.map((v) => (
            <DriveAttachmentVideo key={v.path} video={v} />
          ))}
        </div>
      )}
      {fileRefs.length > 0 && (
        <div className="chat-files">
          {fileRefs.map((r) => (
            <AttachmentFile key={r.id} id={r.id} name={r.name} mime={r.mime} card />
          ))}
        </div>
      )}
    </>
  );
}

// The foot of a finished turn, in the reply's own column (where Codex puts its row): a copy button
// that hands back the turn's reply as written — its Markdown source, like the user bubble's copy —
// and the time the turn ended. It stands where the blank divider between turns stood and is drawn
// at rest, since it is also what marks where one turn ends; the user bubble's meta row waits for
// hover. A turn with nothing to copy keeps its time; one with neither is the old blank divider.
function TurnFoot({ node }: { node: DividerNode }) {
  const { t, resolved } = useLocale();
  const [copied, setCopied] = useState(false);
  // The "Copied" reset is cancelled when this goes, so it never updates a component that is gone.
  const copiedReset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedReset.current), []);
  const { seq, ts, reply } = node;
  // Settings › Translation: copy the version of the reply on screen, translated unless flipped.
  const shownOriginal = useReplyShownOriginal(node.replySeq);
  if (!reply && !ts) return <div className="chat-turn-divider" data-seq={seq} />;
  const shownReply =
    node.replyTranslation?.text !== undefined && !shownOriginal ? node.replyTranslation.text : reply;
  const copy = () => {
    if (!shownReply) return;
    void copyText(shownReply).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(copiedReset.current);
      copiedReset.current = setTimeout(() => setCopied(false), 1600);
    });
  };
  return (
    <div className="chat-turn-divider chat-turn-foot" data-seq={seq}>
      {reply && (
        <Tooltip content={copied ? t('sessions.transcriptCopied') : t('sessions.transcriptCopyReply')}>
          <button
            type="button"
            className="chat-copy"
            onClick={copy}
            aria-label={copied ? t('sessions.transcriptCopied') : t('sessions.transcriptCopyReply')}
          >
            {copied ? <CheckOutlined /> : <CopyOutlined />}
          </button>
        </Tooltip>
      )}
      {ts && <span className="chat-time">{formatClock(new Date(ts), resolved)}</span>}
    </div>
  );
}

/**
 * The head of a turn, over the turn's own output: how long it worked, or has been working — the row
 * Codex draws above a turn's answer (owner, 2026-10-10). The span runs from the turn's `user`
 * message to its `turn_end`, both of them stored, so a turn read back later says exactly what the
 * turn on screen said; while the turn is still open it counts up once a second. A turn whose start
 * the loaded window doesn't reach states no duration rather than a wrong one, and a turn that
 * neither ended nor is still running states nothing at all.
 */
function TurnHead({ startTs, endTs, live }: { startTs?: string; endTs?: string; live?: boolean }) {
  const { t } = useLocale();
  const start = startTs ? Date.parse(startTs) : NaN;
  const end = endTs ? Date.parse(endTs) : NaN;
  const ended = Number.isFinite(start) && Number.isFinite(end) && end >= start;
  const ticking = !ended && !!live && Number.isFinite(start);
  const [, tick] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, [ticking]);
  // A turn is never under a second: "Worked for 0s" reads as a bug, not as a measurement.
  const span = (ms: number) => spanWords(checkDuration(Math.max(1000, ms)), t);
  if (ended) return <div className="chat-turn-head">{t('sessions.transcriptWorkedFor', { duration: span(end - start) })}</div>;
  if (!live) return null;
  return (
    <div className="chat-turn-head">
      {ticking ? t('sessions.transcriptWorkingFor', { duration: span(Date.now() - start) }) : t('sessions.transcriptWorking')}
    </div>
  );
}

// Relative timestamp under a user bubble ("just now", "5m ago", "3h ago", "2d ago",
// "1w ago"); older than ~4 weeks falls back to a short absolute month/day.
// Exported for ⌘F's result rows, so a hit is dated the same way the bubble it points at is.
export function relTime(iso: string, t: TranslateFn = englishT): string {
  const at = new Date(iso).getTime();
  if (!Number.isFinite(at)) return '';
  const diff = Date.now() - at;
  const min = 60_000;
  const hour = 60 * min;
  const day = 24 * hour;
  const week = 7 * day;
  const ago = (span: string) => t('sessions.ownerRequestAgo', { span });
  if (diff < min) return t('sessions.ownerRequestJustNow');
  if (diff < hour) return ago(t('sessions.ownerRequestSpanMinutes', { count: String(Math.floor(diff / min)) }));
  if (diff < day) return ago(t('sessions.ownerRequestSpanHours', { count: String(Math.floor(diff / hour)) }));
  if (diff < week) return ago(t('sessions.ownerRequestSpanDays', { count: String(Math.floor(diff / day)) }));
  if (diff < 4 * week) return ago(t('sessions.transcriptSpanWeeks', { count: String(Math.floor(diff / week)) }));
  return new Date(at).toLocaleDateString([], { month: 'numeric', day: 'numeric' });
}

// Renders a past turn's image from its attachment id. The download endpoint is
// bearer-guarded (an <img src> can't carry the token), so fetch the blob and show its
// object URL, revoking it on unmount. Stays blank until loaded (and on error).
export function AttachmentImage({
  id,
  // The composer draws the same stored image at chip size when one is handed back out of a
  // message, and the tray above it as a row's thumbnail, so each says which it is asking for rather
  // than restyling a transcript image.
  variant = 'transcript',
  reserve = false,
}: {
  id: string;
  variant?: 'transcript' | 'chip' | 'tray';
  /** Whether its placeholder takes the picture's stored size (ImageSizesContext) while the bytes load. */
  reserve?: boolean;
}) {
  const { t } = useLocale();
  const className = variant === 'chip' ? 'composer-attach-thumb' : variant === 'tray' ? 'pending-tray-thumb' : 'chat-image';
  return (
    <ResolvedAttachmentImage
      id={id}
      className={className}
      alt={t('sessions.transcriptImageSentByUser')}
      loadingClassName={`${className} chat-image-loading`}
      // A chip and a tray's row are too small to say it, and hold what a person just sent.
      saysExpired={variant === 'transcript'}
      reserve={reserve && variant === 'transcript'}
    />
  );
}

// A legacy artifact request can wait on a runner to copy a path into the control plane. Keep that
// wait finite in the browser: an offline runner used to leave a clicked chip spinning forever, and
// the catch below could never turn it into a retryable state. If the server eventually answers an
// already-timed-out request, release the object URL rather than leaking it.
const FILE_RESOLVE_TIMEOUT_MS = 15_000;

function resolveFileObjectUrl(
  resolve: (key: string) => Promise<string>,
  key: string,
): Promise<string> {
  return new Promise((fulfil, reject) => {
    let finished = false;
    const timer = setTimeout(() => {
      finished = true;
      reject(new Error('file request timed out'));
    }, FILE_RESOLVE_TIMEOUT_MS);
    let request: Promise<string>;
    try {
      request = resolve(key);
    } catch (error) {
      clearTimeout(timer);
      reject(error);
      return;
    }
    request.then(
      (url) => {
        if (finished) {
          URL.revokeObjectURL(url);
          return;
        }
        finished = true;
        clearTimeout(timer);
        fulfil(url);
      },
      (error) => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

// A fetched picture is mounted only once its bytes have loaded: an <img> mounted on a fresh object URL
// is 0px tall until then, so its row collapsed the placeholder's box and grew again as it arrived.
// Loaded first, by an image off the page, the mounted <img> takes its size at its first layout. One
// that fails to load is mounted all the same, for the <img> to say so. Counted while it comes, so a
// cold open's reveal can wait for it (useRevealHeld).
export const TRANSCRIPT_MEDIA_SIZED = 'orbit-transcript-media-sized';
function resolveLoadedImageUrl(resolve: (key: string) => Promise<string>, key: string): Promise<string> {
  return trackLoad(
    resolveFileObjectUrl(resolve, key).then(
      (url) =>
        new Promise<string>((done) => {
          const probe = new window.Image(); // `Image` in this file is the preview component
          // A DOM that decodes no images (every browser has `decode`; a test DOM has neither it nor a
          // `load` to wait for) mounts the picture at once, as before.
          if (typeof probe.decode !== 'function') return done(url);
          probe.onload = probe.onerror = () => done(url);
          probe.src = url;
        }),
    ),
  );
}

// The picture took its size in this commit: say so before it is painted, so a transcript pinned to
// its tail re-pins in the same frame (WorkspaceView) instead of after a frame drawn shifted.
function useAnnounceSized(url: string | null): void {
  useLayoutEffect(() => {
    if (url) window.dispatchEvent(new Event(TRANSCRIPT_MEDIA_SIZED));
  }, [url]);
}

/** The day a file's bytes went, with the year when it is not this one. */
function expiryDay(at: string, language: UiLanguage): string {
  if (language === 'en') return evidenceExpiryDate(at);
  const date = new Date(at);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString(dateLocales(language), { month: 'short', day: 'numeric', year });
}

/** What a file whose bytes have gone leaves in a conversation: the grey a card's tile has, in the card's words. */
function AttachmentExpiredTile({ at, name }: { at: string | null; name: string }) {
  const { t, resolved } = useLocale();
  return (
    <Tooltip content={name} delay={TEXT_TOOLTIP_DELAY_MS}>
      <span className="chat-expired">
        {t('sessions.transcriptExpired')}
        {at === null ? null : (
          <>
            <br />
            {expiryDay(at, resolved)}
          </>
        )}
      </span>
    </Tooltip>
  );
}

function ResolvedAttachmentImage({
  id,
  className,
  alt,
  loadingClassName,
  saysExpired = true,
  reserve = false,
}: {
  id: string;
  className: string;
  alt: string;
  loadingClassName: string;
  saysExpired?: boolean;
  /** Whether the placeholder takes the picture's stored size (ImageSizesContext), when it is known. */
  reserve?: boolean;
}) {
  const resolve = useContext(AttachmentResolverContext);
  const exp = useContext(ExportCtx);
  const size = useContext(ImageSizesContext).get(id);
  const [url, setUrl] = useState<string | null>(null);
  const [expired, setExpired] = useState<{ id: string; at: string | null } | null>(null);
  useEffect(() => {
    if (exp) return; // export: bytes are pre-resolved into the data-URL map, no live fetch
    let active = true;
    let made: string | null = null;
    resolveLoadedImageUrl(resolve, id)
      .then((u) => {
        if (active) {
          made = u;
          setUrl(u);
        } else {
          URL.revokeObjectURL(u); // unmounted before the fetch resolved
        }
      })
      // Only a read told the bytes have gone says so. Anything else may come back, and stays as it was.
      .catch((error: unknown) => {
        if (active && error instanceof ExpiredAttachmentError) setExpired({ id, at: error.expiredAt });
      });
    return () => {
      active = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, resolve, exp]);
  useAnnounceSized(url);
  if (exp) {
    const data = exp.images.get(id);
    return data ? <ChatImage src={data} className={className} alt={alt} /> : <span className={loadingClassName} />;
  }
  if (saysExpired && expired?.id === id) return <AttachmentExpiredTile at={expired.at} name={alt} />;
  if (!url) return reserve && size ? <ReservedImagePlaceholder className={loadingClassName} size={size} /> : <span className={loadingClassName} />;
  return <ChatImage src={url} className={className} alt={alt} />;
}

/**
 * A picture's placeholder at the size the picture will be drawn: its own width, capped as the picture is by its class's
 * max-width and max-height (the max-height through `--image-max-h`, which `.chat-image` and `.md-image` set beside their
 * own), at its aspect ratio. Sized as the `<img>` is under the border-box reset: the ratio holds the content box
 * (`auto` before it) and the border (`--image-border`, both sides) is added around it. In a transcript it sits in the
 * `.chat-image-btn` box the picture's button will be, so the box around it is the same too, and the row is as tall in its
 * first frame as once the bytes arrive.
 */
export function ReservedImagePlaceholder({ className, size }: { className: string; size: ImageSize }) {
  const registry = useContext(ImagePreviewContext);
  const border = 'var(--image-border, 0px)';
  const style: CSSProperties = {
    width: `calc(min(${size.width}px, (var(--image-max-h) - ${border}) * ${size.width / size.height}) + ${border})`,
    height: 'auto',
    aspectRatio: `auto ${size.width} / ${size.height}`,
  };
  const box = <span className={className} style={style} data-reserved-size={`${size.width}x${size.height}`} />;
  return registry ? <span className="chat-image-btn chat-image-reserved">{box}</span> : box;
}

// A video the user sent, in the browser's own player inside the bubble. Its bytes are fetched like an
// image's (the endpoint is bearer-guarded). Whatever it cannot play (an export, which embeds no video;
// bytes that have gone or would not load; a format this browser can't decode) is the download chip.
export function AttachmentVideo({ id, mime, name }: { id: string; mime: string; name?: string }) {
  const { t } = useLocale();
  const resolve = useContext(AttachmentResolverContext);
  const exp = useContext(ExportCtx);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (exp) return;
    let active = true;
    let made: string | null = null;
    setUrl(null);
    setFailed(false);
    resolveFileObjectUrl(resolve, id)
      .then(async (inert) => {
        try {
          return await playableVideoUrl(inert, mime);
        } finally {
          URL.revokeObjectURL(inert);
        }
      })
      .then((u) => {
        if (!u) throw new Error('not a video');
        if (active) {
          made = u;
          setUrl(u);
        } else {
          URL.revokeObjectURL(u);
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id, mime, resolve, exp]);
  if (exp || failed) return <AttachmentFile id={id} name={name} mime={mime} card />;
  if (!url) return <span className="chat-video chat-image-loading" />;
  return (
    <video
      className="chat-video"
      src={url}
      controls
      preload="metadata"
      playsInline
      aria-label={name || t('sessions.transcriptVideoSentByUser')}
      onError={() => setFailed(true)}
    />
  );
}

export function DriveAttachmentVideo({ video }: { video: SentDriveVideo }) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const driveOff = useDriveSaidOff();
  const [entry, setEntry] = useState<DriveEntry | null | undefined>(undefined);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (exp || driveOff) return;
    let active = true;
    setEntry(undefined);
    setUrl(null);
    setFailed(false);
    resolveDrivePath(video.path)
      .then(async (resolved) => {
        if (!active) return;
        setEntry(resolved);
        if (resolved.kind !== 'FILE' || resolved.trashedAt) {
          setFailed(true);
          return;
        }
        const play = await drivePlayUrl(resolved.id);
        if (active) setUrl(play);
      })
      .catch(() => {
        if (!active) return;
        setEntry((prev) => prev ?? null);
        setFailed(true);
      });
    return () => {
      active = false;
    };
  }, [video.path, exp, driveOff]);
  if (exp || driveOff || failed) return <ResolvedDriveFileCard file={entry ?? null} label={video.name} />;
  if (!url) return <span className="chat-video chat-image-loading" />;
  return (
    <video
      className="chat-video"
      src={url}
      controls
      preload="metadata"
      playsInline
      aria-label={entry?.name || video.name || t('sessions.transcriptVideoSentByUser')}
      onError={() => setFailed(true)}
    />
  );
}


const GENERIC_ATTACHMENT_NAMES = new Set(['attached file', 'file', 'untitled file', 'attachment', 'download']);

function hasFileExtension(name: string | undefined): boolean {
  if (!name) return false;
  const clean = (name.split(/[?#]/)[0] ?? name).split(/[\\/]/).pop() ?? '';
  const dot = clean.lastIndexOf('.');
  return dot > 0 && /^[a-z0-9]{1,8}$/i.test(clean.slice(dot + 1));
}

function resolveAttachmentName(label: string, headerFileName: string | null): string {
  const cleanHeader = headerFileName?.trim() || null;
  if (!cleanHeader || GENERIC_ATTACHMENT_NAMES.has(cleanHeader.toLowerCase())) return label;
  if (GENERIC_ATTACHMENT_NAMES.has(label.toLowerCase()) || hasFileExtension(cleanHeader)) return cleanHeader;
  return label;
}

// A non-image file the user sent: a chip that previews previewable files in the right panel (or
// dialog when no panel is available) and downloads everything else (the download endpoint is
// bearer-guarded, so a plain <a href> would 401 — fetch with the token, then trigger a download
// from the object URL). The bytes are fetched only when clicked. When neither the link's label
// nor MIME type names a file kind (for example, bare `orbit-attachment:<id>` links rendered as
// "Attached file" in coordinator questions), clicking probes the response headers once and opens
// previewable files in the right panel rather than downloading an extensionless blob. Sent with a
// message (`card`), it is drawn as a file card instead — a badge for its kind, the name, and the
// kind or its state under it (docs/mocks/chat-file-attachment, option A); a link in a reply's
// text keeps the inline chip.
export function AttachmentFile({
  id,
  name,
  mime,
  card = false,
  inline = false,
}: {
  id: string;
  name?: string;
  mime?: string;
  card?: boolean;
  inline?: boolean;
}) {
  const { t, resolved: language } = useLocale();
  const resolve = useContext(AttachmentResolverContext);
  const exp = useContext(ExportCtx);
  const panel = useHtmlFilePanelAvailable();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [expired, setExpired] = useState<{ at: string | null } | null>(null);
  const [previewing, setPreviewing] = useState(false);
  const [resolved, setResolved] = useState<{
    id: string;
    name: string;
    label: string;
    mime?: string;
    previewKind: FilePreviewKind | null;
    load: () => Promise<string>;
  } | null>(null);
  const hit = resolved?.id === id ? resolved : null;
  const baseLabel = name || (card ? UNTITLED_FILE : 'file');
  const known = hit ? hit.label : baseLabel;
  // A file with no name of its own is drawn as one in the interface's words; the logic keeps the English one.
  const label = !name && known === baseLabel ? t(card ? 'sessions.transcriptUntitledFile' : 'sessions.transcriptFileWord') : known;
  const effectiveName = hit ? hit.name : baseLabel;
  const effectiveMime = hit ? hit.mime : mime;
  const kind = card ? fileKind(effectiveName, effectiveMime) : null;
  // The card's face: its badge, then the name over `line` (the kind, or what is happening to it).
  const cardFace = (line: ReactNode): ReactNode => kind && (
    <>
      <span className={`chat-file-icon is-${kind.tone}`} aria-hidden>{kind.badge}</span>
      <span className="chat-file-text">
        <span className="chat-file-name">{label}</span>
        <span className="chat-file-kind">{line}</span>
      </span>
    </>
  );
  const surfaceClass = kind ? ' is-card' : inline ? ' is-inline' : '';
  // Static export: the download endpoint is bearer-guarded and non-image files aren't
  // embedded, so surface the attachment's name as an inert chip rather than a dead button.
  if (exp) {
    return (
      <span className={`chat-file${surfaceClass}`} title={label}>
        {kind ? cardFace(kind.kind) : <><PaperClipOutlined /><span className="chat-file-name">{label}</span></>}
      </span>
    );
  }
  // Its bytes have gone, so there is nothing to press or to try again.
  if (expired) {
    const expiredLine =
      expired.at === null
        ? t('sessions.transcriptExpired')
        : t('sessions.transcriptExpiredOn', { date: expiryDay(expired.at, language) });
    return (
      <Tooltip content={label} truncatedOnly>
        <span className={`chat-file is-expired${surfaceClass}`}>
          {kind ? cardFace(expiredLine) : (
            <>
              <PaperClipOutlined />
              <span className="chat-file-name">{label}</span>
              <span className="chat-file-expired">{`· ${expiredLine}`}</span>
            </>
          )}
        </span>
      </Tooltip>
    );
  }
  const handleError = (error: unknown): void => {
    if (!(error instanceof ExpiredAttachmentError)) return;
    setPreviewing(false);
    closeHtmlFile();
    setExpired({ at: error.expiredAt });
  };
  const previewKind = previewFileKind(baseLabel, mime) ?? hit?.previewKind ?? null;
  if (previewKind) {
    return (
      <PreviewFileChip
        fileKey={`attachment:${id}`}
        name={effectiveName}
        label={label}
        path={null}
        mime={effectiveMime}
        previewKind={previewKind}
        face={kind ? cardFace(kind.kind) : undefined}
        cardClass={surfaceClass}
        open={previewing}
        onOpenChange={setPreviewing}
        load={hit ? hit.load : () => resolveFileObjectUrl(resolve, id)}
        onError={handleError}
      />
    );
  }
  const unknownKind = !hit && !mime && !hasFileExtension(name);
  const download = async (): Promise<void> => {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try {
      if (unknownKind) {
        let blob: Blob;
        let serverMime = '';
        let headerFileName: string | null = null;
        if (resolve === defaultAttachmentResolver) {
          const fetched = await fetchAttachment(id);
          blob = fetched.blob;
          serverMime = fetched.mime;
          headerFileName = fetched.fileName;
        } else {
          const url = await resolveFileObjectUrl(resolve, id);
          try {
            const res = await fetch(url);
            if (!res.ok) throw new Error(`attachment ${id}: ${res.status}`);
            serverMime = (res.headers.get('content-type') ?? '').split(';', 1)[0].trim().toLowerCase();
            headerFileName = contentDispositionFileName(res.headers.get('content-disposition'));
            blob = await res.blob();
          } finally {
            URL.revokeObjectURL(url);
          }
        }
        const resolvedName = resolveAttachmentName(baseLabel, headerFileName);
        const resolvedLabel = GENERIC_ATTACHMENT_NAMES.has(baseLabel.toLowerCase()) ? resolvedName : baseLabel;
        const resolvedMime = serverMime || blob.type.split(';', 1)[0].trim().toLowerCase() || undefined;
        const detected = previewFileKind(resolvedName, resolvedMime);
        const load = (): Promise<string> => userFileUrl(blob);
        setResolved({ id, name: resolvedName, label: resolvedLabel, mime: resolvedMime, previewKind: detected, load });
        if (detected) {
          if (panel) {
            openHtmlFile({
              key: `attachment:${id}`,
              name: resolvedName,
              path: null,
              mime: resolvedMime,
              load,
              onError: handleError,
            });
          } else {
            setPreviewing(true);
          }
          return;
        }
        saveUserFile(await userFileUrl(blob), resolvedName);
        return;
      }
      saveUserFile(await resolveFileObjectUrl(resolve, id), effectiveName);
    } catch (error) {
      if (error instanceof ExpiredAttachmentError) {
        setExpired({ at: error.expiredAt });
      } else {
        // Keep the chip retryable, but make a failed fetch visible. Previously this catch left a
        // clicked chip indistinguishable from an unclicked one, which looked like a dead control.
        setFailed(true);
      }
    } finally {
      setBusy(false);
    }
  };
  const actionLabel = unknownKind
    ? t(failed ? 'sessions.transcriptRetryOpening' : 'sessions.transcriptOpenNamed', { name: label })
    : t(failed ? 'sessions.transcriptRetryDownload' : 'sessions.transcriptDownloadNamed', { name: label });
  return (
    <Tooltip content={actionLabel}>
      <button
        type="button"
        className={`chat-file${failed ? ' is-error' : ''}${surfaceClass}`}
        onClick={download}
        aria-label={actionLabel}
        data-download-state={busy ? 'loading' : failed ? 'error' : 'idle'}
      >
        {kind ? cardFace(
          busy ? <><LoadingOutlined spin />{t('sessions.transcriptDownloading')}</> : failed ? <><CloseCircleFilled />{t('sessions.transcriptDownloadFailedRetry')}</> : kind.kind,
        ) : (
          <>
            {busy ? <LoadingOutlined spin /> : failed ? <CloseCircleFilled /> : <PaperClipOutlined />}
            <span className="chat-file-name">{label}</span>
          </>
        )}
      </button>
    </Tooltip>
  );
}

// How many of a folder's pictures show before "Show all": two rows of the grid at its widest.
const FOLDER_PICTURES_SHOWN = 8;

// A link to an attachment that is not a picture. A folder bundle draws what is in it, its pictures in a grid that joins
// the transcript's preview pager, because a reader who linked a folder of screenshots meant them to be seen: downloading
// it gives only its manifest. Until the read says it is a folder, and wherever it cannot be read, it is the file chip.
function AttachmentLink({ id, name }: { id: string; name?: string }) {
  const { t } = useLocale();
  const readFolder = useContext(AttachmentFolderContext);
  const exp = useContext(ExportCtx);
  const [folder, setFolder] = useState<AttachmentFolder | null>(null);
  useEffect(() => {
    if (!readFolder || exp) return;
    let active = true;
    readFolder(id)
      .then((read) => {
        if (active) setFolder(read);
      })
      .catch(() => {}); // the chip stays, and a click still downloads
    return () => {
      active = false;
    };
  }, [id, readFolder, exp]);
  if (!folder || exp) return <AttachmentFile id={id} name={name} inline />;
  return <AttachmentFolderView folder={folder} title={name || folder.label || folder.name || t('sessions.folderFolder')} />;
}

function AttachmentFolderView({ folder, title }: { folder: AttachmentFolder; title: string }) {
  const { t } = useLocale();
  const [all, setAll] = useState(false);
  const pictures = folder.files.filter((file) => !file.expiredAt && isRasterImage(file.mimeType));
  const others = folder.files.filter((file) => !pictures.includes(file));
  const shown = all ? pictures : pictures.slice(0, FOLDER_PICTURES_SHOWN);
  return (
    <span className="md-folder" data-folder-id={folder.id}>
      <span className="md-folder-head">
        <FolderOutlined />
        <span className="md-folder-title">{title}</span>
        <span className="md-folder-count">{t('sessions.trayFiles', { count: folder.files.length })}</span>
      </span>
      {shown.length > 0 && (
        <span className="md-folder-grid">
          {shown.map((file) => (
            <span key={file.id} className="md-folder-cell">
              <ResolvedAttachmentImage
                id={file.id}
                className="md-folder-image"
                alt={file.path}
                loadingClassName="md-folder-image md-image-loading"
              />
              <Tooltip content={file.path} truncatedOnly>
                <span className="md-folder-path">{file.path}</span>
              </Tooltip>
            </span>
          ))}
        </span>
      )}
      {pictures.length > shown.length && (
        <button type="button" className="md-folder-more" onClick={() => setAll(true)}>
          {t('sessions.transcriptShowAllPictures', { count: String(pictures.length) })}
        </button>
      )}
      {others.length > 0 && (
        <span className="md-folder-files">
          {others.map((file) => (
            <AttachmentFile key={file.id} id={file.id} name={file.path} />
          ))}
        </span>
      )}
    </span>
  );
}

// A user-sent image: click to open the full-screen preview (zoom/rotate, ESC to close).
// The displayed src is already the full-resolution image (just CSS-constrained to 220px),
// so the lightbox shows it at native size with no extra fetch. The hover mask is the
// click affordance — without it a bare <img> gives no hint it's interactive.
export function ChatImage({
  src,
  className = 'chat-image',
  alt: given,
}: {
  src: string;
  className?: string;
  alt?: string;
}) {
  const { t } = useLocale();
  const alt = given ?? t('sessions.transcriptImageSentByUser');
  const exp = useContext(ExportCtx);
  const registry = useContext(ImagePreviewContext);
  // Static export: the preview is JS-driven and inert in a saved file — render a
  // plain <img> (the src is already the full-resolution data URL).
  if (exp) return <img className={className} src={src} alt={alt} />;
  // In the transcript: join the shared left/right pager (see ImagePreviewProvider).
  if (registry) return <GroupedChatImage registry={registry} src={src} className={className} alt={alt} />;
  // Standalone (the composer's unsent previews, a queued turn): its own single-image preview.
  return (
    <Image
      className={className}
      src={src}
      alt={alt}
      cover={
        <span className="chat-image-mask">
          <EyeOutlined /> {t('common.preview')}
        </span>
      }
    />
  );
}

// A transcript thumbnail wired into the session-wide preview group: registers its src and its
// button, which says where it is drawn, on mount (re-registering if the src changes, e.g. an
// object URL is replaced), unregisters on unmount, and opens the group at this image on click.
function GroupedChatImage({
  registry,
  src,
  className,
  alt,
}: {
  registry: PreviewRegistry;
  src: string;
  className: string;
  alt: string;
}) {
  const { t } = useLocale();
  const key = useId();
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    registry.register(key, button.current!, src, alt);
    return () => registry.unregister(key);
  }, [registry, key, src, alt]);
  return (
    <button ref={button} type="button" className="chat-image-btn" onClick={() => registry.open(key)}>
      <img className={className} src={src} alt={alt} />
      <span className="chat-image-mask">
        <EyeOutlined /> {t('common.preview')}
      </span>
    </button>
  );
}

// ── Markdown ────────────────────────────────────────────────────────────────
// memo'd on (text, highlight): when a new event is appended the tree is rebuilt and
// every node object is new, but unchanged text compares equal by value, so the
// react-markdown AST isn't re-parsed for messages that didn't change.
// `highlight` is off while streaming — re-highlighting the whole doc on every chunk
// is the expensive part, and code isn't complete mid-stream anyway.
/** Whether fenced `mermaid` blocks inside `<MD>` should draw as diagrams (off while streaming or exporting). */
const MdDiagramCtx = createContext(false);

function hastText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const n = node as { type?: unknown; value?: unknown; children?: unknown[] };
  if (n.type === 'text' && typeof n.value === 'string') return n.value;
  if (Array.isArray(n.children)) return n.children.map(hastText).join('');
  return '';
}

function mermaidSourceFromPre(node: unknown): string | null {
  if (!node || typeof node !== 'object') return null;
  const children = (node as { children?: unknown[] }).children;
  if (!Array.isArray(children)) return null;
  const code = children.find(
    (c): c is { type: string; tagName: string; properties?: { className?: unknown }; children?: unknown[] } =>
      Boolean(
        c &&
          typeof c === 'object' &&
          (c as { type?: unknown }).type === 'element' &&
          (c as { tagName?: unknown }).tagName === 'code',
      ),
  );
  if (!code) return null;
  const rawClass = code.properties?.className;
  const classes = Array.isArray(rawClass)
    ? rawClass.filter((c): c is string => typeof c === 'string')
    : typeof rawClass === 'string'
      ? rawClass.split(/\s+/u)
      : [];
  if (!classes.some((c) => /^language-mermaid$/iu.test(c))) return null;
  const source = hastText(code).replace(/^\n+|\n+$/gu, '');
  return source.trim() ? source : null;
}

// A fenced code block rendered with a hover copy button pinned to its top-right corner. The
// block itself is the hover area and the button sits inside it, so the pointer never leaves on
// the way over. Copy reads the rendered <pre>'s textContent — highlight.js spans flatten back
// to exactly the raw code, so "copy this whole HTML and save as a file" gets clean source.
// A fenced `mermaid` block renders as a diagram (WikiDiagram) once complete, adding hover
// toggles to view source or expand into a zoomable dialog, and falling back to `<pre>` if it
// cannot draw.
function CodeBlock({ node, children }: any) {
  const { t } = useLocale();
  const preRef = useRef<HTMLPreElement>(null);
  const renderDiagrams = useContext(MdDiagramCtx);
  const diagramSource = renderDiagrams ? mermaidSourceFromPre(node) : null;
  const [copied, setCopied] = useState(false);
  const [showSource, setShowSource] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [diagramStatus, setDiagramStatus] = useState<'loading' | 'ready' | 'failed'>('loading');
  // The "Copied" reset is cancelled when this goes, so it never updates a component that is gone.
  const copiedReset = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(copiedReset.current), []);
  const copy = () => {
    const text = diagramSource ?? preRef.current?.textContent ?? '';
    if (!text) return;
    void copyText(text).then((ok) => {
      if (!ok) return;
      setCopied(true);
      clearTimeout(copiedReset.current);
      copiedReset.current = setTimeout(() => setCopied(false), 1600);
    });
  };
  const showDiagramControls = diagramSource !== null && diagramStatus !== 'failed';
  const zoomOut = () => setZoom((z) => Math.max(0.5, Number((z - 0.25).toFixed(2))));
  const zoomIn = () => setZoom((z) => Math.min(2, Number((z + 0.25).toFixed(2))));
  return (
    <div className="md-codeblock">
      <div className="md-codeblock-actions">
        {showDiagramControls && !showSource && (
          <Tooltip content={t('sessions.transcriptExpandDiagram')}>
            <button
              type="button"
              className="md-copy"
              onClick={() => { setZoom(1); setExpanded(true); }}
              aria-label={t('sessions.transcriptExpandDiagram')}
            >
              <ExpandOutlined />
            </button>
          </Tooltip>
        )}
        {showDiagramControls && (
          <Tooltip content={showSource ? t('sessions.transcriptViewDiagram') : t('sessions.transcriptViewCode')}>
            <button
              type="button"
              className="md-copy"
              onClick={() => setShowSource((v) => !v)}
              aria-label={showSource ? t('sessions.transcriptViewDiagram') : t('sessions.transcriptViewCode')}
            >
              {showSource ? <ApartmentOutlined /> : <CodeOutlined />}
            </button>
          </Tooltip>
        )}
        <Tooltip content={copied ? t('sessions.transcriptCopied') : t('sessions.transcriptCopyCode')}>
          <button
            type="button"
            className="md-copy"
            onClick={copy}
            aria-label={copied ? t('sessions.transcriptCopied') : t('sessions.transcriptCopyCode')}
          >
            {copied ? <CheckOutlined /> : <CopyOutlined />}
          </button>
        </Tooltip>
      </div>
      {diagramSource !== null && !showSource ? (
        <WikiDiagram
          source={diagramSource}
          className="wk-dc-diagram md-diagram"
          fallback={<pre ref={preRef}>{children}</pre>}
          onStatus={setDiagramStatus}
        />
      ) : (
        <pre ref={preRef}>{children}</pre>
      )}
      {diagramSource !== null && expanded && (
        <Dialog
          open={expanded}
          onClose={() => setExpanded(false)}
          title={t('sessions.transcriptDiagram')}
          width="min(1200px, 94vw)"
          className="md-diagram-dialog"
          footer={
            <div className="md-diagram-dialog-foot">
              <div className="md-diagram-zoom">
                <Button size="small" icon={<ZoomOutOutlined />} disabled={zoom <= 0.5} onClick={zoomOut} aria-label={t('settings.zoomOut')} />
                <button type="button" className="md-diagram-zoom-pct" onClick={() => setZoom(1)} aria-label={t('sessions.transcriptResetZoom')}>
                  {Math.round(zoom * 100)}%
                </button>
                <Button size="small" icon={<ZoomInOutlined />} disabled={zoom >= 2} onClick={zoomIn} aria-label={t('settings.zoomIn')} />
              </div>
              <Button size="small" icon={copied ? <CheckOutlined /> : <CopyOutlined />} onClick={copy}>
                {copied ? t('sessions.transcriptCopied') : t('sessions.transcriptCopyCode')}
              </Button>
            </div>
          }
        >
          <div className="md-diagram-dialog-stage">
            <div className="md-diagram-dialog-zoom" style={{ zoom }}>
              <WikiDiagram source={diagramSource} className="wk-dc-diagram md-diagram-expanded" />
            </div>
          </div>
        </Dialog>
      )}
    </div>
  );
}

import { DriveFileCard, ResolvedDriveFileCard, driveIdFromHref } from './drive/DriveFileCard';
import {
  drivePlayUrl,
  extractSentDriveVideos,
  resolveDrivePath,
  type DriveEntry,
  type SentDriveVideo,
} from '../lib/drive';
import { DriveTransferCard } from './drive/DriveTransferCard';
import { DriveSyncCard } from './drive/DriveSyncCard';
import { driveSyncIdOf, isDriveSyncTool } from '../lib/driveSyncs';
import { driveTransferFile, driveTransferKind, type DriveTransferKind } from '../lib/driveTransfer';
import { useDriveSaidOff } from '../lib/driveSwitch';
import { useDecidedBy } from '../lib/teamAccount';

const ORBIT_ATTACHMENT_PREFIX = 'orbit-attachment:';

function attachmentIdFromSrc(src: unknown): string | null {
  if (typeof src !== 'string') return null;
  const trimmed = src.trim();
  if (!trimmed.startsWith(ORBIT_ATTACHMENT_PREFIX)) return null;
  const id = trimmed.slice(ORBIT_ATTACHMENT_PREFIX.length).trim().split(/\s+/, 1)[0];
  return id || null;
}

// react-markdown's built-in urlTransform blanks any src/href whose scheme isn't
// on its allow-list (http, https, mailto, …). The runner rewrites transcript
// images and file links to our custom `orbit-attachment:<id>` scheme, so that
// would strip them to '' before MarkdownImage/MarkdownLink ever see the id. Let
// those through untouched and defer every other URL to referenceUrlTransform,
// which keeps `#`-references and hands the rest to the default (XSS-safe)
// transform so javascript:/data: links stay neutralized.
export function transcriptUrlTransform(url: string): string {
  const trimmed = url.trim();
  if (trimmed.startsWith(ORBIT_ATTACHMENT_PREFIX)) return trimmed;
  if (driveIdFromHref(trimmed)) return trimmed;
  return referenceUrlTransform(url);
}

// A path on the runner's disk. `private` and `var` are a Mac runner's temp files: `/tmp` resolves to
// `/private/tmp` and `$TMPDIR` sits under `/var/folders`. A path that misses this list is a
// site-relative link, and a click on it opens a console page that does not exist.
function isLocalImageSrc(src: string): boolean {
  return /^\/(?:root|home|tmp|Users|private|var)\/(?:[^?#]+)\.(?:png|jpe?g|gif|webp|svg)$/i.test(src);
}

function isLocalFileSrc(src: string): boolean {
  return /^\/(?:root|home|tmp|Users|private|var)\/[^?#]+$/i.test(src);
}

// A path inside the session's own directories, as prose names them: the uploads scratch older
// sessions wrote into, and the checkout an agent works in now — where the mocks it draws and links
// sit. Either id spelling, because a checkout is named after whatever the claim carried. The
// artifact route is what turns one of these back into bytes (the runner reads the file), so this is
// also the gate on what gets a download affordance instead of an inert chip.
// Whether a path names something worth drawing rather than handing over — the same reading the
// native clients make (AttachmentLink.looksLikeImage), so one reply looks the same in all three.
// The extension is all there is before the bytes are in hand, and it is enough: an agent's mock
// ends in .png because that is what it wrote. SVG is deliberately absent — a browser draws it, but
// neither native client decodes it, and a chip on two clients beats a picture on one.
function looksLikeImagePath(src: string): boolean {
  return /\.(?:png|jpe?g|gif|webp|heic|heif|bmp|tiff?)$/i.test(src.split(/[?#]/)[0] ?? src);
}

// A file named the way an agent names one while it works: relative to the checkout
// (`docs/mocks/x.png`). Not a URL, not a site path, and not a home-relative one; the extension is
// what says the reader meant a picture (see looksLikeImagePath). The runner uploads such a link
// when it can, but a reply whose upload was lost still carries the path — and the artifact route
// can read it back out of the checkout.
function isCheckoutRelativeImageSrc(src: string): boolean {
  return looksLikeImagePath(src) && !/[?#]/.test(src)
    && !/^(?:[a-z][a-z0-9+.-]*:|\/|\\|~)/i.test(src);
}

// Source references often add `:line` (or `:line-line`) after the file name. It is useful to the
// reader, but the artifact route and the runner need the path without that location hint.
function artifactPathFromLink(src: string): string {
  return src.replace(/:\d+(?::\d+)?(?:-\d+(?::\d+)?)?$/, '');
}

// A link to a file named relative to the checkout, as an agent names what it wrote or read
// (`docs/mocks/x/board.html`, `src/web/src/App.tsx:42`, `./README.md`): the runner attaches it when
// its upload lands, and a reply whose upload was lost still holds the path. Left as a link, the
// browser would resolve it against the page's own address and open a page that does not exist.
// The path the artifact route reads (no `./`, no `:line`), or null when the link is not one: a URL,
// a site or home path, an anchor, a path that climbs out with `..` (the route refuses it), or a
// last segment with no extension, which may as well be an ordinary relative link.
function checkoutRelativeFilePath(src: string): string | null {
  const path = artifactPathFromLink(src).replace(/^(?:\.\/)+/, '');
  if (/[?#]/.test(path) || /^(?:[a-z][a-z0-9+.-]*:|\/|\\|~)/i.test(path)) return null;
  const parts = path.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  return /\.[a-z0-9]{1,10}$/i.test(parts[parts.length - 1]) ? path : null;
}

function isLegacyArtifactSrc(src: string): boolean {
  return isLocalFileSrc(src) && /\/\.orbit\/(?:uploads|worktrees)\/[0-9a-z-]{16,}\//i.test(src);
}

function fileLabel(src: string): string {
  try {
    const clean = decodeURIComponent(src);
    return clean.split(/[\\/]/).filter(Boolean).pop() || 'image';
  } catch {
    return src.split(/[\\/]/).filter(Boolean).pop() || 'image';
  }
}

export function MarkdownImage({ node: _node, src, alt, className: _className, ...rest }: any) {
  const { t } = useLocale();
  const driveOff = useDriveSaidOff();
  const driveId = !driveOff ? driveIdFromHref(src) : null;
  if (driveId) return <DriveFileCard id={driveId} label={typeof alt === 'string' ? alt : undefined} />;
  const id = attachmentIdFromSrc(src);
  if (id) {
    return (
      <ResolvedAttachmentImage
        id={id}
        className="md-image"
        alt={typeof alt === 'string' ? alt : t('sessions.transcriptImage')}
        loadingClassName="md-image md-image-loading"
        reserve
      />
    );
  }
  if (typeof src === 'string' && isLegacyArtifactSrc(src)) {
    const artifactPath = artifactPathFromLink(src);
    if (looksLikeImagePath(artifactPath)) {
      return <LocalArtifactImage artifactPath={artifactPath} alt={typeof alt === 'string' ? alt : t('sessions.transcriptImage')} />;
    }
    return <LocalArtifactFile artifactPath={artifactPath} label={fileLabel(artifactPath)} />;
  }
  if (typeof src === 'string' && isLocalImageSrc(src)) {
    return (
      <Tooltip content={src} delay={TEXT_TOOLTIP_DELAY_MS} mono>
        <span className="md-image-unavailable">
          <PaperClipOutlined />
          <code>{fileLabel(src)}</code>
        </span>
      </Tooltip>
    );
  }
  if (typeof src === 'string' && isCheckoutRelativeImageSrc(src)) {
    return <LocalArtifactImage artifactPath={src} alt={typeof alt === 'string' ? alt : t('sessions.transcriptImage')} />;
  }
  return <img {...rest} className="md-image" src={src} alt={alt ?? ''} />;
}

// An image a reply named by its path: the mock an agent drew, in the session's own directories. The
// bytes are on the runner, so they come through the artifact route — fetched when the row appears,
// and drawn in place, because a reader who linked a picture meant to show one.
//
// A file that does not come back as an image, or does not come back at all (a checkout GC'd since,
// a runner that is gone), falls back to the chip a non-image path gets: same reading, and the
// click retries it. Static export falls back too — the route is a live fetch and those bytes were
// never embedded.
function LocalArtifactImage({ artifactPath, alt }: { artifactPath: string; alt: string }) {
  const { t } = useLocale();
  const resolve = useContext(ArtifactResolverContext);
  const exp = useContext(ExportCtx);
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    if (!resolve || exp) return;
    let active = true;
    let made: string | null = null;
    resolveLoadedImageUrl(resolve, artifactPath)
      .then((u) => {
        if (active) {
          made = u;
          setUrl(u);
        } else {
          URL.revokeObjectURL(u); // unmounted before the fetch resolved
        }
      })
      .catch(() => {
        if (active) setFailed(true);
      });
    return () => {
      active = false;
      if (made) URL.revokeObjectURL(made);
    };
  }, [artifactPath, resolve, exp]);
  useAnnounceSized(url);
  if (exp || failed) {
    return <LocalArtifactFile artifactPath={artifactPath} label={alt || fileLabel(artifactPath)} />;
  }
  if (!url) return <span className="md-image md-image-loading" />;
  return <ChatImage src={url} className="md-image" alt={alt || t('sessions.transcriptImage')} />;
}

function LocalArtifactFile({
  artifactPath,
  label,
  downloadName,
  inline = false,
}: {
  artifactPath: string;
  label?: string;
  downloadName?: string;
  inline?: boolean;
}) {
  const { t } = useLocale();
  const resolve = useContext(ArtifactResolverContext);
  const exp = useContext(ExportCtx);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const shown = label || fileLabel(artifactPath);
  const filename = downloadName || fileLabel(artifactPath);
  if (!resolve || exp) {
    return (
      <Tooltip content={artifactPath} delay={TEXT_TOOLTIP_DELAY_MS}>
        <span className={`md-image-unavailable${inline ? ' is-inline' : ''}`}>
          <PaperClipOutlined />
          {inline ? <span className="chat-file-name">{shown}</span> : <code>{shown}</code>}
        </span>
      </Tooltip>
    );
  }
  const download = async (): Promise<void> => {
    if (busy) return;
    setFailed(false);
    setBusy(true);
    try {
      saveUserFile(await resolveFileObjectUrl(resolve, artifactPath), filename);
    } catch {
      // The artifact endpoint may refuse a stale path or an offline runner. Surface that state so
      // the user knows the click was handled and can retry when the runner is back.
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const previewKind = previewFileKind(filename);
  if (previewKind) {
    return (
      <PreviewFileChip
        fileKey={`artifact:${artifactPath}`}
        name={filename}
        label={shown}
        path={artifactPath}
        previewKind={previewKind}
        cardClass={inline ? ' is-inline' : ''}
        open={previewing}
        onOpenChange={setPreviewing}
        load={() => resolveFileObjectUrl(resolve, artifactPath)}
      />
    );
  }
  const actionLabel = t(failed ? 'sessions.transcriptRetryDownload' : 'sessions.transcriptDownloadNamed', { name: filename });
  return (
    <Tooltip content={actionLabel}>
      <button
        type="button"
        className={`chat-file${failed ? ' is-error' : ''}${inline ? ' is-inline' : ''}`}
        onClick={download}
        aria-label={actionLabel}
        data-download-state={busy ? 'loading' : failed ? 'error' : 'idle'}
      >
        {busy ? <LoadingOutlined spin /> : failed ? <CloseCircleFilled /> : <PaperClipOutlined />}
        <span className="chat-file-name">{shown}</span>
      </button>
    </Tooltip>
  );
}

// A previewable file's chip (HTML, Markdown, PDF, or text/code). Beside a conversation it opens the file
// in the right panel (HtmlFilePanel, drawn by WorkspaceView; docs/mocks/html-preview-panel), and the chip
// of the file open there reads as pressed. Where no panel is drawn (a phone, the public shared page) it
// opens in a dialog, with Download. The bytes are read when it opens, and again on Try again. `onError`
// hears why a read failed, for a chip that says so itself (an attachment whose bytes have gone).
function PreviewFileChip({
  fileKey,
  name,
  label,
  path,
  mime,
  previewKind,
  face,
  cardClass = '',
  open,
  onOpenChange,
  load,
  onError,
}: {
  fileKey: string;
  name: string;
  label: string;
  path: string | null;
  mime?: string;
  previewKind: FilePreviewKind;
  face?: ReactNode;
  cardClass?: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  load: () => Promise<string>;
  onError?: (error: unknown) => void;
}) {
  const { t } = useLocale();
  const panel = useHtmlFilePanelAvailable();
  const shown = useOpenHtmlFile();
  const inPanel = panel && shown?.key === fileKey;
  const dialogOpen = open && !panel;
  const { data, failed, retry } = usePreviewFile(fileKey, previewKind, load, onError, dialogOpen);
  const press = (): void => {
    if (!panel) return onOpenChange(true);
    if (inPanel) return closeHtmlFile();
    openHtmlFile({ key: fileKey, name, path, mime, load, onError });
  };
  return (
    <>
      <Tooltip content={t(inPanel ? 'sessions.transcriptCloseNamed' : 'sessions.transcriptPreviewNamed', { name })}>
        <button type="button" className={`chat-file${inPanel ? ' is-open' : ''}${cardClass}`} onClick={press}
          aria-label={t('sessions.transcriptPreviewNamed', { name })} aria-pressed={panel ? inPanel : undefined}>
          {face ?? (
            <>
              <PaperClipOutlined />
              <span className="chat-file-name">{label}</span>
            </>
          )}
        </button>
      </Tooltip>
      <Dialog
        open={dialogOpen}
        onClose={() => onOpenChange(false)}
        title={name}
        width="min(1100px, 94vw)"
        className="chat-html-preview"
        footer={
          <Button icon={<DownloadOutlined />} disabled={data == null} onClick={() => data != null && savePreviewFile(data.blob, name)}>
            {t('sessions.transcriptDownload')}
          </Button>
        }
      >
        {data != null && <MissingStylesNote data={data} className="chat-html-preview-styles-note" />}
        {data != null ? (
          <FilePreviewBody
            name={name}
            data={data}
            frameClassName="chat-html-preview-page"
            docClassName="chat-file-preview-doc"
            stateClassName="chat-html-preview-state"
          />
        ) : failed ? (
          <div className="chat-html-preview-state">
            {t('sessions.transcriptCouldNotLoad', { name })}{' '}
            <Button size="small" onClick={retry}>
              {t('sessions.transcriptTryAgain')}
            </Button>
          </div>
        ) : (
          <div className="chat-html-preview-state">{t('sessions.transcriptLoadingPreview')}</div>
        )}
      </Dialog>
    </>
  );
}

function nodeText(node: ReactNode): string {
  if (node == null || typeof node === 'boolean') return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(nodeText).join('');
  if (isValidElement<{ children?: ReactNode }>(node)) return nodeText(node.props.children);
  return '';
}

export function MarkdownLink({ node, href, title, children, ...rest }: any) {
  const exp = useContext(ExportCtx);
  // An inline file sits in prose as a reference does, so it keeps the same room from the words beside it.
  const gap = gapClass(node);
  const spaced = (file: ReactNode): ReactNode => (gap ? <span className={`md-link-gap${gap}`}>{file}</span> : file);
  const driveOff = useDriveSaidOff();
  const driveId = !driveOff ? driveIdFromHref(href) : null;
  if (driveId) return <DriveFileCard id={driveId} label={nodeText(children).trim() || undefined} />;
  const id = attachmentIdFromSrc(href);
  if (id) {
    const name = typeof title === 'string' && title.trim() ? title.trim() : nodeText(children).trim() || undefined;
    // An upload keeps its file name in the link's title. When that name is a picture, the reader
    // meant to show it — the native clients draw it too (MarkdownFileRef.isImage). The saved HTML
    // file embeds only `![…]` pictures, so it keeps the chip.
    if (!exp && name && looksLikeImagePath(name)) {
      return (
        <ResolvedAttachmentImage
          id={id}
          className="md-image"
          alt={nodeText(children).trim() || name}
          loadingClassName="md-image md-image-loading"
          reserve
        />
      );
    }
    return spaced(<AttachmentLink id={id} name={name} />);
  }
  if (typeof href === 'string' && isLegacyArtifactSrc(href)) {
    // Older replies used ordinary links for generated images. Treat those the same as the image
    // form so a labelled `[preview](...png)` does not degrade to a download chip forever.
    const artifactPath = artifactPathFromLink(href);
    const label = nodeText(children).trim() || fileLabel(artifactPath);
    if (looksLikeImagePath(artifactPath)) {
      return <LocalArtifactImage artifactPath={artifactPath} alt={label} />;
    }
    return spaced(
      <LocalArtifactFile
        artifactPath={artifactPath}
        label={label}
        downloadName={fileLabel(artifactPath)}
        inline
      />,
    );
  }
  const relativePath = typeof href === 'string' ? checkoutRelativeFilePath(href) : null;
  if (relativePath) {
    const label = nodeText(children).trim() || fileLabel(relativePath);
    if (looksLikeImagePath(relativePath)) {
      return <LocalArtifactImage artifactPath={relativePath} alt={label} />;
    }
    return spaced(<LocalArtifactFile artifactPath={relativePath} label={label} downloadName={fileLabel(relativePath)} inline />);
  }
  if (typeof href === 'string' && isLocalFileSrc(href)) {
    return spaced(
      <Tooltip content={href} delay={TEXT_TOOLTIP_DELAY_MS} mono>
        <span className="md-image-unavailable is-inline">
          <PaperClipOutlined />
          <span className="chat-file-name">{fileLabel(href)}</span>
        </span>
      </Tooltip>,
    );
  }
  // A `#`-reference routes to the thing it names; anything else is an ordinary link.
  return (
    <ReferenceLink {...rest} node={node} href={href} title={title}>
      {children}
    </ReferenceLink>
  );
}

/** mdast nodes whose children are blocks: an `html` child of one is an HTML block, not a tag in a line. */
const HTML_BLOCK_PARENTS = new Set(['root', 'blockquote', 'listItem', 'footnoteDefinition']);

// A tag on a line of its own — a pasted `<background-jobs>`, a `<details>` — opens a CommonMark HTML
// block that runs to the next blank line. With no rehype-raw, react-markdown shows that block as its
// source text, loose inside `.md`, whose `white-space: normal` then runs its lines and indentation
// together. Giving the block an element of its own lets `.md-html` keep them. HTML inside a
// paragraph is left where it is, in its line.
function remarkHtmlBlocks() {
  return (tree: any) => {
    const walk = (node: any) => {
      for (const child of node.children ?? []) {
        if (child.type === 'html' && HTML_BLOCK_PARENTS.has(node.type)) {
          child.data = { ...child.data, hName: 'div', hProperties: { className: ['md-html'] } };
        } else {
          walk(child);
        }
      }
    };
    walk(tree);
  };
}

/** The tag `remarkTail` puts the tail on; `block` when it had no line to end. */
const MD_TAIL_TAG = 'md-tail';
const MdTailCtx = createContext<ReactNode>(null);

// Stable, so a press inside the tail keeps its focus when the reply re-renders.
function MdTail({ block }: { block?: string }) {
  const tail = useContext(MdTailCtx);
  return block ? <div className="md-tail-block">{tail}</div> : <>{tail}</>;
}

/** Appends the tail to the end of the last line: the last paragraph or heading, inside the last
 *  item of a closing list. When the text ends in anything else (code, a table, a quote), on a line
 *  of its own below. */
function remarkTail() {
  return (tree: any) => {
    const place = (parent: any): boolean => {
      const last = parent.children?.at(-1);
      if (!last) return false;
      if (last.type === 'paragraph' || last.type === 'heading') {
        last.children.push({ type: 'mdTail', data: { hName: MD_TAIL_TAG } });
        return true;
      }
      if (last.type === 'list' || last.type === 'listItem') return place(last);
      return false;
    };
    if (!place(tree)) {
      tree.children.push({ type: 'mdTail', data: { hName: MD_TAIL_TAG, hProperties: { block: 'true' } } });
    }
  };
}

export const MD = memo(function MD({
  children,
  highlight = true,
  breaks = false,
  tail,
}: {
  children: string;
  highlight?: boolean;
  breaks?: boolean;
  /** Drawn at the end of the text's last line, e.g. a translated reply's flip. */
  tail?: ReactNode;
}) {
  // Links that name an object of this deployment become cards — but only where a conversation view
  // has asked for them, which is what `OrbitLinkCardsProvider` says. The shared page and the
  // exported file mount no provider, and an export is a file with no JS behind it, so a link there
  // stays the link it is today; nothing here asks the server for card data it could not draw.
  const cards = useContext(OrbitLinkCardsCtx);
  const exporting = useContext(ExportCtx) != null;
  const shown = useContext(CreatedLinksCtx)?.shown;
  const plugins: RemarkPlugins = breaks
    ? [remarkGfm, remarkHardBreaks, remarkHtmlBlocks]
    : [remarkGfm, remarkHtmlBlocks];
  // The plugin and its options, as unified's own tuple: an entry here is an *attacher*, and a card
  // plugin handed over already called would be installed as one and asked to read a tree it was
  // never given.
  if (cards && !exporting) plugins.push([orbitLinkRemarkPlugin, { host: cards.host, shown }], orbitLinkGroupRemarkPlugin);
  if (tail) plugins.push(remarkTail);
  return (
    <div className="md">
      <MdDiagramCtx.Provider value={highlight && !exporting}>
        <MdTailCtx.Provider value={tail}>
          <Markdown
            remarkPlugins={plugins}
            rehypePlugins={highlight ? [rehypeHighlight, rehypeCodeWords, rehypeReferenceGaps] : [rehypeCodeWords, rehypeReferenceGaps]}
            urlTransform={transcriptUrlTransform}
            components={{
              pre: CodeBlock,
              img: MarkdownImage,
              a: MarkdownLink,
              ...orbitLinkCardComponents,
              ...({ [MD_TAIL_TAG]: MdTail } as unknown as MarkdownComponents),
            }}
          >
            {children}
          </Markdown>
        </MdTailCtx.Provider>
      </MdDiagramCtx.Provider>
    </div>
  );
});

// Assistant message bubble — the single render path shared by the finalized
// transcript node and the live streaming draft, so both look and behave identically.
// While streaming we drop syntax highlighting (see MD) and mark the bubble so the
// blinking caret CSS attaches.
export function AssistantBubble({
  text,
  streaming,
  seq,
  tail,
}: {
  text: string;
  streaming?: boolean;
  // Absent for the live draft, which has no persisted event to point at yet.
  seq?: number;
  tail?: ReactNode;
}) {
  const { t } = useLocale();
  const onReply = useContext(TranscriptReplyCtx);
  const body = (
    <div
      className={streaming ? 'chat-msg chat-assistant chat-streaming-md' : 'chat-msg chat-assistant'}
      data-seq={seq}
    >
      <MD highlight={!streaming} tail={tail}>{text}</MD>
    </div>
  );
  if (streaming || !onReply || !text.trim()) return body;
  return (
    <div className="chat-assistant-reply-wrap">
      {body}
      <div className="chat-assistant-meta">
        <Tooltip content={t('sessions.messageReply')}>
          <button
            type="button"
            className="chat-copy chat-reply-btn"
            onClick={() => onReply({ text, author: 'agent' })}
            aria-label={t('sessions.messageReplyTo')}
          >
            ↩ {t('sessions.messageReply')}
          </button>
        </Tooltip>
      </div>
    </div>
  );
}

// An agent reply under Settings › Translation (board frames 4–6): shown in the owner's language with
// a per-message flip to the English the agent wrote; greyed, with its chip, until the translation
// arrives; and with a Retry when it failed — in English, which is all there is.
function TranslatedReply({ node }: { node: TextNode }) {
  const [shownOriginal, flip] = useShownOriginal(replyTranslationKey(node.seq));
  const translation = node.replyTranslation;
  // "Show both languages": the translation on top, the English the agent wrote under it; no flip.
  // "Hide original" leaves the translation alone and "Hide translation" (the flip's key) the
  // original alone, per message and never persisted (docs/mocks/translation-original-only).
  const bilingualOn = useContext(TranslationCtx)?.bilingual === true && translation?.text !== undefined;
  const [originalHidden, toggleHidden] = useShownOriginal(replyOriginalHiddenKey(node.seq));
  const bilingual = bilingualOn && !originalHidden && !shownOriginal;
  const flipped = shownOriginal;
  const translated = translation?.text !== undefined && !flipped ? translation.text : node.text;
  const pending = !translation && node.awaitsTranslation;
  // Block by block when the two texts pair (03-interleaved.png); whole, as before, when they do not.
  const pairs = useMemo(
    () => (bilingual && translation?.text !== undefined ? bilingualPairs(translation.text, node.text) : null),
    [bilingual, translation?.text, node.text],
  );
  // Both languages on: "Translated · Hide original" rides at the end of the reply's last line, which
  // is the original's when there is one (docs/mocks/translation-bilingual-hover).
  const bilingualFoot = bilingualOn ? (
    <ReplyTranslationFoot
      translation={translation}
      seq={node.seq}
      flipped={flipped}
      onFlip={flip}
      originalHidden={originalHidden}
      onHideOriginal={toggleHidden}
    />
  ) : null;
  const hasEnglish = bilingual && !pairs && !!bilingualEnglish(node.text);
  return (
    <div className={pending ? 'chat-translated-reply is-pending' : 'chat-translated-reply'}>
      {bilingual && pairs ? (
        <InterleavedReply pairs={pairs} seq={node.seq} tail={bilingualFoot} />
      ) : bilingual ? (
        <>
          <AssistantBubble text={translated} seq={node.seq} tail={hasEnglish ? undefined : bilingualFoot} />
          {hasEnglish && (
            <div className="chat-bilingual-reply">
              <BilingualEnglish text={node.text} collapsible tail={bilingualFoot} />
            </div>
          )}
        </>
      ) : bilingualOn ? (
        <AssistantBubble text={translated} seq={node.seq} tail={bilingualFoot} />
      ) : translation?.text !== undefined && !translation.failed ? (
        // Delivered: the flip rides at the end of the reply's last line.
        <AssistantBubble
          text={translated}
          seq={node.seq}
          tail={<ReplyTranslationFoot translation={translation} seq={node.seq} flipped={flipped} onFlip={flip} />}
        />
      ) : (
        <>
          <AssistantBubble text={translated} seq={node.seq} />
          <ReplyTranslationFoot translation={translation} pending={pending} seq={node.seq} flipped={flipped} onFlip={flip} />
        </>
      )}
    </div>
  );
}

// "Show both languages", interleaved (docs/mocks/session-translation/03-interleaved.png): each block of
// the translation with the original's matching block right under it, smaller and grey, and no divider
// inside a pair. An item's original sits under its own words, indented with them; a heading's under the
// heading, in a lighter weight. Code, tables and images are drawn once, from the translation.
//
// A block that is nothing but a reference to a task is drawn as its card, as anywhere MD draws a block
// on its own: an item that is only a card wears no bullet beside it, and two or more such blocks in a
// row are one task list (docs/mocks/task-link-card/board.png, B), drawn once from the translation like
// code and tables — the rows say the tasks as they are now, in no language of their own.
function InterleavedReply({ pairs: blocks, seq, tail }: { pairs: BilingualPair[]; seq?: number; tail?: ReactNode }) {
  const agentLanguage = useContext(TranslationCtx)?.agentLanguage ?? DEFAULT_AGENT_LANGUAGE;
  const cards = useContext(OrbitLinkCardsCtx);
  const exporting = useContext(ExportCtx) != null;
  const isTaskCard = (pair: BilingualPair) => {
    if (!cards || exporting || (pair.kind !== 'item' && pair.kind !== 'paragraph')) return false;
    const ref = loneReference(pair.text);
    return ref !== null && targetForReference(ref)?.kind === 'task';
  };
  const isSettingsCard = (pair: BilingualPair) =>
    !exporting &&
    (pair.kind === 'item' || pair.kind === 'paragraph') &&
    loneSettingsPlace(pair.text) !== null;
  const pairs: Array<BilingualPair & { standaloneCard?: boolean }> = [];
  for (let i = 0; i < blocks.length; ) {
    let end = i;
    while (end < blocks.length && isTaskCard(blocks[end])) end++;
    if (end - i >= 2) {
      const run = blocks.slice(i, end);
      pairs.push({ kind: 'other', depth: run[0].depth, text: run.map((pair) => pair.text.trim()).join('\n\n') });
      i = end;
    } else if (end > i) {
      pairs.push({ ...blocks[i], standaloneCard: true });
      i++;
    } else if (isSettingsCard(blocks[i])) {
      pairs.push({ ...blocks[i], original: undefined, standaloneCard: true });
      i++;
    } else {
      pairs.push(blocks[i]);
      i++;
    }
  }
  // The tail ends the last pair: its original's last line, or its own text's when it has no original.
  const original = (pair: BilingualPair, tail?: ReactNode) =>
    pair.original ? (
      <div className={pair.kind === 'heading' ? 'chat-bilingual-original is-heading' : 'chat-bilingual-original'} lang={agentLanguage}>
        <MD breaks tail={tail}>{pair.original}</MD>
      </div>
    ) : null;
  return (
    <div className="chat-msg chat-assistant chat-interleaved" data-seq={seq}>
      {pairs.map((pair, i) => {
        const indent = pair.depth > 0 ? { paddingLeft: `${pair.depth * 22}px` } : undefined;
        const last = i === pairs.length - 1 ? tail : undefined;
        const textTail = pair.original ? undefined : last;
        let body: ReactNode;
        if (pair.kind === 'item' && pair.standaloneCard) {
          body = (
            <>
              <MD tail={textTail}>{pair.text}</MD>
              {original(pair, last)}
            </>
          );
        } else if (pair.kind === 'item') {
          const ordered = /^\d/.test(pair.marker ?? '');
          const item = (
            <li>
              <MD tail={textTail}>{pair.text}</MD>
              {original(pair, last)}
            </li>
          );
          body = ordered ? <ol start={parseInt(pair.marker ?? '1', 10)}>{item}</ol> : <ul>{item}</ul>;
        } else if (pair.kind === 'quote') {
          body = (
            <blockquote>
              <MD tail={textTail}>{pair.text}</MD>
              {original(pair, last)}
            </blockquote>
          );
        } else {
          body = (
            <>
              <MD tail={textTail}>{pair.text}</MD>
              {original(pair, last)}
            </>
          );
        }
        return (
          <div key={i} className={`chat-interleaved-pair is-${pair.kind}`} style={indent}>
            <div className="md">{body}</div>
          </div>
        );
      })}
    </div>
  );
}

// "Show both languages" (docs/mocks/session-translation/02-bilingual.png): the English the agent read
// or wrote, under a dashed divider in smaller grey text — its prose only, a code block being drawn once
// above. A reply's English that runs over BILINGUAL_COLLAPSE_LINES lines starts as a two-line faded
// preview with "Show English · N lines", which opens it in place (frame 3); per message, not kept.
// A tail (a reply's "Translated · Hide original") ends its last line; while collapsed, that line is out
// of sight, so the tail follows "Show English · N lines" instead.
function BilingualEnglish({ text, collapsible = false, tail }: { text: string; collapsible?: boolean; tail?: ReactNode }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const agentLanguage = useContext(TranslationCtx)?.agentLanguage ?? DEFAULT_AGENT_LANGUAGE;
  const english = bilingualEnglish(text);
  if (!english) return null;
  const lines = bilingualLineCount(english);
  const collapsed = collapsible && !open && lines > BILINGUAL_COLLAPSE_LINES;
  return (
    <div className={collapsed ? 'chat-bilingual is-collapsed' : 'chat-bilingual'} lang={agentLanguage}>
      <div className="chat-bilingual-text">
        <MD breaks tail={collapsed ? undefined : tail}>{english}</MD>
      </div>
      {collapsed && (
        <div className="chat-bilingual-more">
          <button type="button" className="chat-translate-action" onClick={() => setOpen(true)}>
            {showEnglishLabel(lines, agentLanguage, t)}
          </button>
          {tail}
        </div>
      )}
    </div>
  );
}

// Live assistant draft. text_delta chunks arrive every few ms; throttling before
// the markdown re-parse keeps a long, dense answer from re-rendering on every chunk.
// Leading-edge + trailing flush: the first chunk shows immediately and the latest
// text always lands within `ms` of the last update.
export function StreamingMessage({ text }: { text: string }) {
  return <AssistantBubble text={useThrottled(text, 90)} streaming />;
}

function useThrottled(value: string, ms: number): string {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  const latest = useRef(value);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    latest.current = value;
    const elapsed = Date.now() - last.current;
    if (elapsed >= ms) {
      last.current = Date.now();
      setShown(value);
    } else if (timer.current === undefined) {
      timer.current = setTimeout(() => {
        last.current = Date.now();
        timer.current = undefined;
        setShown(latest.current);
      }, ms - elapsed);
    }
  }, [value, ms]);
  useEffect(() => () => clearTimeout(timer.current), []);
  return shown;
}

// ── thinking (collapsible) ──────────────────────────────────────────────────
/** `Thought for 15s`, or `Thought` where nothing timed it. */
const thoughtFor = (ms: number | undefined, t: TranslateFn): string =>
  ms ? t('sessions.transcriptThoughtFor', { duration: spanWords(formatThinkingDuration(ms), t) }) : t('sessions.transcriptThought');

/**
 * A settled stretch of reasoning, folded. What the row says while shut is the whole question: a
 * bare "Thinking" told a reader nothing about whether opening it was worth it, and a turn stacks
 * ten of them. The duration is the one the runner stored on the block (lib/thinkingDraft), so a
 * reload states it too; a block an older runner stored has only its size, and states that rather
 * than nothing.
 */
function Thinking({ text, seq, ms, blocks }: { text: string; seq?: number; ms?: number; blocks?: number }) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const [open, setOpen] = useState(!!exp);
  const meta = [blocks && blocks > 1 ? t('sessions.transcriptThinkingBlocks', { count: String(blocks) }) : null, thinkingSize(text.length, t)]
    .filter(Boolean)
    .join(' · ');
  return (
    <div className="chat-think" data-seq={seq}>
      <div className="chat-think-head" onClick={() => setOpen((o) => !o)}>
        {open ? <DownOutlined /> : <RightOutlined />} 💭{' '}
        {thoughtFor(ms, t)} <span className="chat-think-meta">· {meta}</span>
      </div>
      {open && (
        <div className="chat-think-body">
          <MD>{text}</MD>
        </div>
      )}
    </div>
  );
}

// Past this a batch stops being a card and becomes a page: one may carry fifty
// (TASK_BATCH_CREATE_MAX), and fifty rows unfolded into the middle of a turn is a wall, not a
// record.
const BATCH_AUTO_OPEN_MAX = 12;

/** The batch tool's own input, when it named tasks to draw. */
function batchTasks(node: ToolNode): BatchTaskInput[] | null {
  if (node.name !== 'mcp__orbit__task_create_batch') return null;
  const tasks = validBatchTasks(node.input?.tasks);
  return tasks.length > 0 ? tasks : null;
}

/**
 * A batch small enough to unfold on sight.
 *
 * Read from the *preview* input, so a clipped one is declined rather than under-counted — a batch
 * big enough to clip is past the ceiling anyway, and refetching it would be the price of a card
 * nobody asked to open.
 */
/** Orbit's creates, whose row draws what they wrote under it once the receipt says it was written. */
const ORBIT_CREATE_TOOLS = new Set(['mcp__orbit__task_create', 'mcp__orbit__task_create_batch', 'mcp__orbit__project_create']);

/** What a create call wrote, as the refs its row draws cards for; empty for any other call, or one that wrote nothing. */
function createdLinks(name: string, content: unknown, isError: boolean | undefined): OrbitLinkRef[] {
  if (!ORBIT_CREATE_TOOLS.has(name) || isError) return [];
  return writtenReceiptLinks(resultText(content)).flatMap((ref): OrbitLinkRef[] => {
    const target = targetForReference(ref);
    return target ? [{ target, source: { kind: 'ref', ref } }] : [];
  });
}

/**
 * The objects this transcript's create rows already draw as cards (by `linkKey`), so a reply that
 * names one on a line of its own leaves it a link instead of drawing it twice. Seeded from the loaded
 * results; a row whose result was clipped adds its own once it has read the whole one.
 */
const CreatedLinksCtx = createContext<{ shown: ReadonlySet<string>; add: (keys: string[]) => void } | null>(null);

function createdKeysOf(nodes: Node[], out = new Set<string>()): Set<string> {
  for (const node of nodes) {
    if (node.kind !== 'tool') continue;
    if (node.result) for (const link of createdLinks(node.name, node.result.content, node.result.isError)) out.add(linkKey(link.target));
    createdKeysOf(node.children, out);
  }
  return out;
}

function isAutoOpenBatch(node: ToolNode): boolean {
  const tasks = batchTasks(node);
  return !!tasks && !node.truncated && tasks.length <= BATCH_AUTO_OPEN_MAX;
}

/**
 * A call whose success payload is its own body over again.
 *
 * The batch tool answers with every field of every row it wrote — several hundred lines of JSON
 * restating the list the card has just drawn — and this card opens on sight, so that blob would be
 * the first thing under the picture it repeats. Not fetched back either: a payload nothing renders
 * is not worth a round trip. A failure is untouched — it renders above the body, on its own path.
 */
function resultRepeatsBody(node: ToolNode): boolean {
  return !!batchTasks(node);
}

/** The runtime's calls whose work outlives them: a sub-agent (Agent; Task before 2.x), a Workflow — and
 *  Orbit's own SubAgent (`delegate`) and workflow. */
function isBackgroundTaskCall(name: string): boolean {
  return name === 'Agent' || name === 'Task' || name === 'Workflow' || name === DELEGATE_TOOL || name === ORBIT_WORKFLOW_TOOL;
}

/**
 * A result that only says the work STARTED — the async agent's "Async agent launched successfully
 * … agentId" (internal metadata the agent is told never to quote) or a workflow's "Workflow
 * launched in background. Task ID …". The card shows what the work did instead: its progress, and a
 * sub-agent's own transcript.
 */
function isLaunchReceipt(node: ToolNode): boolean {
  const content = node.result?.content;
  if (!content || node.result?.isError) return false;
  if (node.name === 'Workflow') return !!workflowLaunchReceipt(content);
  if (node.name === DELEGATE_TOOL) return !!delegateLaunchReceipt(content);
  if (node.name === ORBIT_WORKFLOW_TOOL) return !!orbitWorkflowLaunchReceipt(content);
  return (node.name === 'Agent' || node.name === 'Task') && isAsyncAgentLaunchAck(content);
}

// ── tool calls ──────────────────────────────────────────────────────────────
// Each tool renders as a single folded row (icon · name · summary · status);
// clicking expands to show the call body, any sub-workspace transcript, and the
// result.
function ToolView({ node, live, startOpen }: { node: ToolNode; live?: boolean; startOpen?: boolean }) {
  const { t, segments } = useLocale();
  // A `!`-shell command the user ran (runner tags its tool_use id `shell-…`) renders as a
  // distinct "Shell" card, not Claude's Bash tool — see describeTool's isShell branch.
  const isShell = node.id.startsWith('shell-');
  const exp = useContext(ExportCtx);
  const linkCards = useContext(OrbitLinkCardsCtx);
  // A wiki chat's drafting call (contract `chat.drafts.toolResult`) is drawn as the card its answer names, wherever the
  // chat is shown — the panel and the full session page provide the card's host; a share link and an export do not.
  const draftCall = useContext(WikiDraftCardCtx) !== null && wikiChatDraftingCall(node.name, node.input);
  const createCall = ORBIT_CREATE_TOOLS.has(node.name);
  const hasPreviewCreated =
    createCall && linkCards !== null && !!node.result && !node.result.isError &&
    createdLinks(node.name, node.result.content, node.result.isError).length > 0;
  // A plan is the point of the turn — open it by default. A result carrying an image no longer
  // opens (owner, 11-11): an agent reading a screenshot is a step, and its picture waits for a click
  // like any other output; the click is what fetches back bytes the server clipped.
  // A static export opens every card (nothing can be un-folded after the fact).
  // A created batch joins them when it has no live unified card yet: it is a write to state outside
  // this session, the titles it names appear nowhere else in the transcript, and under auto-approval
  // the panel that would have shown them was never on screen. Once the unified create card shows the
  // live task list directly, the static batch list waits behind the header fold so titles aren't drawn twice.
  // A failure used to open too. It is the loudest thing a call can do and the least
  // proportionate to unfold: the input is what has the lines (a heredoc clamps at
  // sixteen), the reason is four — and the agent, not the reader, is the first responder
  // to a failed step. The red mark on the folded row says it happened; the click says why.
  // A question to the user no longer opens: folded, its card is already the record of what was
  // asked and how it was answered (see `questionUnread` below for the one time it still does).
  const usuallyOpen =
    !!exp ||
    !!startOpen ||
    node.name === 'ExitPlanMode' ||
    isShell ||
    (!hasPreviewCreated && isAutoOpenBatch(node));
  const [manualOpen, setManualOpen] = useState<boolean | null>(null);
  const isQuestion = node.name === 'AskUserQuestion';
  // Opening a clipped card pulls its untrimmed call/result back (see useFullPayload); until
  // then — and for the folded majority, forever — the server's preview is what renders. A
  // question's folded card is its record, read off the call and the result, so it reads both
  // whole while folded: a clipped one would lose the questions' text, or the answers after the cut.
  const fullInput = useFullPayload(node.seq, node.truncated, isQuestion || (manualOpen ?? usuallyOpen));
  // The session-created card parses its result as JSON even while folded, so a clipped copy would
  // fail to parse and render nothing — it needs the whole result regardless of the fold. So does a
  // question's record.
  // So does the owner's chat reply to a card, whose words are the end of the result.
  const chatReply = ownerChatReplyOf(node) !== null;
  const landingSubmitCall = isLandingSubmitCandidateTool(node.name);
  // A create draws what it wrote in its unified card (`OrbitCreatedToolCard`), read off its receipt while folded.
  const needsWholeResult =
    node.name === 'mcp__orbit__session_create' || isQuestion || draftCall || chatReply || landingSubmitCall || createCall;
  const hideResult = resultRepeatsBody(node);
  const fullResult = useFullPayload(
    node.result?.seq ?? 0,
    node.result?.truncated,
    ((manualOpen ?? usuallyOpen) || needsWholeResult) && !!node.result && (!hideResult || createCall),
  );
  const input = fullInput?.input ?? node.input;
  const resultContent = fullResult ? fullResult.content : node.result?.content;
  // How a question ended lives only in the result text ("The user answered: …"), so the card reads
  // it back (`questionOutcome`, the same reader the native client is held to).
  const answer = node.result ? resultText(resultContent) : '';
  const created = useMemo(
    () => (createCall ? createdLinks(node.name, answer, node.result?.isError) : []),
    [createCall, node.name, answer, node.result?.isError],
  );
  const createdLinksCtx = useContext(CreatedLinksCtx);
  useEffect(() => {
    if (created.length) createdLinksCtx?.add(created.map((link) => linkKey(link.target)));
  }, [createdLinksCtx, created]);
  const ownerWords = chatReply ? ownerChatWords(answer) : null;
  const questions = useMemo(() => (isQuestion ? askedQuestions(input) : []), [isQuestion, input]);
  const outcome = useMemo(
    () => (questions.length ? questionOutcome(questions, answer, !!node.result?.isError) : null),
    [questions, answer, node.result?.isError],
  );
  // The answer is read off the engine's words; the record then shows the questions as the card did,
  // in the owner's language where the server translated them (options keep their index).
  const questionTranslation = useContext(QuestionTranslationsCtx).get(node.id);
  const shown = useMemo(() => shownQuestions(questions, questionTranslation), [questions, questionTranslation]);
  // A result this client cannot read, once it is whole: its own words are then the only answer
  // there is, so the card opens on them, as it always did.
  const questionUnread =
    questions.length > 0 &&
    !outcome &&
    !!node.result &&
    !node.result.isError &&
    answer !== '' &&
    (!node.result.truncated || !!fullResult);
  const unifiedCreate = createCall && created.length > 0 && linkCards !== null;
  const defaultOpen = (unifiedCreate && node.name === 'mcp__orbit__task_create_batch' ? !!exp || !!startOpen : usuallyOpen) || questionUnread;
  const open = manualOpen ?? defaultOpen;
  // `input` keeps its reference across tree rebuilds (the source event object is reused when
  // events are appended, and a refetched payload is held in state), so this holds the computed
  // body/icon — and the <Diff>/<MD>/<KeyVals> elements inside it — stable instead of rebuilding
  // on each append.
  const { label, summary, summaryMono, body, icon, tone, path, meta: toolMeta, tag } = useMemo(
    () => describeTool(node.name, input, isShell, outcome, shown, t),
    [node.name, input, isShell, outcome, shown, t],
  );
  // A SubAgent's tier, model, time and cost, and its Why, come from its run rather than its call.
  const isDelegate = node.name === DELEGATE_TOOL;
  const run = useContext(SubagentRunsCtx).get(node.id);
  const taskLookup = useContext(TaskLookupCtx);
  // A background SubAgent that has ended: its card draws the end (SubagentCardEnd), joined to its end turn by run id.
  const ended = isDelegate ? subagentEnded(run) : undefined;
  const runId = isDelegate ? (run?.runId ?? (node.result ? delegateRunId(resultContent) : null)) : null;
  const endWake = useContext(SubagentWakesCtx).get(runId ?? '');
  const dontSend = useContext(SubagentQueuedWakesCtx).get(runId ?? '');
  const meta = isDelegate ? subagentMeta(run) ?? undefined : toolMeta;
  const why = isDelegate ? subagentWhy(run) : null;
  const waitingFor = useContext(SubagentWaitingCtx).get(node.id);
  const waitingLine = isDelegate && waitingFor ? (
    <div className="chat-subagent-waiting">{t('sessions.subagentWaitingForApproval', { action: waitingFor })}</div>
  ) : null;
  const isSubWorkspace = node.name === 'Task' || node.name === 'Agent' || isDelegate;
  const isBackgroundTask = isBackgroundTaskCall(node.name);
  const launchReceipt = isLaunchReceipt(node);
  // A workflow is named by its launch receipt once that lands — see describeTool.
  const title = node.name === 'Workflow' ? workflowTitle(input, resultContent) ?? summary : summary;
  const p = path ? splitPath(path) : null;
  const hasDetail = !!body || node.children.length > 0 || !!node.result || (isDelegate && subagentIsQueued(run));
  // While an AskUserQuestion or ExitPlanMode is still awaiting the user, the
  // interactive card (ApprovalPanel) is shown separately — don't also render this
  // read-only copy in the transcript (it would duplicate the question/plan). Once
  // resolved (result arrives) or the session has ended, show it as the historical
  // record (question + chosen answer, or the plan).
  if ((node.name === 'AskUserQuestion' || node.name === 'ExitPlanMode') && live && !node.result) return null;
  // A spawned child session (mcp__orbit__session_create): once its result is back, render a
  // clickable card that jumps to the child instead of the default folded JSON.
  // A bg_run call is its job's card from start to end (JobCard); one refused, or whose answer names no job, stays a call.
  if (node.name === BG_RUN_TOOL && !node.result?.isError) {
    const receipt = node.result ? bgRunReceipt(resultContent) : null;
    if (!node.result || receipt) {
      return <JobCard seq={node.seq} input={input} jobId={receipt?.jobId ?? null} startedAt={receipt?.startedAt ?? null} live={live} />;
    }
  }
  // A drive_sync (or documents_sync) call is its sync's card once its answer names the sync; an older runner's answer
  // names none and stays a call (board docs/mocks/drive-sync-card).
  if (isDriveSyncTool(node.name) && node.result && !node.result.isError) {
    const syncId = driveSyncIdOf(resultText(resultContent));
    if (syncId) return <DriveSyncCard syncId={syncId} />;
  }
  const sessionProjectId = useContext(SessionProjectIdCtx);
  const onOpenSessionNav = useContext(SessionNavCtx);
  const onClaimLandingCandidate = useContext(LandingCandidateClaimCtx);
  if (landingSubmitCall && !node.result?.isError) {
    if (node.result?.truncated && !fullResult) return null;
    const parsed = parseLandingSubmitCandidateCall(input, resultContent, sessionProjectId);
    if (!node.result || (parsed.candidateId && parsed.projectId)) {
      return (
        <InlineLandingCard
          projectId={parsed.projectId}
          candidateId={parsed.candidateId}
          initialTaskCount={parsed.taskCount}
          initialUpstreamRef={parsed.upstreamRef}
          onOpenSession={onOpenSessionNav ?? undefined}
          onResolvedCandidate={onClaimLandingCandidate ?? undefined}
        />
      );
    }
  }
  if (node.name === 'mcp__orbit__session_create' && node.result && !node.result.isError) {
    // Nothing to render until the untrimmed result lands (see needsWholeResult).
    if (node.result.truncated && !fullResult) return null;
    return <SessionCreateCard result={resultContent} />;
  }
  // A drafting call that made a card is the card; one that made none (a dry run, a refusal) stays a call. A clipped
  // answer that does not name its card yet waits for the whole one (see needsWholeResult), as a session's does.
  // An Orbit workflow is its own block (board parts 2 and 3): its calls by phase, read from the server.
  if (node.name === ORBIT_WORKFLOW_TOOL) {
    return (
      <OrbitWorkflowBlock
        node={node}
        running={taskLookup.running(node.id)}
        title={summary}
        source={body}
        card={(id) => {
          const child = node.children.find((c): c is ToolNode => c.kind === 'tool' && c.id === id);
          return child ? <WorkflowCallCard node={child} live={live} /> : null;
        }}
      />
    );
  }
  if (draftCall && node.result && !node.result.isError) {
    const draftId = wikiChatDraftIdOf(resultContent);
    if (draftId) return <WikiDraftCard draftId={draftId} />;
    if (node.result.truncated && !fullResult) return null;
  }
  const detailNode = hasDetail && open ? (
    <div className="chat-tool-detail">
      {isDelegate && subagentIsQueued(run) && <SubagentQueuedDetail slotWait={run.slotWait} runId={runId} />}
      {why && <SubagentWhy why={why} run={run} />}
      {/* A failed call is opened to find out why, and the input is rarely the answer — a
          heredoc alone clamps to sixteen lines, which is enough to push the reason off the
          bottom of the card. Put the error first when there is one; everywhere else the
          call still reads input-then-output. */}
      {node.result?.isError && !outcome && (
        <ToolResult seq={node.seq} content={resultContent} isError compact markdown={isSubWorkspace} />
      )}
      {node.name === 'Workflow' && (
        <WorkflowProgressDetail
          node={node}
          live={live}
          // Before a runner that reports progress, a workflow's receipt is still all there is.
          // An agent's ack is internal metadata; its own transcript below says what it did.
          fallback={
            launchReceipt && node.name === 'Workflow' ? (
              <ToolResult seq={node.seq} content={resultContent} compact />
            ) : null
          }
        />
      )}
      {body && (node.name === 'Workflow' || node.name === ORBIT_WORKFLOW_TOOL ? (
        <details className="chat-workflow-source" open={exp ? true : undefined}>
          <summary>{t('sessions.transcriptWorkflowSource')}</summary>
          <div className="chat-tool-body">{body}</div>
        </details>
      ) : <div className="chat-tool-body">{body}</div>)}
      {node.name !== 'Workflow' && (node.children.length > 0 || waitingLine) && (
        <div className="chat-subagent">
          <NodeList nodes={node.children} live={live} />
          {waitingLine}
        </div>
      )}
      {/* A sub-agent's totals close its transcript rather than open it. */}
      {isBackgroundTask && node.name !== 'Workflow' && <TaskProgressDetail id={node.id} />}
      {/* A question's result, once read, is only the replay above said again. */}
      {/* An interrupted run's result is only the runner saying it was interrupted: its end says that, once. */}
      {isDelegate
        ? node.result && !node.result.isError && ended?.status !== 'INTERRUPTED' && (
            <DelegateResult content={resultContent} run={run} seq={node.seq} steps={node.children} />
          )
        : node.result && !node.result.isError && !hideResult && !launchReceipt && !outcome && (
            <ToolResult seq={node.seq} content={resultContent} compact markdown={isSubWorkspace} />
          )}
      {!node.result && isShell && <LiveShellOutput toolUseId={node.id} seq={node.seq} />}
      {ended && <SubagentEndBlock run={ended} runId={runId} wake={endWake} />}
    </div>
  ) : null;
  if (unifiedCreate) {
    return (
      <>
        <OrbitCreatedToolCard
          seq={node.seq}
          label={label}
          icon={icon}
          fallbackTitle={title}
          batchSummary={node.name === 'mcp__orbit__task_create_batch' ? title : undefined}
          links={created}
          hasDetail={hasDetail}
          open={open}
          onToggle={hasDetail ? () => setManualOpen((prev) => !(prev ?? defaultOpen)) : undefined}
          detail={detailNode}
        />
        {ownerWords && <OwnerChatBubble words={ownerWords} />}
      </>
    );
  }
  return (
    <>
      <div
        data-seq={node.seq}
        // The run a SubAgent's card stands for: its end turn is joined to it by this id.
        data-subagent-run={runId ?? undefined}
        // Where the composer band's Agents list finds a run's block (SessionAgentsStrip).
        data-delegate-call={isDelegate ? node.id : undefined}
        className={`chat-tool-card chat-tone-${tone ?? 'default'}${isSubWorkspace ? ' chat-tool-task' : ''}${
          isDelegate && subagentIsQueued(run) ? ' is-queued' : ''
        }${
          hasDetail && open ? ' is-open' : ''
        }`}
      >
        <div
          className={`chat-tool-row${hasDetail ? '' : ' no-detail'}`}
          onClick={hasDetail ? () => setManualOpen((prev) => !(prev ?? defaultOpen)) : undefined}
        >
          {/* Keep the disclosure column stable even before a result gives a no-input tool something
              to expand. The empty slot preserves alignment without suggesting the row is clickable. */}
          <span className="chat-tool-caret">
            {hasDetail ? (open ? <DownOutlined /> : <RightOutlined />) : null}
          </span>
          <span className="chat-tool-icon">{icon}</span>
          <span className="chat-tool-name">{label}</span>
          {p ? (
            <Tooltip content={path} delay={TEXT_TOOLTIP_DELAY_MS} mono>
              <span className="chat-tool-summary mono chat-path">
                <b className="chat-path-file">{p.base}</b>
                {p.dir && <span className="chat-path-dir">{p.dir}</span>}
              </span>
            </Tooltip>
          ) : (
            title && <span className={`chat-tool-summary${summaryMono ? ' mono' : ''}`}>{title}</span>
          )}
          {tag && <span className="chat-tool-tag">{tag}</span>}
          {isBackgroundTask ? (
            <TaskBadgeAndStatus node={node} live={live} meta={meta} run={isDelegate ? run : undefined} />
          ) : outcome?.kind === 'replied' ? (
            // The engine files "Chat about this" as the call's error; it is the person's reply.
            <MessageFilled className="chat-tool-status replied" />
          ) : (
            <>
              {meta && <span className="chat-tool-meta">{meta}</span>}
              <ToolStatus node={node} live={live} />
            </>
          )}
        </div>
        {isDelegate && run?.syncBaseSha && (
          <div className="chat-subagent-sync">
            <Badge tone="info" title={run.syncBaseSha}>
              {renderSegments(
                segments('sessions.subagentSynced', {
                  machine: run.targetMachineName ?? t('sessions.subagentRemovedMachine'),
                  sha: run.syncBaseSha.slice(0, 7),
                }),
                { 0: (sha) => <code>{sha}</code> },
              )}
            </Badge>
            {run.syncResultSha && (
              <Badge tone="success" title={run.syncResultSha}>
                {renderSegments(segments('sessions.subagentReturned', { sha: run.syncResultSha.slice(0, 7) }), { 0: (sha) => <code>{sha}</code> })}
              </Badge>
            )}
          </div>
        )}
        {isBackgroundTask &&
          !(hasDetail && open) &&
          (waitingLine ??
            (isDelegate && subagentIsQueued(run) ? (
              <SubagentQueuedLine slotWait={run.slotWait} />
            ) : ended ? (
              <SubagentFoldedEnd run={ended} onShowFiles={() => setManualOpen(true)} />
            ) : (
              <SubagentLiveLine node={node} live={live} />
            )))}
        {questions.length > 0 && !(hasDetail && open) && (
          <QuestionFolded
            questions={shown}
            outcome={outcome}
            onOpen={() => setManualOpen((prev) => !(prev ?? defaultOpen))}
          />
        )}
        {detailNode}
        {/* Its end turn still on the queue: the agent has not read it, and the reader can keep it back. */}
        {ended && dontSend && <SubagentWakeQueued onDontSend={dontSend} />}
      </div>
      {ownerWords && <OwnerChatBubble words={ownerWords} />}
    </>
  );
}

/** A workflow call's SubAgent card, opened from its row: today's SubAgent block, reading the call's run. */
function WorkflowCallCard({ node, live }: { node: ToolNode; live?: boolean }) {
  const runs = useContext(SubagentRunsCtx);
  const run = useContext(WorkflowRunsCtx).calls.get(node.id);
  const merged = useMemo(() => (run ? new Map(runs).set(node.id, run) : runs), [runs, run, node.id]);
  return (
    <SubagentRunsCtx.Provider value={merged}>
      <ToolView node={node} live={live} startOpen />
    </SubagentRunsCtx.Provider>
  );
}

/** What one kind of call adds to a steps line, as a verb phrase for `n` of them. */
type StepVerb = { key: string; phrase: (n: number, t: TranslateFn) => string };

function stepVerb(node: ToolNode): StepVerb {
  const i = node.input ?? {};
  switch (node.name) {
    case 'Bash': {
      const word = shellCommandSummary(String(i.command ?? '')).split(/\s+/)[0];
      if (['ls', 'tree', 'find'].includes(word)) {
        return { key: 'list', phrase: (count, t) => t('sessions.transcriptStepListed', { count }) };
      }
      return { key: 'shell', phrase: (count, t) => t('sessions.transcriptStepRan', { count }) };
    }
    case 'Read':
      return { key: 'read', phrase: (count, t) => t('sessions.transcriptStepRead', { count }) };
    case 'Grep':
    case 'Glob':
      return { key: 'search', phrase: (count, t) => t('sessions.transcriptStepSearched', { count }) };
    case 'Edit':
    case 'MultiEdit':
    case 'apply_patch':
      return { key: 'edit', phrase: (count, t) => t('sessions.transcriptStepEdited', { count }) };
    case 'Write':
      return { key: 'write', phrase: (count, t) => t('sessions.transcriptStepWrote', { count }) };
    case 'WebFetch':
      return { key: 'fetch', phrase: (count, t) => t('sessions.transcriptStepFetched', { count }) };
    case 'WebSearch':
      return { key: 'web', phrase: (count, t) => t('sessions.transcriptStepWebSearched', { count }) };
    case 'TodoWrite':
      return { key: 'todo', phrase: (_, t) => t('sessions.transcriptStepPlan') };
    default:
      return { key: 'other', phrase: (count, t) => t('sessions.transcriptStepTools', { count }) };
  }
}

/** The file a call reads or writes, so three edits to one file count as one file edited. */
function stepFile(node: ToolNode): string | null {
  const path = node.input?.file_path ?? node.input?.path;
  return typeof path === 'string' && path ? path : null;
}

/** The steps line's words for `nodes`: the thinking first, then each kind of call in the order it came. */
export function stepsSummary(nodes: Node[], t: TranslateFn = englishT): string {
  let thought = false;
  let thinkMs = 0;
  const kinds = new Map<string, { verb: StepVerb; calls: number; files: Set<string>; unnamed: number }>();
  for (const node of nodes) {
    if (node.kind === 'thinking') {
      thought = true;
      thinkMs += node.thinkingMs ?? 0;
      continue;
    }
    if (node.kind !== 'tool') continue;
    const verb = stepVerb(node);
    const kind = kinds.get(verb.key) ?? { verb, calls: 0, files: new Set<string>(), unnamed: 0 };
    kinds.set(verb.key, kind);
    kind.calls += 1;
    const file = ['read', 'edit', 'write'].includes(verb.key) ? stepFile(node) : null;
    if (file) kind.files.add(file);
    else kind.unnamed += 1;
  }
  const parts = [...kinds.values()].map(({ verb, calls, files, unnamed }) =>
    verb.phrase(['read', 'edit', 'write'].includes(verb.key) ? files.size + unnamed : calls, t),
  );
  if (thought) parts.unshift(thoughtFor(thinkMs, t));
  const line = parts.join(t('sessions.transcriptListSeparator'));
  return line && line[0].toUpperCase() + line.slice(1);
}

/** Asks a folded steps line to open, so ⌘F can show a match inside it (SessionFind). */
export const REVEAL_EVENT = 'orbit:reveal';

/**
 * A run of steps, folded to one muted line that opens into the cards it stands for. While the
 * turn is live, a call still in flight is drawn under the line on its own — what it is doing, and
 * the command — and joins the line once it answers. A failure does not unfold anything: the line
 * says how many failed, in red, and the reader opens it.
 */
function StepsLine({ nodes, live }: { nodes: Node[]; live?: boolean }) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const [open, setOpen] = useState(!!exp);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const reveal = () => setOpen(true);
    el.addEventListener(REVEAL_EVENT, reveal);
    return () => el.removeEventListener(REVEAL_EVENT, reveal);
  }, []);
  const running = live ? nodes.filter((node): node is ToolNode => node.kind === 'tool' && !node.result) : [];
  const settled = running.length ? nodes.filter((node) => !running.includes(node as ToolNode)) : nodes;
  const line = stepsSummary(settled, t);
  const failed = settled.filter((node) => node.kind === 'tool' && node.result?.isError).length;
  return (
    <div ref={ref} className={`chat-steps${open ? ' is-open' : ''}`} data-seq={nodes[0].seq}>
      {line && (
        <div className="chat-steps-line" onClick={() => setOpen((o) => !o)}>
          {line}
          {failed > 0 && <span className="chat-steps-failed">{` · ${t('sessions.displayCountFailed', { count: String(failed) })}`}</span>}
          <span className="chat-steps-caret">{open ? <DownOutlined /> : <RightOutlined />}</span>
        </div>
      )}
      {open ? (
        <div className="chat-steps-detail">
          {nodes.map((node) => (
            <NodeView key={node.seq} node={node} live={live} />
          ))}
        </div>
      ) : (
        running.map((node) => <StepLive key={node.seq} node={node} />)
      )}
    </div>
  );
}

/** A call in flight under its steps line: what it is doing, then the command it runs. */
function StepLive({ node }: { node: ToolNode }) {
  const { t } = useLocale();
  const desc = describeTool(node.name, node.input, false, null, undefined, t);
  const what = leadToolSummary(desc);
  const command = node.name === 'Bash' && node.input?.description ? shellCommandSummary(String(node.input?.command ?? '')) : '';
  return (
    <div className="chat-steps-live" data-seq={node.seq}>
      <div className="chat-steps-live-head">
        <span className="chat-steps-dot" />
        <span className={what?.mono ? 'mono' : undefined}>{what?.text}</span>
      </div>
      {command && (
        <Tooltip content={command} truncatedOnly mono>
          <div className="chat-steps-live-cmd mono">
            <span className="chat-steps-elbow">⎿</span> $ {command}
          </div>
        </Tooltip>
      )}
    </div>
  );
}

// What the call a live line names is doing, in the same words its expanded row uses: the
// tool's own description when it has one (`desc.summary` already falls back to the raw
// command for shells that ship without one), never a second, command-shaped language.
function leadToolSummary(desc: ToolDesc): { text: string; mono: boolean } | undefined {
  if (desc.path) return { text: relPath(desc.path), mono: true };
  if (desc.summary) return { text: desc.summary, mono: !!desc.summaryMono };
  if (desc.meta) return { text: desc.meta, mono: true };
  return { text: desc.label, mono: false };
}

// Folded-row status: spinner while a result is still pending on a live session,
// a neutral dot for an unfinished call on an ended session (e.g. cancelled),
// otherwise success / error.
/**
 * The badge and status of a background agent's or workflow's card: agents done out of all (a
 * workflow) or tool calls made (an agent), and a spinner for as long as the work runs — the call
 * itself returned the moment it launched, so its own result would put a check on work just begun.
 */
function TaskBadgeAndStatus({
  node,
  live,
  meta,
  run,
}: {
  node: ToolNode;
  live?: boolean;
  meta?: string;
  /** A SubAgent's run: once it has ended, its end is the card's status, not the call's (a background call only
   *  answered with its receipt, so it always reads as a success). */
  run?: SubagentRunView;
}) {
  const lookup = useContext(TaskLookupCtx);
  const progress = lookup.progress(node.id);
  const badge = (progress && progressBadge(progress)) ?? meta;
  const toldEnd = lookup.subagentEnd(node.id);
  return (
    <>
      {badge && <span className="chat-tool-meta">{badge}</span>}
      {subagentIsQueued(run) ? (
        <SubagentQueuedStatus />
      ) : lookup.running(node.id) ? (
        <LoadingOutlined className="chat-tool-status running" spin />
      ) : run && run.status !== 'RUNNING' ? (
        // ✓ for DONE; the mark and a word for every other end, grey for a stop (SubagentCardEnd).
        <SubagentEndStatus status={(run as SubagentEndedRun).status} />
      ) : toldEnd ? (
        <SubagentEndStatus status={toldEnd} />
      ) : (
        <ToolStatus node={node} live={live} />
      )}
    </>
  );
}

/** A running background task's folded card: what its sub-agent is on right now — the last thing
    its relayed transcript did. Native parity: ToolCards.swift's `liveActivity`. */
/**
 * A SubAgent's grey Why: one line of clauses, at most two at a 900 px transcript. The router's full reasons and
 * every candidate it removed are behind it — in its tooltip, and in the list `Details` opens.
 */
function SubagentWhy({ why, run }: { why: string; run: SubagentRunView | undefined }) {
  const { t } = useLocale();
  const [open, setOpen] = useState(false);
  const { reasons, removed } = subagentWhyDetails(run, t);
  const more = reasons.length > 0 || removed.length > 0;
  const tooltip = more
    ? [...reasons, ...(removed.length ? [t('sessions.subagentRemovedHeading'), ...removed.map((line) => `- ${line}`)] : [])].join('\n')
    : undefined;
  return (
    <>
      <Tooltip content={tooltip} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
        <div className="chat-subagent-why">
          <b>{t('sessions.subagentWhy')}</b> · {why}
          {more && (
            <button
              type="button"
              className="chat-subagent-why-more"
              aria-expanded={open}
              onClick={(e) => {
                e.stopPropagation();
                setOpen((v) => !v);
              }}
            >
              {open ? t('sessions.transcriptHide') : t('sessions.transcriptDetails')}
            </button>
          )}
        </div>
      </Tooltip>
      {open && (
        <ul className="chat-subagent-why-list">
          {reasons.map((line, i) => (
            <li key={`r${i}`}>{line}</li>
          ))}
          {removed.map((line, i) => (
            <li key={`x${i}`} className="chat-subagent-why-removed">
              {t('sessions.subagentRemovedLine', { line })}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function SubagentLiveLine({ node, live }: { node: ToolNode; live?: boolean }) {
  const { t } = useLocale();
  const lookup = useContext(TaskLookupCtx);
  if (!lookup.running(node.id) && !(live && !node.result)) return null;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const child = node.children[i];
    let text: string | undefined;
    if (child.kind === 'tool') {
      const d = describeTool(child.name, child.input, false, null, undefined, t);
      text = d.path ? `${d.label} ${splitPath(d.path).base}` : d.summary ? `${d.label} ${d.summary}` : d.label;
    } else if (child.kind === 'thinking') {
      text = t('sessions.transcriptThinking');
    } else if (child.kind === 'assistant') {
      text = child.text.split('\n').find((line) => line.trim());
    }
    if (text) return <div className="chat-tool-live">{text}</div>;
  }
  return null;
}

/** What a SubAgent handed back, as Markdown: its call's result, or a background run's once it ended — unless
 *  the child's own last message, drawn just above it, already says it word for word. */
function DelegateResult({ content, run, seq, steps }: { content: unknown; run?: SubagentRunView; seq: number; steps: Node[] }) {
  const text = delegateResultText(content, run);
  const last = steps[steps.length - 1];
  if (!text || (last?.kind === 'assistant' && last.text.trim() === text.trim())) return null;
  return <ToolResult seq={seq} content={text} compact markdown />;
}

/** What a background workflow's (or agent's) card opens to: its agents by phase and the totals. */
function TaskProgressDetail({ id, fallback }: { id: string; fallback?: ReactNode }) {
  const progress = useContext(TaskLookupCtx).progress(id);
  return progress ? <TaskProgressBlock progress={progress} /> : <>{fallback}</>;
}

function WorkflowProgressDetail({ node, live, fallback }: { node: ToolNode; live?: boolean; fallback?: ReactNode }) {
  const progress = useContext(TaskLookupCtx).progress(node.id);
  const exp = useContext(ExportCtx);
  const agents = new Map(node.children.filter((child): child is ToolNode => child.kind === 'tool').map((child) => [child.id, child]));
  const linked = new Set(progress?.agents.map((agent) => agent.transcriptKey).filter(Boolean));
  const remaining = node.children.filter((child) => child.kind !== 'tool' || !linked.has(child.id));
  return (
    <>
      {progress ? (
        <TaskProgressBlock
          progress={progress}
          defaultOpen={!!exp}
          renderAgent={(agent) => {
            const child = agent.transcriptKey ? agents.get(agent.transcriptKey) : undefined;
            return child ? <WorkflowAgentTranscript node={child} live={live} /> : null;
          }}
        />
      ) : fallback}
      {remaining.length > 0 && <div className="chat-subagent"><NodeList nodes={remaining} live={live} /></div>}
    </>
  );
}

function WorkflowAgentTranscript({ node, live }: { node: ToolNode; live?: boolean }) {
  const fullResult = useFullPayload(node.result?.seq ?? 0, node.result?.truncated, !!node.result);
  return (
    <>
      <NodeList nodes={node.children} live={live} />
      {node.result && (
        <ToolResult seq={node.seq} content={fullResult ? fullResult.content : node.result.content} isError={node.result.isError} compact markdown />
      )}
    </>
  );
}

function ToolStatus({ node, live }: { node: ToolNode; live?: boolean }) {
  if (!node.result) {
    return live ? (
      <LoadingOutlined className="chat-tool-status running" spin />
    ) : (
      <MinusCircleOutlined className="chat-tool-status pending" />
    );
  }
  return node.result.isError ? (
    <CloseCircleFilled className="chat-tool-status err" />
  ) : (
    <CheckCircleFilled className="chat-tool-status ok" />
  );
}

type Tone = 'read' | 'exec' | 'write' | 'agent' | 'default';

type ToolDesc = {
  label: string;
  summary?: string;
  summaryMono?: boolean; // render the summary in monospace (paths/patterns), not prose
  body?: ReactNode;
  icon: ReactNode;
  tone?: Tone; // colour family for the icon chip + card left rail
  path?: string; // a file path → rendered as bold filename + dimmed parent dir
  meta?: string; // small trailing badge (line range, edit count)
  tag?: string; // a word set apart after the summary (a SubAgent's `Background`)
};

// Codex's shell calls carry no `description`, and it wraps every one of them as
// `/bin/bash -lc "<command>"` — unwrap that shell (and its outer quoting) so the folded row can
// fall back to the command itself instead of showing a bare "Bash" with nothing beside it.
function shellCommandSummary(command: string): string {
  let text = command.trim();
  const wrapped = /^(?:\S*\/)?(?:ba|z)?sh\s+-[A-Za-z]*c\s+([\s\S]+)$/.exec(text);
  if (wrapped) {
    text = wrapped[1].trim();
    const quote = text[0];
    if ((quote === '"' || quote === "'") && text.length > 1 && text.endsWith(quote)) {
      text = text.slice(1, -1);
    }
  }
  return text.replace(/\s+/g, ' ').trim();
}

// describeTool maps a tool name + input to a folded-row label/summary/icon and an
// optional expanded body, roughly matching how Claude Code Web renders each tool.
function describeTool(
  name: string,
  input: any,
  isShell?: boolean,
  outcome?: QuestionOutcome | null,
  questions?: AskedQuestion[],
  t: TranslateFn = englishT,
): ToolDesc {
  const i = input ?? {};
  // A user-run `!`-shell command (not Claude's Bash tool): show the command inline in the
  // folded row and render as a terminal-flavoured "Shell" card (ToolView auto-opens it).
  if (isShell) {
    const command = String(i.command ?? '');
    return {
      label: 'Shell',
      icon: <ConsoleSqlOutlined />,
      tone: 'exec',
      summary: command,
      summaryMono: true,
      // The folded summary is ellipsized on narrow screens. Keep the complete command behind the
      // disclosure from the moment a foreground tool_use arrives, before any output/result exists.
      // A user shell launched with `&` stays result-only: its durable command/output surface is the
      // Background processes tray, and duplicating the body here would make two live consoles.
      body: i.run_in_background === true ? undefined : <Pre text={command} prompt />,
    };
  }
  switch (name) {
    case 'Bash': {
      const command = String(i.command ?? '');
      const prose = typeof i.description === 'string' ? i.description.trim() : '';
      return {
        label: 'Bash',
        icon: <CodeOutlined />,
        tone: 'exec',
        summary: prose || shellCommandSummary(command) || undefined,
        summaryMono: !prose,
        body: <Pre text={command} prompt />,
      };
    }
    case 'Read':
      return { label: 'Read', icon: <FileTextOutlined />, tone: 'read', path: i.file_path, meta: lineMeta(i.offset, i.limit) };
    case 'Write':
      return {
        label: 'Write',
        icon: <FileAddOutlined />,
        tone: 'write',
        path: i.file_path,
        body: i.content ? <Pre text={String(i.content)} /> : undefined,
      };
    case 'Edit':
      return {
        label: 'Edit',
        icon: <EditOutlined />,
        tone: 'write',
        path: i.file_path,
        // Antigravity names the file it edited and nothing else — agy's stream carries no diff
        // (contract §2.2) — so an Edit without either side is just the file, not an empty diff.
        body:
          i.old_string === undefined && i.new_string === undefined ? undefined : (
            <Diff oldStr={i.old_string} newStr={i.new_string} />
          ),
      };
    case 'apply_patch': {
      const files = Array.isArray(i.files)
        ? i.files.filter((p: unknown): p is string => typeof p === 'string' && p.length > 0)
        : [];
      const patch = typeof i.patch === 'string' ? i.patch : typeof i.diff === 'string' ? i.diff : '';
      return {
        label: 'apply_patch',
        icon: <EditOutlined />,
        tone: 'write',
        path: files[0],
        meta: files.length > 1 ? t('sessions.trayFiles', { count: files.length }) : undefined,
        body: patch
          ? <Pre text={patch} threshold={16} />
          : files.length
            ? <KeyVals obj={{ files }} />
            : hasKeys(i)
              ? <KeyVals obj={i} />
              : undefined,
      };
    }
    case 'MultiEdit':
      return {
        label: 'MultiEdit',
        icon: <EditOutlined />,
        tone: 'write',
        path: i.file_path,
        meta: t('sessions.transcriptToolEdits', { count: String(i.edits?.length ?? 0) }),
        body: (
          <>
            {(i.edits ?? []).map((e: any, k: number) => (
              <Diff key={k} oldStr={e.old_string} newStr={e.new_string} />
            ))}
          </>
        ),
      };
    case 'Glob':
      return { label: 'Glob', icon: <FolderOpenOutlined />, tone: 'read', summary: [i.pattern, i.path].filter(Boolean).join('  ·  '), summaryMono: true };
    case 'Grep':
      return { label: 'Grep', icon: <SearchOutlined />, tone: 'read', summary: [i.pattern, i.path, i.glob].filter(Boolean).join('  ·  '), summaryMono: true };
    case 'TodoWrite':
      return { label: t('sessions.transcriptToolTodos'), icon: <CheckSquareOutlined />, body: <Todos todos={i.todos ?? []} /> };
    case 'WebFetch':
      return { label: 'WebFetch', icon: <GlobalOutlined />, tone: 'read', summary: i.url, summaryMono: true };
    case 'WebSearch':
      return { label: 'WebSearch', icon: <SearchOutlined />, tone: 'read', summary: i.query };
    case 'ToolSearch':
      return { label: 'ToolSearch', icon: <ApiOutlined />, tone: 'read', summary: i.query, summaryMono: true, body: hasKeys(i) ? <KeyVals obj={i} /> : undefined };
    // Claude Code's own names — Agent (Task before 2.x). The 08-14 Agent→Workspace rename rewrote
    // this case too, and from then on every Agent call fell through to the generic row.
    case 'Task':
    case 'Agent':
      return {
        label: `${name}${i.subagent_type ? ` · ${i.subagent_type}` : ''}`,
        icon: <PartitionOutlined />,
        tone: 'agent',
        summary: i.description,
        body: i.prompt ? (
          <div className="chat-tool-prompt">
            <MD>{String(i.prompt)}</MD>
          </div>
        ) : undefined,
      };
    // Orbit's SubAgent (docs/subagent-design.md §6.4), named Agent on screen as on iOS and macOS: the same purple card as Agent. Its tier, model, time
    // and cost come from its run (ToolView); opened, it is the child's steps and the result — no prompt.
    case DELEGATE_TOOL:
      return {
        label: t('sessions.approvalAgent'),
        icon: <span className="chat-subagent-icon">✦</span>,
        tone: 'agent',
        summary: [i.type || 'general', i.description].filter(Boolean).join(' · '),
        tag: i.background === true ? t('sessions.transcriptToolBackground') : undefined,
      };
    case 'Workflow':
      // A team of agents the runtime runs in the background. Named by the script's own meta
      // here; ToolView prefers the launch receipt's summary once it lands (a resumed run carries
      // no script at all). Its progress, not its script, is what the card opens to — the script
      // is kept below it, folded.
      return {
        label: t('sessions.transcriptToolWorkflow'),
        icon: <ApartmentOutlined />,
        tone: 'agent',
        summary: workflowTitle(i, null),
        body: typeof i.script === 'string' ? <Pre text={i.script} threshold={6} muted /> : undefined,
      };
    case ORBIT_WORKFLOW_TOOL:
      // Orbit's own workflow (docs/subagent-workflow-design.md): drawn as the runtime's Workflow card is, named by
      // its script's meta and the call's description. Its agent() calls nest under it as SubAgent cards.
      return {
        label: t('sessions.transcriptToolWorkflow'),
        icon: <ApartmentOutlined />,
        tone: 'agent',
        summary: [orbitWorkflowName(i.script), typeof i.description === 'string' ? i.description.trim() : '']
          .filter(Boolean)
          .join(' · ') || undefined,
        body: typeof i.script === 'string' ? <Pre text={i.script} threshold={6} muted /> : undefined,
      };
    case 'ExitPlanMode':
      // The plan is Markdown meant to be read — render it like Task's prompt,
      // not as a raw key/value blob via the default branch.
      return {
        label: t('sessions.transcriptToolPlan'),
        icon: <FileTextOutlined />,
        tone: 'agent',
        body: i.plan ? (
          <div className="chat-tool-prompt">
            <MD>{String(i.plan)}</MD>
          </div>
        ) : undefined,
      };
    case 'AskUserQuestion': {
      // A multiple-choice prompt to the user, drawn with how it ended: open, each question as a
      // card (header · question · options, the pick ticked) instead of the nested questions array
      // as a raw JSON blob; folded, ToolView draws the record under the row (`QuestionFolded`).
      const qs = questions ?? askedQuestions(i);
      return {
        label: t('sessions.approvalQuestion'),
        icon: <QuestionCircleOutlined />,
        tone: 'agent',
        summary: qs.map((q) => q.header).filter(Boolean).join('  ·  ') || undefined,
        body: qs.length ? <QuestionReplay questions={qs} outcome={outcome ?? null} /> : undefined,
      };
    }
    // Orbit's own two writes, rendered as what they did rather than as the JSON they were sent.
    // A batch is the record of an approval, and once the card is decided this row is all that is
    // left of it — a folded `task_create_batch ✓` says a decision happened and nothing about what
    // was decided.
    //
    // A single create is the same record one size down, and it used to fall through to the default
    // branch: an `orbit · task_create` row with a dump of its own input for a summary, which is
    // what the most common create in this deployment looked like.
    case 'mcp__orbit__task_create':
    case 'mcp__orbit__project_create': {
      const project = name === 'mcp__orbit__project_create';
      const title = typeof i.title === 'string' ? i.title : undefined;
      const prose = project ? i.goal : i.description;
      return {
        label: project ? t('sessions.approvalCreateProject') : t('sessions.approvalCreateTask'),
        icon: project ? <FolderAddOutlined /> : <CheckSquareOutlined />,
        tone: 'agent',
        summary: title,
        body: typeof prose === 'string' && prose ? (
          <div className="chat-tool-prompt">
            <MD>{prose}</MD>
          </div>
        ) : undefined,
      };
    }
    case 'mcp__orbit__task_create_batch': {
      const rawTasks = Array.isArray(i.tasks) ? i.tasks : [];
      const tasks = validBatchTasks(rawTasks);
      const graph = buildBatchGraph(tasks);
      const shape = describeShape(graph, t);
      return {
        label: t('sessions.approvalCreateTasks'),
        icon: <ApartmentOutlined />,
        tone: 'agent',
        meta: `${rawTasks.length}`,
        summary: shape || undefined,
        body: tasks.length ? (
          <div className="tool-batch">
            {/* The record lists the titles either way, so the picture stands where it fits and
                leaves nothing in its place when it does not. */}
            <BatchGraph tasks={tasks} fallback={null} />
            <ul className="dag-approval-ops">
              {tasks.map((task, n) => (
                <li key={n} className="dag-op">
                  <span className="dag-op-verb">+</span>
                  <span className="dag-op-text">{typeof task.title === 'string' ? task.title : ''}</span>
                </li>
              ))}
            </ul>
          </div>
        ) : undefined,
      };
    }
    case 'mcp__orbit__tasklist_propose_dag': {
      const ops: any[] = Array.isArray(i.ops) ? i.ops : [];
      const added = ops.filter((o) => o?.op === 'add').length;
      return {
        label: t('sessions.transcriptToolRestructure'),
        icon: <ApartmentOutlined />,
        tone: 'agent',
        meta: `${ops.length}`,
        summary: typeof i.note === 'string' && i.note ? i.note : t('sessions.transcriptToolEdges', { added: String(added), removed: String(ops.length - added) }),
        body: hasKeys(i) ? <KeyVals obj={i} /> : undefined,
      };
    }
    default:
      if (name.startsWith('mcp__')) {
        return {
          label: name.replace(/^mcp__/, '').replace(/__/g, ' · '),
          icon: <ApiOutlined />,
          summary: kvSummary(i),
          summaryMono: true,
          body: hasKeys(i) ? <KeyVals obj={i} /> : undefined,
        };
      }
      return { label: name, icon: <ToolOutlined />, summary: kvSummary(i), summaryMono: true, body: hasKeys(i) ? <KeyVals obj={i} /> : undefined };
  }
}

/** The `name` of an Orbit workflow script's leading `export const meta = { name: … }`, when it is a plain string. */
function orbitWorkflowName(script: unknown): string {
  if (typeof script !== 'string') return '';
  return /export\s+const\s+meta\s*=\s*\{[^]*?\bname\s*:\s*(['"`])([^'"`\n]+)\1/.exec(script)?.[2]?.trim() ?? '';
}

function ToolResult({
  seq,
  content,
  isError,
  compact,
  markdown,
}: {
  seq: number;
  content: any;
  isError?: boolean;
  compact?: boolean;
  // A Task (sub-workspace) result is the workspace's prose report — render it as Markdown,
  // like Claude Code Web, rather than raw monospace. Raw tool output stays monospace.
  markdown?: boolean;
}) {
  const { t } = useLocale();
  const text = resultText(content);
  const receiptError = useMemo(() => parseToolReceiptError(text), [text]);
  const images = resultImages(content);
  // An oversized image reaches the preview as a block with no `data` (see MAX_IMAGE_PAYLOAD), so
  // `images` is empty for a card that has a picture coming. That counts as output: the card is
  // open on the block, and rendering nothing would leave it a picture-shaped hole.
  const imagePending = images.length === 0 && hasResultImage(content);
  // A successful tool with no output renders nothing; but an error with no output must
  // still surface — otherwise a failed tool looks like it never ran.
  if (!text && images.length === 0 && !imagePending && !isError) return null;
  return (
    <div
      data-seq={seq}
      className={`chat-result${isError ? ' is-error' : ''}${compact ? ' compact' : ''}`}
    >
      {imagePending && (
        <div className="chat-result-image-loading" aria-label={t('sessions.transcriptLoadingImage')}>
          <LoadingOutlined spin />
        </div>
      )}
      {images.length > 0 && (
        <div className="chat-images">
          {images.map((src, i) => (
            <ChatImage key={i} src={src} />
          ))}
        </div>
      )}
      {!text ? (
        // Image-only success shows just the image above; only a no-output error needs text here.
        isError && <div className="chat-result-empty">✖ {t('sessions.transcriptResultError')}</div>
      ) : receiptError ? (
        <ReceiptErrorBody receiptError={receiptError} rawText={text} compact={compact} isError={isError} />
      ) : markdown && !isError ? (
        <MD>{text}</MD>
      ) : (
        <>
          {compact && <div className="chat-result-label">{isError ? t('sessions.transcriptResultError') : t('sessions.transcriptResultOutput')}</div>}
          <Pre text={text} threshold={12} muted />
        </>
      )}
    </div>
  );
}

/** A failed Orbit receipt's failure reason, with the raw JSON receipt tucked behind a toggle. */
function ReceiptErrorBody({
  receiptError,
  rawText,
  compact,
  isError,
}: {
  receiptError: ToolReceiptError;
  rawText: string;
  compact?: boolean;
  isError?: boolean;
}) {
  const { t } = useLocale();
  const exp = useContext(ExportCtx);
  const [showRaw, setShowRaw] = useState(!!exp);
  return (
    <>
      {compact ? (
        <div className="chat-result-head">
          <span className="chat-result-label">{isError ? t('sessions.transcriptResultError') : t('sessions.transcriptResultOutput')}</span>
          {receiptError.code && <span className="chat-result-code">{receiptError.code}</span>}
        </div>
      ) : (
        receiptError.code && <div className="chat-result-code">{receiptError.code}</div>
      )}
      <div className="chat-result-reason">{receiptError.message}</div>
      <button type="button" className="chat-more" onClick={() => setShowRaw((o) => !o)}>
        {showRaw ? t('sessions.transcriptHideRawReceipt') : t('sessions.transcriptShowRawReceipt')}
      </button>
      {showRaw && <Pre text={rawText} threshold={12} muted />}
    </>
  );
}

/** The live shell snapshot disappears as soon as ToolView receives the durable result. */
function LiveShellOutput({ toolUseId, seq }: { toolUseId: string; seq: number }) {
  const outputs = useContext(LiveToolOutputsCtx);
  const output = outputs.get(toolUseId);
  if (!output) return null;
  return <ToolResult seq={seq} content={output.content} compact />;
}



function Todos({ todos }: { todos: any[] }) {
  const mark = (s: string): string => (s === 'completed' ? '✔' : s === 'in_progress' ? '◐' : '○');
  return (
    <div className="chat-todos">
      {todos.map((t: any, k: number) => (
        <div key={k} className={`todo todo-${t.status}`}>
          <span className="todo-mark">{mark(t.status)}</span>
          <span>{t.content ?? t.activeForm ?? ''}</span>
        </div>
      ))}
    </div>
  );
}

// QuestionFolded is an answered question's folded card, under its row: each question's opening,
// then how it was answered — the option picked, the words typed, or the reply given in the
// conversation instead. One question keeps two lines of its opening and several keep one each, so
// the card stays a record rather than the replay; a click opens the replay, as the row's does.
function QuestionFolded({
  questions,
  outcome,
  onOpen,
}: {
  questions: AskedQuestion[];
  outcome: QuestionOutcome | null;
  onOpen: () => void;
}) {
  const { t } = useLocale();
  const several = questions.length > 1;
  return (
    <div className="chat-q-folded" onClick={onOpen}>
      {questions.map((q, k) => {
        const line = outcome?.kind === 'answered' ? questionAnswerLine(q, outcome.answers[k] ?? null) : null;
        return (
          <Fragment key={k}>
            <div className={`chat-q-lead${several ? ' is-one-line' : ''}`}>{questionLead(q.question)}</div>
            {line && (
              <div className="chat-q-answer">
                <CheckCircleFilled />
                <span className="chat-q-answer-words">{line}</span>
              </div>
            )}
          </Fragment>
        );
      })}
      {outcome?.kind === 'replied' && (
        <div className="chat-q-answer">
          <MessageFilled />
          <span>
            <span className="chat-q-answer-words">{questionReplyLine(outcome.words)}</span>
            <span className="chat-q-answer-note">{t('sessions.approvalQuestionReplied')}</span>
          </span>
        </div>
      )}
    </div>
  );
}

// QuestionReplay is the open card: each question as it was asked — header, prompt text, and every
// option with its description — with the option(s) picked highlighted, then the words typed
// instead of an option, or the reply given in the conversation instead of any.
function QuestionReplay({ questions, outcome }: { questions: AskedQuestion[]; outcome: QuestionOutcome | null }) {
  const { t } = useLocale();
  // The transcript keeps nobody's name with an answer: a team says a member gave it.
  const name = useDecidedBy()(null);
  return (
    <div className="chat-questions">
      {questions.map((q, k) => {
        const answer = outcome?.kind === 'answered' ? (outcome.answers[k] ?? null) : null;
        return (
          <div className="chat-q" key={k}>
            {q.header && <div className="chat-q-header">{q.header}</div>}
            {q.question && <div className="chat-q-text">{q.question}</div>}
            <div className="chat-q-opts">
              {q.options.map((o, j) => (
                <div className={`chat-q-opt${answer?.picked.includes(j) ? ' is-picked' : ''}`} key={j}>
                  <span className="chat-q-opt-label">{o.label}</span>
                  {o.description && <span className="chat-q-opt-desc">{o.description}</span>}
                </div>
              ))}
            </div>
            {answer?.typed && (
              <div className="chat-q-words">
                <span className="chat-q-words-label">{name ? t('sessions.ownerRequestMemberAnswer', { name }) : t('sessions.ownerRequestYourAnswer')}</span>
                {answer.typed}
              </div>
            )}
            {q.multiSelect && <div className="chat-q-multi">{t('sessions.approvalQuestionMultiple')}</div>}
          </div>
        );
      })}
      {outcome?.kind === 'replied' && (
        <div className="chat-q-words">
          <span className="chat-q-words-label">{t('sessions.approvalQuestionReplied')}</span>
          {outcome.words}
        </div>
      )}
    </div>
  );
}

// SessionCreateCard renders the result of mcp__orbit__session_create as a clickable card that
// jumps to the spawned child session, instead of the default folded JSON blob. The result is what
// the session was at creation; inside a conversation view the card also asks the view's link
// previews (`OrbitLinkCardsProvider`) for the session as it is now, so a rename or a run shows.
function SessionCreateCard({ result }: { result: any }) {
  const { t } = useLocale();
  const nav = useContext(SessionNavCtx);
  const cards = useContext(OrbitLinkCardsCtx);
  const s = useMemo(() => {
    try {
      const parsed = JSON.parse(resultText(result));
      return parsed && typeof parsed.id === 'string' ? parsed : null;
    } catch {
      return null;
    }
  }, [result]);
  const link = useMemo<OrbitLinkRef | null>(() => {
    const id = s ? canonicalId(s.id) : null;
    return id ? { target: { kind: 'session', id }, source: { kind: 'ref', ref: `orbit-session:${s.id}` } } : null;
  }, [s]);
  useEffect(() => {
    if (link) cards?.register(link);
  }, [cards, link]);
  if (!s) return null;
  const preview = link ? cards?.previewFor(link) : undefined;
  const live = preview?.state === 'ok' && preview.kind === 'session' ? preview.session : undefined;
  const title = live?.title || s.title || t('sessions.transcriptNewSession');
  const status = live ? cards!.stateWord(live) : s.status ? String(s.status) : '';
  const clickable = !!nav;
  return (
    <div
      className={`chat-session-card chat-tone-agent${clickable ? ' is-clickable' : ''}`}
      onClick={clickable ? () => nav!(s.id) : undefined}
      role={clickable ? 'button' : undefined}
      tabIndex={clickable ? 0 : undefined}
      onKeyDown={clickable ? (e) => (e.key === 'Enter' || e.key === ' ') && nav!(s.id) : undefined}
    >
      <span className="chat-session-card-icon">
        <ApiOutlined />
      </span>
      <span className="chat-session-card-main">
        <span className="chat-session-card-title">{title}</span>
        <span className="chat-session-card-meta">
          {s.workspaceName && <span className="chat-session-card-workspace">{s.workspaceName}</span>}
          {s.provider && <span className="chat-session-card-provider">{s.provider}</span>}
          {status && <span className="chat-session-card-status">{status.toLowerCase()}</span>}
        </span>
      </span>
      {clickable && (
        <span className="chat-session-card-open">
          {t('sessions.transcriptOpen')} <RightOutlined />
        </span>
      )}
    </div>
  );
}


// ── helpers ─────────────────────────────────────────────────────────────────
const hasKeys = (o: any): boolean => !!o && typeof o === 'object' && Object.keys(o).length > 0;

// Pick a representative field from an unknown tool's input for the folded summary.
const SUMMARY_KEYS = ['query', 'name', 'file_path', 'path', 'url', 'pattern', 'command'];
function kvSummary(o: any): string | undefined {
  if (!o || typeof o !== 'object') return undefined;
  for (const k of SUMMARY_KEYS) {
    if (typeof o[k] === 'string' && o[k]) return o[k];
  }
  for (const v of Object.values(o)) {
    if (typeof v === 'string' && v) return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  }
  return undefined;
}

// Split a file path into a bold leaf filename + a dimmed, abbreviated parent dir
// (…/<last segment>/) so the row leads with the file, not the long absolute path.
// The full path stays available on hover via the row's title attribute.
function splitPath(path: string): { base: string; dir: string } {
  const clean = path.replace(/\/+$/, '');
  const cut = clean.lastIndexOf('/');
  if (cut < 0) return { base: clean, dir: '' };
  const segs = clean.slice(0, cut).split('/').filter(Boolean);
  return { base: clean.slice(cut + 1), dir: segs.length ? `…/${segs[segs.length - 1]}/` : '/' };
}


// Read's offset/limit → a compact line-range badge (e.g. L240–400) instead of an
// inline "(from 240, 160 lines)" tail on the path.
function lineMeta(offset?: number, limit?: number): string | undefined {
  if (!offset && !limit) return undefined;
  const start = offset ?? 0;
  return limit ? `L${start}–${start + limit}` : `L${start}+`;
}


// A tool_result's content is either a string, an array of content blocks
// (text/image/...), or an MCP CallToolResult wrapper whose `content` holds that array. Flatten it
// to displayable text. The wrapper matters for Codex: its app-server can pass the whole MCP result
// through, so an image is one level below the value the runner stores on the event.
// Exported so the background-process tray can flatten a Read-on-output result the same way.
export function resultText(content: any): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((b: any) => {
        if (typeof b === 'string') return b;
        if (b && b.type === 'text') return b.text ?? '';
        if (isResultImageBlock(b)) return ''; // rendered inline by resultImages()
        if (hasResultImage(b)) return resultText(b);
        return safeJson(b);
      })
      .filter((s) => s !== '')
      .join('\n');
  }
  if (isResultImageBlock(content)) return '';
  // Do not stringify an image-bearing MCP wrapper: that would put the base64 payload into a
  // <pre>, which is both unreadable and wide enough to stretch the transcript. Keep any text the
  // wrapper carries alongside the image, and let resultImages render the picture separately.
  if (hasResultImage(content)) {
    return resultWrapperValues(content)
      .map((value) => resultText(value))
      .filter((text) => text !== '')
      .join('\n');
  }
  return safeJson(content);
}

const RESULT_WRAPPER_KEYS = ['content', 'result', 'output', 'structuredContent'] as const;

function isResultImageBlock(value: any): boolean {
  return (
    !!value &&
    typeof value === 'object' &&
    (value.type === 'image' ||
      value.type === 'input_image' ||
      value.type === 'image_url' ||
      typeof value.image_url === 'string' ||
      typeof value.imageUrl === 'string' ||
      (value.image_url && typeof value.image_url === 'object'))
  );
}

function resultWrapperValues(content: any): any[] {
  if (!content || typeof content !== 'object' || Array.isArray(content)) return [];
  return RESULT_WRAPPER_KEYS.filter((key) => Object.prototype.hasOwnProperty.call(content, key)).map(
    (key) => content[key],
  );
}

/** Find image blocks in either Anthropic's direct array or an MCP result wrapper. */
function resultImageBlocks(content: any): any[] {
  const found: any[] = [];
  const seen = new Set<any>();
  const visit = (value: any, depth: number) => {
    if (value == null || depth > 4) return;
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
      return;
    }
    if (typeof value !== 'object' || seen.has(value)) return;
    seen.add(value);
    if (isResultImageBlock(value)) {
      found.push(value);
      return;
    }
    for (const nested of resultWrapperValues(value)) visit(nested, depth + 1);
  };
  visit(content, 0);
  return found;
}

// Whether a tool_result carries an image at all — including one the server emptied of its bytes
// because it was too big to ship inline (see the apiserver's MAX_IMAGE_PAYLOAD). The block outlives
// that clip, keeping its type and media_type, exactly so this stays true: a screenshot still opens
// its card on arrival, and the open card refetches the payload whole. MCP results may wrap the same
// block in `{ content: [...] }` (or `{ result: { content: [...] } }`), so inspect those wrappers too.
export function hasResultImage(content: any): boolean {
  return resultImageBlocks(content).length > 0;
}

// Inline images carried by a tool_result's content blocks — e.g. Read on a .png, or an
// MCP tool returning a screenshot. The base64 data is passed through verbatim from the
// runner, so render it as a data URL. A block whose data the server clipped yields nothing
// here until the untrimmed payload lands. A plain-text result yields [].
function resultImages(content: any): string[] {
  const urls: string[] = [];
  for (const block of resultImageBlocks(content)) {
    const source = block.source && typeof block.source === 'object' ? block.source : undefined;
    const data = source?.data ?? block.data;
    const mime = source?.media_type ?? source?.mimeType ?? block.media_type ?? block.mimeType;
    const imageUrl = block.image_url && typeof block.image_url === 'object' ? block.image_url.url : block.image_url;
    const directUrl = imageUrl ?? block.imageUrl ?? source?.url ?? block.url;
    if (typeof directUrl === 'string' && directUrl) {
      urls.push(directUrl);
    } else if (typeof data === 'string' && data && typeof mime === 'string' && mime) {
      urls.push(data.startsWith('data:') ? data : `data:${mime};base64,${data}`);
    }
  }
  return urls;
}
