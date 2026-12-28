import {
  PROJECT_LANDING_CANDIDATE_TERMINAL_STATES,
  type ApproveLandingCandidateBody,
  type DeclineOrCancelLandingCandidateBody,
  type HardGuardrailSpec,
  type LandingAuthority,
  type LandingPolicyChangePayload,
  type ProjectIntegrationView,
  type LandingCandidateOwnerActions,
  type ProjectLandingCandidateDto,
  type ProjectLandingCandidateState,
  type ProjectLandingPlanStepDto,
  type ProjectLandingPolicyDto,
  type ProjectLandingsResponse,
  type ProjectListActiveCandidate,
  type ProjectOpenItemRow,
  type SubmitLandingCandidateResponse,
  type UpdateProjectLandingPolicyBody,
} from '@orbit/shared';
import { t as englishT, type createTranslator } from '@orbit/shared';
import { api } from '../api';
import { elapsedLabel } from './projectAttention';
import { DEFAULT_MAIN_BRANCH, mainBranchName } from './projectStart';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Agent-First Landing UI copy constants, query helpers, and pure view derivations
 * (docs/design/agent-first-landing.md §11.1–11.4).
 *
 * Canonical English copy source of truth: OrbitKit (`LandingCopyParityTests.swift`)
 * and Android (`LandingSessionCopyParityTest.kt` / `LandingPolicyCopyParityTest.kt`)
 * pin these exact strings byte for byte.
 */

// ── Copy constants: Project Settings → LANDING (§11.1) ────────────────────────────────────────

export function landingPolicySettingsCopy(t: TranslateFn = englishT) {
  return {
    SECTION: t('projects.landingSettingsSection'),
    TARGET: t('projects.landingSettingsTarget'),
    TARGET_HINT: t('projects.landingSettingsTargetHint'),
    TRANSPORT_DIRECT_PR: t('projects.landingSettingsTransportDirectPr'),
    TRANSPORT_GITHUB_PR: t('projects.landingSettingsTransportGithubPr'),
    TRANSPORT_PUSH_AS_ME: t('projects.landingSettingsTransportPushAsMe'),
    INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingIntoBranch', { branch }),
    AUTHORITY_AUTOMATIC: t('projects.landingSettingsAuthorityAutomatic'),
    AUTHORITY_ASK_OWNER: t('projects.landingSettingsAuthorityAskOwner'),
    AUTHORITY_AUTOMATIC_HINT: t('projects.landingSettingsAuthorityAutomaticHint'),
    AUTHORITY_ASK_OWNER_HINT: t('projects.landingSettingsAuthorityAskOwnerHint'),
    POLICY_LABEL: t('projects.landingSettingsPolicyLabel'),
    YOUR_POLICY: t('projects.landingSettingsYourPolicy'),
    CONFIRMED_AT_START: t('projects.landingSettingsConfirmedAtStart'),
    UNCONFIRMED_DRAFT: t('projects.landingSettingsUnconfirmedDraft'),
    EDIT_POLICY: t('projects.landingSettingsEditPolicy'),
    DONE_EDITING: t('common.done'),
    POLICY_PLACEHOLDER: t('projects.landingSettingsPolicyPlaceholder'),
    POLICY_HINT: t('projects.landingSettingsPolicyHint'),
    HARD_GUARDRAILS: t('projects.landingSettingsHardGuardrails'),
    HARD_GUARDRAILS_HINT: t('projects.landingSettingsHardGuardrailsHint'),
    HARD_GUARDRAILS_NONE: t('common.none'),
    HARD_GUARDRAILS_COUNT: (count: number): string => t('projects.landingSettingsHardGuardrailsCount', { count }),
    GUARDRAIL_REQUIRE_PR: t('projects.landingSettingsGuardrailRequirePr'),
    GUARDRAIL_ADD_COMMAND: t('projects.landingSettingsGuardrailAddCommand'),
    GUARDRAIL_NAME_PLACEHOLDER: t('projects.landingSettingsGuardrailNamePlaceholder'),
    GUARDRAIL_COMMAND_PLACEHOLDER: t('projects.landingSettingsGuardrailCommandPlaceholder'),
    GUARDRAIL_REMOVE: t('projects.landingSettingsGuardrailRemove'),
    LEGACY_MERGE_CHECK_NOTE: t('projects.landingSettingsLegacyMergeCheckNote'),
  };
}
export const LANDING_POLICY_SETTINGS_COPY = landingPolicySettingsCopy();

// ── Copy constants: Project Start Card (§11.2, start-card-system.md §5) ───────────────────────

export function startLandingPolicyCopy(t: TranslateFn = englishT) {
  return {
    COMES_TO_YOU_POLICY: t('projects.landingStartComesToYouPolicy'),
    LANDS_INTO: t('projects.landingStartLandsInto'),
    INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingIntoBranch', { branch }),
    AUTHORITY_AUTOMATIC_VALUE: t('projects.landingStartAuthorityAutomaticValue'),
    AUTHORITY_ASK_OWNER_VALUE: t('projects.landingStartAuthorityAskOwnerValue'),
    LANDING_POLICY: t('projects.landingStartLandingPolicy'),
    POLICY_PROPOSED: t('projects.landingStartPolicyProposed'),
    POLICY_CUSTOM: t('projects.landingStartPolicyCustom'),
    POLICY_NONE: t('common.none'),
    GROUNDED_IN_WIKI: (count: number): string => t('projects.landingStartGroundedInWiki', { count }),
    POLICY_EDITOR_HINT: t('projects.landingStartPolicyEditorHint'),
    POLICY_PLACEHOLDER: t('projects.landingStartPolicyPlaceholder'),
    SEALS_LANDING_POLICY: t('projects.landingStartSealsLandingPolicy'),
  };
}
export const START_LANDING_POLICY_COPY = startLandingPolicyCopy();

/** Web only (not in the parity-locked table above): the Start card's action for a request whose
 *  runner sent no landing policy, so the owner can still write one and seal it at Start. */
export const startAddLandingPolicy = (t: TranslateFn = englishT): string => t('projects.landingStartAddPolicy');
export const START_ADD_LANDING_POLICY = startAddLandingPolicy();

// ── Copy constants: LANDING_POLICY_CHANGE owner request card (§9.3, §11.1) ────────────────────

export function landingPolicyChangeCopy(t: TranslateFn = englishT) {
  return {
    TAG: t('sessions.ownerRequestTagLandingPolicy'),
    PRIMARY: t('projects.landingChangePrimary'),
    DECLINE: t('projects.landingChangeDecline'),
    KEEP: t('projects.landingChangeKeep'),
    CHAT: t('projects.landingChangeChat'),
    DECLINE_PLACEHOLDER: t('projects.landingChangeDeclinePlaceholder'),
    PROPOSED_POLICY: t('projects.landingChangeProposedPolicy'),
    VIEW_CHANGES: t('projects.landingChangeViewChanges'),
    VIEW_PROPOSED: t('projects.landingChangeViewProposed'),
    VIEW_PREVIOUS: t('projects.landingChangeViewPrevious'),
    TEXT_UNCHANGED: t('projects.landingChangeTextUnchanged'),
    REASON_LEAD: t('projects.landingChangeReasonLead'),
    PROPOSED_AUTHORITY: t('projects.landingChangeProposedAuthority'),
    PROPOSED_GUARDRAILS: t('projects.landingChangeProposedGuardrails'),
    NO_PREVIOUS_POLICY: t('projects.landingChangeNoPreviousPolicy'),
    FOOT: t('projects.landingChangeFoot'),
    STALE: t('projects.landingChangeStale'),
    APPLIED: t('projects.landingChangeApplied'),
    DECLINED: t('projects.landingChangeDeclined'),
    SHOW_MORE: t('projects.landingChangeShowMore'),
    SHOW_LESS: t('common.showLess'),
  };
}
export const LANDING_POLICY_CHANGE_COPY = landingPolicyChangeCopy();

