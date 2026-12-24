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
import { api } from '../api';
import { elapsedLabel } from './projectAttention';
import { DEFAULT_MAIN_BRANCH, mainBranchName } from './projectStart';

/**
 * Agent-First Landing UI copy constants, query helpers, and pure view derivations
 * (docs/design/agent-first-landing.md §11.1–11.4).
 *
 * Canonical English copy source of truth: OrbitKit (`LandingCopyParityTests.swift`)
 * and Android (`LandingSessionCopyParityTest.kt` / `LandingPolicyCopyParityTest.kt`)
 * pin these exact strings byte for byte.
 */

// ── Copy constants: Project Settings → LANDING (§11.1) ────────────────────────────────────────

export const LANDING_POLICY_SETTINGS_COPY = {
  SECTION: 'LANDING',
  TARGET: 'Target',
  TARGET_HINT: 'Staging topology is fluid — the coordinator may batch tasks, use a staging branch, or land directly.',
  TRANSPORT_DIRECT_PR: 'Direct push · PR fallback',
  TRANSPORT_GITHUB_PR: 'GitHub PR',
  TRANSPORT_PUSH_AS_ME: 'Push as me',
  INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => `Into ${branch}`,
  AUTHORITY_AUTOMATIC: 'Automatic',
  AUTHORITY_ASK_OWNER: 'Ask me',
  AUTHORITY_AUTOMATIC_HINT:
    'Merges automatically once an independent Policy Agent verifies the candidate tree against your policy below.',
  AUTHORITY_ASK_OWNER_HINT:
    'Waits for your approval once an independent Policy Agent verifies the candidate tree against your policy below.',
  POLICY_LABEL: 'Landing policy',
  YOUR_POLICY: 'Your policy',
  CONFIRMED_AT_START: 'Confirmed at start',
  UNCONFIRMED_DRAFT: 'Not confirmed yet',
  EDIT_POLICY: 'Edit policy',
  DONE_EDITING: 'Done',
  POLICY_PLACEHOLDER: 'Describe verification expectations, staging cadence, and high-risk paths…',
  POLICY_HINT:
    'Repo testing commands & known pitfalls are read from verified Repo Wiki. The coordinator cannot edit this policy without your confirmation.',
  HARD_GUARDRAILS: 'Hard guardrails',
  HARD_GUARDRAILS_HINT: 'Optional floor (e.g. GitHub PR checks or mandatory command)',
  HARD_GUARDRAILS_NONE: 'None',
  HARD_GUARDRAILS_COUNT: (count: number): string => `${count} ${count === 1 ? 'guardrail' : 'guardrails'}`,
  GUARDRAIL_REQUIRE_PR: 'Require GitHub PR checks',
  GUARDRAIL_ADD_COMMAND: 'Add mandatory command',
  GUARDRAIL_NAME_PLACEHOLDER: 'Guardrail name (e.g. Migration dry-run)',
  GUARDRAIL_COMMAND_PLACEHOLDER: 'Command (e.g. npm run test:migrations)',
  GUARDRAIL_REMOVE: 'Remove',
  LEGACY_MERGE_CHECK_NOTE: 'Legacy merge check guardrail is active until you seal a landing policy.',
} as const;

// ── Copy constants: Project Start Card (§11.2, start-card-system.md §5) ───────────────────────

export const START_LANDING_POLICY_COPY = {
  COMES_TO_YOU_POLICY:
    'Policy edits, coordinator stalls, and anything the Policy Agent flags as needing human judgment.',
  LANDS_INTO: 'Lands into',
  INTO_BRANCH: (branch: string = DEFAULT_MAIN_BRANCH): string => `Into ${branch}`,
  AUTHORITY_AUTOMATIC_VALUE: 'Automatic when policy passes',
  AUTHORITY_ASK_OWNER_VALUE: 'Ask me before merging',
  LANDING_POLICY: 'Landing policy',
  POLICY_PROPOSED: 'Proposed',
  POLICY_CUSTOM: 'Custom',
  POLICY_NONE: 'None',
  GROUNDED_IN_WIKI: (count: number): string =>
    `Grounded in ${count} verified Repo Wiki ${count === 1 ? 'guide' : 'guides'}`,
  POLICY_EDITOR_HINT:
    'Proposed by coordinator for this project’s scope. Press Start to seal it as the immutable landing ruler.',
  POLICY_PLACEHOLDER: 'Describe verification rules and staging cadence for this project…',
  SEALS_LANDING_POLICY: '& landing policy',
} as const;