/**
 * Whether the card folds a text under Show more, so its buttons stay near its title on a phone. Decided from the
 * text, never a measured height; the same thresholds as the Mac/iOS and Android cards. The Changes view never
 * folds: its marked stretch is what the owner approves (docs/mocks/landing-policy-diff).
 */
function foldsText(text: string, lines: number, characters: number): boolean {
  return text.length > characters || text.split('\n').length > lines;
}
export const landingPolicyTextFolds = (text: string): boolean => foldsText(text, 6, 320);
export const landingPolicyReasonFolds = (text: string): boolean => foldsText(text, 4, 240);

// ── Copy constants: Inline Live Landing Card & Landings Window Receipts (§11.3–11.4) ──────────

export function inlineLandingCopy(t: TranslateFn = englishT) {
  return {
    TOOL_LABEL: 'landing_submit_candidate',
    EXPAND: t('projects.landingCardExpand'),
    COLLAPSE: t('projects.landingCardCollapse'),
    TRANSCRIPT: t('projects.landingCardTranscript'),
    LOG: t('projects.landingCardLog'),
    WATCH: t('projects.landingCardWatch'),
    REPORT: t('projects.landingCardReport'),
    NOTES: t('projects.landingCardNotes'),
    SCREENSHOT: t('projects.landingCardScreenshot'),
    PR: t('projects.landingCardPr'),
    VIEW_DIFF: t('projects.landingCardViewDiff'),
    OPEN_TASK_SESSION: t('projects.landingCardOpenTaskSession'),
    CANCEL: t('common.cancel'),
    DETAILS: t('projects.landingCardDetails'),
    LANDING_DETAILS: t('projects.landingCardLandingDetails'),
    MORE_RUNNING: (n: number): string => t('projects.landingCardMoreRunning', { count: String(n) }),
    CANCEL_LANDING: t('projects.landingCardCancelLanding'),
    NOT_NOW: t('projects.landingCardNotNow'),
    MERGE_INTO: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingCardMergeInto', { branch }),
    LANDING_INTO: (branch: string, taskCount: number, batched: boolean): string =>
      t(batched && taskCount > 1 ? 'projects.landingCardLandingIntoBatched' : 'projects.landingCardLandingInto', { branch, count: taskCount }),
    LANDED_INTO: (branch: string, taskCount: number, sha7?: string | null): string =>
      sha7
        ? t('projects.landingCardLandedIntoSha', { branch, sha: sha7, count: taskCount })
        : t('projects.landingCardLandedInto', { branch, count: taskCount }),
    READY_TO_MERGE: (branch: string, taskCount: number): string =>
      t('projects.landingCardReadyToMerge', { branch, count: taskCount }),
    READY_FOR_APPROVAL: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingCardReadyForApproval', { branch }),
    LANDING_BLOCKED: t('projects.landingCardLandingBlocked'),
    LANDING_BLOCKED_AGENT: t('projects.landingCardLandingBlockedAgent'),
    LANDING_BLOCKED_SHELL: t('projects.landingCardLandingBlockedShell'),
    LANDING_BLOCKED_CONFLICT: t('projects.landingCardLandingBlockedConflict'),
    LANDING_BLOCKED_SANDBOX: t('projects.landingCardLandingBlockedSandbox'),
    AWAITING_APPROVAL: t('projects.landingCardAwaitingApproval'),
    GATE_PASSED: t('projects.landingCardGatePassed'),
    HIGH_RISK_DIFF: t('projects.landingCardHighRiskDiff'),
    WIKI_TRAP_MATCHED: t('projects.landingCardWikiTrapMatched'),
    FIXING_IN_AUTHOR: t('projects.landingCardFixingInAuthor'),
    POLICY_AGENT_INDEPENDENT: t('projects.landingCardPolicyAgentIndependent'),
    POLICY_AGENT_TURN1: t('projects.landingCardPolicyAgentTurn1'),
    POLICY_AGENT_TURN2: t('projects.landingCardPolicyAgentTurn2'),
    POLICY_AGENT_ESCALATED: t('projects.landingCardPolicyAgentEscalated'),
    INTENTIONALLY_SKIPPED: t('projects.landingCardIntentionallySkipped'),
    SMART_CATCH_UP: t('projects.landingCardSmartCatchUp'),
    NO_ACTIVE_JOB: t('projects.landingCardNoActiveJob'),
    VERIFICATION_PENDING: t('projects.landingCardVerificationPending'),
    AWAITING_JOB_RESULT: t('projects.landingCardAwaitingJobResult'),
    LIVENESS_HEALTHY_FULL: t('projects.landingCardLivenessHealthyFull'),
    LIVENESS_HEALTHY: t('projects.landingCardLivenessHealthy'),
    QUIET_BADGE: t('projects.landingCardQuietBadge'),
    QUIET_FOR: (minutes: number): string => t('projects.landingCardQuietFor', { minutes: String(Math.max(1, minutes)) }),
    VERIFIED_TREE: (sha7: string): string => t('projects.landingCardVerifiedTree', { sha: sha7 }),
    VERIFIED_EQUALS_LANDED: (treeSha7: string, landedTreeSha7: string): string =>
      t('projects.landingCardVerifiedEqualsLanded', { tree: treeSha7, landed: landedTreeSha7 }),
    ALL_CHECKS_VERIFIED: (count: number, sha7: string): string =>
      t('projects.landingCardAllChecksVerified', { count, sha: sha7 }),
    NOTHING_PUSHED: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingCardNothingPushed', { branch }),
    SHELL_BADGE: t('projects.landingCardShellBadge'),
    AGENT_BADGE: t('projects.landingCardAgentBadge'),
    GITHUB_BADGE: t('projects.landingCardGithubBadge'),
    REUSED_BADGE: t('projects.landingCardReusedBadge'),
    FAST_CARRIED_BADGE: t('projects.landingCardFastCarriedBadge'),
    QUEUED_TO_LAND: t('projects.landingCardQueuedToLand'),
    QUEUED_TO_LAND_POS: (pos?: number | null, priority?: boolean): string =>
      pos != null && pos > 0
        ? t(priority ? 'projects.landingCardQueuedToLandPriorityPos' : 'projects.landingCardQueuedToLandPos', { position: String(pos) })
        : t('projects.landingCardQueuedToLand'),
    APPROVED_QUEUED_POS: (pos?: number | null): string =>
      pos != null && pos > 0
        ? t('projects.landingCardApprovedQueuedPos', { position: String(pos) })
        : t('projects.landingCardApprovedQueued'),
    QUEUED_WAITING_SUBTITLE: (branch: string = DEFAULT_MAIN_BRANCH): string =>
      t('projects.landingCardQueuedWaitingSubtitle', { branch }),
    APPROVED_QUEUED_SUBTITLE: (branch: string = DEFAULT_MAIN_BRANCH): string =>
      t('projects.landingCardApprovedQueuedSubtitle', { branch }),
    QUEUED_PRIORITY_SUBTITLE: (branch: string = DEFAULT_MAIN_BRANCH): string =>
      t('projects.landingCardQueuedPrioritySubtitle', { branch }),
    FAST_CARRIED_ONTO: (branch: string = DEFAULT_MAIN_BRANCH, fromBase7?: string | null, toBase7?: string | null): string =>
      fromBase7 && toBase7
        ? t('projects.landingCardFastCarriedOntoRebased', { branch, from: fromBase7, to: toBase7 })
        : t('projects.landingCardFastCarriedOnto', { branch }),
    FAST_CARRIED_RATIONALE: t('projects.landingCardFastCarriedRationale'),
    FAST_CARRIED_STEP_DETAIL: (origBase7: string): string =>
      t('projects.landingCardFastCarriedStepDetail', { sha: origBase7 }),
    APPROVAL_CARRIED: (digest8?: string | null): string =>
      digest8
        ? t('projects.landingCardApprovalCarriedDigest', { digest: digest8 })
        : t('projects.landingCardApprovalCarried'),
    SANDBOX_BADGE: t('projects.landingCardSandboxBadge'),
    SANDBOX_CPU: (cpu: number): string => t('projects.landingCardSandboxCpu', { count: String(cpu) }),
    SANDBOX_TITLE_DEFAULT: t('projects.landingCardSandboxTitleDefault'),
    SANDBOX_TITLE: (detail: string): string => t('projects.landingCardSandboxTitle', { detail }),
    VERIFIER_LIVE: t('projects.landingCardVerifierLive'),
    STAGES: {
      PREPARE: t('projects.landingCardPrepare'),
      PLAN: t('projects.landingCardPlan'),
      VERIFY: t('projects.landingCardVerify'),
      JUDGE: t('projects.landingCardJudge'),
      LAND: t('projects.landingCardLand'),
      APPROVE: t('projects.landingCardApprove'),
    },
  };
}
export const INLINE_LANDING_COPY = inlineLandingCopy();

/**
 * The landing card's words for a NEEDS_OWNER review and a decline (board
 * `docs/mocks/landing-card-needs-owner`, frames C–G; owner picks 2026-12-12). Kept apart from
 * `INLINE_LANDING_COPY`; `landingPolicy.parity.test.ts` locks every literal across OrbitKit and Android,
 * which port these states with their own boards (`docs/mocks/landing-card-needs-owner-native`).
 */
export function ownerReviewLandingCopy(t: TranslateFn = englishT) {
  return {
    COORDINATOR_SORTING: t('projects.landingReviewCoordinatorSorting'),
    COORDINATOR_HANDLING: t('projects.landingReviewCoordinatorHandling'),
    WHY_IT_STOPPED: t('projects.landingReviewWhyItStopped'),
    COORDINATOR: t('projects.landingReviewCoordinator'),
    COORDINATOR_WORKING: t('projects.landingReviewCoordinatorWorking'),
    OPEN_CONVERSATION: t('projects.landingReviewOpenConversation'),
    NOTHING_TO_DO_YET: t('projects.landingReviewNothingToDoYet'),
    DECIDE_MYSELF: t('projects.landingReviewDecideMyself'),
    NEEDS_A_DECISION: t('projects.landingReviewNeedsADecision'),
    WAITS_FOR_CHECK_ABOVE: t('projects.landingReviewWaitsForCheckAbove'),
    NO_RESULT: t('projects.landingReviewNoResult'),
    NO_RESULT_YET: t('projects.landingReviewNoResultYet'),
    NO_RESULT_COORDINATOR_HANDLES: t('projects.landingReviewNoResultCoordinatorHandles'),
    VERIFIER_NOTE: t('projects.landingReviewVerifierNote'),
    SHELL_CHECKS_PASSED: (count: number): string => t('projects.landingReviewShellChecksPassed', { count }),
    SHOW: t('projects.landingReviewShow'),
    HIDE: t('projects.landingReviewHide'),
    REVIEWER_PLAN_AND_SIGN_OFF: t('projects.landingReviewReviewerPlanAndSignOff'),
    ONE_QUESTION_BEFORE_LANDING: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingReviewOneQuestionBeforeLanding', { branch }),
    NEEDS_YOU: t('common.needsYou'),
    COORDINATOR_ASKS: t('projects.landingReviewCoordinatorAsks'),
    RECOMMENDED: t('projects.landingReviewRecommended'),
    APPLIES_TO_TREE: (sha7: string): string => t('projects.landingReviewAppliesToTree', { sha: sha7 }),
    ANSWER: t('projects.landingReviewAnswer'),
    YOUR_ANSWER_STAGE: t('projects.landingReviewYourAnswerStage'),
    YOUR_DECISION_STAGE: t('projects.landingReviewYourDecisionStage'),
    UNTRUSTED_TITLE: t('projects.landingReviewUntrustedTitle'),
    UNTRUSTED_LEAD: t('projects.landingReviewUntrustedLead'),
    UNTRUSTED_TAIL: t('projects.landingReviewUntrustedTail'),
    DECLINE_ELLIPSIS: t('projects.landingReviewDeclineEllipsis'),
    DECLINE_TITLE: t('projects.landingReviewDeclineTitle'),
    DECLINE_LEAD: (branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingReviewDeclineLead', { branch }),
    DECLINE_NEEDS_CHANGES: t('projects.landingReviewDeclineNeedsChanges'),
    DECLINE_NEEDS_CHANGES_HINT: t('projects.landingReviewDeclineNeedsChangesHint'),
    DECLINE_DO_NOT_LAND: t('projects.landingReviewDeclineDoNotLand'),
    DECLINE_DO_NOT_LAND_HINT: t('projects.landingReviewDeclineDoNotLandHint'),
    DECLINE_NOTE: t('projects.landingReviewDeclineNote'),
    DECLINE: t('projects.landingReviewDecline'),
    YOU_DECLINED: t('projects.landingReviewYouDeclined'),
    DECLINED: t('projects.landingReviewDeclined'),
    COORDINATOR_STOPPED: t('projects.landingReviewCoordinatorStopped'),
    COORDINATOR_STOPPED_TAIL: t('projects.landingReviewCoordinatorStoppedTail'),
    COORDINATOR_REVISING: t('projects.landingReviewCoordinatorRevising'),
    COORDINATOR_REVISING_TAIL: t('projects.landingReviewCoordinatorRevisingTail'),
    NEW_LANDING: t('projects.landingReviewNewLanding'),
    COORDINATOR_NOTIFIED: t('projects.landingReviewCoordinatorNotified'),
    COORDINATOR_NOTIFIED_TAIL: t('projects.landingReviewCoordinatorNotifiedTail'),
    SHOW_CHECKS: t('projects.landingReviewShowChecks'),
    HIDE_CHECKS: t('projects.landingReviewHideChecks'),
    TREE_NOTHING_PUSHED: (sha7: string, branch: string = DEFAULT_MAIN_BRANCH): string => t('projects.landingReviewTreeNothingPushed', { sha: sha7, branch }),
    // docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first).
    WHAT_CHANGES_FOR_YOU: t('projects.landingReviewWhatChangesForYou'),
    ON_MAIN_BADGE: t('projects.landingReviewOnMainBadge'),
    ALREADY_FAILING_ON_MAIN: t('projects.landingReviewAlreadyFailingOnMain'),
    FAILS_SAME_ON_MAIN: (sha7: string | null, detail: string | null): string => {
      if (sha7) {
        return detail
          ? t('projects.landingReviewFailsSameOnMainShaDetail', { sha: sha7, detail })
          : t('projects.landingReviewFailsSameOnMainSha', { sha: sha7 });
      }
      return detail ? t('projects.landingReviewFailsSameOnMainDetail', { detail }) : t('projects.landingReviewFailsSameOnMain');
    },
    CHECKING_MAIN: (exitCode: number | null): string =>
      exitCode != null ? t('projects.landingReviewCheckingMainExit', { code: String(exitCode) }) : t('projects.landingReviewCheckingMain'),
    CHECKS_DONE: (count: number, sha7: string): string => t('projects.landingReviewChecksDone', { count, sha: sha7 }),
    ALREADY_ON_MAIN: (count: number): string => t('projects.landingReviewAlreadyOnMain', { count: String(count) }),
    CHECKS_DIDNT_RUN: (count: number): string => t('projects.landingReviewChecksDidntRun', { count }),
    CANT_MERGE_YET: t('projects.landingReviewCantMergeYet'),
    DIDNT_RUN: t('projects.landingReviewDidntRun'),
    DIDNT_RUN_YET: t('projects.landingReviewDidntRunYet'),
    LET_AGENTS_CONTINUE: t('projects.landingReviewLetAgentsContinue'),
    AGENTS_FIXING_TITLE: t('projects.landingReviewAgentsFixingTitle'),
    AGENTS_FIXING: t('projects.landingReviewAgentsFixing'),
    AGENTS: t('projects.landingReviewAgents'),
    AGENTS_FIXING_LINE: (stepName: string | null, toRun: number): string =>
      [
        stepName ? t('projects.landingReviewFixingStep', { step: stepName }) : t('projects.landingReviewFixingChecks'),
        toRun > 0 ? t('projects.landingReviewStillToRun', { count: toRun }) : null,
      ].filter(Boolean).join(' · '),
    NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU: t('projects.landingReviewNothingForYouNotInNeedsYou'),
    // design §3.6 / §10: a queued approval, a landing that moved on, and a step the reviewer replaced.
    APPROVED: t('projects.landingReviewApproved'),
    APPROVED_WAITS_FOR_LINE: t('projects.landingReviewApprovedWaitsForLine'),
    MOVED_ON: t('projects.landingReviewMovedOn'),
    MOVED_ON_LINE: t('projects.landingReviewMovedOnLine'),
    NEWER_LANDING: t('projects.landingReviewNewerLanding'),
    REPLACED_BY_REVIEWER: t('projects.landingReviewReplacedByReviewer'),
    REPLACED_BY_STEP: (stepName: string): string => t('projects.landingReviewReplacedByStep', { step: stepName }),
  };
}
export const OWNER_REVIEW_LANDING_COPY = ownerReviewLandingCopy();

// ── Pure helpers ──────────────────────────────────────────────────────────────────────────────

/**
 * The Sandbox badge on a SHELL step that runs in its own Orbit sandbox (agent-first-landing.md §6.4.1): `detail` is the
 * system when it is not Linux, the custom image's last path segment and a set CPU (null for the default image), `title` the full reference.
 */
export function shellStepSandboxBadge(
  step: ProjectLandingPlanStepDto,
  t: TranslateFn = englishT,
): { detail: string | null; title: string } | null {
  const sandbox = step.spec.kind === 'SHELL' ? step.spec.sandbox : undefined;
  if (!sandbox) return null;
  const copy = inlineLandingCopy(t);
  const cpu = sandbox.cpu != null ? copy.SANDBOX_CPU(sandbox.cpu) : null;
  const system = sandbox.kind ? { macos: 'macOS', windows: 'Windows' }[sandbox.kind] : null;
  const shortImage = sandbox.image ? sandbox.image.split('/').pop() ?? sandbox.image : null;
  const detail = [system, shortImage, cpu].filter(Boolean).join(' · ') || null;
  const full = [system, sandbox.image, cpu].filter(Boolean).join(' · ');
  return {
    detail,
    title: full ? copy.SANDBOX_TITLE(full) : copy.SANDBOX_TITLE_DEFAULT,
  };
}

const TERMINAL_CANDIDATE_STATES: ReadonlySet<string> = new Set(PROJECT_LANDING_CANDIDATE_TERMINAL_STATES);

export function isCandidateTerminal(state: ProjectLandingCandidateState): boolean {
  return TERMINAL_CANDIDATE_STATES.has(state);
}

/** True when a candidate is actively progressing through a pipeline stage (not terminal and not awaiting owner). */
export function isCandidateMoving(state: ProjectLandingCandidateState): boolean {
  return !TERMINAL_CANDIDATE_STATES.has(state) && state !== 'AWAITING_OWNER';
}

/**
 * Compact stage summary for `ProjectIntegrationLine` when an Agent-First candidate is in a moving state
 * (e.g. "Landing candidate · Verifying (1/2) · 3m" or "Landing candidate · No progress for 16m").
 */
export function activeCandidateStageSummary(
  candidate: ProjectListActiveCandidate,
  now: number,
  prNumber?: number | null,
  t: TranslateFn = englishT,
): { text: string; quiet: boolean } | null {
  if (!isCandidateMoving(candidate.state)) return null;
  if (candidate.quiet) {
    const minutes = candidate.quietSeconds != null && Number.isFinite(candidate.quietSeconds)
      ? Math.max(1, Math.floor(candidate.quietSeconds / 60))
      : Math.max(1, Math.floor((now - Date.parse(candidate.startedAt)) / 60_000) || 1);
    return { text: t('projects.landingCandidateNoProgress', { minutes: String(minutes) }), quiet: true };
  }
  const elapsed = elapsedLabel(candidate.startedAt, now, t);
  let stage: string;
  switch (candidate.state) {
    case 'PREPARING':
      stage = t('projects.landingStatePreparing');
      break;
    case 'PLANNING':
      stage = t('projects.landingStatePlanning');
      break;
    case 'VERIFYING':
      stage = candidate.stepProgress && candidate.stepProgress.total > 0
        ? t('projects.landingStateVerifyingCount', {
          done: String(candidate.stepProgress.completed), total: String(candidate.stepProgress.total),
        })
        : t('projects.landingStateVerifying');
      break;
    case 'JUDGING':
      stage = t('projects.landingStateReviewingResults');
      break;
    case 'QUEUED_TO_LAND':
      stage = candidate.queuePosition != null && candidate.queuePosition > 0
        ? t('projects.landingCardQueuedToLandPos', { position: String(candidate.queuePosition) })
        : t('projects.landingCardQueuedToLand');
      break;
    case 'LANDING':
      stage = t('projects.landingStateLanding');
      break;
    case 'PULL_REQUEST':
      stage = prNumber != null ? t('projects.landingStateAwaitingPrNumber', { number: String(prNumber) }) : t('projects.landingStateAwaitingPr');
      break;
    default:
      return null;
  }
  return {
    text: [t('projects.landingCandidate'), stage, elapsed].filter(Boolean).join(' · '),
    quiet: false,
  };
}

/**
 * Resolves the candidate an inline card anchored on `candidateId` should display:
 * follows Smart Catch-Up `latestInLineage` when C1 is superseded by a catch-up descendant C2
 * instead of freezing on `SUPERSEDED`.
 */
export function resolveLineageCandidate(
  data: ProjectLandingsResponse | null | undefined,
): ProjectLandingCandidateDto | null {
  if (!data) return null;
  if (data.latestInLineage) return data.latestInLineage;
  return data.candidates?.[0] ?? null;
}

/** True when a project has an Agent-First landing policy row (sealed or drafted). */
export function isAgentFirstLandingPolicy(
  policy: ProjectLandingPolicyDto | null | undefined,
): policy is ProjectLandingPolicyDto {
  return policy != null && (policy.confirmedAt !== null || policy.id !== null);
}

/** Transport chip drawn next to Target in Project Settings → LANDING (§11.1). */
export function landingTransportLabel(
  policy: Pick<ProjectLandingPolicyDto, 'hardGuardrails'>,
  integration: Pick<ProjectIntegrationView, 'deliveryMode'> | null | undefined,
  t: TranslateFn = englishT,
): string {
  const copy = landingPolicySettingsCopy(t);
  if (policy.hardGuardrails.some((g) => g.kind === 'REQUIRE_GITHUB_PR')) {
    return copy.TRANSPORT_GITHUB_PR;
  }
  if (integration?.deliveryMode === 'AGENT_PUSH') {
    return copy.TRANSPORT_PUSH_AS_ME;
  }
  return copy.TRANSPORT_DIRECT_PR;
}

export function formatDurationSeconds(seconds: number, t: TranslateFn = englishT): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return t('sessions.ownerRequestSpanSeconds', { count: String(safe) });
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return secs === 0
    ? t('sessions.ownerRequestSpanMinutes', { count: String(mins) })
    : t('sessions.transcriptSpanMinutesSeconds', { minutes: String(mins), seconds: String(secs) });
}