/** Web only (not in the parity-locked table above): the Start card's action for a request whose
 *  runner sent no landing policy, so the owner can still write one and seal it at Start. */
export const START_ADD_LANDING_POLICY = '+ Add landing policy';

// ── Copy constants: LANDING_POLICY_CHANGE owner request card (§9.3, §11.1) ────────────────────

export const LANDING_POLICY_CHANGE_COPY = {
  TAG: 'LANDING POLICY',
  PRIMARY: 'Confirm policy update',
  DECLINE: 'Decline',
  KEEP: 'Keep it',
  CHAT: 'Chat about this',
  DECLINE_PLACEHOLDER: 'Why? The coordinator reads this.',
  PROPOSED_POLICY: 'Proposed policy',
  VIEW_CHANGES: 'Changes',
  VIEW_PROPOSED: 'Proposed',
  VIEW_PREVIOUS: 'Previous',
  TEXT_UNCHANGED: 'Policy text unchanged',
  REASON_LEAD: 'Coordinator says',
  PROPOSED_AUTHORITY: 'Proposed merge setting for main',
  PROPOSED_GUARDRAILS: 'Hard guardrails',
  NO_PREVIOUS_POLICY: 'No policy sealed yet.',
  FOOT: 'Only you can edit a project’s sealed landing policy. Confirming bumps the policy revision and applies to future candidates.',
  STALE: 'The landing policy changed since this proposal was filed.',
  APPLIED: 'Landing policy updated',
  DECLINED: 'Declined landing policy change',
  SHOW_MORE: 'Show more',
  SHOW_LESS: 'Show less',
} as const;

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

export const INLINE_LANDING_COPY = {
  TOOL_LABEL: 'landing_submit_candidate',
  EXPAND: 'Expand',
  COLLAPSE: 'Collapse',
  TRANSCRIPT: 'Transcript',
  LOG: 'Log',
  WATCH: 'Watch',
  REPORT: 'Report',
  NOTES: 'Notes',
  SCREENSHOT: 'Screenshot',
  PR: 'PR',
  VIEW_DIFF: 'View diff',
  OPEN_TASK_SESSION: 'Open task session',
  CANCEL: 'Cancel',
  DETAILS: 'Details',
  LANDING_DETAILS: 'Landing details',
  MORE_RUNNING: (n: number) => `+ ${n} more running`,
  CANCEL_LANDING: 'Cancel landing',
  NOT_NOW: 'Not now',
  MERGE_INTO: (branch: string = DEFAULT_MAIN_BRANCH): string => `Merge into ${branch}`,
  LANDING_INTO: (branch: string, taskCount: number, batched: boolean): string =>
    `Landing into ${branch} · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}${batched && taskCount > 1 ? ' batched' : ''}`,
  LANDED_INTO: (branch: string, taskCount: number, sha7?: string | null): string =>
    sha7
      ? `Landed into ${branch} · ${sha7} · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`
      : `Landed into ${branch} · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`,
  READY_TO_MERGE: (branch: string, taskCount: number): string =>
    `Ready to merge into ${branch} · ${taskCount} ${taskCount === 1 ? 'task' : 'tasks'}`,
  READY_FOR_APPROVAL: (branch: string = DEFAULT_MAIN_BRANCH): string => `Ready for your approval · ${branch}`,
  LANDING_BLOCKED: 'Landing blocked',
  LANDING_BLOCKED_AGENT: 'Landing blocked · Agent check failed',
  LANDING_BLOCKED_SHELL: 'Landing blocked · Shell check failed',
  LANDING_BLOCKED_CONFLICT: 'Landing blocked · Conflict',
  LANDING_BLOCKED_SANDBOX: "Landing blocked · Sandbox couldn't run a check",
  AWAITING_APPROVAL: 'Awaiting your approval',
  GATE_PASSED: 'Gate Passed',
  HIGH_RISK_DIFF: 'High-risk diff',
  WIKI_TRAP_MATCHED: 'Wiki trap matched',
  FIXING_IN_AUTHOR: 'Fixing in author session',
  POLICY_AGENT_INDEPENDENT: 'POLICY AGENT · INDEPENDENT GATE',
  POLICY_AGENT_TURN1: 'POLICY AGENT · TURN 1 PLAN',
  POLICY_AGENT_TURN2: 'POLICY AGENT · TURN 2 SIGN-OFF',
  POLICY_AGENT_ESCALATED: 'POLICY AGENT · ESCALATED DEPTH',
  INTENTIONALLY_SKIPPED: 'INTENTIONALLY SKIPPED (DECLARED BY POLICY AGENT)',
  SMART_CATCH_UP: 'Smart Catch-Up',
  NO_ACTIVE_JOB: 'No active job',
  VERIFICATION_PENDING: 'Verification pending',
  AWAITING_JOB_RESULT: 'Waiting for job result to be applied',
  LIVENESS_HEALTHY_FULL: 'Liveness healthy · no static timeout',
  LIVENESS_HEALTHY: 'liveness healthy',
  QUIET_BADGE: 'QUIET',
  QUIET_FOR: (minutes: number): string => `Quiet for ${Math.max(1, minutes)}m`,
  VERIFIED_TREE: (sha7: string): string => `verified tree ${sha7}`,
  VERIFIED_EQUALS_LANDED: (treeSha7: string, landedTreeSha7: string): string =>
    `verified tree ${treeSha7} == landed tree ${landedTreeSha7}`,
  ALL_CHECKS_VERIFIED: (count: number, sha7: string): string =>
    `All ${count} ${count === 1 ? 'check' : 'checks'} verified on tree ${sha7}`,
  NOTHING_PUSHED: (branch: string = DEFAULT_MAIN_BRANCH): string => `nothing pushed to ${branch}`,
  SHELL_BADGE: 'SHELL',
  AGENT_BADGE: 'AGENT',
  GITHUB_BADGE: 'GITHUB',
  REUSED_BADGE: 'REUSED',
  FAST_CARRIED_BADGE: 'Fast-carried',
  QUEUED_TO_LAND: 'Queued to land',
  QUEUED_TO_LAND_POS: (pos?: number | null, priority?: boolean): string =>
    pos != null && pos > 0
      ? (priority ? `Queued to land (#${pos} · priority)` : `Queued to land (#${pos})`)
      : 'Queued to land',
  APPROVED_QUEUED_POS: (pos?: number | null): string =>
    pos != null && pos > 0 ? `Approved · Queued (#${pos})` : 'Approved · Queued',
  QUEUED_WAITING_SUBTITLE: (branch: string = DEFAULT_MAIN_BRANCH): string =>
    `Waiting for another landing on ${branch} to finish.`,
  APPROVED_QUEUED_SUBTITLE: (branch: string = DEFAULT_MAIN_BRANCH): string =>
    `Approved — waiting for another landing on ${branch} to finish.`,
  QUEUED_PRIORITY_SUBTITLE: (branch: string = DEFAULT_MAIN_BRANCH): string =>
    `Caught up with ${branch} — next in line to land.`,
  FAST_CARRIED_ONTO: (branch: string = DEFAULT_MAIN_BRANCH, fromBase7?: string | null, toBase7?: string | null): string =>
    fromBase7 && toBase7
      ? `Fast-carried onto ${branch} · rebased ${fromBase7} → ${toBase7}`
      : `Fast-carried onto ${branch}`,
  FAST_CARRIED_RATIONALE: "Upstream changes were disjoint from this candidate's scope; 0 extra checks needed.",
  FAST_CARRIED_STEP_DETAIL: (origBase7: string): string =>
    `Carried from verified receipt on ${origBase7}`,
  APPROVAL_CARRIED: (digest8?: string | null): string =>
    digest8
      ? `Owner approval carried · patch unchanged (${digest8})`
      : 'Owner approval carried · patch unchanged',
  SANDBOX_BADGE: 'Sandbox',
  SANDBOX_CPU: (cpu: number): string => `${cpu} CPU`,
  SANDBOX_TITLE_DEFAULT: 'Runs in a fresh Orbit sandbox (default image).',
  SANDBOX_TITLE: (detail: string): string => `Runs in a fresh Orbit sandbox: ${detail}`,
  VERIFIER_LIVE: 'Read-only verifier · live',
  STAGES: {
    PREPARE: 'Prepare',
    PLAN: 'Plan',
    VERIFY: 'Verify',
    JUDGE: 'Judge',
    LAND: 'Land',
    APPROVE: 'Approve',
  },
} as const;