export function stepDurationLabel(
  step: Pick<ProjectLandingPlanStepDto, 'startedAt' | 'finishedAt'>,
  now: number,
  t: TranslateFn = englishT,
): string | null {
  if (!step.startedAt) return null;
  const start = Date.parse(step.startedAt);
  if (!Number.isFinite(start)) return null;
  const end = step.finishedAt ? Date.parse(step.finishedAt) : now;
  if (!Number.isFinite(end)) return null;
  return formatDurationSeconds((end - start) / 1000, t);
}

export function candidateDurationLabel(
  candidate: Pick<ProjectLandingCandidateDto, 'createdAt' | 'settledAt'>,
  now: number,
  t: TranslateFn = englishT,
): string | null {
  const start = Date.parse(candidate.createdAt);
  if (!Number.isFinite(start)) return null;
  const end = candidate.settledAt ? Date.parse(candidate.settledAt) : now;
  if (!Number.isFinite(end)) return null;
  return formatDurationSeconds((end - start) / 1000, t);
}

export function quietMinutes(quietSeconds: number | null | undefined): number {
  return quietSeconds != null && quietSeconds > 0 ? Math.max(1, Math.round(quietSeconds / 60)) : 15;
}

export function quietLivenessLabel(quietSeconds: number | null | undefined, t: TranslateFn = englishT): string {
  return inlineLandingCopy(t).QUIET_FOR(quietMinutes(quietSeconds));
}