/**
 * The landing card's words for a NEEDS_OWNER review and a decline (board
 * `docs/mocks/landing-card-needs-owner`, frames C–G; owner picks 2026-12-12). Kept apart from
 * `INLINE_LANDING_COPY`; `landingPolicy.parity.test.ts` locks every literal across OrbitKit and Android,
 * which port these states with their own boards (`docs/mocks/landing-card-needs-owner-native`).
 */
export const OWNER_REVIEW_LANDING_COPY = {
  COORDINATOR_SORTING: 'Coordinator is sorting out one check',
  COORDINATOR_HANDLING: 'Coordinator handling',
  WHY_IT_STOPPED: 'Why it stopped:',
  COORDINATOR: 'Coordinator',
  COORDINATOR_WORKING: "Reading the reviewer's report · will fix the plan or ask you one question",
  OPEN_CONVERSATION: 'Open conversation',
  NOTHING_TO_DO_YET: 'Nothing for you to do yet',
  DECIDE_MYSELF: 'Decide myself',
  NEEDS_A_DECISION: 'Needs a decision',
  WAITS_FOR_CHECK_ABOVE: 'Waits for the check above',
  NO_RESULT: 'No result',
  NO_RESULT_YET: 'No result from the verifier yet',
  NO_RESULT_COORDINATOR_HANDLES: 'No result from the verifier · the coordinator is handling it',
  VERIFIER_NOTE: "Verifier's note",
  SHELL_CHECKS_PASSED: (count: number): string => `${count} shell ${count === 1 ? 'check' : 'checks'} passed`,
  SHOW: 'Show',
  HIDE: 'Hide',
  REVIEWER_PLAN_AND_SIGN_OFF: "Reviewer's plan and sign-off",
  ONE_QUESTION_BEFORE_LANDING: (branch: string = DEFAULT_MAIN_BRANCH): string => `One question before landing into ${branch}`,
  NEEDS_YOU: 'Needs you',
  COORDINATOR_ASKS: 'Coordinator asks',
  RECOMMENDED: 'Recommended',
  APPLIES_TO_TREE: (sha7: string): string => `Applies to tree ${sha7} only`,
  ANSWER: 'Answer',
  YOUR_ANSWER_STAGE: 'Your answer',
  YOUR_DECISION_STAGE: 'Your decision',
  UNTRUSTED_TITLE: 'The diff tried to steer the reviewer',
  UNTRUSTED_LEAD: 'The diff tried to steer the reviewer.',
  UNTRUSTED_TAIL: "Agents don't handle this one; only you decide.",
  DECLINE_ELLIPSIS: 'Decline…',
  DECLINE_TITLE: 'Decline this landing?',
  DECLINE_LEAD: (branch: string = DEFAULT_MAIN_BRANCH): string => `Nothing is pushed to ${branch}. The coordinator is told your reason.`,
  DECLINE_NEEDS_CHANGES: 'Needs changes',
  DECLINE_NEEDS_CHANGES_HINT: 'The coordinator revises it and submits a new landing.',
  DECLINE_DO_NOT_LAND: "Don't land this work",
  DECLINE_DO_NOT_LAND_HINT: "The coordinator stops and won't resubmit.",
  DECLINE_NOTE: 'Add a note (optional)',
  DECLINE: 'Decline',
  YOU_DECLINED: 'You declined this landing',
  DECLINED: 'Declined',
  COORDINATOR_STOPPED: 'Coordinator stopped.',
  COORDINATOR_STOPPED_TAIL: "It won't resubmit this work.",
  COORDINATOR_REVISING: 'Coordinator is revising',
  COORDINATOR_REVISING_TAIL: 'the plan after your “Needs changes”.',
  NEW_LANDING: 'New landing',
  COORDINATOR_NOTIFIED: 'Coordinator notified.',
  COORDINATOR_NOTIFIED_TAIL: 'It has your reason and decides what to do next.',
  SHOW_CHECKS: 'Show checks',
  HIDE_CHECKS: 'Hide checks',
  TREE_NOTHING_PUSHED: (sha7: string, branch: string = DEFAULT_MAIN_BRANCH): string => `tree ${sha7} · nothing pushed to ${branch}`,
  // docs/landing-agent-first-design.md §3.4 (board docs/mocks/landing-agent-first).
  WHAT_CHANGES_FOR_YOU: 'What changes for you',
  ON_MAIN_BADGE: 'On main',
  ALREADY_FAILING_ON_MAIN: 'Already failing on main',
  FAILS_SAME_ON_MAIN: (sha7: string | null, detail: string | null): string =>
    `Fails the same way on main${sha7 ? ` (${sha7})` : ''}${detail ? `: ${detail}` : ''} · not caused by this change`,
  CHECKING_MAIN: (exitCode: number | null): string =>
    `${exitCode != null ? `Exit ${exitCode} on this tree` : 'Failed on this tree'} · checking whether main fails the same way…`,
  CHECKS_DONE: (count: number, sha7: string): string => `${count} ${count === 1 ? 'check' : 'checks'} done on tree ${sha7}`,
  ALREADY_ON_MAIN: (count: number): string => `${count} already failing on main`,
  CHECKS_DIDNT_RUN: (count: number): string => `${count} ${count === 1 ? "check didn't" : "checks didn't"} run`,
  CANT_MERGE_YET: "so this tree can't be merged yet.",
  DIDNT_RUN: "Didn't run",
  DIDNT_RUN_YET: "Didn't run yet · runs on the fixed landing",
  LET_AGENTS_CONTINUE: "It's safe · let agents continue",
  AGENTS_FIXING_TITLE: 'Agents are fixing a check before this can land',
  AGENTS_FIXING: 'Agents fixing',
  AGENTS: 'Agents',
  AGENTS_FIXING_LINE: (stepName: string | null, toRun: number): string =>
    [
      stepName ? `Fixing “${stepName}”, then submits a new landing` : 'Fixing the checks, then submits a new landing',
      toRun > 0 ? `${toRun} ${toRun === 1 ? 'check' : 'checks'} still to run` : null,
    ].filter(Boolean).join(' · '),
  NOTHING_FOR_YOU_NOT_IN_NEEDS_YOU: 'Nothing for you to do · not in Needs you',
  // design §3.6 / §10: a queued approval, a landing that moved on, and a step the reviewer replaced.
  APPROVED: 'Approved',
  APPROVED_WAITS_FOR_LINE: 'Approved · lands after the landing ahead',
  MOVED_ON: 'This landing moved on',
  MOVED_ON_LINE: 'A newer landing of this work took its place.',
  NEWER_LANDING: 'Newer landing',
  REPLACED_BY_REVIEWER: 'Replaced by the reviewer',
  REPLACED_BY_STEP: (stepName: string): string => `Replaced by the reviewer with “${stepName}”`,
} as const;