export function shortSha(sha: string | null | undefined): string | null {
  if (!sha) return null;
  const trimmed = sha.trim();
  return trimmed.length >= 7 ? trimmed.slice(0, 7) : trimmed || null;
}

/** `decision` is the amber ◆ of a step or stage that needs a person's judgment, never a failure;
 *  `decision-urgent` is the red one of untrusted content the owner has to review themselves (frame E). */
export type StagePillState = 'done' | 'active' | 'pending' | 'failed' | 'awaiting' | 'decision' | 'decision-urgent';

export interface CandidateStagePill {
  key: 'prepare' | 'plan' | 'verify' | 'judge' | 'land';
  label: string;
  state: StagePillState;
}

/**
 * Who an `AWAITING_OWNER` candidate is in front of, as the card draws it (boards
 * `docs/mocks/landing-card-needs-owner` and `docs/mocks/landing-agent-first`):
 *
 *   * `coordinator` (C) — the server's `reviewHolder` is COORDINATOR and it has asked nothing yet;
 *   * `question` (D) — the coordinator holds it and a question bound to it (`landingApproval`) is open;
 *   * `untrusted` (E1/E2) — the owner holds it because the gate saw untrusted content (`PROMPT_INJECTION`);
 *     `ownerActions.clearInjection` tells E2 (checks unfinished, no Merge) from E1;
 *   * `decision` (N1) — the owner holds a mergeable candidate: a NEEDS_OWNER verdict for any other
 *     reason, or a PASS that carries a brief for the owner ("What changes for you");
 *   * null — anything else, including a PASS with no brief that waits on the owner's approval as before.
 */
export type OwnerReviewMode = 'coordinator' | 'question' | 'untrusted' | 'decision';

/** What an older server's missing `ownerActions` reads as on a waiting candidate (design §8.3). */
const LEGACY_OWNER_ACTIONS: LandingCandidateOwnerActions = { merge: true, decline: true, clearInjection: false };

/** The buttons the owner may press on this candidate, as the server computed them; null when none. */
export function candidateOwnerActions(candidate: ProjectLandingCandidateDto): LandingCandidateOwnerActions | null {
  if (candidate.state !== 'AWAITING_OWNER') return null;
  const actions = candidate.ownerActions === undefined ? LEGACY_OWNER_ACTIONS : candidate.ownerActions;
  // An approval already queued behind the landing ahead (§3.6) is not pressed twice.
  return actions && candidate.approvalQueued ? { ...actions, merge: false } : actions;
}

/** A landing that a newer one took over (superseded, or re-gated under a new policy revision): "This landing moved on". */
export function isLandingMovedOn(candidate: Pick<ProjectLandingCandidateDto, 'state'>): boolean {
  return candidate.state === 'SUPERSEDED';
}

/**
 * The steps the reviewer replaced (`AMENDED`), each with the name of the step that replaced it; null
 * when the amendment dropped it. They stay in the reviewer's fold as history and are never counted.
 */
export function amendedPlanSteps(
  candidate: ProjectLandingCandidateDto,
): Array<{ step: ProjectLandingPlanStepDto; replacedBy: string | null }> {
  const all = candidate.plan?.steps ?? [];
  const byId = new Map(all.map((s) => [s.id, s]));
  const fromAmendments = new Map<string, string | null>();
  for (const round of candidate.plan?.amendments ?? []) {
    for (const r of round.replaced) fromAmendments.set(r.stepId, r.byStepId);
  }
  return all
    .filter((s) => s.status === 'AMENDED')
    .map((step) => {
      const byStepId = step.amendedByStepId ?? fromAmendments.get(step.id) ?? null;
      return { step, replacedBy: byStepId ? (byId.get(byStepId)?.name ?? null) : null };
    });
}

/** "What changes for you": the reviewer's brief for the owner, falling back to the plan's owner note. */
export function candidateOwnerBrief(candidate: ProjectLandingCandidateDto): string | null {
  return candidate.ownerBrief?.trim() || candidate.plan?.requiresOwnerNote?.trim() || null;
}

/** Frame F: agents are fixing a check before this can land (`FAILED` with `VERIFICATION_INCOMPLETE`). */
export function isAgentsFixing(candidate: Pick<ProjectLandingCandidateDto, 'state' | 'failureCode'>): boolean {
  return candidate.state === 'FAILED' && candidate.failureCode === 'VERIFICATION_INCOMPLETE';
}

/** The plan's current steps: an `AMENDED` step was replaced by the reviewer and is history only. */
export function currentPlanSteps(candidate: ProjectLandingCandidateDto): ProjectLandingPlanStepDto[] {
  return (candidate.plan?.steps ?? []).filter((s) => s.status !== 'AMENDED');
}

/** A step that never ran: skipped behind a red, still pending, or cancelled. */
export function stepNeverRan(step: Pick<ProjectLandingPlanStepDto, 'status'>): boolean {
  return step.status === 'SKIPPED_UPSTREAM_FAIL' || step.status === 'PENDING' || step.status === 'CANCELLED';
}

export function ownerReviewMode(
  candidate: ProjectLandingCandidateDto,
  boundQuestion: ProjectOpenItemRow | null,
): OwnerReviewMode | null {
  if (candidate.state !== 'AWAITING_OWNER') return null;
  if (candidate.reviewHolder === 'COORDINATOR') return boundQuestion ? 'question' : 'coordinator';
  if (candidate.needsOwnerReason === 'PROMPT_INJECTION') return 'untrusted';
  // A queued approval keeps its decision frame: the card then says it lands after the landing ahead.
  if (!candidateOwnerActions(candidate)?.merge && !candidate.approvalQueued) return null;
  if (candidate.gateVerdict === 'NEEDS_OWNER') return 'decision';
  if (candidate.gateVerdict === 'PASS' && candidateOwnerBrief(candidate)) return 'decision';
  return null;
}

/** The open coordinator question bound to this candidate (`landingApproval.candidateId`), if any. */
export function boundLandingQuestion(
  rows: readonly ProjectOpenItemRow[] | null | undefined,
  candidateId: string,
): ProjectOpenItemRow | null {
  return (rows ?? []).find((row) =>
    row.kind === 'COORDINATOR_QUESTION'
    && row.question != null
    && row.landingApproval?.candidateId === candidateId) ?? null;
}

/** A step that stopped for a person's judgment rather than failing: drawn amber, never red. */
export function stepNeedsDecision(step: Pick<ProjectLandingPlanStepDto, 'status'>): boolean {
  return step.status === 'NEEDS_OWNER' || step.status === 'INCONCLUSIVE';
}

/**
 * An agent check the verifier left without a result: it reported NEEDS_OWNER (for instance because it
 * could not run the step — a tool it lacks, a machine it cannot reach) or settled INCONCLUSIVE. The server
 * records no separate "could not run" status; both read as "no result" here.
 */
export function stepLeftWithoutResult(step: Pick<ProjectLandingPlanStepDto, 'kind' | 'status'>): boolean {
  return step.kind === 'AGENT_CHECK' && stepNeedsDecision(step);
}

/** A step that never ran because one before it stopped: "Waits for the check above". */
export function stepWaitsUpstream(step: Pick<ProjectLandingPlanStepDto, 'status'>): boolean {
  return step.status === 'SKIPPED_UPSTREAM_FAIL';
}

/**
 * The stage strip of a NEEDS_OWNER candidate in one of the owner-review modes: Judge is the amber ◆
 * that stopped it, and the last stage says what it waits on — nothing yet (C), your answer (D), or
 * your decision (E, red for untrusted content).
 */
export function ownerReviewStagePills(
  candidate: ProjectLandingCandidateDto,
  mode: OwnerReviewMode,
  t: TranslateFn = englishT,
): CandidateStagePill[] {
  const stages = inlineLandingCopy(t).STAGES;
  const review = ownerReviewLandingCopy(t);
  const pills = candidateStagePills(candidate, t);
  // A signed PASS that waits on the owner's approval (N1) keeps "✓ Judge PASS → ◆ Approve".
  if (mode === 'decision' && candidate.gateVerdict === 'PASS') return pills;
  return pills.map((pill) => {
    if (pill.key === 'judge') return { ...pill, label: stages.JUDGE, state: 'decision' };
    if (pill.key !== 'land') return pill;
    if (candidate.approvalQueued) return { ...pill, label: stages.LAND, state: 'pending' };
    switch (mode) {
      case 'coordinator':
        return { ...pill, label: stages.LAND, state: 'pending' };
      case 'question':
        return { ...pill, label: review.YOUR_ANSWER_STAGE, state: 'decision' };
      case 'untrusted':
        return { ...pill, label: review.YOUR_DECISION_STAGE, state: 'decision-urgent' };
      case 'decision':
        return { ...pill, label: review.YOUR_DECISION_STAGE, state: 'decision' };
    }
  });
}

/** Copy of the conversation's compact landing card (board docs/mocks/landing-card-compact-popup) that only the
 *  cards with a coordinator question carry, so it stays outside the INLINE_LANDING_COPY lock; the owner-review
 *  lock checks it across Web, OrbitKit and Android. */
export function compactLandingCopy(t: TranslateFn = englishT) {
  return {
    ANSWER: t('projects.landingReviewAnswer'),
    /** The compact card's quiet badge (board landing-card-compact-popup, H3). */
    QUIET_NO_OUTPUT: (minutes: number): string => t('projects.landingCompactQuietNoOutput', { minutes: String(Math.max(1, minutes)) }),
  };
}
export const COMPACT_LANDING_COPY = compactLandingCopy();