// ── Pure helpers ──────────────────────────────────────────────────────────────────────────────

/**
 * The Sandbox badge on a SHELL step that runs in its own Orbit sandbox (agent-first-landing.md §6.4.1): `detail` is the
 * custom image's last path segment and a set CPU (null for the default image), `title` the full reference.
 */
export function shellStepSandboxBadge(step: ProjectLandingPlanStepDto): { detail: string | null; title: string } | null {
  const sandbox = step.spec.kind === 'SHELL' ? step.spec.sandbox : undefined;
  if (!sandbox) return null;
  const cpu = sandbox.cpu != null ? INLINE_LANDING_COPY.SANDBOX_CPU(sandbox.cpu) : null;
  const shortImage = sandbox.image ? sandbox.image.split('/').pop() ?? sandbox.image : null;
  const detail = [shortImage, cpu].filter(Boolean).join(' · ') || null;
  const full = [sandbox.image, cpu].filter(Boolean).join(' · ');
  return {
    detail,
    title: full ? INLINE_LANDING_COPY.SANDBOX_TITLE(full) : INLINE_LANDING_COPY.SANDBOX_TITLE_DEFAULT,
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
): { text: string; quiet: boolean } | null {
  if (!isCandidateMoving(candidate.state)) return null;
  if (candidate.quiet) {
    const minutes = candidate.quietSeconds != null && Number.isFinite(candidate.quietSeconds)
      ? Math.max(1, Math.floor(candidate.quietSeconds / 60))
      : Math.max(1, Math.floor((now - Date.parse(candidate.startedAt)) / 60_000) || 1);
    return { text: `Landing candidate · No progress for ${minutes}m`, quiet: true };
  }
  const elapsed = elapsedLabel(candidate.startedAt, now);
  let stage: string;
  switch (candidate.state) {
    case 'PREPARING':
      stage = 'Preparing';
      break;
    case 'PLANNING':
      stage = 'Planning';
      break;
    case 'VERIFYING':
      stage = candidate.stepProgress && candidate.stepProgress.total > 0
        ? `Verifying (${candidate.stepProgress.completed}/${candidate.stepProgress.total})`
        : 'Verifying';
      break;
    case 'JUDGING':
      stage = 'Reviewing results';
      break;
    case 'QUEUED_TO_LAND':
      stage = candidate.queuePosition != null && candidate.queuePosition > 0
        ? `Queued to land (#${candidate.queuePosition})`
        : 'Queued to land';
      break;
    case 'LANDING':
      stage = 'Landing';
      break;
    case 'PULL_REQUEST':
      stage = prNumber != null ? `Awaiting PR #${prNumber}` : 'Awaiting PR';
      break;
    default:
      return null;
  }
  return {
    text: ['Landing candidate', stage, elapsed].filter(Boolean).join(' · '),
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
): string {
  if (policy.hardGuardrails.some((g) => g.kind === 'REQUIRE_GITHUB_PR')) {
    return LANDING_POLICY_SETTINGS_COPY.TRANSPORT_GITHUB_PR;
  }
  if (integration?.deliveryMode === 'AGENT_PUSH') {
    return LANDING_POLICY_SETTINGS_COPY.TRANSPORT_PUSH_AS_ME;
  }
  return LANDING_POLICY_SETTINGS_COPY.TRANSPORT_DIRECT_PR;
}

export function formatDurationSeconds(seconds: number): string {
  const safe = Math.max(0, Math.round(seconds));
  if (safe < 60) return `${safe}s`;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return secs === 0 ? `${mins}m` : `${mins}m ${secs}s`;
}

export function stepDurationLabel(step: Pick<ProjectLandingPlanStepDto, 'startedAt' | 'finishedAt'>, now: number): string | null {
  if (!step.startedAt) return null;
  const start = Date.parse(step.startedAt);
  if (!Number.isFinite(start)) return null;
  const end = step.finishedAt ? Date.parse(step.finishedAt) : now;
  if (!Number.isFinite(end)) return null;
  return formatDurationSeconds((end - start) / 1000);
}

export function candidateDurationLabel(
  candidate: Pick<ProjectLandingCandidateDto, 'createdAt' | 'settledAt'>,
  now: number,
): string | null {
  const start = Date.parse(candidate.createdAt);
  if (!Number.isFinite(start)) return null;
  const end = candidate.settledAt ? Date.parse(candidate.settledAt) : now;
  if (!Number.isFinite(end)) return null;
  return formatDurationSeconds((end - start) / 1000);
}

export function quietMinutes(quietSeconds: number | null | undefined): number {
  return quietSeconds != null && quietSeconds > 0 ? Math.max(1, Math.round(quietSeconds / 60)) : 15;
}

export function quietLivenessLabel(quietSeconds: number | null | undefined): string {
  return INLINE_LANDING_COPY.QUIET_FOR(quietMinutes(quietSeconds));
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
export function ownerReviewStagePills(candidate: ProjectLandingCandidateDto, mode: OwnerReviewMode): CandidateStagePill[] {
  const pills = candidateStagePills(candidate);
  // A signed PASS that waits on the owner's approval (N1) keeps "✓ Judge PASS → ◆ Approve".
  if (mode === 'decision' && candidate.gateVerdict === 'PASS') return pills;
  return pills.map((pill) => {
    if (pill.key === 'judge') return { ...pill, label: INLINE_LANDING_COPY.STAGES.JUDGE, state: 'decision' };
    if (pill.key !== 'land') return pill;
    if (candidate.approvalQueued) return { ...pill, label: INLINE_LANDING_COPY.STAGES.LAND, state: 'pending' };
    switch (mode) {
      case 'coordinator':
        return { ...pill, label: INLINE_LANDING_COPY.STAGES.LAND, state: 'pending' };
      case 'question':
        return { ...pill, label: OWNER_REVIEW_LANDING_COPY.YOUR_ANSWER_STAGE, state: 'decision' };
      case 'untrusted':
        return { ...pill, label: OWNER_REVIEW_LANDING_COPY.YOUR_DECISION_STAGE, state: 'decision-urgent' };
      case 'decision':
        return { ...pill, label: OWNER_REVIEW_LANDING_COPY.YOUR_DECISION_STAGE, state: 'decision' };
    }
  });
}

/** Copy of the conversation's compact landing card (board docs/mocks/landing-card-compact-popup) that only the
 *  cards with a coordinator question carry, so it stays outside the INLINE_LANDING_COPY lock; the owner-review
 *  lock checks it across Web, OrbitKit and Android. */
export const COMPACT_LANDING_COPY = {
  ANSWER: 'Answer',
  /** The compact card's quiet badge (board landing-card-compact-popup, H3). */
  QUIET_NO_OUTPUT: (minutes: number): string => `Quiet · no output for ${Math.max(1, minutes)}m`,
} as const;

/** 5-stage progress strip for `InlineLandingCard` (§11.3): Prepare → Plan → Verify → Judge → Land/Approve. */
export function candidateStagePills(candidate: ProjectLandingCandidateDto): CandidateStagePill[] {
  const steps = currentPlanSteps(candidate);
  const totalSteps = steps.length;
  const doneSteps = steps.filter((s) =>
    s.status === 'PASSED' || s.status === 'REUSED' || s.status === 'FAST_CARRIED' || s.status === 'PREEXISTING').length;
  const verifyLabel = totalSteps > 0
    ? `${INLINE_LANDING_COPY.STAGES.VERIFY} ${doneSteps}/${totalSteps}`
    : INLINE_LANDING_COPY.STAGES.VERIFY;
  const judgeLabel = candidate.gateVerdict
    ? `${INLINE_LANDING_COPY.STAGES.JUDGE} ${candidate.gateVerdict}`
    : INLINE_LANDING_COPY.STAGES.JUDGE;
  const finalLabel = candidate.state === 'AWAITING_OWNER'
    ? INLINE_LANDING_COPY.STAGES.APPROVE
    : INLINE_LANDING_COPY.STAGES.LAND;

  switch (candidate.state) {
    case 'PREPARING':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'active' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'pending' },
        { key: 'verify', label: verifyLabel, state: 'pending' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'CONFLICT':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'failed' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'pending' },
        { key: 'verify', label: verifyLabel, state: 'pending' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'PLANNING':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'active' },
        { key: 'verify', label: verifyLabel, state: 'pending' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'VERIFYING':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'active' },
        { key: 'judge', label: judgeLabel, state: 'pending' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'JUDGING':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'active' },
        { key: 'land', label: finalLabel, state: 'pending' },
      ];
    case 'AWAITING_OWNER':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        candidate.approvalQueued
          ? { key: 'land', label: INLINE_LANDING_COPY.STAGES.LAND, state: 'pending' }
          : { key: 'land', label: INLINE_LANDING_COPY.STAGES.APPROVE, state: 'awaiting' },
      ];
    case 'QUEUED_TO_LAND':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        { key: 'land', label: INLINE_LANDING_COPY.STAGES.LAND, state: 'pending' },
      ];
    case 'LANDING':
    case 'PULL_REQUEST':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        { key: 'land', label: finalLabel, state: 'active' },
      ];
    case 'LANDED':
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: 'done' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: 'done' },
        { key: 'verify', label: verifyLabel, state: 'done' },
        { key: 'judge', label: judgeLabel, state: 'done' },
        { key: 'land', label: finalLabel, state: 'done' },
      ];
    case 'FAILED': {
      const hasPlan = candidate.plan != null;
      const hasStepFailure = steps.some((s) => s.status === 'FAILED' || s.status === 'INCONCLUSIVE');
      const judgedFail = candidate.gateVerdict === 'FAIL';
      return [
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: hasPlan || candidate.candidateCommitSha ? 'done' : 'failed' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: hasPlan ? 'done' : candidate.candidateCommitSha ? 'failed' : 'pending' },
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
        { key: 'prepare', label: INLINE_LANDING_COPY.STAGES.PREPARE, state: candidate.candidateCommitSha ? 'done' : 'pending' },
        { key: 'plan', label: INLINE_LANDING_COPY.STAGES.PLAN, state: candidate.plan ? 'done' : 'pending' },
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