/** 5-stage progress strip for `InlineLandingCard` (§11.3): Prepare → Plan → Verify → Judge → Land/Approve. */
export function candidateStagePills(candidate: ProjectLandingCandidateDto, t: TranslateFn = englishT): CandidateStagePill[] {
  const stages = inlineLandingCopy(t).STAGES;
  const steps = currentPlanSteps(candidate);
  const totalSteps = steps.length;
  const doneSteps = steps.filter((s) =>
    s.status === 'PASSED' || s.status === 'REUSED' || s.status === 'FAST_CARRIED' || s.status === 'PREEXISTING').length;
  const verifyLabel = totalSteps > 0
    ? `${stages.VERIFY} ${doneSteps}/${totalSteps}`
    : stages.VERIFY;
  const judgeLabel = candidate.gateVerdict
    ? `${stages.JUDGE} ${candidate.gateVerdict}`
    : stages.JUDGE;
  const finalLabel = candidate.state === 'AWAITING_OWNER'
    ? stages.APPROVE
    : stages.LAND;

  switch (candidate.state) {
    case 'PREPARING':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'active' },
        { key: 'plan', label: stages.PLAN, state: 'pending' },
        { key: 'verify', label: verifyLabel, state: 'pending' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'CONFLICT':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'failed' },
        { key: 'plan', label: stages.PLAN, state: 'pending' },
        { key: 'verify', label: verifyLabel, state: 'pending' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'PLANNING':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'active' },
        { key: 'verify', label: verifyLabel, state: 'pending' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'VERIFYING':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'active' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'JUDGING':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'active' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'AWAITING_OWNER':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        candidate.approvalQueued
          ? { key: 'land', label: stages.LAND, state: 'pending' }
          : { key: 'land', label: stages.APPROVE, state: 'awaiting' },
      ];
    case 'QUEUED_TO_LAND':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        { key: 'land', label: stages.LAND, state: 'pending' },
      ];
    case 'LANDING':
    case 'PULL_REQUEST':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        { key: 'land', label: finalLabel, state: 'active' },
      ];
    case 'LANDED':
      return [
        { key: 'prepare', label: stages.PREPARE, state: 'done' },
        { key: 'plan', label: stages.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        { key: 'land', label: finalLabel, state: 'done' },
      ];
    case 'FAILED': {
      const hasPlan = candidate.plan != null;
      const hasStepFailure = steps.some((s) => s.status === 'FAILED' || s.status === 'INCONCLUSIVE');
      const judgedFail = candidate.gateVerdict === 'FAIL';
      return [
        { key: 'prepare', label: stages.PREPARE, state: hasPlan || candidate.candidateCommitSha ? 'done' : 'failed' },
        { key: 'plan', label: stages.PLAN, state: hasPlan ? 'done' : candidate.candidateCommitSha ? 'failed' : 'pending' },
        { key: 'verify', label: verifyLabel, state: hasStepFailure ? 'failed' : hasPlan ? 'done' : 'pending' },
        { key: 'judge', label: judgeLabel, state: judgedFail ? 'failed' : hasStepFailure ? 'pending' : hasPlan ? 'done' : 'pending' },
        { key: 'land', label: finalLabel, state: !judgedFail && !hasStepFailure && hasPlan ? 'failed' : 'pending' },
      ];
    }
    case 'DECLINED':
    case 'CANCELLED':
    case 'SUPERSEDED':
    default:
      return [
        { key: 'prepare', label: stages.PREPARE, state: candidate.candidateCommitSha ? 'done' : 'pending' },
        { key: 'plan', label: stages.PLAN, state: candidate.plan ? 'done' : 'pending' },
        { key: 'verify', label: verifyLabel, state: doneSteps > 0 && doneSteps === totalSteps ? 'done' : 'pending' },
        { key: 'judge', label: judgeLabel, state: candidate.gateVerdict ? 'done' : 'pending' },
        { key: 'land', label: finalLabel, state: candidate.state === 'DECLINED' ? 'failed' : 'pending' },
      ];
  }
}

export function candidateBranchName(candidate: Pick<ProjectLandingCandidateDto, 'upstreamRef'>): string {
  return mainBranchName(candidate.upstreamRef);
}

/** Recognizes every spelling of the `landing_submit_candidate` MCP tool call. */
export function isLandingSubmitCandidateTool(toolName: string): boolean {
  return (
    toolName === 'landing_submit_candidate'
    || toolName === 'mcp__orbit__landing_submit_candidate'
    || toolName === 'orbit__landing_submit_candidate'
  );
}

export interface ParsedLandingSubmitCall {
  projectId: string | null;
  candidateId: string | null;
  landingId: string | null;
  landingSessionId: string | null;
  upstreamRef: string;
  taskCount: number;
}

function tryParseJsonObject(raw: unknown): Record<string, unknown> | null {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const obj = raw as Record<string, unknown>;
    if (typeof obj.text === 'string') {
      const parsed = tryParseJsonObject(obj.text);
      if (parsed) return parsed;
    }
    if (Array.isArray(obj.content)) {
      for (const block of obj.content) {
        const parsed = tryParseJsonObject(block);
        if (parsed) return parsed;
      }
    }
    return obj;
  }
  if (Array.isArray(raw)) {
    for (const block of raw) {
      const parsed = tryParseJsonObject(block);
      if (parsed) return parsed;
    }
    return null;
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      const start = trimmed.indexOf('{');
      const end = trimmed.lastIndexOf('}');
      if (start >= 0 && end > start) {
        try {
          const parsed = JSON.parse(trimmed.slice(start, end + 1));
          if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed as Record<string, unknown>;
          }
        } catch {
          return null;
        }
      }
    }
  }
  return null;
}

/** Extracts candidate metadata from a `landing_submit_candidate` tool_use input + tool_result content.
 *  Prefers `projectId` from `SubmitLandingCandidateResponse` so clipped tool inputs still poll cleanly. */
export function parseLandingSubmitCandidateCall(
  input: unknown,
  resultContent: unknown,
  fallbackProjectId?: string | null,
): ParsedLandingSubmitCall {
  const inp = (input && typeof input === 'object' && !Array.isArray(input)
    ? input
    : {}) as Record<string, unknown>;
  const res = tryParseJsonObject(resultContent) as Partial<SubmitLandingCandidateResponse> & {
    projectId?: unknown;
    entity?: Partial<SubmitLandingCandidateResponse> & { projectId?: unknown };
  } | null;
  const data = res?.candidateId ? res : (res?.entity?.candidateId ? res.entity : res);

  const projectId =
    (typeof data?.projectId === 'string' && data.projectId.trim()) ||
    (typeof inp.projectId === 'string' && inp.projectId.trim()) ||
    (typeof fallbackProjectId === 'string' && fallbackProjectId.trim()) ||
    null;
  const candidateId = typeof data?.candidateId === 'string' && data.candidateId.trim() ? data.candidateId.trim() : null;
  const landingId = typeof data?.landingId === 'string' && data.landingId.trim() ? data.landingId.trim() : null;
  const landingSessionId =
    typeof data?.landingSessionId === 'string' && data.landingSessionId.trim() ? data.landingSessionId.trim() : null;
  const upstreamRef = typeof data?.upstreamRef === 'string' && data.upstreamRef.trim()
    ? data.upstreamRef.trim()
    : 'refs/heads/main';
  const inputTasks = Array.isArray(inp.taskIds) ? inp.taskIds.length : 0;
  const inputCommits = Array.isArray(inp.commits) ? inp.commits.length : 0;
  const resultTasks = Array.isArray(data?.sourceTaskIds) ? data.sourceTaskIds.length : 0;
  const resultCommits = Array.isArray(data?.sourceCommits) ? data.sourceCommits.length : 0;
  const taskCount = resultTasks || inputTasks || resultCommits || inputCommits || 1;

  return {
    projectId,
    candidateId,
    landingId,
    landingSessionId,
    upstreamRef,
    taskCount,
  };
}

/**
 * Extracts candidate IDs claimed by mounted `landing_submit_candidate` tool calls
 * in the currently loaded transcript events so Coordinator chat avoids rendering
 * a duplicate live tail card when the candidate (or its Smart Catch-Up ancestor)
 * is already mounted inline.
 */
export function mountedLandingCandidateIds(
  events: ReadonlyArray<{ type: string; payload?: unknown }>,
): Set<string> {
  interface TrackedSubmitCall {
    input: unknown;
    resolved: boolean;
  }
  const claimed = new Set<string>();
  const callsById = new Map<string, TrackedSubmitCall>();
  let lastOpenCall: TrackedSubmitCall | null = null;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (ev.type === 'tool_use') {
      const p = ev.payload as { id?: unknown; name?: unknown; input?: unknown } | undefined;
      if (typeof p?.name === 'string' && isLandingSubmitCandidateTool(p.name)) {
        const entry: TrackedSubmitCall = { input: p.input, resolved: false };
        const id = typeof p.id === 'string' && p.id ? p.id : '';
        if (id) callsById.set(id, entry);
        lastOpenCall = entry;
      }
    } else if (ev.type === 'tool_result') {
      const p = ev.payload as { toolUseId?: unknown; content?: unknown; isError?: unknown } | undefined;
      const toolUseId = typeof p?.toolUseId === 'string' ? p.toolUseId : '';
      const call: TrackedSubmitCall | undefined = toolUseId
        ? callsById.get(toolUseId)
        : (lastOpenCall && !lastOpenCall.resolved ? lastOpenCall : undefined);
      if (!call) continue;
      call.resolved = true;
      if (call === lastOpenCall) lastOpenCall = null;
      if (p?.isError) continue;
      const parsed = parseLandingSubmitCandidateCall(call.input, p?.content);
      if (parsed.candidateId) claimed.add(parsed.candidateId);
    }
  }
  return claimed;
}

/**
 * True when an active candidate is already represented by a mounted inline
 * `landing_submit_candidate` card (direct ID match, `catchUpFromId` ancestor match,
 * or multi-hop lineage resolution tracked in `resolvedLineageIds`).
 */
export function isActiveCandidateClaimed(
  candidate: Pick<ProjectLandingCandidateDto, 'id' | 'catchUpFromId'>,
  claimedIds: ReadonlySet<string>,
  resolvedLineageIds?: ReadonlySet<string>,
): boolean {
  if (claimedIds.has(candidate.id)) return true;
  if (candidate.catchUpFromId && claimedIds.has(candidate.catchUpFromId)) return true;
  if (resolvedLineageIds?.has(candidate.id)) return true;
  return false;
}

/** Safely parses a `LANDING_POLICY_CHANGE` owner request payload. */
export function landingPolicyChangePayloadOf(payload: unknown): LandingPolicyChangePayload | null {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  const obj = payload as Record<string, unknown>;
  if (typeof obj.projectId !== 'string' || typeof obj.proposedPolicyText !== 'string') return null;
  return {
    projectId: obj.projectId,
    basePolicyRevision: typeof obj.basePolicyRevision === 'number' ? obj.basePolicyRevision : 0,
    previousPolicyText: typeof obj.previousPolicyText === 'string' ? obj.previousPolicyText : '',
    proposedPolicyText: obj.proposedPolicyText,
    ...(obj.proposedAuthority === 'AUTOMATIC' || obj.proposedAuthority === 'ASK_OWNER'
      ? { proposedAuthority: obj.proposedAuthority as LandingAuthority }
      : {}),
    ...(Array.isArray(obj.proposedHardGuardrails)
      ? { proposedHardGuardrails: obj.proposedHardGuardrails as HardGuardrailSpec[] }
      : {}),
    reason: typeof obj.reason === 'string' ? obj.reason : '',
  };
}

// ── REST API & React Query helpers ────────────────────────────────────────────────────────────

export function projectLandingPolicyQuery(projectId: string) {
  return {
    queryKey: ['project-landing-policy', projectId] as const,
    meta: { entities: ['project'] as const },
    queryFn: () => api<ProjectLandingPolicyDto>(`/projects/${encodeURIComponent(projectId)}/landing-policy`),
    retry: false,
  };
}

export function updateProjectLandingPolicy(
  projectId: string,
  body: UpdateProjectLandingPolicyBody,
): Promise<ProjectLandingPolicyDto> {
  return api<ProjectLandingPolicyDto>(`/projects/${encodeURIComponent(projectId)}/landing-policy`, {
    method: 'PATCH',
    body,
  });
}

export function projectLandingsQuery(projectId: string, candidateId?: string | null) {
  const qs = candidateId ? `?candidateId=${encodeURIComponent(candidateId)}` : '';
  return {
    queryKey: ['project-landings', projectId, candidateId ?? 'all'] as const,
    meta: { entities: ['project'] as const },
    queryFn: () => api<ProjectLandingsResponse>(`/projects/${encodeURIComponent(projectId)}/landings${qs}`),
    retry: false,
  };
}

export function projectActiveLandingsQuery(projectId: string) {
  return {
    queryKey: ['project-landings', projectId, 'active'] as const,
    meta: { entities: ['project'] as const },
    queryFn: () => api<ProjectLandingsResponse>(`/projects/${encodeURIComponent(projectId)}/landings?state=active`),
    retry: false,
  };
}

/** The project's landings that reached main (the server sends the newest 50). */
export function projectLandedQuery(projectId: string) {
  return {
    queryKey: ['project-landings', projectId, 'landed'] as const,
    meta: { entities: ['project'] as const },
    queryFn: () => api<ProjectLandingsResponse>(`/projects/${encodeURIComponent(projectId)}/landings?state=LANDED`),
    retry: false,
  };
}

/** 4s polling interval ONLY while integration jobs or an active landing candidate exist; event-driven otherwise. */
export function activeLandingsPollInterval(
  integration: {
    activeJobCount?: number | null;
    integratingCount?: number | null;
    queuedCount?: number | null;
    activeCandidate?: { state: ProjectLandingCandidateState } | null;
  } | null | undefined,
  data: ProjectLandingsResponse | null | undefined,
): number | false {
  const integrationActive =
    (integration?.activeJobCount ?? 0) > 0
    || (integration?.integratingCount ?? 0) + (integration?.queuedCount ?? 0) > 0
    || integration?.activeCandidate != null;
  const hasLiveCandidate = (data?.candidates ?? []).some((c) => !isCandidateTerminal(c.state));
  return integrationActive || hasLiveCandidate ? 4_000 : false;
}

/** What the approve door answers (`LandingCandidateService.approveCandidate`): a receipt, not the candidate. */
export interface ApproveLandingCandidateReceipt {
  candidateId: string;
  state: 'LANDING' | 'QUEUED_TO_LAND' | 'AWAITING_OWNER';
  landJobId: string | null;
  candidateTreeSha: string;
  policyRevision: number;
  /** Set when another landing holds the line (J1): the approval is recorded and lands when it frees. */
  approvalQueued?: true;
  queuedToLandAt?: string | null;
  queuePosition?: number | null;
  queueLength?: number | null;
}

export function approveLandingCandidate(
  projectId: string,
  candidateId: string,
  body: ApproveLandingCandidateBody,
): Promise<ApproveLandingCandidateReceipt> {
  return api<ApproveLandingCandidateReceipt>(
    `/projects/${encodeURIComponent(projectId)}/landings/${encodeURIComponent(candidateId)}/approve`,
    { method: 'POST', body },
  );
}

export function declineLandingCandidate(
  projectId: string,
  candidateId: string,
  body: DeclineOrCancelLandingCandidateBody = {},
): Promise<ProjectLandingCandidateDto> {
  return api<ProjectLandingCandidateDto>(
    `/projects/${encodeURIComponent(projectId)}/landings/${encodeURIComponent(candidateId)}/decline`,
    { method: 'POST', body },
  );
}

/** "It's safe · let agents continue" (design §3.4): clears an injection flag and hands the work back to agents. */
export function clearInjectionLandingCandidate(projectId: string, candidateId: string): Promise<ProjectLandingCandidateDto> {
  return api<ProjectLandingCandidateDto>(
    `/projects/${encodeURIComponent(projectId)}/landings/${encodeURIComponent(candidateId)}/clear-injection`,
    { method: 'POST' },
  );
}

export function cancelLandingCandidate(
  projectId: string,
  candidateId: string,
  body: DeclineOrCancelLandingCandidateBody = {},
): Promise<ProjectLandingCandidateDto> {
  return api<ProjectLandingCandidateDto>(
    `/projects/${encodeURIComponent(projectId)}/landings/${encodeURIComponent(candidateId)}/cancel`,
    { method: 'POST', body },
  );
}
