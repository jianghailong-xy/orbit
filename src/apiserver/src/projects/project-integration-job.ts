import { sessionWorkspaceMachineIdSql } from '../common/session-workspace-machine';
import { Prisma, ProjectStatus, TaskStatus } from '@prisma/client';
import { randomUUID } from 'crypto';
import { INTEGRATION_CLAIM_STALE_MS, type IntegrationCheckBaselineRun, type IntegrationGithubCheck } from '@orbit/shared';
import { RELEASE_WORK_SELECT, releaseFinishedTheWork } from '../common/session-release';
import { LANDING_FIX_TURN_KEY_PREFIX } from '../sessions/landing-fix-turn-key';
import { notifyRunnerWakeOnCommit } from '../realtime/runner-wake';
import {
  candidateFailurePayloadOf,
  candidateIdOfOpenItem,
} from './landing-fix-handoff';
import { LANDING_SESSION_CANDIDATES, LANDING_WORK_SESSION_SELECT, landingWorkSession } from './landing-source-branch';
import {
  discardOpenedLanding,
  openPromotionRound,
  openTaskLanding,
  type OpenedLanding,
} from './landing-session';
import {
  WORK_OF_ITS_OWN_SELECT, deliveredNothingOfItsOwnSql, sessionHoldsWorkOfItsOwn, taskLandingSql,
  workOnProjectRepository,
} from './project-criterion-landing';
import { isCodeTask, projectBranchRef, startOnFirstIntegration } from './project-integration-line';
import {
  appendIntegrationJobEvent,
  enqueuedText,
  PROJECT_DONE_CAUSE,
  stagingEndedReason,
  timedOutText,
  type EnqueueCause,
} from './project-integration-event';
import {
  INTEGRATION_ITEM_KINDS,
  handBackLandingFix,
  landingFixHandBackOf,
  markOpenItemsHandling,
  recordLandingUnobserved,
  resolveLeaseExpiredItems,
  type LandingFixHandBack,
  type LandingFixReturnReason,
  type OpenItemHandlingStart,
} from './project-open-item';
import { checkpointLandingGate, latestAcceptedCheckpoint } from './task-checkpoint.service';
import { queueLandingObservationIfPending } from './landing-observation';
// Type-only, so the two modules do not import each other at run time: this one needs the two closed
// sets a candidate is written with, and `project-promotion.ts` needs the shape a check reports.
import type { PromotionSourceKind, PromotionState } from './project-promotion';
import { IN_FLIGHT_JOB_STATES } from './in-flight-job-states';
import { answersCandidateItem, resolveCandidateItemsOnMain, taskOnMain } from './settled-staging-scope';

/**
 * Integration jobs: the platform's own git work (`docs/project-integration-line-contract.md` §2).
 *
 * This module is the part with no I/O of its own — the closed sets migration 0281 spells as CHECK
 * constraints, the two keys that make the queue serial and idempotent, and the small decisions a
 * reader has to be able to re-derive (which states are final, which end in a landing, which
 * exception kind a failure opens). Everything that touches the database is
 * `project-integration-job.service.ts`, and everything that touches a repository is
 * `src/runner-go/integrate.go`.
 *
 * The sets are written out rather than derived from Prisma enums because the columns are `text`: a
 * new state is a migration, not a deploy that starts writing a value the database has never seen.
 */

/** What a job is putting where (§2.1). Only LAND_TASK has a producer today; promotions are §3.
 *  OBSERVE_LANDING puts nothing anywhere: it reads whether delivered commits are on the line
 *  (§10.6, 0453). */
export const INTEGRATION_JOB_KINDS = [
  'LAND_TASK',
  'STAGE_TASK',
  'CHECK_PROMOTION',
  'LAND_PROMOTION',
  'OBSERVE_LANDING',
  'PREPARE_CANDIDATE',
  'LANDING_STEP_SHELL',
  'LAND_CANDIDATE',
] as const;
export type IntegrationJobKind = (typeof INTEGRATION_JOB_KINDS)[number];

/** Prefix for per-task staging holding refs (`refs/heads/orbit/task/<taskId>`, §5.1). */
export const TASK_HOLDING_REF_PREFIX = 'refs/heads/orbit/task/';

/** Holding ref where independent Agent-First tasks push `delivered_sha` for cross-runner reachability (§5.1). */
export function taskHoldingRef(taskId: string): string {
  return `${TASK_HOLDING_REF_PREFIX}${taskId}`;
}

/** Whether `ref` is a per-task staging holding ref (`refs/heads/orbit/task/<taskId>`). */
export function isTaskHoldingRef(ref: string): boolean {
  return ref.startsWith(TASK_HOLDING_REF_PREFIX) && ref.length > TASK_HOLDING_REF_PREFIX.length;
}

/** Whether a job kind moves a single task's work (`LAND_TASK` in v1 or check-free `STAGE_TASK` in Phase 2). */
export function isTaskStagingOrLandingKind(kind: string): kind is 'LAND_TASK' | 'STAGE_TASK' {
  return kind === 'LAND_TASK' || kind === 'STAGE_TASK';
}

/**
 * Where a job is. `READY` is a promotion check that passed and is waiting for the owner; the three
 * failures are distinguished because they open different exception items and read differently to a
 * person: a conflict is about the code, a check failure is about the tests, an error is about the
 * machinery.
 */
export const INTEGRATION_JOB_STATES = [
  'QUEUED',
  'RUNNING',
  'LANDED',
  'ALREADY_LANDED',
  // The branch the line was handed carried nothing of the task's own, so there was nothing to land
  // (0300). Deliberately NOT `ALREADY_LANDED`: that answer is reached by asking whether the source
  // tip is an ancestor of the base, and an EMPTY branch passes that trivially — every branch's
  // fork point is in the target it forked from. Reading the two as one is what let a landing job
  // started for a retry session that died commit a receipt for work no branch held.
  'NOTHING_TO_LAND',
  'READY',
  'CONFLICT',
  'CHECK_FAILED',
  'ERROR',
  'CANCELLED',
  'SUPERSEDED',
  // How an OBSERVE_LANDING job ends when it has looked (§10.6 O-J3, 0453). Final like every state
  // but the first two and the last.
  'OBSERVED',
  // The attempt's tested commit is on its landing branch and the landing waits for GitHub
  // (docs/design/protected-branch-landing.md §4.2, 1527). In flight and not final, but not RUNNING: no runner,
  // no lease and no J1 slot. J-T14 writes it from a runner's result; the pull request door ends it (J-T15).
  'PULL_REQUEST',
] as const;
export type IntegrationJobState = (typeof INTEGRATION_JOB_STATES)[number];

/** The step a job is on, or the one it stopped at (§2.4). */
export const INTEGRATION_JOB_PHASES = [
  'FETCH',
  'MAIN_SYNC',
  'REBASE',
  'MERGE',
  'CHECK',
  'VERIFY',
  'PUSH',
  // An OBSERVE_LANDING job's step after its fetch (§10.6 O-S2, 0453).
  'OBSERVE',
] as const;
export type IntegrationJobPhase = (typeof INTEGRATION_JOB_PHASES)[number];

/** Why a job ended in ERROR (J12). Conflicts and failed checks are states, not error codes. */
export const INTEGRATION_ERROR_CODES = [
  'FETCH_FAILED',
  'SOURCE_BRANCH_MISSING',
  'BASE_REF_NOT_FOUND',
  'TARGET_MOVED',
  'PUSH_REJECTED',
  'CHECK_TREE_UNPREPARED',
  'CHECK_MUTATED_TREE',
  'LANDED_TREE_MISMATCH',
  'PROMOTION_TREE_NONDETERMINISTIC',
  'RUNNER_DRAINING',
  'INTEGRATION_REPOSITORY_UNKNOWN',
  // Written by the platform, never reported: the runner stopped reporting past the job's limit and
  // the job was ended on the spot (§2.2 J-T9, J-T8).
  'RUNNER_LOST',
  // The same end, for a landing whose push outcome the server cannot know (§2.6 J12): a legacy
  // claim reports PUSH on a best-effort basis, so "no push recorded" is not "nothing was pushed".
  'PUSH_OUTCOME_UNKNOWN',
  // A v2 claim's synchronous PUSH report — the one that must be answered before anything is pushed
  // (§2.2 J-T4) — never got its answer inside the lease window. The runner does not push in that
  // case, so the job ends here with the target untouched.
  'PUSH_REPORT_UNREACHABLE',
  // A TASK_BRANCH candidate's check or landing named by its commit (§10.5 O-L5) found that commit
  // missing from the claiming runner's object store. Nothing is fetched to look for it elsewhere.
  'WORK_COMMIT_MISSING',
  // GitHub refused the direct push because of the branch's rules (GH006, GH013) and the attempt had no pull
  // request to fall back to (docs/design/protected-branch-landing.md §3 rules 1 to 3). Replaces PUSH_REJECTED
  // for that case; the detail quotes GitHub and says what would let the landing through.
  'PUSH_PROTECTED',
  // The landing's pull request was closed on GitHub without being merged (§4.2 J-T19).
  'PULL_REQUEST_CLOSED',
  // The landing's pull request holds a head Orbit did not push: Orbit merges only what it checked (§4.2 J-T20).
  'PULL_REQUEST_HEAD_CHANGED',
  // git on the runner has no name or email for the repository, so the job merged and replayed nothing (the runner's
  // git_identity.go). A task's landing ending so is paused rather than failed: no item is opened, and the account
  // owner is asked for an identity whose answer queues the next generation (owner-requests/git-identity.ts).
  'GIT_IDENTITY_MISSING',
  // A landing, acceptance, merge, or baseline check was killed by the OS (exit 137 / SIGKILL, or an observed
  // cgroup / kernel OOM kill) rather than exiting non-zero on its own. Never sets baselineRed; retried
  // automatically with bounded backoff before falling back to an INTEGRATION_ERROR item.
  'CHECK_KILLED',
] as const;
export type IntegrationErrorCode = (typeof INTEGRATION_ERROR_CODES)[number];

/** Error code reported when a landing/baseline check was killed by SIGKILL / exit 137 / OOM. */
export const CHECK_KILLED_ERROR_CODE = 'CHECK_KILLED' as const;

/**
 * Bounded automatic retry schedule for `ERROR / CHECK_KILLED`: each entry is the backoff delay
 * (`not_before_at`) before that automatic retry may be claimed, and the array length is the retry
 * limit before falling back to an `INTEGRATION_ERROR` item.
 */
export const CHECK_KILLED_RETRY_BACKOFF_MS = [30_000, 120_000, 300_000] as const;
export const CHECK_KILLED_AUTO_RETRY_LIMIT = CHECK_KILLED_RETRY_BACKOFF_MS.length;

/** Backoff delay in ms for the Nth consecutive CHECK_KILLED (1-based), or null once retries are exhausted. */
export function checkKilledBackoffMs(consecutiveKills: number): number | null {
  if (consecutiveKills < 1 || consecutiveKills > CHECK_KILLED_AUTO_RETRY_LIMIT) return null;
  return CHECK_KILLED_RETRY_BACKOFF_MS[consecutiveKills - 1] ?? null;
}

/** The sub-steps a v2 claim names beside `phase` (§2.2 J-T4). */
export const INTEGRATION_JOB_STEPS = ['WAITING_LOCAL_LOCK', 'PREPARE'] as const;
export type IntegrationJobStep = (typeof INTEGRATION_JOB_STEPS)[number];

/** A job the runner is not going to touch again. */
const TERMINAL_STATES: ReadonlySet<string> = new Set<IntegrationJobState>([
  'LANDED', 'ALREADY_LANDED', 'NOTHING_TO_LAND', 'READY', 'CONFLICT', 'CHECK_FAILED', 'ERROR',
  'CANCELLED', 'SUPERSEDED', 'OBSERVED',
]);

export function isTerminalJobState(state: string): boolean {
  return TERMINAL_STATES.has(state);
}

/**
 * What a runner may report through the job doors: the whole closed sets, now that an OBSERVE_LANDING
 * job is handed out (§10.6). Which of them fits a job is the job's kind, decided where the row is read:
 * OBSERVED and the OBSERVE step are an observation's alone (`observationRefusal`), and an observation
 * ends only OBSERVED, ERROR or CANCELLED — accepted on a landing or a promotion, an OBSERVED would be
 * written down as a job that ended without a word about its work.
 */
export const REPORTABLE_JOB_STATES: readonly IntegrationJobState[] = INTEGRATION_JOB_STATES;
export const REPORTABLE_JOB_PHASES: readonly IntegrationJobPhase[] = INTEGRATION_JOB_PHASES;

/** The states an OBSERVE_LANDING ends in (§10.6 O-J3, O-J4), and the steps it reports. */
const OBSERVATION_RESULT_STATES: ReadonlySet<string> = new Set(['OBSERVED', 'ERROR', 'CANCELLED']);
const OBSERVATION_PHASES: ReadonlySet<string> = new Set(['FETCH', 'OBSERVE']);

/**
 * Why a reported state or step does not fit this job's kind, or null when it does: OBSERVED and
 * OBSERVE belong to an observation alone, and an observation reports nothing a landing does — it
 * merges, checks and pushes nothing (§10.6).
 */
export function observationRefusal(kind: string, report: { state?: string; phase?: string | null }): string | null {
  const observes = kind === 'OBSERVE_LANDING';
  if (report.state !== undefined) {
    if (observes && !OBSERVATION_RESULT_STATES.has(report.state)) {
      return `${report.state} is not a result of an OBSERVE_LANDING job`;
    }
    if (!observes && report.state === 'OBSERVED') return `OBSERVED is not a result of a ${kind} job`;
  }
  if (report.phase != null) {
    if (observes && !OBSERVATION_PHASES.has(report.phase)) {
      return `an OBSERVE_LANDING job has no ${report.phase} step`;
    }
    if (!observes && report.phase === 'OBSERVE') return `a ${kind} job has no OBSERVE step`;
  }
  return null;
}

/** The two states a receipt is written for (§2.5 J8). */
export function jobLanded(state: string): state is 'LANDED' | 'ALREADY_LANDED' {
  return state === 'LANDED' || state === 'ALREADY_LANDED';
}

/**
 * Which exception item a finished job opens (§2.6, §4.2). Returns null for the states nobody has to
 * act on: a landing, a promotion waiting for its own approval item, and the two ways a job is taken
 * out of the queue by something that already has somebody's attention.
 */
export function openItemKindForJobState(
  state: string,
): 'INTEGRATION_CONFLICT' | 'INTEGRATION_CHECK_FAILED' | 'INTEGRATION_ERROR' | null {
  switch (state) {
    case 'CONFLICT': return 'INTEGRATION_CONFLICT';
    case 'CHECK_FAILED': return 'INTEGRATION_CHECK_FAILED';
    case 'ERROR': return 'INTEGRATION_ERROR';
    default: return null;
  }
}

/**
 * What a landing that did not land failed OF (§2.6, J-T1b): the branches conflicted, a check
 * disagreed (on the combined tree or also on the baseline), a check ran out of its budget,
 * or the machinery stopped. A conflict is answered only by a branch that changed;
 * the other classes may be answered by running the same landing again, when whoever asks can say why
 * it will come out differently.
 */
export const LANDING_FAILURE_CLASSES = ['CONFLICT', 'CHECK_FAILED', 'CHECK_TIMED_OUT', 'BASELINE_RED', 'ERROR'] as const;
export type LandingFailureClass = (typeof LANDING_FAILURE_CLASSES)[number];

/** Explicit retry treats BASELINE_RED like CHECK_FAILED; migrations 0344/0513 admit both. */
export const RETRYABLE_LANDING_FAILURE_CLASSES = ['CHECK_FAILED', 'CHECK_TIMED_OUT', 'BASELINE_RED', 'ERROR'] as const;
export type RetryableLandingFailureClass = (typeof RETRYABLE_LANDING_FAILURE_CLASSES)[number];
/** What `integration_retry` reruns: a retryable failure, or a MAIN_SYNC conflict whose branch has
 *  moved since (§3.1 M3). The CONFLICT one is queued without the retry columns, whose class check
 *  (0344/0513) admits only the retryable classes. */
export type LandingRetryFailureClass = RetryableLandingFailureClass | 'CONFLICT';

/**
 * The class of a finished job, or null for a state that is not a failure.
 *
 * Read off the job's structured result — its state, and the `timedOut` the runner sets on a check it
 * killed at its budget — never off the output: a check's own words are the delivery's, and a class
 * decided by grepping them would be decided by whatever the test happened to print.
 */
export function landingFailureClass(job: { state: string; checks: unknown; baselineRed?: boolean }): LandingFailureClass | null {
  switch (job.state) {
    case 'CONFLICT': return 'CONFLICT';
    case 'ERROR': return 'ERROR';
    case 'CHECK_FAILED': {
      if (job.baselineRed === true) return 'BASELINE_RED';
      const checks = Array.isArray(job.checks) ? job.checks : [];
      const timedOut = checks.some((check) =>
        check !== null && typeof check === 'object' && (check as { timedOut?: unknown }).timedOut === true);
      return timedOut ? 'CHECK_TIMED_OUT' : 'CHECK_FAILED';
    }
    default: return null;
  }
}

export function isRetryableLandingFailure(
  failureClass: LandingFailureClass | null,
): failureClass is RetryableLandingFailureClass {
  return (RETRYABLE_LANDING_FAILURE_CLASSES as readonly string[]).includes(failureClass ?? '');
}

/** The checks the runner ran, as it reports them back. `outputTail` is clipped by the runner. */
export interface IntegrationCheckResult {
  /** PATHS_EXEMPT: only the repository's exempt paths changed (§11 K2), with `files`. TASK_EXEMPT: the
   *  task is exempt from the landing check (§12.15 P-C2), with `reason`. Either is a skip, not a pass. */
  skipped?: 'PATHS_EXEMPT' | 'TASK_EXEMPT';
  files?: string[];
  reason?: string;
  /** GITHUB_CHECK: a required check that failed on the landing's pull request, written by the server (J-T16). */
  name: 'TASK_ACCEPTANCE' | 'MERGE_CHECK' | 'LANDING_CHECK' | 'GITHUB_CHECK';
  github?: IntegrationGithubCheck;
  command: string;
  expectedExitCode: number;
  exitCode: number | null;
  timedOut: boolean;
  killed?: boolean;
  durationMs: number;
  outputTail: string;
  /** LANDING_STEP_SHELL: the failed command run again in the baseline view (landing-baseline.ts). */
  baseline?: IntegrationCheckBaselineRun;
}

/** The check the runner is told to run (§2.3 `IntegrationJobCommand`). */
export interface IntegrationCheckSpec {
  name: 'TASK_ACCEPTANCE' | 'MERGE_CHECK' | 'LANDING_CHECK';
  command: string;
  expectedExitCode: number;
  timeoutSeconds: number;
}

/**
 * The budget a check with no declared one gets: the same hour an EXECUTABLE acceptance command gets
 * when its task declares no `acceptanceTimeoutSeconds`.
 */
export const DEFAULT_CHECK_TIMEOUT_SECONDS = 3_600;

/**
 * How long a claimed job may go without a heartbeat before another runner may take it (J-T3). Ten
 * minutes is long enough for a slow check to be mid-command and short enough that a runner that
 * died does not hold a repository's serial slot for an afternoon.
 */
export { INTEGRATION_CLAIM_STALE_MS } from '@orbit/shared';

/** What `checksFor` reads off a job: the fields its two checks are built from. The claim returns
 *  them with the row it takes, and the integration view reads the same columns for a job's limit. */
export interface IntegrationCheckSource {
  kind: string;
  promotionSourceKind: string | null;
  /** The acceptance of the task whose session the job names (see `checksFor`). */
  acceptanceCommand: string | null;
  acceptanceExpectedExitCode: number | null;
  acceptanceTimeoutSeconds: number | null;
  /** Where the job lands and the upstream. */
  targetRef?: string;
  upstreamRef?: string;
  skipMergeCheck: boolean;
}

/**
 * The commands to run on the combined tree (§2.4 J-S5), in the order a person would run them: the
 * task's own acceptance first, because a task that cannot pass its own criterion on the merged tree
 * is the narrower failure and the one whose owner is obvious.
 *
 * A task with no acceptance command contributes none. That is not a gap: an EVIDENCE_JUDGMENT or
 * OWNER_CONFIRMED task was settled by somebody looking at it, and there is no command to re-run.
 *
 * ONE GENERATION MAY SKIP ITS CHECK. `integration_skip_merge_check` queues a landing with the merge
 * check NOT RUN, because the account owner agreed the check is what is red rather than the delivery
 * (§2.4 J-S5, 0393) — so no LANDING_CHECK spec is built and the runner's CHECK phase does not happen
 * at all. The task's own acceptance is deliberately NOT skipped with it: the check the owner was
 * asked about is the project's, and a task whose own criterion cannot pass on the combined tree is a
 * statement about that task that no approval here chose to waive. This is the only place a check
 * disappears, and it disappears for the job whose row says so — the next generation is queued with
 * the flag false and is handed its check like any other.
 */
export function checksFor(row: IntegrationCheckSource): IntegrationCheckSpec[] {
  // Phase 2 check-free staging (agent-first-landing.md §5.1): STAGE_TASK runs zero project checks.
  if (row.kind === 'STAGE_TASK') return [];
  const checks: IntegrationCheckSpec[] = [];
  // Which checks a job runs is decided by WHAT IT IS PUTTING WHERE (§3.4 M-S3). A landing on the
  // project branch runs the task's own acceptance on the combined tree, and so does a `TASK_BRANCH`
  // promotion — it is one task's work arriving on the upstream, and the task's acceptance command is
  // the criterion the whole thing was judged by. A `PROJECT_BRANCH` promotion runs the project's
  // merge check and nothing else: every task it carries already passed its own acceptance on the
  // line, and the session the job names belongs to one of those tasks only so the queue can find a
  // checkout to work in — the job itself names no task, which is why `row.acceptanceCommand` here is
  // that session's task's and not the promotion's.
  const taskAcceptanceApplies = row.kind === 'LAND_TASK' || row.promotionSourceKind === 'TASK_BRANCH';
  if (taskAcceptanceApplies && row.acceptanceCommand && row.acceptanceExpectedExitCode != null) {
    checks.push({
      name: 'TASK_ACCEPTANCE',
      command: row.acceptanceCommand,
      expectedExitCode: row.acceptanceExpectedExitCode,
      timeoutSeconds: checkTimeoutSeconds('TASK_ACCEPTANCE', row),
    });
  }
  return checks;
}

/**
 * The budget `checksFor` gives the check of this name: the task's acceptance its own budget, or the
 * default budget. Also what a timed-out check's item records as the limit it was stopped at.
 */
export function checkTimeoutSeconds(
  name: IntegrationCheckSpec['name'],
  row: Pick<IntegrationCheckSource, 'acceptanceTimeoutSeconds'>,
): number {
  if (name === 'TASK_ACCEPTANCE') return row.acceptanceTimeoutSeconds ?? DEFAULT_CHECK_TIMEOUT_SECONDS;
  return DEFAULT_CHECK_TIMEOUT_SECONDS;
}

/**
 * How long a running job's current step may go without a report before the integration view says
 * it timed out (§1.6 `inFlightJobs`, §2.2 J-T9); null for a job that is not running.
 *
 * This is §7.2 V6's one definition: `inFlightJobs.timedOut`, the retry doors, the abandon door and
 * the stop J-T8 makes all read it here.
 *
 * A v2 claim (§2.2 J-T4) reports every 30 seconds whatever it is doing, so ten minutes of silence is
 * a lost runner in every phase: the limit is the lease, checking included. A LEGACY claim reports
 * only when a step STARTS and says nothing during it, so a healthy check is silent for as long as it
 * runs: while checking, the limit is every check's budget plus the lease. Every other legacy step is
 * git work, and the lease is what J-T3 already treats as a lost claim.
 */
export function integrationJobLimitSeconds(
  job: IntegrationCheckSource & {
    state: string; phase: string | null; progressProtocol?: string | null;
  },
): number | null {
  if (job.state !== 'RUNNING') return null;
  const lease = INTEGRATION_CLAIM_STALE_MS / 1_000;
  if (job.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL) return lease;
  if (job.phase !== 'CHECK') return lease;
  // Legacy claims can be silent for both the combined check and K3 attribution. V2 renews
  // throughout preparation and both runs, so its lease remains unchanged.
  return checksFor(job).reduce((total, check) => total + check.timeoutSeconds * (job.kind === 'LAND_TASK' && check.name === 'LANDING_CHECK' ? 2 : 1), lease);
}

/** How many jobs one runner is handed per heartbeat (J-T2's dispatch). */
export const INTEGRATION_JOBS_PER_HEARTBEAT = 2;

/**
 * Maximum concurrent RUNNING normal/heavy integration jobs (`LANDING_STEP_SHELL`, `LAND_TASK`,
 * `CHECK_PROMOTION`, `LAND_PROMOTION`) on a runner at once. Each `LANDING_STEP_SHELL` step has a
 * distinct serial key so parallel steps can run together, but without a runner-level ceiling, 7+
 * concurrent worktree checkouts and builds can pile onto one 4-core / 8 GiB Cloud Runner and
 * saturate its memory and network-backed XFS volume.
 */
export const MANAGED_RUNNER_MAX_CONCURRENT_INTEGRATION_JOBS = 2;
export const SELF_HOSTED_MAX_CONCURRENT_INTEGRATION_JOBS = 4;

/**
 * Lightweight git control job kinds that receive dedicated fast-lane concurrency slots (+2 per
 * runner) separate from the normal/heavy cap so they never queue behind saturated
 * `LANDING_STEP_SHELL` verification jobs.
 */
export const FAST_LANE_INTEGRATION_JOB_KINDS = [
  'STAGE_TASK',
  'PREPARE_CANDIDATE',
  'LAND_CANDIDATE',
  'OBSERVE_LANDING',
] as const satisfies readonly IntegrationJobKind[];
export type FastLaneIntegrationJobKind = (typeof FAST_LANE_INTEGRATION_JOB_KINDS)[number];

/** Whether an integration job kind runs in the dedicated fast-lane concurrency pool. */
export function isFastLaneIntegrationJobKind(kind: string): kind is FastLaneIntegrationJobKind {
  return (FAST_LANE_INTEGRATION_JOB_KINDS as readonly string[]).includes(kind);
}

/**
 * Dedicated fast-lane concurrency slots per runner reserved exclusively for
 * `FAST_LANE_INTEGRATION_JOB_KINDS`. Normal/heavy jobs (`LANDING_STEP_SHELL`, legacy check/land
 * kinds) can never consume these slots, and simultaneous fast-lane jobs are bounded independently
 * by this cap.
 */
export const FAST_LANE_MAX_CONCURRENT_INTEGRATION_JOBS = 2;

/** The capability a runner declares before it is handed any of this (J-T2). */
export const INTEGRATION_JOB_CLAIM = 'integration-job/v1';

/**
 * The capability a runner declares, beside `integration-job/v1`, before it is handed an OBSERVE_LANDING
 * (§10.6): it knows the command's `observeTasks` and answers OBSERVED. A job no such runner can claim
 * stays QUEUED, as a landing waits for a runner that takes integration jobs (C-T2). The same capability
 * says the runner takes a TASK_BRANCH command named by its commit (O-L5). Its runner twin is
 * `integrationObserveCapabilityV1` in `src/runner-go/integrate.go`.
 */
export const INTEGRATION_OBSERVE_CLAIM = 'integration-observe/v1';

/**
 * The capability a runner declares when it speaks the periodic progress protocol (§2.2 J-T4): a
 * report inside every 30 seconds, a synchronous `phase = PUSH` report before it pushes, and a stop
 * read off every answer. A claim made by a runner that declared it records `progress_protocol = 'v2'`;
 * every other claim (and every claim made before this existed) is legacy.
 */
export const INTEGRATION_PROGRESS_V2 = 'integration-progress/v2';

/** What `progress_protocol` holds for a v2 claim. NULL is legacy; the column's CHECK admits only
 *  this value, so a typo cannot quietly turn a v2 claim into a legacy one. */
export const INTEGRATION_PROGRESS_V2_PROTOCOL = 'v2';

/**
 * §2.2 J-T4's push boundary, for one job's CURRENT claim: has this claim got as far as pushing?
 *
 * A v2 claim answers from the row fact the synchronous PUSH report writes —
 * `push_reported_generation = claim_generation` — and never from `phase`. A legacy claim has only
 * `phase`, and both `PUSH` and `VERIFY` count: the runner reports VERIFY after it pushed, so a
 * cancel accepted at VERIFY would record a merge that happened as CANCELLED.
 *
 * Not RUNNING is not past the boundary: there is no push in flight.
 */
export function pushBoundaryPassed(job: {
  state: string;
  phase: string | null;
  progressProtocol: string | null;
  pushReportedGeneration: bigint | null;
  claimGeneration: bigint;
}): boolean {
  if (job.state !== 'RUNNING') return false;
  if (job.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL) {
    return job.pushReportedGeneration != null && job.pushReportedGeneration === job.claimGeneration;
  }
  return job.phase === 'PUSH' || job.phase === 'VERIFY';
}

/**
 * The capability a runner declares when it honours an automatic landing's one extra rule (§3.3
 * M-T12): land only onto the upstream tip the check ran against, and when the upstream has moved,
 * merge nothing and report READY so the owner is asked. A runner that has not declared it would
 * check the moved tip again and merge it (M5), which is the right thing after an owner's press and
 * not a thing the Automatic setting authorizes — so the platform confirms nothing by itself for a
 * landing such a runner would do, and never hands one an automatic landing to do. Its runner twin
 * is `promotionAutomaticLandCapabilityV1` in `src/runner-go/integrate.go`.
 */
export const PROMOTION_AUTOMATIC_LAND = 'promotion-automatic-land/v1';

/** Longest check output an item and a job row carry, per §2.1 (`outputTail` ≤ 16 KB). */
export const MAX_CHECK_OUTPUT_TAIL = 16 * 1_024;

/**
 * J1's serial key: the repository and the ref being written, so that two PROJECTS landing into the
 * same branch of the same repository are serialised against each other and not merely two tasks of
 * one project. A promotion's own check runs against no ref and takes a key of its own rather than
 * occupying main's slot while it runs, and so does an observation, which writes no ref at all
 * (§10.4: `canonical_repo_url || '#observe:' || project_id`).
 */
export function integrationSerialKey(input: {
  kind: IntegrationJobKind;
  canonicalRepoUrl: string;
  targetRef: string;
  projectId: string;
}): string {
  if (input.kind === 'OBSERVE_LANDING') return `${input.canonicalRepoUrl}#observe:${input.projectId}`;
  return input.kind === 'CHECK_PROMOTION'
    ? `${input.canonicalRepoUrl}#check:${input.projectId}`
    : `${input.canonicalRepoUrl}#${input.targetRef}`;
}

/**
 * The key that makes enqueue idempotent on the FACT rather than on the request (§2.1). A task's
 * first landing is generation 1 forever; asking for another is asking for generation 2.
 */
export function integrationIdempotencyKey(input: {
  kind: IntegrationJobKind;
  subjectId: string;
  generation: number;
}): string {
  return `ij:v1:${input.kind}:${input.subjectId}:${input.generation}`;
}

/**
 * The key of the landing `queueLandingBehindTheWork` owes: one per task per GENERATION OF ITS WORK —
 * the session whose finish ended the work, at that finish (§2.3 J-T1e).
 *
 * Not the landing's own generation, which every DONE advances. The rule is pulled by an
 * `ALREADY_LANDED` about a branch the work did not end on, and a DONE written again over work that
 * has not moved pulls it again: J-T1a queues a landing of its own for every DONE, frozen to the same
 * started branch, and the line answers the same thing about it. J3's index cannot tell — the landing
 * owed the first time is out of flight by then — and a second one would be a second job for the same
 * commits and, when it fails, a second item about the same failure, which J5 does not let the
 * platform produce by itself. So the key names the fact that makes a landing owed: the work, as it
 * ended. The same work asked about again inserts nothing, because the key is UNIQUE and the database
 * refuses it whoever asks. Work that moved is a key of its own: a session reopened and finished again
 * has a later finish, a later session is another id, and nothing else reaches a work branch — the
 * runner commits a checkout when it finishes the session (SR13).
 */
export function landingBehindTheWorkKey(input: {
  taskId: string;
  sessionId: string;
  finishedAt: Date;
}): string {
  return `ij:v1:LAND_TASK:${input.taskId}:behind:${input.sessionId}@${input.finishedAt.toISOString()}`;
}

/** `refs/heads/x` → `x`, which is how a receipt spells a branch (the runner reports short names). */
export function shortBranchName(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

/** The columns every reader of a job needs. Kept here so the service and the read model agree. */
export const INTEGRATION_JOB_COLUMNS = {
  id: true,
  projectId: true,
  ownerId: true,
  codebaseId: true,
  kind: true,
  generation: true,
  taskId: true,
  sessionId: true,
  serialKey: true,
  targetRef: true,
  upstreamRef: true,
  sourceRef: true,
  state: true,
  phase: true,
  runnerId: true,
  claimGeneration: true,
  claimLeaseOwner: true,
  claimedAt: true,
  heartbeatAt: true,
  cancelRequestedAt: true,
  sourceSha: true,
  targetShaBefore: true,
  upstreamSha: true,
  mainSyncSha: true,
  testedSha: true,
  testedTreeSha: true,
  landedSha: true,
  landedTreeSha: true,
  aheadOfUpstream: true,
  checks: true,
  skipMergeCheck: true,
  skipReason: true,
  skipApprovedByUserId: true,
  skipApprovalId: true,
  conflicts: true,
  errorCode: true,
  errorDetail: true,
  receiptIds: true,
  createdAt: true,
  startedAt: true,
  finishedAt: true,
} as const;

export type IntegrationJobRow = Prisma.ProjectIntegrationJobGetPayload<{
  select: typeof INTEGRATION_JOB_COLUMNS;
}>;

/** What a person is told an integration is doing right now (§2.7, read by the project page). */
export interface IntegrationJobView {
  id: string;
  kind: IntegrationJobKind;
  generation: number;
  taskId: string | null;
  state: IntegrationJobState;
  phase: IntegrationJobPhase | null;
  targetRef: string;
  sourceRef: string;
  sourceSha: string | null;
  testedSha: string | null;
  testedTreeSha: string | null;
  landedSha: string | null;
  landedTreeSha: string | null;
  aheadOfUpstream: number | null;
  checks: IntegrationCheckResult[];
  /**
   * Set when this landing ran with no merge check, because the account owner approved skipping it
   * (§2.4 J-S5). An empty `checks` means nothing ran; this is what says whether that was the
   * project having no check or somebody having decided this one did not need it.
   */
  skippedCheck: SkippedMergeCheckRecord | null;
  conflicts: string[];
  errorCode: IntegrationErrorCode | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
}

export function integrationJobView(row: IntegrationJobRow): IntegrationJobView {
  return {
    id: row.id,
    kind: row.kind as IntegrationJobKind,
    generation: row.generation,
    taskId: row.taskId,
    state: row.state as IntegrationJobState,
    phase: (row.phase ?? null) as IntegrationJobPhase | null,
    targetRef: row.targetRef,
    sourceRef: row.sourceRef,
    sourceSha: row.sourceSha,
    testedSha: row.testedSha,
    testedTreeSha: row.testedTreeSha,
    landedSha: row.landedSha,
    landedTreeSha: row.landedTreeSha,
    aheadOfUpstream: row.aheadOfUpstream,
    checks: Array.isArray(row.checks) ? (row.checks as unknown as IntegrationCheckResult[]) : [],
    skippedCheck: skippedMergeCheck(row),
    conflicts: row.conflicts,
    errorCode: (row.errorCode ?? null) as IntegrationErrorCode | null,
    createdAt: row.createdAt,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
  };
}

/**
 * The title an exception item about this job carries (§4.2). Built from the job and the task's own
 * title, both of which are immutable by the time an item is opened, so a replay reads the same — as
 * is the project's main branch a promotion merges into (`mainBranch`, null with no repository bound:
 * main), which cannot change once the line has started (L4).
 */
export function integrationItemTitle(
  state: string,
  kind: string,
  taskTitle: string,
  mainBranch: string | null = null,
  /** A promotion's source (`project_promotion.source_kind`), for the job of a candidate. */
  promotionSourceKind: string | null = null,
  /** The job's error code (for `state = 'ERROR'`), when the title names a specific machine error. */
  errorCode: string | null = null,
): string {
  // A promotion's failure is not about one task — it is about the branch the owner was going to be
  // asked to merge — so it is named after that rather than after whichever task landed last. An
  // observation's is about the line it could not look at (§10.6 O-J4). A TASK_BRANCH candidate's
  // branch IS one task's, and a MAIN line has no project branch to name (§10.5 O-L8).
  const subject = kind === 'LAND_TASK' || kind === 'STAGE_TASK' ? taskTitle
    : kind === 'OBSERVE_LANDING' ? `looking for finished work on ${mainBranch ?? 'main'}`
      : promotionSourceKind === 'TASK_BRANCH' ? `merging “${taskTitle}” into ${mainBranch ?? 'main'}`
        : `merging the project branch into ${mainBranch ?? 'main'}`;
  switch (state) {
    case 'CONFLICT': return `Merge conflict: ${subject}`;
    case 'CHECK_FAILED': return `Checks failed on the combined tree: ${subject}`;
    default:
      if (errorCode === CHECK_KILLED_ERROR_CODE) {
        return kind === 'LAND_TASK' || kind === 'STAGE_TASK'
          ? `Landing check killed: ${subject}`
          : `Integration check killed: ${subject}`;
      }
      return `Integration error: ${subject}`;
  }
}

/** `IC:`/`ICF:`/`IE:` + the job, per §4.2: one failed job is one item however often it is replayed. */
export function integrationDedupeKey(state: string, jobId: string): string {
  switch (state) {
    case 'CONFLICT': return `IC:${jobId}`;
    case 'CHECK_FAILED': return `ICF:${jobId}`;
    default: return `IE:${jobId}`;
  }
}

// ── when a task's landing may be judged, and which branch that judgment is about ───────────────

/**
 * One work session of a landing's task, as the two rules below read it.
 *
 * Every field here is the runner's finalize's, not this process's opinion: `finishedAt` is written
 * after the runner committed the checkout (SR13), `worktreeBranch` is where that checkout's HEAD
 * ended, and `branch` is the branch the session was STARTED on. The last two are the same branch
 * unless the agent made one of its own mid-session (`git checkout -b`), which is exactly the case
 * where a landing handed the started branch learns nothing about the work.
 */
export interface LandingWorkSessionFacts {
  sessionId: string;
  /** The branch the session was started on — what an enqueue freezes (§2.3 J-T1a). */
  branch: string | null;
  /** Where its checkout's HEAD ended, as the finalize reported it. */
  worktreeBranch: string | null;
  /** When the runner finished with the checkout. Null while the session can still commit. */
  finishedAt: Date | null;
  /** The runner the session's checkout is on, which is where a landing for it can be worked. */
  runnerId: string | null;
}

/** The branch a session ended on. `worktree_branch` when the runner said, else the started branch. */
function endedOnBranch(session: LandingWorkSessionFacts): string | null {
  return session.worktreeBranch ?? session.branch;
}

/**
 * The branch a task's work ENDED on: of the work sessions that have finished, the one that finished
 * LAST, spelled as the branch its checkout's HEAD ended on, with the finish that ended it — which is
 * the generation of the work a landing for it is owed for (`landingBehindTheWorkKey`). Null when
 * nothing has finished on a branch, which is "cannot tell" rather than "nothing".
 *
 * WHY THE LAST TO FINISH, AND NOT THE NEWEST SESSION
 * ==================================================
 * `enqueueForDoneTask` freezes the NEWEST work session at the moment the DONE is written (J-T1a), and
 * that is the right branch for the landing exactly while the task's work has stopped moving. It is
 * written while a session can still be running, and then "newest" and "the one that holds the work"
 * come apart: on 2026-09-23 this task had a 151-turn session in flight and a one-turn retry beside it
 * that had already FAILED, and the DONE — written after both had started — froze the retry's branch,
 * whose tip was the project branch's tip. The line answered ALREADY_LANDED about a branch that
 * carried nothing, and the commit the running session made afterwards had no route to the line: it
 * took two hand cherry-picks (789a8fffc onto the project branch, then that onto the upstream) to get
 * it anywhere. The session that finishes LAST is the one whose commits the task's work does not
 * predate, so its branch is the one a landing for this task is about.
 *
 * `null` is not `NO_BRANCH`: a task whose sessions have not finished yet has work that may still
 * move, and `landingWorkHasSettled` is the question asked about that, separately.
 */
export function workBranchEndedOn(
  sessions: ReadonlyArray<LandingWorkSessionFacts>,
): { sessionId: string; branch: string; finishedAt: Date } | null {
  let best: { sessionId: string; branch: string; finishedAt: Date } | null = null;
  for (const session of sessions) {
    if (session.finishedAt === null) continue;
    const branch = endedOnBranch(session);
    if (branch === null) continue;
    const better = best === null
      || session.finishedAt.getTime() > best.finishedAt.getTime()
      // Two sessions can finish in the same millisecond; the id is the tie-break, and v7 uuids make
      // it the later session as well.
      || (session.finishedAt.getTime() === best.finishedAt.getTime() && session.sessionId > best.sessionId);
    if (better) best = { sessionId: session.sessionId, branch, finishedAt: session.finishedAt };
  }
  return best;
}

/**
 * Whether the task's work has stopped moving: every work session of it has finished.
 *
 * A task with no work sessions at all has settled — there is nothing to wait for, and its landing
 * could not have been queued in the first place (J-T1a refuses work with no branch).
 *
 * `finished_at`, and not a terminal `status`, for the reason `project-criterion-landing.ts` gives
 * about its own reading: the finish is recorded after the runner committed the checkout (SR13), so
 * it is the only column that says the branch cannot grow. What that costs, said rather than left to
 * be discovered: a session that reaches a terminal status with no finish recorded — an end whose
 * finalize killed the runner, or a row from a build older than this column — holds its task's
 * landings until it is revived and finishes. Measured on 2026-09-23: two such rows on this
 * deployment, both from 2026-09-15, neither with a landing queued; and a landing held that way is
 * visible rather than silent (it stays `QUEUED`, and the criteria stop reading the task as "nothing
 * to land" because no job ever answered about it).
 */
export function landingWorkHasSettled(sessions: ReadonlyArray<LandingWorkSessionFacts>): boolean {
  return sessions.every((session) => session.finishedAt !== null);
}

/**
 * Whether an answer taken at `claimedAt` was taken before the task's work had settled — the timing
 * this rule exists to remove (§2.6 J-T1a).
 *
 * The runner commits a worktree when it FINISHES the session, and a landing is queued by the DONE
 * that ends it: the two are the same beat, so the line can be handed a branch that carries nothing
 * yet and answer the only thing it can answer about such a branch, `ALREADY_LANDED` — a terminal
 * answer which by design is never re-queued, while the commit arrives seconds later. This rule's own
 * first delivery was lost that way on 2026-09-22 (the line answered at 04:23:09Z, the commit
 * appeared at 04:23:24Z), and the 2026-09-23 incident above is the same window with the work on a
 * second branch.
 *
 * `claimedAt` null is an answer nobody can date, and an undated answer is not one to write down as
 * final: the next claim dates it, and a claim always sets it.
 */
export function landingJudgedTooEarly(
  claimedAt: Date | null,
  sessions: ReadonlyArray<LandingWorkSessionFacts>,
): boolean {
  if (claimedAt === null) return true;
  // Work that has not finished cannot have been looked at after it did — the same question the
  // claim guard's SQL asks, so it is asked here through the same predicate rather than restated.
  if (!landingWorkHasSettled(sessions)) return true;
  return sessions.some((session) => session.finishedAt!.getTime() > claimedAt.getTime());
}

/**
 * Whether this `ALREADY_LANDED` is an answer about a branch the task's work did not end on.
 *
 * The answer is true of the branch the line was handed and says nothing about any other one, so when
 * the work ended somewhere else the landing has delivered nothing and never will: the job is
 * terminal, a terminal job is not offered again (§2.2 J-T3), and the branch holding the commits is
 * not on anybody's queue. `queueLandingBehindTheWork` is what closes it.
 */
export function landingLeftWorkBehind(
  job: { sourceRef: string },
  sessions: ReadonlyArray<LandingWorkSessionFacts>,
): boolean {
  const ended = workBranchEndedOn(sessions);
  return ended !== null && `refs/heads/${ended.branch}` !== job.sourceRef;
}

/**
 * Whether a promotion's check looked at the branch the task's work ENDED on — the question
 * `jobSawTheFinishedBranch` asks for the criterion lane, asked here about a candidate (§3.4, J-T1e
 * one level up).
 *
 * A `TASK_BRANCH` candidate's source is resolved by the check itself and written onto the candidate
 * as the commit the owner is about to be asked about (M-S1, 0293), so "the tip the owner is asked
 * about is the tip of the branch the work ended on" is only true when the check looked at that
 * branch. `jobSawTheFinishedBranch` in `projects/project-criterion-landing.ts` is the same condition
 * written for the criterion lane's audit — read it there. Two things differ, and both are this
 * caller's:
 *
 *  - it asks about the TASK's work sessions rather than about the job's own one, for the reason
 *    `landingLeftWorkBehind` gives: an enqueue freezes the NEWEST session, and the session that
 *    holds the work may be another one;
 *  - it does not read `worktree_dirty`. That column says what a finish could not commit, and a
 *    session that has already ended is not something this guard can wait for: a candidate held on it
 *    would be fetched, merged and checked again once per heartbeat with no answer at the end of it.
 *    What that costs, said rather than left to be discovered: a commit made afterwards from that
 *    session's own Commit action lands after the card was drawn, which no freeze can have seen. The
 *    lane that DOES read it is asking a different question — not "may the owner be asked now" but
 *    "does this task have nothing of its own at all" — where withholding is free.
 *
 * `false` covers two things, and the caller acts on the first of them only: the check looked at
 * another branch — the work is elsewhere, and `refileCandidateBehindTheWork` files the candidate that
 * branch is owed — or nothing finished on a branch at all, which `workBranchEndedOn` refuses to guess
 * at and which no re-check of THIS candidate could ever learn about, so the candidate stands as the
 * DONE left it.
 */
export function checkSawTheFinishedBranch(
  check: { sourceRef: string },
  sessions: ReadonlyArray<LandingWorkSessionFacts>,
): boolean {
  const ended = workBranchEndedOn(sessions);
  return ended !== null && `refs/heads/${ended.branch}` === check.sourceRef;
}

/**
 * The landing a task is owed after the line answered `ALREADY_LANDED` about a branch its work did not
 * end on: the NEXT generation, bound to the branch the work ended on (§2.3 J-T1a, §2.6).
 *
 * A generation rather than a re-pointed row, because that is what a second look at the same task IS
 * here: the first row says what the line was handed and what it answered, and this one is a landing
 * for the branch the work actually ended on — the row a DONE would have queued had it been written
 * after the work settled rather than during it. The generation counter, the idempotency key and the
 * serial key all already work this way.
 *
 * Answers null when there is nothing to offer: no finished session names a branch, the project's
 * binding is gone, a landing of this task is already in flight for that branch (J3's index), or this
 * generation of the work has been owed its landing already — however many times it is asked about,
 * and whoever asks (`landingBehindTheWorkKey`).
 */
export async function queueLandingBehindTheWork(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    sessions: ReadonlyArray<LandingWorkSessionFacts>;
  },
): Promise<LandingQueued | null> {
  const ended = workBranchEndedOn(input.sessions);
  if (ended === null) return null;
  const codebase = await tx.projectCodebase.findFirst({
    where: { projectId: input.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  if (!codebase) return null;
  const session = input.sessions.find((row) => row.sessionId === ended.sessionId)!;
  const sealedPolicy = await hasSealedLandingPolicy(tx, input.projectId);
  if (sealedPolicy) {
    const queued = await queueStageTask(tx, {
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: input.taskId,
      codebase,
      session: { id: session.sessionId, branch: ended.branch, runnerId: session.runnerId },
      idempotencyKey: `ij:v1:STAGE_TASK:${input.taskId}:behind:${ended.sessionId}@${ended.finishedAt.toISOString()}`,
      cause: 'BEHIND_WORK',
    });
    return queued === null ? null : { kind: 'STAGE_TASK', jobId: queued.jobId };
  }
  return queueLandingForWork(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: input.taskId,
    codebase,
    session: { id: session.sessionId, branch: ended.branch, runnerId: session.runnerId },
    // The line's own two refs decide which of the two things a landing is (§2.3): a project that
    // integrates into its upstream has no branch of its own to land on, and gets a candidate.
    line: codebase.integrationRef === codebase.upstreamRef ? 'MAIN' : 'PROJECT_BRANCH',
    idempotencyKey: landingBehindTheWorkKey({
      taskId: input.taskId,
      sessionId: ended.sessionId,
      finishedAt: ended.finishedAt,
    }),
    cause: 'BEHIND_WORK',
  });
}

/**
 * One landing queued with its merge check NOT RUN (`integration_skip_merge_check`, §2.4 J-S5,
 * migration 0393), as the person who approved it and the reason they gave.
 *
 * It rides on the generation it was asked for and nowhere else: the project's
 * `merge_check_command` is not touched, so the next landing and every promotion check run as they
 * did. The check is skipped, never passed — `checksFor` hands the runner no LANDING_CHECK at all, and
 * the row keeps this so that a landing whose checks array is empty cannot be read as a green one.
 */
export interface LandingSkipMergeCheck {
  /** Why this check should not hold up this landing, in the requester's own words. */
  reason: string;
  /** Whose yes it is: the decider of the card, or the account owner on their own channel. */
  approvedByUserId: string;
  /** The confirmation card, when there was one. Null for the account owner's own press. */
  approvalId?: string | null;
}

/** What a skipped landing's records say about it — read off the job row by everything that shows it. */
export interface SkippedMergeCheckRecord {
  reason: string;
  approvedByUserId: string;
  approvalId: string | null;
}

/**
 * The skip this job carried, or null for the overwhelming majority of rows that ran their check.
 *
 * Read back rather than reconstructed, so the three facts a person needs — that the check did not
 * run, who said it need not, and why — come off the one row that recorded them. A row whose flag is
 * set but whose reason or approver is missing cannot exist (0393's CHECK), so this is a read and not
 * a validation; NULL is the honest answer for a row written before the columns existed.
 */
export function skippedMergeCheck(job: {
  skipMergeCheck: boolean;
  skipReason: string | null;
  skipApprovedByUserId: string | null;
  skipApprovalId: string | null;
}): SkippedMergeCheckRecord | null {
  if (!job.skipMergeCheck || !job.skipReason || !job.skipApprovedByUserId) return null;
  return {
    reason: job.skipReason,
    approvedByUserId: job.skipApprovedByUserId,
    approvalId: job.skipApprovalId,
  };
}

/** Why a rerun was asked for, as migration 0344 records it on the generation it queued — a task's
 *  landing, or (0368) a blocked candidate's check. */
export interface LandingRetryRequest {
  /** The failed generation this one runs again. */
  ofJobId: string;
  /** CONFLICT only for the generation a task's own work session fixed (§12.5 W7; 1501 admits it, ruling R1). */
  failureClass: LandingRetryFailureClass;
  reason: string;
  /** Exactly one requester is recorded by migration 0380. */
  requestedBySessionId?: string;
  requestedByUserId?: string;
}

/**
 * End a RUNNING landing whose runner stopped reporting past its limit, for the retry that replaces it
 * in the same transaction (§2.2 J-T9). Nobody reported this end, so it is the platform's: ERROR, the
 * step it was last at, and whether that step was past the push.
 *
 * WHICH ERROR CODE IS J12'S ONE RULE, AND IT BRANCHES ON THE KIND OF JOB. A `CHECK_PROMOTION` never
 * pushes — `promoteOnce` answers READY before M-S4 is reached (`integrate.go:716-720`) — so a check
 * whose runner is gone is `RUNNER_LOST` whatever its claim was. `LAND_TASK` and `LAND_PROMOTION` do
 * push, and can only be called `RUNNER_LOST` when the server KNOWS nothing was pushed: the current
 * claim is a v2 one and `push_reported_generation IS NULL`. A v2 claim reports PUSH synchronously and
 * waits for the answer, so its silence without that report proves it never pushed. Everything else
 * is `PUSH_OUTCOME_UNKNOWN`: a legacy claim's PUSH report is best-effort on the way out and cannot
 * prove the negative, and a `push_reported_generation` left by an earlier claim (a takeover of a
 * legacy one) says a push may have happened under it.
 *
 * A compare-and-set on what the timeout was judged from: still RUNNING, and the heartbeat the read
 * saw. A report, a takeover claim or a result that arrived since moved one of them, and the caller is
 * told so rather than ending a job that is talking again. The claim generation moves with it, so a
 * runner that was alive after all is refused when it reports. The answer is the error code written,
 * or null when the compare-and-set lost.
 */
export function timedOutErrorCode(job: {
  kind: string;
  progressProtocol: string | null;
  pushReportedGeneration: bigint | null;
}): 'RUNNER_LOST' | 'PUSH_OUTCOME_UNKNOWN' {
  // A check answers READY before the push step exists for it, so nothing about it can have pushed;
  // an observation only reads (§10.6), so neither can it.
  if (job.kind === 'CHECK_PROMOTION' || job.kind === 'OBSERVE_LANDING') return 'RUNNER_LOST';
  // LAND_TASK / LAND_PROMOTION: only a v2 claim that never recorded a PUSH can prove the negative.
  if (job.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL && job.pushReportedGeneration == null) {
    return 'RUNNER_LOST';
  }
  return 'PUSH_OUTCOME_UNKNOWN';
}

/** Which door ended a timed-out attempt, for the timeline's `TIMED_OUT` fact (§2.9 LS2). The two
 *  the job row cannot tell apart from an ordinary J-T9 end are the candidate's recheck gate and
 *  M-T13's retirement, which today write the same `error_detail` as the retry door. */
export type TimeoutEndCause = 'RETRY' | 'RECHECK' | 'M13' | 'STOP' | 'SUPERSEDE' | 'TASK_REOPEN' | 'SKIP_CHECK'
  | typeof PROJECT_DONE_CAUSE;

export async function endTimedOutLanding(
  tx: Prisma.TransactionClient,
  job: { jobId: string; kind: string; phase: string | null; heartbeatAt: Date | null; startedAt: Date;
         limitSeconds: number | null; runnerName: string | null; round?: number | null },
  cause: TimeoutEndCause = 'STOP',
): Promise<'RUNNER_LOST' | 'PUSH_OUTCOME_UNKNOWN' | null> {
  // J12 reads the current claim's protocol and the push fact off the row rather than off a caller:
  // every door that ends a timed-out job (the retry door, the abandon door, M-T13, the stop J-T8
  // makes) takes its answer from this one function, and each of them sees the row as it is now.
  const [claim] = await tx.$queryRaw<Array<{
    progressProtocol: string | null; pushReportedGeneration: bigint | null; claimGeneration: bigint;
  }>>(Prisma.sql`
    SELECT "progress_protocol" AS "progressProtocol",
           "push_reported_generation" AS "pushReportedGeneration",
           "claim_generation" AS "claimGeneration"
      FROM "project_integration_job"
     WHERE "id" = ${job.jobId}::uuid`);
  const errorCode = timedOutErrorCode({
    kind: job.kind,
    progressProtocol: claim?.progressProtocol ?? null,
    pushReportedGeneration: claim?.pushReportedGeneration ?? null,
  });
  // §2.2 J-T4's push boundary, as the row states it: a v2 claim is past it when the server recorded
  // a PUSH under this very generation; a legacy claim only has `phase` to say so, where VERIFY is
  // reported after the push and counts with PUSH.
  const pushRecorded = claim?.progressProtocol === INTEGRATION_PROGRESS_V2_PROTOCOL
    ? claim.pushReportedGeneration != null && claim.pushReportedGeneration === claim.claimGeneration
    : job.phase === 'PUSH' || job.phase === 'VERIFY';
  const detail = {
    detail: `no report from ${job.runnerName ? `runner ${job.runnerName}` : 'its runner'} within `
      + `${Math.round((job.limitSeconds ?? 0) / 60)} minutes`,
    phase: job.phase,
    lastReportAt: (job.heartbeatAt ?? job.startedAt).toISOString(),
    limitSeconds: job.limitSeconds,
    runnerName: job.runnerName,
    pushRecorded,
    // What J12 lets this row say about the push, so a reader does not have to re-derive it from the
    // kind and the protocol of a claim the row no longer names.
    pushOutcome: errorCode === 'RUNNER_LOST' ? 'NOT_PUSHED' : 'UNKNOWN',
  };
  const ended = await tx.$executeRaw(Prisma.sql`
    UPDATE "project_integration_job"
       SET "state" = 'ERROR', "error_code" = ${errorCode},
           "error_detail" = ${JSON.stringify(detail)}::jsonb,
           "claim_generation" = "claim_generation" + 1,
           "finished_at" = now(), "updated_at" = now()
     WHERE "id" = ${job.jobId}::uuid AND "state" = 'RUNNING'
       AND "heartbeat_at" IS NOT DISTINCT FROM ${job.heartbeatAt}::timestamptz`);
  if (ended !== 1) return null;
  // §2.9 LS2: the end is a fact, and which door ended it is the part the row cannot tell apart
  // afterwards — the recheck gate, M-T13's retirement and J-T9's retry door all leave the same
  // `error_detail`. Written in the compare-and-set's own transaction; a lost CAS wrote nothing.
  await appendIntegrationJobEvent(tx, {
    jobId: job.jobId,
    key: 'timed-out',
    kind: 'TIMED_OUT',
    claim: Number(claim?.claimGeneration ?? 0n),
    round: job.round ?? null,
    phase: job.phase,
    actor: { type: 'PLATFORM' },
    data: {
      cause,
      errorCode,
      limitSeconds: job.limitSeconds,
      lastReportAt: (job.heartbeatAt ?? job.startedAt).toISOString(),
      runnerName: job.runnerName,
      pushOutcome: detail.pushOutcome,
    },
    text: timedOutText({ limitSeconds: job.limitSeconds, heartbeatAt: job.heartbeatAt, at: new Date() }),
  });
  // §4.6 X-E5: the claim this end is about is over, so the owner's item about its silence is too.
  // One place for every door that ends a timed-out job (the retry doors, the stop J-T8 makes, a
  // superseded or retired candidate), because all of them come through this compare-and-set.
  await resolveLeaseExpiredItems(tx, job.jobId);
  return errorCode;
}

/** K5: the result transaction queues the same delivery behind the baseline hold, without a retry decision. */
export async function queueBaselineHeld(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; projectId: string; taskId: string; sessionId: string; sourceRef: string; runnerId: string | null },
): Promise<void> {
  const codebase = await tx.projectCodebase.findFirstOrThrow({
    where: { projectId: input.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  await queueLandTask(tx, {
    ...input, codebase,
    session: { id: input.sessionId, branch: shortBranchName(input.sourceRef), runnerId: input.runnerId },
    cause: 'BASELINE_HELD',
  });
}

/**
 * Count trailing consecutive `ERROR / CHECK_KILLED` generations for a task landing (including the
 * just-written `currentJobId`), stopping at any non-CHECK_KILLED job or right after a manual retry
 * (`retryOfJobId != null`) so a coordinator/owner retry gets a fresh bounded retry budget.
 */
export async function countConsecutiveCheckKilled(
  tx: Prisma.TransactionClient,
  input: { taskId: string; kind: IntegrationJobKind; currentJobId: string },
): Promise<number> {
  const rows = await tx.projectIntegrationJob.findMany({
    where: { taskId: input.taskId, kind: input.kind },
    orderBy: [{ generation: 'desc' }, { id: 'desc' }],
    take: CHECK_KILLED_AUTO_RETRY_LIMIT + 2,
    select: { id: true, state: true, errorCode: true, retryOfJobId: true },
  });
  let count = 0;
  for (const row of rows) {
    const isKilled = row.id === input.currentJobId
      || (row.state === 'ERROR' && row.errorCode === CHECK_KILLED_ERROR_CODE);
    if (!isKilled) break;
    count++;
    // A manual retry starts a fresh sequence; do not count failures from before it.
    if (row.retryOfJobId !== null) break;
  }
  return count;
}

/**
 * Automatic bounded retry for a task landing whose check was killed by the OS (`ERROR / CHECK_KILLED`).
 * Queues the next generation with `notBeforeAt` backoff, without opening any item or holding the line.
 */
export async function queueCheckKilledRetry(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    sessionId: string;
    sourceRef: string;
    runnerId: string | null;
    notBeforeAt: Date;
  },
): Promise<{ jobId: string; landingSessionId: string } | null> {
  const codebase = await tx.projectCodebase.findFirstOrThrow({
    where: { projectId: input.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  return queueLandTask(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: input.taskId,
    codebase,
    session: { id: input.sessionId, branch: shortBranchName(input.sourceRef), runnerId: input.runnerId },
    cause: 'RETRY',
    notBeforeAt: input.notBeforeAt,
  });
}

/**
 * docs/design/project-line-upstream-sync.md §4.2: a landing that stopped at MAIN_SYNC is held, not failed. The result
 * transaction queues the same delivery again behind the line-sync item (`lineSyncHoldSql`), without a retry decision,
 * the twin of K5's `queueBaselineHeld`. The task stays DONE; nothing about its branch, session or identity changes.
 */
export async function queueMainSyncHeld(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    sessionId: string;
    sourceRef: string;
    runnerId: string | null;
    kind?: 'LAND_TASK' | 'STAGE_TASK';
    targetRef?: string;
  },
): Promise<void> {
  const codebase = await tx.projectCodebase.findFirstOrThrow({
    where: { projectId: input.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  const session = { id: input.sessionId, branch: shortBranchName(input.sourceRef), runnerId: input.runnerId };
  if (input.kind === 'STAGE_TASK' || await hasSealedLandingPolicy(tx, input.projectId)) {
    await queueStageTask(tx, {
      ...input,
      codebase,
      session,
      targetRef: input.targetRef ?? codebase.integrationRef,
      cause: 'MAIN_SYNC_HELD',
    });
    return;
  }
  await queueLandTask(tx, {
    ...input, codebase,
    session,
    cause: 'MAIN_SYNC_HELD',
  });
}

/**
 * Queue the next generation of a task's landing because its coordinator asked for it (§2.3 J-T1b) —
 * the explicit retry door for a stopped landing (J5) — or because the task's own work session fixed
 * it (§12.5 W7, `landAgainAfterLandingFix`); K5 queues baseline-held work in its result transaction.
 *
 * The branch is the one a DONE written now would hand the line (`landingWorkSession`), not the one
 * the failed generation was handed: a task that was run again after its landing failed has its work
 * on the later branch, and replaying the earlier one would land work the task has moved past — the
 * merge-check baseline fix of 2026-10-01 was run again on a new branch after its first landing
 * failed, and the branch that landing had been handed no longer even merges with the upstream.
 *
 * Null when there is nothing to queue: the task has no work branch, the project has no binding, its
 * line integrates into the upstream itself (a MAIN line queues candidates, never a LAND_TASK), or a
 * landing of this task is already in flight (J3's index). The caller holds the task row, as the DONE
 * transaction does, so the generation read here is not raced.
 */
export async function queueLandingRetry(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    /** The failed generation this one reruns. Omitted only for the owner's skip of a landing that
     *  was still in flight: the one it replaces was stopped rather than failed, so there is no
     *  failure to rerun, and the skip columns alone say who asked and why. */
    retry?: LandingRetryRequest;
    /**
     * Set only by `integration_skip_merge_check`: this generation runs no merge check (§2.4 J-S5,
     * 0393). Omitted by `integration_retry`, which queues the same generation WITH the check.
     */
    skipMergeCheck?: LandingSkipMergeCheck;
    /** Which door queued it, when it is neither a recorded rerun nor a skip: the rerun of a MAIN_SYNC
     *  conflict whose branch moved carries no retry columns (§3.1 M3) and is still the RETRY door's. */
    cause?: EnqueueCause;
    /** Force check-free `STAGE_TASK` (Phase 2 W7 candidate re-entry even if policy confirmation or ref differs). */
    forceStageTask?: boolean;
    /** The items this generation answers, which the caller marks once it is queued: a failed candidate's fix is staged
     *  in a DONE project too (`settled-staging-scope.ts`). */
    answersItemIds?: readonly string[];
  },
): Promise<{ jobId: string; generation: number; sourceRef: string; landingSessionId: string } | null> {
  const task = await tx.task.findFirst({
    where: { id: input.taskId, ownerId: input.ownerId, projectId: input.projectId },
    select: { sessions: workSessionsOfTaskSelect() },
  });
  const work = landingWorkSession(task?.sessions ?? []);
  if (!task || !work?.branch) return null;
  const codebase = await tx.projectCodebase.findFirst({
    where: { projectId: input.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  if (!codebase) return null;
  const useStageTask = input.forceStageTask === true || await hasSealedLandingPolicy(tx, input.projectId);
  if (!useStageTask && codebase.integrationRef === codebase.upstreamRef) return null;
  const queued = useStageTask
    ? await queueStageTask(tx, {
        ownerId: input.ownerId,
        projectId: input.projectId,
        taskId: input.taskId,
        codebase,
        session: { id: work.id, branch: work.branch, runnerId: work.assignedRunnerId },
        retry: input.retry,
        cause: input.cause ?? (input.retry ? 'RETRY' : 'DONE'),
        answersItemIds: input.answersItemIds,
      })
    : await queueLandTask(tx, {
        ownerId: input.ownerId,
        projectId: input.projectId,
        taskId: input.taskId,
        codebase,
        session: { id: work.id, branch: work.branch, runnerId: work.assignedRunnerId },
        retry: input.retry,
        skipMergeCheck: input.skipMergeCheck,
        cause: input.cause ?? (input.retry ? 'RETRY' : 'SKIP_CHECK'),
      });
  if (queued === null) return null;
  const job = await tx.projectIntegrationJob.findUniqueOrThrow({
    where: { id: queued.jobId },
    select: { generation: true, sourceRef: true },
  });
  return {
    jobId: queued.jobId,
    generation: job.generation,
    sourceRef: job.sourceRef,
    landingSessionId: queued.landingSessionId,
  };
}

/** W8 (§12.5, A-Q32): how many landing generations the task's own work session may ask for in one
 *  task segment. Counted from committed job rows, never timed. */
export const LANDING_FIX_ROUNDS = 2;

/** The landing failures that go first to the task's own work session (§12.3): a conflict in any
 *  phase, and a check failure of the work's own making. Baseline-red, timed-out and errored results
 *  are not the work's fault and stay the coordinator's. */
const HANDED_OFF_FAILURE_CLASSES: ReadonlySet<LandingFailureClass> = new Set(['CONFLICT', 'CHECK_FAILED']);

/**
 * W4 (§12.3, §12.5 W5): the work session a failed landing is handed to first, or null when the
 * failure goes to the coordinator exactly as before (W-T6).
 *
 * Read in the J-T7 result transaction, before the item is opened, from the rows as they stand there.
 * Plain reads: no row is locked, so the result path takes no lock it did not take before.
 *
 * The failure must be one §12.3 hands off — a task landing's CONFLICT (REBASE, MERGE or MAIN_SYNC) or
 * CHECK_FAILED, or the same two on a MAIN line's TASK_BRANCH candidate check or landing; a
 * PROJECT_BRANCH promotion has no task and so no task's session. The session is the one the job was
 * queued from (`job.session_id`, the delivered branch's), and all four of W4's conditions hold:
 *  1. it is a CONVERSATION that starts task work, not in Trash, and no end other than its task's DONE was
 *     asked of it: `end_reason` is null or `task_done`. Not `cancel_requested_at`, which every end request
 *     writes beside its reason (common/session-release.ts) — the DONE's own end of its idle work session
 *     (`claimParkedSessionEnd`) too, so every session that ended with its task's DONE carries it;
 *  2. it is still open, or it ended because its task was done (`task_done`) — a session a person ended
 *     is not revived;
 *  3. the task is still DONE and this session is still its newest work session;
 *  4. fewer than {@link LANDING_FIX_ROUNDS} generations of this task segment were asked for by it (W8).
 *
 * When 1–3 hold and only 4 does not, the failure is the coordinator's at once, handed back ROUNDS_EXHAUSTED (W8,
 * W-T4 through H3): `roundsExhausted` says of the session what the item's payload carries.
 */
export async function landingFixWorkSession(
  tx: Prisma.TransactionClient,
  input: {
    jobKind: string;
    /** The job's session: the work session whose branch this attempt carried. */
    sessionId: string | null;
    /** The task the attempt is about: the job's for a LAND_TASK, the candidate's for a promotion. */
    taskId: string | null;
    /** The task segment the attempt belongs to (§2.9), whose rounds W8 counts. */
    landingId: string | null;
    failureClass: LandingFailureClass | null;
    /** The candidate's source kind, for a promotion job; null for a task landing. */
    candidateSourceKind: string | null;
    /** The generation this job reruns, when it is one: the landing-fix round the session's last words are from. */
    retryOfJobId?: string | null;
    /** The phase the job stopped in. */
    phase?: string | null;
  },
): Promise<{ sessionId: string; roundsExhausted: LandingFixHandBack | null } | null> {
  if (!input.failureClass || !HANDED_OFF_FAILURE_CLASSES.has(input.failureClass)) return null;
  // docs/design/project-line-upstream-sync.md §4.2: a task landing's MAIN_SYNC conflict is the line's, not the work's.
  // It opens the line-sync item for the coordinator, and the finished task's session is not revived for it.
  if (isTaskStagingOrLandingKind(input.jobKind) && input.phase === 'MAIN_SYNC') return null;
  const promotion = input.jobKind === 'CHECK_PROMOTION' || input.jobKind === 'LAND_PROMOTION';
  if (!(isTaskStagingOrLandingKind(input.jobKind) || (promotion && input.candidateSourceKind === 'TASK_BRANCH'))) return null;
  if (!input.sessionId || !input.taskId) return null;

  // 1 and 2.
  const session = await tx.session.findFirst({
    where: { id: input.sessionId },
    select: {
      sessionKind: true, startsTaskWork: true, deletedAt: true, finishedAt: true, endReason: true, taskId: true,
    },
  });
  if (!session || session.sessionKind !== 'CONVERSATION' || !session.startsTaskWork
    || session.deletedAt !== null || session.taskId !== input.taskId) return null;
  if (session.endReason !== null && session.endReason !== 'task_done') return null;
  if (session.finishedAt !== null && session.endReason !== 'task_done') return null;

  // 3.
  const task = await tx.task.findFirst({
    where: { id: input.taskId },
    select: { status: true, sessions: { ...workSessionsOfTaskSelect(), take: 1, select: { id: true } } },
  });
  if (!task || task.status !== TaskStatus.DONE || task.sessions[0]?.id !== input.sessionId) return null;

  // 4.
  const rounds = await tx.projectIntegrationJob.count({
    where: {
      retryRequestedBySessionId: input.sessionId,
      ...(input.landingId ? { landingId: input.landingId } : {}),
    },
  });
  if (rounds >= LANDING_FIX_ROUNDS) {
    return {
      sessionId: input.sessionId,
      roundsExhausted: await landingFixHandBackOf(tx, {
        sessionId: input.sessionId, integrationJobId: input.retryOfJobId ?? null, landingId: input.landingId,
      }),
    };
  }
  return { sessionId: input.sessionId, roundsExhausted: null };
}

/** W7's `retry_reason` (§12.4): the generation a task's own work session fixed, which it is the requester of. */
export const LANDING_FIX_RETRY_REASON = "Fixed by the task's own session";

/**
 * W7 (§12.5, ruling R2; W-T2): the finish of a work session that holds its task's failed landing — the item W5 handed
 * it, which W6's landing-fix turn revived it for — decides that landing, and the ordinary route does not run: both
 * reach `queueLandTask`'s per-generation key, and the first insert wins.
 *
 * Called by `settleDeliveredIdentity` in the transaction that wrote the finish, after it froze the identity from the
 * branch as it now stands (§10.5 O-L4, no exception: W6 cleared the old one with the turn). `deliveredSha` is the
 * commit it froze, or null when the settled work names none.
 *
 *   * The hand-backs (W-T5, `landingFixReturnAtFinish`), once the landing-fix turn was delivered: a session a person
 *     ended or deleted is SESSION_ENDED; a fix turn that failed, was interrupted or was cut off, or a release that did
 *     not finish the work, is TURN_FAILED; work that settled on the commit the failed job was handed is NO_NEW_COMMIT.
 *     The identity is already frozen again by the settlement that called this (O-L4, no exception), nothing is queued,
 *     and the item is the coordinator's from now (`handBackLandingFix`), delivered after the commit
 *     (`ProjectOpenItemService.offerLandingFixesTo`).
 *   * Any other commit lands again: the next generation, with the work session as requester and the failed
 *     generation's class copied (CONFLICT too, R1) — a LAND_TASK through `queueLandingRetry`, or on a MAIN line the
 *     check of a new candidate (`recheckFixedCandidate`), which the item is then about. The item is marked H1 by its
 *     id, and that generation's result closes it: H2 when it lands or its check is READY (W-T3), H3 when it fails
 *     again (W-T4).
 *
 * False when the session holds no such item: the ordinary route decides.
 */
async function landAgainAfterLandingFix(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; projectId: string; taskId: string; sessionId: string | null; deliveredSha: string | null },
): Promise<boolean> {
  if (!input.sessionId) return false;
  // By the project's OPEN items, as `project_open_item_project_state_idx` reads them: a MAIN line's item names no task.
  const [held] = await tx.projectOpenItem.findMany({
    where: {
      projectId: input.projectId, state: 'OPEN', workSessionId: input.sessionId,
      workSessionOfferedAt: { not: null }, workSessionReturnedAt: null,
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: 1,
    select: { id: true, integrationJobId: true, payload: true },
  });
  if (!held) return false;

  // Agent-First Landing Phase 2 (§8.1 W7 re-entry): a candidate failure item has `integrationJobId = null`
  // and `payload.candidateId` set, keyed under `landing-fix:v1:<candidateId>`.
  const candidateId = held.integrationJobId ? null : candidateIdOfOpenItem(held.payload);
  if (!held.integrationJobId && candidateId) {
    const candidatePayload = candidateFailurePayloadOf(held.payload);
    const finished = await tx.session.findUniqueOrThrow({
      where: { id: input.sessionId },
      select: { ...RELEASE_WORK_SELECT, deletedAt: true },
    });
    const failedSourceSha = candidatePayload?.failedSourceSha ?? null;
    const fixTurn = await tx.conversationTurn.findUnique({
      where: { sessionId_clientTurnId: { sessionId: input.sessionId, clientTurnId: landingFixTurnKey(candidateId) } },
      select: { outcome: true },
    });
    if (fixTurn) {
      const reason = landingFixReturnAtFinish(
        finished, fixTurn, input.deliveredSha !== null && failedSourceSha !== null && input.deliveredSha === failedSourceSha,
      );
      if (reason) {
        await handBackLandingFix(tx, { itemId: held.id, reason });
        return true;
      }
    } else {
      if (!releaseFinishedTheWork(finished)) return true;
      if (input.deliveredSha !== null && failedSourceSha !== null && input.deliveredSha === failedSourceSha) return true;
    }

    const retry: LandingRetryRequest = {
      ofJobId: candidatePayload?.retryAnchorJobId ?? candidateId,
      failureClass: candidatePayload?.failureMode === 'CONFLICT' ? 'CONFLICT' : 'CHECK_FAILED',
      reason: LANDING_FIX_RETRY_REASON,
      requestedBySessionId: input.sessionId,
    };
    const handling = { sessionId: input.sessionId, reason: LANDING_FIX_RETRY_REASON };
    const queued = await queueLandingRetry(tx, {
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: input.taskId,
      retry,
      forceStageTask: true,
      answersItemIds: [held.id],
    });
    if (queued) await markOpenItemsHandling(tx, [held.id], { ...handling, jobId: queued.jobId });
    return true;
  }

  if (!held.integrationJobId) return false;
  const finished = await tx.session.findUniqueOrThrow({
    where: { id: input.sessionId },
    select: { ...RELEASE_WORK_SELECT, deletedAt: true },
  });
  const failed = await tx.projectIntegrationJob.findUniqueOrThrow({
    where: { id: held.integrationJobId },
    select: { id: true, kind: true, state: true, checks: true, baselineRed: true, sourceSha: true, promotionId: true },
  });
  const fixTurn = await tx.conversationTurn.findUnique({
    where: { sessionId_clientTurnId: { sessionId: input.sessionId, clientTurnId: landingFixTurnKey(failed.id) } },
    select: { outcome: true },
  });
  if (fixTurn) {
    const reason = landingFixReturnAtFinish(
      finished, fixTurn, input.deliveredSha !== null && input.deliveredSha === failed.sourceSha,
    );
    if (reason) {
      await handBackLandingFix(tx, { itemId: held.id, reason });
      return true;
    }
  } else {
    // Not offered yet: a session that was on its way to its DONE's end when the failure was handed to it. Its finish
    // is where the landing-fix turn is delivered (`offerLandingFixesTo`), so nothing is decided here.
    if (!releaseFinishedTheWork(finished)) return true;
    if (input.deliveredSha !== null && input.deliveredSha === failed.sourceSha) return true;
  }

  const retry: LandingRetryRequest = {
    ofJobId: failed.id,
    // W4 hands off only a CONFLICT or a CHECK_FAILED.
    failureClass: landingFailureClass(failed)!,
    reason: LANDING_FIX_RETRY_REASON,
    requestedBySessionId: input.sessionId,
  };
  const handling = { sessionId: input.sessionId, reason: LANDING_FIX_RETRY_REASON };
  if (isTaskStagingOrLandingKind(failed.kind)) {
    const queued = await queueLandingRetry(tx, {
      ownerId: input.ownerId, projectId: input.projectId, taskId: input.taskId, retry,
    });
    if (queued) await markOpenItemsHandling(tx, [held.id], { ...handling, jobId: queued.jobId });
    return true;
  }
  const candidate = await recheckFixedCandidate(tx, { ...input, promotionId: failed.promotionId, retry });
  if (candidate) {
    // The candidate the item now waits on: `openItemOwed` keeps it owed while that one is live, where the retired one
    // would have the escalation backstop close it before the check answers.
    await tx.projectOpenItem.update({ where: { id: held.id }, data: { promotionId: candidate.promotionId } });
    await markOpenItemsHandling(tx, [held.id], { ...handling, jobId: candidate.jobId });
  }
  return true;
}

/** The end reasons a person writes (`SessionEndReason`): ended, moved to Completed, deleted, stopped. */
const PERSON_END_REASONS: ReadonlySet<string> = new Set(['ended', 'moved', 'completed', 'deleted', 'cancelled']);

/** The landing-fix turn's key (`landing-fix-turn.ts#landingFixTurnId`), spelled here: that module imports this one. */
function landingFixTurnKey(jobId: string): string {
  return `${LANDING_FIX_TURN_KEY_PREFIX}${jobId}`;
}

/**
 * W7's hand-back at the finish of a work session whose landing-fix turn was delivered (§12.5, W-T5), or null when its
 * work settled with a new commit and lands again (W-T2). In this order, because each is the more specific reading of
 * the next: a session a person ended or put in Trash is SESSION_ENDED; one the reaper ended because its task was
 * cancelled is TASK_MOVED_ON; a fix turn that failed, was interrupted or was cut off, or a release that did not finish
 * the work (no end reason: a failure, a runner gone), is TURN_FAILED; and work that settled on the commit the failed
 * job was handed is NO_NEW_COMMIT.
 */
function landingFixReturnAtFinish(
  finished: { finishedAt: Date | null; endReason: string | null; sessionKind: string; deletedAt: Date | null },
  fixTurn: { outcome: string | null },
  sameCommit: boolean,
): LandingFixReturnReason | null {
  if (finished.deletedAt !== null || (finished.endReason !== null && PERSON_END_REASONS.has(finished.endReason))) {
    return 'SESSION_ENDED';
  }
  if (finished.endReason === 'task_cancelled') return 'TASK_MOVED_ON';
  if (!releaseFinishedTheWork(finished)
    || fixTurn.outcome === 'FAILED' || fixTurn.outcome === 'INTERRUPTED' || fixTurn.outcome === 'CANCELLED') {
    return 'TURN_FAILED';
  }
  return sameCommit ? 'NO_NEW_COMMIT' : null;
}

/**
 * W7 on a MAIN line: the delivered commit does not move the candidate that failed (M-T6 is a new candidate's), and the
 * candidates' index holds one live candidate per branch, so that one is superseded first — M-T6, which leaves the
 * handed-off item OPEN — and a candidate named by the delivered commit (O-L5) is checked again, its CHECK_PROMOTION
 * carrying the retry columns (0368 admits them on a check). Null when nothing was queued.
 */
async function recheckFixedCandidate(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; projectId: string; taskId: string; promotionId: string | null; retry: LandingRetryRequest },
): Promise<{ promotionId: string; jobId: string } | null> {
  const { work } = await doneTaskLandingWork(tx, input.ownerId, input.taskId);
  const codebase = await tx.projectCodebase.findFirst({
    where: { projectId: input.projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true },
  });
  if (!work || !codebase || codebase.integrationRef !== codebase.upstreamRef) return null;
  const failed = input.promotionId
    ? await tx.projectPromotion.findUnique({ where: { id: input.promotionId }, select: { sourceRef: true } })
    : null;
  // project-promotion.service imports this module, so it is loaded when the edge runs, as the completion router does.
  const { supersedeLiveCandidates } = await import('./project-promotion.service.js');
  await supersedeLiveCandidates(tx, input.projectId, failed?.sourceRef ?? `refs/heads/${work.branch}`);
  return queueTaskBranchCandidate(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: input.taskId,
    codebase,
    session: { id: work.id, branch: work.branch, runnerId: work.assignedRunnerId },
    cause: 'RETRY',
    retry: input.retry,
  });
}

/**
 * The tip of the branch a rerun of this task's landing would hand the line — the same
 * `landingWorkSession` choice `queueLandingRetry` makes — as its runner last reported it
 * (`session.branch_sha`, 0370). Null when there is no such branch or no tip was reported.
 */
export async function readLandingSourceTip(
  db: Prisma.TransactionClient,
  input: { ownerId: string; projectId: string; taskId: string },
): Promise<string | null> {
  const task = await db.task.findFirst({
    where: { id: input.taskId, ownerId: input.ownerId, projectId: input.projectId },
    select: { sessions: workSessionsOfTaskSelect() },
  });
  const work = landingWorkSession(task?.sessions ?? []);
  if (!task || !work?.branch) return null;
  const tip = await db.session.findUnique({ where: { id: work.id }, select: { branchSha: true } });
  return tip?.branchSha ?? null;
}

/** The stop a skip of an in-flight landing asks for: the cause its `STOP_REQUESTED` line carries,
 *  and what the result transaction reads to queue the generation without the check once the stopped
 *  one has answered (`queueSkippedLandingAfterStop`). */
export const SKIP_CHECK_STOP_CAUSE = 'SKIP_CHECK';

/** What a `STOP_REQUESTED` line asked by a skip carries in its data. */
export interface SkipCheckStopData {
  cause: typeof SKIP_CHECK_STOP_CAUSE;
  skip: { reason: string; approvedByUserId: string };
}

/** The skip a stop line's data asked for, or null when the stop was not a skip's. */
export function skipCheckStopOf(data: unknown): SkipCheckStopData['skip'] | null {
  if (!data || typeof data !== 'object') return null;
  const row = data as { cause?: unknown; skip?: { reason?: unknown; approvedByUserId?: unknown } };
  if (row.cause !== SKIP_CHECK_STOP_CAUSE || !row.skip) return null;
  const { reason, approvedByUserId } = row.skip;
  if (typeof reason !== 'string' || !reason || typeof approvedByUserId !== 'string' || !approvedByUserId) {
    return null;
  }
  return { reason, approvedByUserId };
}

/**
 * The owner skipped the landing check of a landing that was still RUNNING: the runner was asked to
 * stop, and the generation without the check waits for its answer, because J3 allows one landing of
 * a task in flight. Called by the result transaction once the stopped generation is terminal.
 *
 * Whatever it answered, unless it landed — a runner that never read the stop (a legacy one reads it
 * only when it starts) may report LANDED, ALREADY_LANDED or NOTHING_TO_LAND, and then there is
 * nothing left to land. CANCELLED, CHECK_FAILED, ERROR and CONFLICT all queue it: the owner asked
 * for this work to land without the check, and a conflict the next generation meets again is
 * reported by that generation as an ordinary failure, with its item — a stopped generation opens
 * none (J-T8).
 *
 * Nothing is queued when the task is no longer DONE (reopened since: its next DONE lands the new
 * work, with the check), or when another generation is already in flight (the reopened DONE the
 * same result just queued).
 */
export async function queueSkippedLandingAfterStop(
  tx: Prisma.TransactionClient,
  job: { id: string; ownerId: string; projectId: string; taskId: string },
  endedAs: string,
): Promise<void> {
  if (endedAs === 'LANDED' || endedAs === 'ALREADY_LANDED' || endedAs === 'NOTHING_TO_LAND') return;
  const stop = await tx.projectIntegrationJobEvent.findFirst({
    where: { jobId: job.id, kind: 'STOP_REQUESTED' },
    orderBy: { seq: 'desc' },
    select: { data: true },
  });
  const skip = skipCheckStopOf(stop?.data);
  if (!skip) return;
  const task = await tx.task.findFirst({ where: { id: job.taskId }, select: { status: true } });
  if (task?.status !== 'DONE') return;
  await queueLandingRetry(tx, {
    ownerId: job.ownerId,
    projectId: job.projectId,
    taskId: job.taskId,
    skipMergeCheck: { reason: skip.reason, approvedByUserId: skip.approvedByUserId, approvalId: null },
  });
}

// ── the delivered identity (§10.5 O-L4) ────────────────────────────────────────────────────────

/** The five columns of a task's delivered identity (§10.4, O1), as one write states them. */
export interface DeliveredIdentityColumns {
  deliveredSha: string | null;
  deliveredBaseSha: string | null;
  deliveredBranch: string | null;
  deliveredSessionId: string | null;
  deliveredAt: Date | null;
}

/**
 * The five columns with nothing frozen in them: what `task_reopen` writes (O-L4), what every other
 * write that takes a task out of DONE writes too — a task that is not DONE has delivered nothing
 * (§10.4) — and what a DONE whose work is still moving, or whose identity is unknown, writes.
 */
export const DELIVERED_IDENTITY_CLEARED: DeliveredIdentityColumns = {
  deliveredSha: null,
  deliveredBaseSha: null,
  deliveredBranch: null,
  deliveredSessionId: null,
  deliveredAt: null,
};

/** The commit a code task's work is named by (O1), the commit it forked from, and where both were read. */
export interface DeliveredIdentity {
  sha: string;
  baseSha: string | null;
  /** A short branch name, as a receipt's `source_branch` spells it. */
  branch: string;
  sessionId: string | null;
}

/**
 * What O-L4 can say about a task's delivered identity, from committed rows:
 *
 *   * NOT_A_CODE_TASK — §1.1 `isCodeTask` is false, the repository condition (O-L7) included; there
 *     is nothing to freeze.
 *   * WORK_MOVING — a work session of the task has not finished (`landingWorkHasSettled`, J-T1e), so
 *     the commit it will end on is not known yet; the finish freezes it (O-L4 3).
 *   * UNKNOWN — the work has settled and still names no commit: under convergence management no
 *     checkpoint is one `checkpointLandingGate` accepts; otherwise the session the work ended on
 *     reported no tip (`branch_sha`). The runner reports that tip for the branch its checkout is on,
 *     in the report that names the branch (`worktree_branch`), so a `branch_sha` beside a
 *     `worktree_branch` other than `branch` is that branch's tip, and "its tip was not reported" is a
 *     missing `branch_sha`.
 *   * KNOWN — the identity.
 */
export type DeliveredIdentityReading =
  | { kind: 'NOT_A_CODE_TASK' }
  | { kind: 'WORK_MOVING' }
  | {
      kind: 'UNKNOWN';
      projectId: string;
      sessionId: string | null;
      branch: string | null;
      baseSha: string | null;
    }
  | { kind: 'KNOWN'; projectId: string; identity: DeliveredIdentity };

/** A commit id the identity can hold: 40 lowercase hex characters, the shape every SHA column keeps. */
function deliveredShaOf(value: string | null | undefined): string | null {
  return typeof value === 'string' && /^[0-9a-f]{40}$/.test(value) ? value : null;
}

/**
 * O-L4's reading of a task's delivered identity. Reads only; `deliveredIdentityAtDone` and
 * `settleDeliveredIdentity` write what it says.
 *
 * 1. Under convergence management (the task has a `task_checkpoint`): the checkpoint the DONE rests
 *    on, which is the latest ACCEPTED one when `checkpointLandingGate` accepts its commit — the
 *    commit, its base and its branch, read from the session that recorded it.
 * 2. Otherwise: the session the work ended on (`workBranchEndedOn`) — its `branch_sha` and
 *    `base_sha`, on `worktree_branch`, else `branch`.
 */
export async function readDeliveredIdentity(
  db: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
): Promise<DeliveredIdentityReading> {
  const task = await db.task.findFirst({ where: { id: taskId, ownerId }, select: { projectId: true } });
  if (!task?.projectId || !(await isCodeTask(db, ownerId, taskId))) return { kind: 'NOT_A_CODE_TASK' };
  const projectId = task.projectId;
  const sessions = await db.session.findMany({
    where: { taskId, startsTaskWork: true, deletedAt: null },
    select: {
      id: true, branch: true, worktreeBranch: true, finishedAt: true, assignedRunnerId: true,
      branchSha: true, baseSha: true,
    },
  });
  const work = sessions.map((row) => ({
    sessionId: row.id,
    branch: row.branch,
    worktreeBranch: row.worktreeBranch,
    finishedAt: row.finishedAt,
    runnerId: row.assignedRunnerId,
  }));
  if (!landingWorkHasSettled(work)) return { kind: 'WORK_MOVING' };

  const [managed] = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT "id" FROM "task_checkpoint"
     WHERE "task_id" = ${taskId}::uuid AND "owner_id" = ${ownerId}::uuid
     LIMIT 1`);
  if (managed) {
    const checkpoint = await latestAcceptedCheckpoint(db, ownerId, taskId);
    const gate = checkpoint
      ? await checkpointLandingGate(db, { ownerId, taskId, sourceSha: checkpoint.commitSha })
      : null;
    if (!checkpoint || (gate !== null && gate.decision !== 'ALLOWED')) {
      return { kind: 'UNKNOWN', projectId, sessionId: null, branch: null, baseSha: null };
    }
    return {
      kind: 'KNOWN',
      projectId,
      identity: {
        sha: checkpoint.commitSha,
        baseSha: deliveredShaOf(checkpoint.baseSha),
        branch: shortBranchName(checkpoint.branch),
        sessionId: checkpoint.sessionId,
      },
    };
  }

  const ended = workBranchEndedOn(work);
  const session = ended ? sessions.find((row) => row.id === ended.sessionId) : undefined;
  const sha = deliveredShaOf(session?.branchSha);
  if (!ended || !session || !sha) {
    return {
      kind: 'UNKNOWN',
      projectId,
      sessionId: ended?.sessionId ?? null,
      branch: ended?.branch ?? null,
      baseSha: deliveredShaOf(session?.baseSha),
    };
  }
  return {
    kind: 'KNOWN',
    projectId,
    identity: { sha, baseSha: deliveredShaOf(session.baseSha), branch: ended.branch, sessionId: session.id },
  };
}

/** The columns an identity is frozen as, at this instant. */
function frozenColumns(identity: DeliveredIdentity): DeliveredIdentityColumns {
  return {
    deliveredSha: identity.sha,
    deliveredBaseSha: identity.baseSha,
    deliveredBranch: identity.branch,
    deliveredSessionId: identity.sessionId,
    deliveredAt: new Date(),
  };
}

/**
 * The five columns a DONE write states (O-L4), for the door to put in the statement that writes the
 * DONE: the identity when the work has settled and names its commit, and nothing otherwise, which is
 * left for `settleDeliveredIdentity` — the finish of the work still moving, or the item an unknown
 * identity owes.
 *
 * In the DONE's own statement rather than in a second one, because a second write of a row this
 * transaction already wrote re-runs every foreign key of `task` (`common/lock-order.ts` I3, said of
 * `session` there): FOR KEY SHARE on the owner, the creator session, the project and the rest, taken
 * after the task's own rank-50 lock. Read before the DONE is written, from committed rows; the
 * statement that writes it is the compare-and-set that decides whether any of it lands.
 */
export async function deliveredIdentityAtDone(
  db: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
): Promise<DeliveredIdentityColumns> {
  const reading = await readDeliveredIdentity(db, ownerId, taskId);
  return reading.kind === 'KNOWN' ? frozenColumns(reading.identity) : DELIVERED_IDENTITY_CLEARED;
}

/** What `settleDeliveredIdentity` found, so a caller knows whether an item waits to be delivered. */
export type DeliveredIdentitySettlement =
  | 'FROZEN'
  | 'STANDING'
  | 'WORK_MOVING'
  | 'IDENTITY_UNKNOWN'
  | 'NOT_A_CODE_TASK'
  | 'NOT_DONE';

/**
 * O-L4's freeze, and what an identity that cannot be frozen owes, in the caller's transaction.
 *
 * Two kinds of caller, told apart by `after`:
 *
 *   * `DONE` — `enqueueForDoneTask`, in the transaction that wrote the DONE. The DONE's statement has
 *     already stated the identity (`deliveredIdentityAtDone`); a standing one is announced
 *     (`deliveredIdentityFrozen`, O-T1). A door that wrote DONE without stating it gets the freeze
 *     here, as a second write of the row — the one door that does not state it (turnComplete) writes
 *     DONE while the session that ran the acceptance is still live, so its work has not settled.
 *   * `WORK_FINISHED` — a transaction that wrote a work session's `finished_at` (O-L4 3): the runner's
 *     finalize, a turn that failed the session, the reaper's forced finalize, the end of a session
 *     that never ran, a refused start. A DONE task whose identity was left unfrozen because that work
 *     was still moving is frozen here; one already standing is left as the DONE froze it.
 *   * `DEPLOY` — the deploy-time pass (§10.9, `landing-observation-backfill.ts`): a task written DONE
 *     before its identity was frozen anywhere, frozen from its rows exactly as a finish freezes it.
 *
 * An identity that the settled work cannot name (O-L4's second case) opens `LANDING_UNOBSERVED`
 * (`IDENTITY_UNKNOWN`) in an AGENT_PUSH project (O-T1) — nobody else will see that work on the line —
 * unless a receipt already says the work landed; a PLATFORM project leaves `delivered_at` NULL and
 * its own landing goes on by branch. The caller delivers the item after the commit
 * (`ProjectOpenItemService.deliverForTasks`).
 */
export async function settleDeliveredIdentity(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    taskId: string;
    after: 'DONE' | 'WORK_FINISHED' | 'DEPLOY';
    /**
     * WORK_FINISHED only: the work session whose finish this is. The DONE whose route the finish
     * decides is not this transaction's, so its actor is gone; the session that finished the work
     * stands for it in the H1 mark of a reopened task's earlier landing cards (§4.7).
     */
    finishedSessionId?: string | null;
  },
): Promise<DeliveredIdentitySettlement> {
  const { ownerId, taskId } = input;
  const finishedBy: DoneTaskSource | null = input.finishedSessionId ? { sessionId: input.finishedSessionId } : null;
  // Read only when the route is decided here, and after the freeze UPDATE has taken the task row.
  const finishSource = () => doneSourceFromRecord(tx, taskId, finishedBy);
  const task = await tx.task.findFirst({
    where: { id: taskId, ownerId },
    select: { status: true, projectId: true, deliveredAt: true },
  });
  if (task?.status !== TaskStatus.DONE) return 'NOT_DONE';
  if (task.deliveredAt) {
    if (input.after === 'DONE' && task.projectId) {
      await deliveredIdentityFrozen(tx, { ownerId, projectId: task.projectId, taskId });
    }
    return 'STANDING';
  }
  const reading = await readDeliveredIdentity(tx, ownerId, taskId);
  if (reading.kind === 'NOT_A_CODE_TASK' || reading.kind === 'WORK_MOVING') return reading.kind;
  if (reading.kind === 'KNOWN') {
    const frozen = await tx.task.updateMany({
      where: { id: taskId, ownerId, status: TaskStatus.DONE, deliveredAt: null },
      data: frozenColumns(reading.identity),
    });
    if (frozen.count > 0) {
      // §12.15 P-M1: a DONE written while this work still moved queued nothing and started no line
      // (`queueForDoneTask` answered WORK_MOVING), so the route it owes is decided here, on the
      // identity just frozen — nothing for a branch with no commit of its own, today's route else.
      // §12.5 W7: unless the session that finished holds its task's failed landing, which decides it.
      if (input.after === 'WORK_FINISHED' && !(await landAgainAfterLandingFix(tx, {
        ownerId, projectId: reading.projectId, taskId,
        sessionId: input.finishedSessionId ?? null, deliveredSha: reading.identity.sha,
      }))) {
        await queueForDoneTask(tx, ownerId, taskId, await finishSource());
      }
      await deliveredIdentityFrozen(tx, { ownerId, projectId: reading.projectId, taskId });
    }
    return 'FROZEN';
  }
  // The same deferred route for work that settled naming no commit: queued by branch as before, and
  // the runner's J-S2 answers for it. Under the task's row lock (rank 50, after this transaction's
  // session), which the DONE transaction holds when it queues and the generation counter is read under.
  if (input.after === 'WORK_FINISHED') {
    await tx.$queryRaw(Prisma.sql`SELECT 1 FROM "task" WHERE "id" = ${taskId}::uuid FOR NO KEY UPDATE`);
    if (!(await landAgainAfterLandingFix(tx, {
      ownerId, projectId: reading.projectId, taskId, sessionId: input.finishedSessionId ?? null, deliveredSha: null,
    }))) {
      await queueForDoneTask(tx, ownerId, taskId, await finishSource());
    }
  }
  const binding = await tx.projectCodebase.findFirst({
    where: { projectId: reading.projectId, slot: 'primary' },
    select: { deliveryMode: true },
  });
  if (binding?.deliveryMode === 'AGENT_PUSH') {
    const [landing] = await tx.$queryRaw<Array<{ landing: string }>>(Prisma.sql`
      SELECT (${Prisma.raw(taskLandingSql('landed_task'))}) AS "landing"
        FROM "task" landed_task
       WHERE landed_task."id" = ${taskId}::uuid`);
    // Not for work that measured nothing of its own without a nameable identity (§12.15 P-M1): there is
    // nothing for anybody to look for on the line.
    if (landing?.landing === 'NOT_KNOWN' && !(await measuresNothingOfItsOwn(tx, taskId))) {
      await recordLandingUnobserved(tx, {
        taskId,
        reason: 'IDENTITY_UNKNOWN',
        deliveredSha: null,
        baseSha: reading.baseSha,
        branch: reading.branch,
        sessionId: reading.sessionId,
      });
    }
  }
  return 'IDENTITY_UNKNOWN';
}

/**
 * O-L4 3 in a transaction that has just written a session's `finished_at`: when the session is work
 * of a task, its finish may be the one that task's DONE was waiting for. Null for any other session,
 * which reads nothing.
 */
export async function settleDeliveredIdentityAfterFinish(
  tx: Prisma.TransactionClient,
  session: { id: string; ownerId: string; taskId: string | null; startsTaskWork: boolean } | null,
): Promise<DeliveredIdentitySettlement | null> {
  if (!session?.taskId || !session.startsTaskWork) return null;
  return settleDeliveredIdentity(tx, {
    ownerId: session.ownerId, taskId: session.taskId, after: 'WORK_FINISHED', finishedSessionId: session.id,
  });
}

/**
 * O-T1 (§10.6): a code task's delivered identity stands frozen, in the transaction that froze it —
 * the DONE's, or the one that ended the work the DONE waited for (O-L4 3). An AGENT_PUSH project's
 * work reaches its line by the agent's own push, which nothing of the platform's carries, so the
 * observation is queued here (or folded into the one already queued); a PLATFORM project's DONE has
 * its own route and waits for O-T2 or O-T3 to be looked at — and on a MAIN line, the candidate that
 * route made while the work still moved is named by the frozen commit here (O-L5).
 */
async function deliveredIdentityFrozen(
  tx: Prisma.TransactionClient,
  frozen: { ownerId: string; projectId: string; taskId: string },
): Promise<void> {
  const binding = await tx.projectCodebase.findFirst({
    where: { projectId: frozen.projectId, slot: 'primary' },
    select: { deliveryMode: true, integrationRef: true, upstreamRef: true },
  });
  if (binding?.deliveryMode !== 'AGENT_PUSH') {
    if (binding && binding.integrationRef === binding.upstreamRef) await nameCandidatesByDeliveredCommit(tx, frozen);
    return;
  }
  await queueLandingObservationIfPending(tx, {
    ownerId: frozen.ownerId, projectId: frozen.projectId, trigger: 'IDENTITY_FROZEN',
  });
}

// ── enqueue (J-T1a) ───────────────────────────────────────────────────────────────────────────

/**
 * What `enqueueForDoneTask` did, so the caller knows whether it owes an exception item.
 *
 * The two ways it can have done something are told apart by `kind`, because they put different
 * things on the queue and name them differently: a `LAND_TASK` is a job to replay this task's branch
 * onto the project's own line, and a `PROMOTION` is a candidate the owner will be asked to confirm,
 * with a check job beside it. Both mean "this DONE is on its way somewhere"; neither is the same as
 * `enqueued: false`, which is the ordinary answer for most DONE writes.
 */
export type EnqueueOutcome =
  | {
      enqueued: true;
      kind: 'LAND_TASK' | 'STAGE_TASK';
      jobId: string;
      projectId: string;
      alsoQueuedTaskIds: string[];
    }
  | {
      enqueued: true;
      kind: 'PROMOTION';
      /** The candidate (§3.4 M-F2), and the `CHECK_PROMOTION` job checking it. */
      promotionId: string;
      jobId: string;
      projectId: string;
      alsoQueuedTaskIds: string[];
    }
  | {
      enqueued: false;
      /**
       * NOT_A_CODE_TASK — nothing to integrate, and the ordinary answer for most DONE writes.
       * ALREADY_QUEUED — J3's index already holds a landing for this task, or the candidate's own
       *   index (§3.2) already holds a live promotion of this task's branch.
       * INTEGRATION_REPOSITORY_UNKNOWN — the caller opens an INTEGRATION_ERROR item (§4.2).
       * AGENT_PUSH — the project's agents push their own work to the upstream (§10.5 O-L2): no
       *   candidate; the observation sees the work there.
       * WORK_MOVING — a work session of the task has not finished, so whether it has a commit of its
       *   own is not known yet (§12.15 P-M1): the finish that freezes its identity decides the route
       *   (`settleDeliveredIdentity`, O-L4 3). Nothing queued, no line started.
       * NOTHING_TO_LAND — the frozen identity has no commit past its base and no work session of the
       *   task holds work of its own (§12.15 P-M1, `sessionHoldsWorkOfItsOwn`): nothing queued, no line
       *   started; its dependents are dispatched on this DONE.
       * WORK_ELSEWHERE — the same empty branch, but a session holds work of its own (a branch past its
       *   base, or a checkout left dirty): `LANDING_UNOBSERVED` (WORK_ELSEWHERE) was opened instead of
       *   a route (§10.5 O-L7).
       * PROJECT_DONE — the project is DONE and stages under a sealed policy, so nothing is staged
       *   until it is reopened (`settled-project-staging.ts`).
       */
      reason: 'NOT_A_CODE_TASK' | 'ALREADY_QUEUED' | 'INTEGRATION_REPOSITORY_UNKNOWN' | 'AGENT_PUSH'
        | 'WORK_MOVING' | 'NOTHING_TO_LAND' | 'WORK_ELSEWHERE' | 'PROJECT_DONE';
      projectId: string | null;
    };

/** Who caused this DONE, for the handling attribution of an older integration item. */
export type DoneTaskSource =
  | { sessionId: string; userId?: never }
  | { userId: string; sessionId?: never };

/**
 * Who wrote the DONE whose route a finish decides (§4.7 H1), from rows already committed — no column of
 * its own. The newest CONFIRM written after the task's reopen: the coordinator's evidence decision names
 * its deciding session, the owner's confirmation names the owner. A DONE derived from the run's own
 * acceptance (turnComplete) leaves no such row, and the session that finished stands for it, as it
 * always did. Called under the task row, which the DONE's writers hold, so the rows are settled.
 */
async function doneSourceFromRecord(
  tx: Prisma.TransactionClient,
  taskId: string,
  fallback: DoneTaskSource | null,
): Promise<DoneTaskSource | null> {
  const intent = await tx.taskReopenIntent.findUnique({ where: { taskId }, select: { createdAt: true } });
  if (!intent) return fallback;
  const since = { gte: intent.createdAt };
  const [evidence, owner] = await Promise.all([
    tx.taskEvidenceDecision.findFirst({
      where: { taskId, decision: 'CONFIRM', decidedAt: since },
      orderBy: { decidedAt: 'desc' },
      select: { decidedAt: true, decidedByType: true, decidedById: true, decidingSessionId: true },
    }),
    tx.taskOwnerDecision.findFirst({
      where: { taskId, decision: 'CONFIRM', decidedAt: since },
      orderBy: { decidedAt: 'desc' },
      select: { decidedAt: true, decidedById: true },
    }),
  ]);
  if (owner && (!evidence || owner.decidedAt >= evidence.decidedAt)) return { userId: owner.decidedById };
  if (evidence) {
    return evidence.decidedByType === 'USER'
      ? { userId: evidence.decidedById }
      : { sessionId: evidence.decidingSessionId };
  }
  return fallback;
}

/** H1's reason for the generation queued after a task was reopened for delivery work. */
export const REOPEN_LANDING_HANDLING_REASON = 'A new landing generation after the task was reopened for rework';

/** The columns a landing needs from the task's own work session. */
const WORK_SESSION_SELECT = LANDING_WORK_SESSION_SELECT;

/**
 * The task's finished branches, newest first, as the two landing producers read them.
 *
 * Read through one WHERE so that "which session is this task's work" has one answer: sessions that
 * started work of this task's, were not deleted, and can carry work at all — a worktree and a
 * branch. A session that took no worktree is not the work's branch, and letting it shadow an older
 * one that did is the same bug as letting a session that reported nothing shadow one that did
 * (`landing-source-branch.ts`).
 */
function workSessionsOfTaskSelect() {
  return {
    where: {
      startsTaskWork: true,
      deletedAt: null,
      isolationStatus: 'worktree',
      branch: { not: null },
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take: LANDING_SESSION_CANDIDATES,
    // And the repository each ran in, for §1.1's repository condition (O-L7).
    select: { ...WORK_SESSION_SELECT, workspace: { select: { repoUrl: true } } },
  } satisfies Prisma.Task$sessionsArgs;
}

/**
 * What a DONE of this task hands its project's integration line: the project, and the work session
 * whose branch is landed — or no work, which is NOT_A_CODE_TASK: a task in no project, one none of
 * whose work sessions took a worktree on a branch, or one whose branch is in another repository than
 * the project's line (O-L7). The `codeless` flag is not read (§12.15 P-M3): a codeless task with
 * commits lands like any other.
 *
 * Writes nothing. `enqueueForDoneTask` acts on it, and the owner's confirmation card reads it as the
 * landing confirming starts (`landing: NONE` when there is no work).
 */
export async function doneTaskLandingWork(
  db: Pick<Prisma.TransactionClient, 'task'>,
  ownerId: string,
  taskId: string,
) {
  const task = await db.task.findFirst({
    where: { id: taskId, ownerId },
    select: {
      projectId: true,
      sessions: workSessionsOfTaskSelect(),
      project: { select: { codebases: { where: { slot: 'primary' }, select: { canonicalRepoUrl: true } } } },
    },
  });
  const work = landingWorkSession(task?.sessions ?? []);
  if (!task?.projectId || !work?.branch) {
    return { projectId: task?.projectId ?? null, work: null };
  }
  // A branch in another repository than the one the project's line is bound to is not this line's
  // code work (§1.1 O-L7): it has no route here — no LAND_TASK, no candidate, nothing to observe.
  if (!workOnProjectRepository(work.workspace?.repoUrl, task.project?.codebases[0])) {
    return { projectId: task.projectId, work: null };
  }
  return { projectId: task.projectId, work: { ...work, branch: work.branch } };
}

/**
 * Give this task's branch a route to its project's integration line, in the transaction that wrote
 * DONE (§2.3 J-T1a).
 *
 * Which route depends on the line, and that is the whole of the difference: a `PROJECT_BRANCH`
 * project queues a `LAND_TASK` and the platform replays the task onto its own branch (§2.3), while a
 * `MAIN` project — whose integration ref IS its upstream — queues a candidate for a promotion the
 * owner confirms (§3.4 M-F2), unless its agents push their own work there (AGENT_PUSH, §10.5 O-L2),
 * when it queues nothing and the observation sees the work. Neither is a message to anybody: both are
 * rows, and the platform carries them from there.
 *
 * Does nothing for work that has no branch: a task in no project, a task none of whose work
 * sessions took a worktree on a branch (a codeless run that changed nothing makes none). Those are the majority of DONE writes, and the check is
 * three columns rather than an inference from the title.
 *
 * WHICH of the task's branches is handed over is `landing-source-branch.ts`, and it is not simply
 * the newest: a session that reported no work must not stand in for the one that carried the
 * delivery (2026-09-23, the retry that died on a 429).
 *
 * Starting the line is part of THIS transaction (L3): a project that had not decided where its work
 * lands decides it here, once, and the same transaction back-queues the project's other finished
 * code tasks — without that, they would have landed nowhere and their dependents would wait on J9
 * for a landing that was never going to be queued.
 *
 * And the DONE's delivered identity (revision 29, §10.5 O-L4): once the route is queued, with the line
 * bound, `settleDeliveredIdentity` announces the identity the DONE's statement froze, freezes one the
 * door did not state, or opens what an unknown one owes (O-T1). Whatever the route's outcome — a task
 * already queued, or whose repository is unknown, still has the commit its work is named by.
 */
export async function enqueueForDoneTask(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
  doneSource?: DoneTaskSource | null,
): Promise<EnqueueOutcome> {
  const outcome = await queueForDoneTask(tx, ownerId, taskId, doneSource);
  await settleDeliveredIdentity(tx, { ownerId, taskId, after: 'DONE' });
  return outcome;
}

/** `enqueueForDoneTask`'s route: the landing or the candidate, and the line it starts (J-T1a, L3). */
async function queueForDoneTask(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
  doneSource?: DoneTaskSource | null,
): Promise<EnqueueOutcome> {
  const landing = await doneTaskLandingWork(tx, ownerId, taskId);
  if (!landing.work) {
    return { enqueued: false, reason: 'NOT_A_CODE_TASK', projectId: landing.projectId };
  }
  const { projectId, work } = landing;

  // §12.15 P-M1: whether this DONE has anything to land is read off what it delivered, before the
  // line is started or anything is queued for it.
  const delivered = await deliveredRoute(tx, ownerId, taskId);
  if (delivered !== 'QUEUE') {
    // The reopen marker this DONE answers has no route to be consumed by, as under AGENT_PUSH below —
    // except while the work moves, when the finish that decides the route consumes it.
    if (delivered !== 'WORK_MOVING') await tx.taskReopenIntent.deleteMany({ where: { taskId } });
    return { enqueued: false, reason: delivered, projectId };
  }

  const first = await startOnFirstIntegration(tx, { ownerId, projectId, taskId });
  if (!first.started) {
    return { enqueued: false, reason: first.refusal, projectId };
  }

  const codebase = await tx.projectCodebase.findFirst({
    where: { projectId, slot: 'primary' },
    select: { id: true, canonicalRepoUrl: true, integrationRef: true, upstreamRef: true, deliveryMode: true },
  });
  if (!codebase) return { enqueued: false, reason: 'INTEGRATION_REPOSITORY_UNKNOWN', projectId };
  // O-L2 (§3.4 M-F2): the owner authorized this project's agents to push their work to the upstream
  // themselves, so a DONE builds no candidate and queues no check — the observation the frozen identity
  // queues (O-T1) sees the work there. Nor does the beat that starts the line back-fill candidates. The
  // reopen marker this DONE answers has no route of the platform's to be consumed by, so it goes here.
  if (codebase.deliveryMode === 'AGENT_PUSH') {
    await tx.taskReopenIntent.deleteMany({ where: { taskId } });
    return { enqueued: false, reason: 'AGENT_PUSH', projectId };
  }

  const session = { id: work.id, branch: work.branch, runnerId: work.assignedRunnerId };
  // L3 step 4. Only on the beat the line started: afterwards every DONE queues itself. Asked of the
  // transaction, not of the clock: a later DONE inside a "started within the last second" window
  // back-filled the project's other DONE tasks, and re-queued a landing that had come back red —
  // a retry the platform never makes on its own (J5).
  const onTheStartingBeat = first.startedNow;
  // Agent-First Landing §5.1 (Phase 2): projects with a sealed ProjectLandingPolicy dispatch ~2s
  // check-free STAGE_TASK jobs on the task session's runner instead of v1 checked LAND_TASK / PROMOTION.
  const sealedPolicy = await hasSealedLandingPolicy(tx, projectId);

  const queued: LandingQueued | null = sealedPolicy
    ? await (async () => {
        const staged = await queueStageTask(tx, { ownerId, projectId, taskId, codebase, session });
        return staged === null ? null : { kind: 'STAGE_TASK' as const, jobId: staged.jobId };
      })()
    : await queueLandingForWork(tx, {
        ownerId, projectId, taskId, codebase, session, line: first.line,
      });
  if (queued === null) {
    // A generation this task already has in flight is the ordinary answer. But a generation somebody
    // ASKED TO STOP is not: J-T8 leaves it QUEUED/RUNNING while its runner catches up, so the DONE
    // that was written after the reopen has nowhere to queue. The marker is kept for that case —
    // the result transaction that ends the stopped generation queues this DONE's generation itself,
    // whatever that generation reported (a legacy runner never reads the stop), and consumes the
    // marker there (J-T8). Any other in-flight generation is already serving this DONE, so the
    // marker has done its work.
    const stopped = await tx.projectIntegrationJob.findFirst({
      where: {
        taskId, kind: { in: ['LAND_TASK', 'STAGE_TASK'] }, state: { in: [...IN_FLIGHT_JOB_STATES] },
        cancelRequestedAt: { not: null },
      },
      select: { id: true },
    });
    // The explicit reopen was already answered by an existing generation; do not let its marker
    // leak into a later, unrelated DONE.
    if (!stopped) await tx.taskReopenIntent.deleteMany({ where: { taskId } });
    return {
      enqueued: false,
      reason: sealedPolicy && await projectIsDone(tx, projectId) ? 'PROJECT_DONE' : 'ALREADY_QUEUED',
      projectId,
    };
  }

  // A task_reopen followed by DONE is a new landing generation, not a retry of the failed row.
  // Still, the older task landing cards are the same H1 items: keep them OPEN, point them at this
  // generation, and retain the actor that wrote this DONE in the same transaction as the queue.
  const reopenIntent = await tx.taskReopenIntent.findUnique({ where: { taskId } });
  if (reopenIntent) {
    if ((queued.kind === 'LAND_TASK' || queued.kind === 'STAGE_TASK') && doneSource) {
      await markEarlierLandingItemsHandling(tx, {
        taskId,
        jobId: queued.jobId,
        source: doneSource,
      });
    }
    // This marker describes one explicit reopen, not a standing task property. Consume it even
    // when this DONE took the MAIN-line promotion route or had no actor to attribute.
    await tx.taskReopenIntent.delete({ where: { taskId } });
  }

  const alsoQueuedTaskIds = onTheStartingBeat
    ? await backfillFinishedCodeTasks(tx, {
      ownerId, projectId, codebase, exceptTaskId: taskId, line: first.line, sealedPolicy,
    })
    : [];
  return queued.kind === 'PROMOTION'
    ? {
      enqueued: true,
      kind: 'PROMOTION',
      promotionId: queued.promotionId,
      jobId: queued.jobId,
      projectId,
      alsoQueuedTaskIds,
    }
    : { enqueued: true, kind: queued.kind, jobId: queued.jobId, projectId, alsoQueuedTaskIds };
}

/**
 * §12.15 P-M1: what a DONE code task's delivery asks of the line, read from its frozen identity (O-L4)
 * — the DONE's own statement froze it, or the finish that froze it late is the caller.
 *
 *   * WORK_MOVING — not frozen, and a work session has not finished: decided at that finish.
 *   * QUEUE — a commit of its own, or an identity the settled work cannot name (the runner's J-S2
 *     answers a branch that turns out empty): today's route.
 *   * NOTHING_TO_LAND / WORK_ELSEWHERE — `emptyBranchRoute`.
 */
async function deliveredRoute(
  tx: Prisma.TransactionClient,
  ownerId: string,
  taskId: string,
): Promise<'WORK_MOVING' | 'QUEUE' | 'NOTHING_TO_LAND' | 'WORK_ELSEWHERE'> {
  const task = await tx.task.findFirst({
    where: { id: taskId, ownerId },
    select: {
      projectId: true,
      deliveredAt: true,
      deliveredSha: true,
      deliveredBaseSha: true,
      deliveredBranch: true,
      deliveredSessionId: true,
    },
  });
  if (!task?.projectId) return 'QUEUE';
  let identity: DeliveredIdentity | null = task.deliveredAt && task.deliveredSha && task.deliveredBranch
    ? {
      sha: task.deliveredSha,
      baseSha: task.deliveredBaseSha,
      branch: task.deliveredBranch,
      sessionId: task.deliveredSessionId,
    }
    : null;
  if (!identity) {
    // A door that wrote DONE without stating the identity (turnComplete), or one whose work still moves.
    const reading = await readDeliveredIdentity(tx, ownerId, taskId);
    if (reading.kind === 'WORK_MOVING') return 'WORK_MOVING';
    if (reading.kind === 'KNOWN') identity = reading.identity;
  }
  // An identity nobody can name still measures nothing when every work session reported an empty diff
  // and holds nothing of its own (`unnamedIdentityMeasuresNothing`); otherwise it goes the way it always
  // went, and the runner's J-S2 answers for the branch.
  if (!identity) return (await measuresNothingOfItsOwn(tx, taskId)) ? 'NOTHING_TO_LAND' : 'QUEUE';
  return emptyBranchRoute(tx, { taskId, projectId: task.projectId, identity });
}

/**
 * §12.15 P-M1 asked of one task's committed rows, in the spelling every set reader uses
 * (`deliveredNothingOfItsOwnSql`): the same answer the dependency predicate and the fold read.
 */
async function measuresNothingOfItsOwn(tx: Prisma.TransactionClient, taskId: string): Promise<boolean> {
  const [row] = await tx.$queryRaw<Array<{ nothing: boolean }>>(Prisma.sql`
    SELECT ${Prisma.raw(deliveredNothingOfItsOwnSql('t'))} AS "nothing"
      FROM "task" t
     WHERE t."id" = ${taskId}::uuid`);
  return row?.nothing === true;
}

/**
 * §10.5 O-L7's empty-branch rule, applied where the identity is frozen rather than on the runner's
 * answer (§12.15 P-M1). A branch with a commit of its own is QUEUE. An empty one whose task has no
 * work session holding work of its own is NOTHING_TO_LAND, and nothing is written: the readers take the
 * same two facts (`deliveredNothingOfItsOwn`). One where a session does — a branch of its own past its
 * base, or a checkout left with changes no commit carries (`sessionHoldsWorkOfItsOwn`) — has its work
 * somewhere it was not delivered from, and opens `LANDING_UNOBSERVED` (WORK_ELSEWHERE) on the project's
 * line — when it has one. In a project with no line that item has nothing to name, so the route goes on
 * as before: the line starts and the runner's NOTHING_TO_LAND, which writes no receipt for such a task,
 * says so on the task (J8).
 */
async function emptyBranchRoute(
  tx: Prisma.TransactionClient,
  input: { taskId: string; projectId: string; identity: DeliveredIdentity },
): Promise<'QUEUE' | 'NOTHING_TO_LAND' | 'WORK_ELSEWHERE'> {
  const { identity } = input;
  if (identity.sha !== identity.baseSha) return 'QUEUE';
  // Asked only of an empty branch, by the task's own session index: does any of its work sessions hold
  // work of its own? The same predicate the readers ask (`deliveredNothingOfItsOwn`), over the same rows.
  const work = await tx.session.findMany({
    where: { taskId: input.taskId, startsTaskWork: true, deletedAt: null },
    select: WORK_OF_ITS_OWN_SELECT,
  });
  if (!work.some(sessionHoldsWorkOfItsOwn)) return 'NOTHING_TO_LAND';
  const line = await tx.projectCodebase.findFirst({
    where: { projectId: input.projectId, slot: 'primary', integrationStartedAt: { not: null } },
    select: { id: true },
  });
  if (!line) return 'QUEUE';
  await recordLandingUnobserved(tx, {
    taskId: input.taskId,
    reason: 'WORK_ELSEWHERE',
    deliveredSha: identity.sha,
    baseSha: identity.baseSha,
    branch: identity.branch,
    sessionId: identity.sessionId,
  });
  return 'WORK_ELSEWHERE';
}

/**
 * Mark the OPEN integration cards for an earlier LAND_TASK generation as H1 handling. Not one still in its task's own
 * work session's hands: W7 marks that one by its id, at that session's finish (`landAgainAfterLandingFix`), so the two
 * never mark the same item.
 */
async function markEarlierLandingItemsHandling(
  tx: Prisma.TransactionClient,
  input: { taskId: string; jobId: string; source: DoneTaskSource },
): Promise<void> {
  const job = await tx.projectIntegrationJob.findUnique({
    where: { id: input.jobId },
    select: { generation: true },
  });
  if (!job) return;

  const rows = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT item."id"
      FROM "project_open_item" item
      JOIN "project_integration_job" failed
        ON failed."id" = item."integration_job_id"
     WHERE item."task_id" = ${input.taskId}::uuid
       AND item."state" = 'OPEN'
       AND item."kind" IN (${Prisma.join(INTEGRATION_ITEM_KINDS.map((kind) => Prisma.sql`${kind}`))})
       AND item."assignee" = ${'userId' in input.source ? 'OWNER' : 'COORDINATOR'}
       AND NOT (item."work_session_offered_at" IS NOT NULL AND item."work_session_returned_at" IS NULL)
       AND failed."kind" IN ('LAND_TASK', 'STAGE_TASK')
       AND failed."task_id" = ${input.taskId}::uuid
       AND failed."generation" < ${job.generation}
     ORDER BY item."created_at", item."id"`);
  if (rows.length === 0) return;

  const handling: OpenItemHandlingStart = {
    jobId: input.jobId,
    sessionId: 'sessionId' in input.source ? input.source.sessionId : null,
    userId: 'userId' in input.source ? input.source.userId : null,
    reason: REOPEN_LANDING_HANDLING_REASON,
  };
  await markOpenItemsHandling(tx, rows.map((row) => row.id), handling);
}

interface CodebaseForJob {
  id: string;
  canonicalRepoUrl: string;
  integrationRef: string;
  upstreamRef: string;
}

/** What one work session's branch was given a route to: a landing/staging job on the line, or a candidate. */
export type LandingQueued =
  | { kind: 'LAND_TASK' | 'STAGE_TASK'; jobId: string }
  | { kind: 'PROMOTION'; promotionId: string; jobId: string };

/**
 * Give ONE work session's branch its route to the project's integration line (§2.3 J-T1a).
 *
 * Which route depends on the line and that is the whole of the difference: a `PROJECT_BRANCH` line
 * gets a `LAND_TASK` and the platform replays the branch onto its own ref, while a `MAIN` project —
 * whose integration ref IS its upstream — gets a candidate for a promotion the owner confirms
 * (§3.4 M-F2). Null when this branch already has one in flight.
 *
 * The caller decides WHICH session, because the two callers answer that differently and both
 * answers are facts about the same task: `enqueueForDoneTask` freezes the newest session at the
 * moment the DONE is written, and `queueLandingBehindTheWork` binds the branch the work ended on
 * once it has. Extracted rather than duplicated so the line's two routes stay one decision.
 */
async function queueLandingForWork(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    codebase: CodebaseForJob;
    session: { id: string; branch: string; runnerId: string | null };
    /** Which line the project has: its integration ref is its upstream, or a branch of its own. */
    line: 'MAIN' | 'PROJECT_BRANCH';
    /**
     * What a `LAND_TASK` is idempotent on when it is not simply the next landing a DONE asks for:
     * `landingBehindTheWorkKey`. A candidate takes none — its own index already makes one branch one
     * question (§3.2) — and a `MAIN` line never has a `LAND_TASK` to be answered about, because a
     * started line's refs cannot change (`INTEGRATION_LINE_LOCKED`).
     */
    idempotencyKey?: string;
    /** Which door queued it, for the enqueue event's sentence (`enqueuedText`). */
    cause?: EnqueueCause;
  },
): Promise<LandingQueued | null> {
  if (input.line === 'MAIN') {
    const candidate = await queueTaskBranchCandidate(tx, {
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: input.taskId,
      codebase: input.codebase,
      session: input.session,
      cause: input.cause,
    });
    return candidate === null
      ? null
      : { kind: 'PROMOTION', promotionId: candidate.promotionId, jobId: candidate.jobId };
  }
  const queued = await queueLandTask(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    taskId: input.taskId,
    codebase: input.codebase,
    session: input.session,
    idempotencyKey: input.idempotencyKey,
    cause: input.cause,
  });
  return queued === null ? null : { kind: 'LAND_TASK', jobId: queued.jobId };
}

/**
 * Insert one LAND_TASK row, or answer null when this task already has a landing in flight — or when
 * the row's idempotency key is already taken, which for a landing owed to the work is that work's
 * generation having been owed one (`landingBehindTheWorkKey`).
 *
 * The generation is read under the task row lock the DONE transaction already holds, so two writers
 * cannot both decide they are generation 2. Earlier QUEUED rows of the same task are superseded
 * rather than left behind: a task branch that moved is one thing to land, not two.
 */
async function queueLandTask(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    codebase: CodebaseForJob;
    session: { id: string; branch: string; runnerId: string | null };
    /** Omitted for the landing a DONE asks for, whose key is its generation (§2.1). */
    idempotencyKey?: string;
    /** Set only for the generation `integration_retry` asked for (J-T1b, migration 0344). */
    retry?: LandingRetryRequest;
    /** Set only for the generation `integration_skip_merge_check` asked for (0393). */
    skipMergeCheck?: LandingSkipMergeCheck;
    /** Which door queued it, for the enqueue event's sentence. */
    cause?: EnqueueCause;
    /** Optional backoff instant (migration 2272): claimOne skips this row until `not_before_at <= now()`. */
    notBeforeAt?: Date | null;
  },
): Promise<{ jobId: string; landingSessionId: string } | null> {
  const inflight = await tx.projectIntegrationJob.count({
    where: { taskId: input.taskId, kind: 'LAND_TASK', state: { in: [...IN_FLIGHT_JOB_STATES] } },
  });
  if (inflight > 0) return null;

  const previous = await tx.projectIntegrationJob.aggregate({
    where: { taskId: input.taskId, kind: 'LAND_TASK' },
    _max: { generation: true },
  });
  const generation = (previous._max.generation ?? 0) + 1;
  const idempotencyKey = input.idempotencyKey ?? integrationIdempotencyKey({
    kind: 'LAND_TASK',
    subjectId: input.taskId,
    generation,
  });
  // The key is decided before the subject is opened: a generation already owed (a retried
  // `landingBehindTheWorkKey`, or a retry of this very transaction) must not leave an empty subject
  // behind. A race that loses the insert below discards the subject it opened for the same reason.
  const alreadyOwed = await tx.projectIntegrationJob.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (alreadyOwed) return null;
  // §2.9 LS1: the subject opens in the enqueue transaction, and this attempt carries it from INSERT.
  const landing = await openTaskLanding(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    codebaseId: input.codebase.id,
    taskId: input.taskId,
  });
  const runnerId = await jobRunnerId(tx, input.session.id);
  const jobId = randomUUID();
  const created = await tx.projectIntegrationJob.createManyAndReturn({
    data: [{
      id: jobId,
      projectId: input.projectId,
      ownerId: input.ownerId,
      codebaseId: input.codebase.id,
      kind: 'LAND_TASK' satisfies IntegrationJobKind,
      generation,
      taskId: input.taskId,
      landingId: landing.id,
      sessionId: input.session.id,
      serialKey: integrationSerialKey({
        kind: 'LAND_TASK',
        canonicalRepoUrl: input.codebase.canonicalRepoUrl,
        targetRef: input.codebase.integrationRef,
        projectId: input.projectId,
      }),
      targetRef: input.codebase.integrationRef,
      upstreamRef: input.codebase.upstreamRef,
      sourceRef: `refs/heads/${input.session.branch}`,
      runnerId,
      idempotencyKey,
      ...(input.notBeforeAt ? { notBeforeAt: input.notBeforeAt } : {}),
      ...(input.retry
        ? {
            retryOfJobId: input.retry.ofJobId,
            retryFailureClass: input.retry.failureClass,
            retryReason: input.retry.reason,
            retryRequestedBySessionId: input.retry.requestedBySessionId ?? null,
            retryRequestedByUserId: input.retry.requestedByUserId ?? null,
          }
        : {}),
      // All four together or none of them: 0393's CHECK refuses a skip whose reason or approver is
      // missing, which is what keeps "the check did not run" from ever being written without the two
      // facts that make it a decision rather than an omission.
      ...(input.skipMergeCheck
        ? {
            skipMergeCheck: true,
            skipReason: input.skipMergeCheck.reason,
            skipApprovedByUserId: input.skipMergeCheck.approvedByUserId,
            skipApprovalId: input.skipMergeCheck.approvalId ?? null,
          }
        : {}),
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  // Wake the machine that will run it, from this transaction (see notifyRunnerWakeOnCommit): a
  // landing queued by a DONE otherwise sits until that runner's next 30s heartbeat before it even
  // starts — the floor a Merge press had until sessions.service woke its runner, on the path that
  // runs for every task the platform completes. Only when a row was really written: a duplicate
  // (`skipDuplicates`) means the generation is already queued and already someone's to run.
  if (!created[0]?.id) {
    // A unique index won the race — the one-inflight landing key or the idempotency key. The
    // subject this call may have opened belongs to no attempt, so it goes with it.
    await discardOpenedLanding(tx, landing);
    return null;
  }
  // §2.9 LS2: the enqueue is a fact, recorded in the transaction that queued it. What queued it and
  // why somebody asked is not copied here — the retry columns and the decision rows keep that, and
  // the timeline derives it at read time (LS4); this row only says that it was queued, when, and
  // for which branch.
  const cause = input.cause ?? 'DONE';
  await appendIntegrationJobEvent(tx, {
    jobId: created[0].id,
    key: 'enqueued',
    kind: 'ENQUEUED',
    claim: 0,
    data: {
      kind: 'LAND_TASK',
      generation,
      targetRef: input.codebase.integrationRef,
      sourceRef: `refs/heads/${input.session.branch}`,
      cause,
      ...(input.skipMergeCheck ? { skippedCheck: true } : {}),
      ...(input.notBeforeAt ? { notBeforeAt: input.notBeforeAt.toISOString() } : {}),
    },
    text: enqueuedText({
      kind: 'LAND_TASK',
      sourceRef: `refs/heads/${input.session.branch}`,
      targetRef: input.codebase.integrationRef,
      cause,
    }),
  });
  if (!input.notBeforeAt || input.notBeforeAt.getTime() <= Date.now()) {
    await notifyRunnerWakeOnCommit(tx, runnerId);
  }
  // §2.9: the subject's session id travels with the row it was queued under, so a caller that
  // answers with "which landing did I queue" (the retry doors) needs no second read.
  return { jobId: created[0].id, landingSessionId: landing.sessionId };
}

/** Whether `projectId` has an owner-sealed `ProjectLandingPolicy` (`confirmedAt !== null`, §5.1). */
async function hasSealedLandingPolicy(
  tx: Prisma.TransactionClient,
  projectId: string,
): Promise<boolean> {
  const policy = await tx.projectLandingPolicy.findFirst({
    where: { projectId, confirmedAt: { not: null } },
    select: { id: true },
  });
  return policy !== null;
}

/**
 * Select the `STAGE_TASK` target ref for an Agent-First project (agent-first-landing.md §5.1, D4):
 *   - `refs/heads/project/<slug>` when a staging branch is already active (`integrationRef !== upstreamRef`)
 *     or when this task has any non-cancelled downstream dependent in the project (activating
 *     `integrationRef` on `project_codebase`, unlocked by migration 2235, so J9 and SourceSelector
 *     P4/P5 recognize it immediately);
 *   - `refs/heads/orbit/task/<taskId>` otherwise, for fast cross-runner reachability without a
 *     staging branch merge.
 */
async function resolveStageTaskTargetRef(
  tx: Prisma.TransactionClient,
  input: {
    projectId: string;
    taskId: string;
    codebase: CodebaseForJob;
  },
): Promise<string> {
  if (input.codebase.integrationRef !== input.codebase.upstreamRef) {
    return input.codebase.integrationRef;
  }
  const hasDependent = await tx.taskDependency.findFirst({
    where: {
      dependsOnTaskId: input.taskId,
      task: { projectId: input.projectId, status: { not: TaskStatus.CANCELLED } },
    },
    select: { id: true },
  });
  if (hasDependent) {
    const project = await tx.project.findUniqueOrThrow({
      where: { id: input.projectId },
      select: { title: true },
    });
    const branchRef = projectBranchRef(input.projectId, project.title);
    await tx.projectCodebase.update({
      where: { id: input.codebase.id },
      data: { integrationRef: branchRef },
    });
    input.codebase.integrationRef = branchRef;
    return branchRef;
  }
  return taskHoldingRef(input.taskId);
}

async function projectIsDone(tx: Prisma.TransactionClient, projectId: string): Promise<boolean> {
  const project = await tx.project.findUnique({ where: { id: projectId }, select: { status: true } });
  return project?.status === ProjectStatus.DONE;
}

/**
 * Insert one check-free `STAGE_TASK` job for an Agent-First project (agent-first-landing.md §5.1,
 * D4), scheduled on the task session's runner so `delivered_sha` stages in ~2 seconds with zero
 * project checks.
 *
 * A DONE project queues none, whichever door asked: null, like every other "nothing queued". The generation is still
 * recorded, already ended by the project's DONE, so its timeline says why nothing runs and a reopen knows the task
 * is owed one (`settled-project-staging.ts`). The fix of a failed candidate is queued as in an OPEN project, unless
 * its work is on main (`settled-staging-scope.ts`).
 */
async function queueStageTask(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    codebase: CodebaseForJob;
    session: { id: string; branch: string; runnerId: string | null };
    targetRef?: string;
    idempotencyKey?: string;
    retry?: LandingRetryRequest;
    cause?: EnqueueCause;
    answersItemIds?: readonly string[];
  },
): Promise<{ jobId: string; landingSessionId: string } | null> {
  const inflight = await tx.projectIntegrationJob.count({
    where: {
      taskId: input.taskId,
      kind: { in: ['LAND_TASK', 'STAGE_TASK'] },
      state: { in: [...IN_FLIGHT_JOB_STATES] },
    },
  });
  if (inflight > 0) return null;

  const previous = await tx.projectIntegrationJob.aggregate({
    where: { taskId: input.taskId, kind: 'STAGE_TASK' },
    _max: { generation: true },
  });
  const generation = (previous._max.generation ?? 0) + 1;
  const idempotencyKey = input.idempotencyKey ?? integrationIdempotencyKey({
    kind: 'STAGE_TASK',
    subjectId: input.taskId,
    generation,
  });
  const alreadyOwed = await tx.projectIntegrationJob.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (alreadyOwed) return null;

  // The lock the insert's foreign key takes anyway, taken before the status is read: the end of a DONE project's
  // staging holds the same row FOR UPDATE, so it either sees this job or this reads the DONE.
  await tx.$queryRaw(Prisma.sql`
    SELECT "id" FROM "project_codebase" WHERE "id" = ${input.codebase.id}::uuid FOR KEY SHARE`);
  const projectDone = await projectIsDone(tx, input.projectId);
  const onMain = projectDone && await taskOnMain(tx, input.taskId);
  const refused = projectDone && (onMain || !await answersCandidateItem(tx, input.answersItemIds ?? []));
  const targetRef = input.targetRef ?? (refused ? input.codebase.integrationRef : await resolveStageTaskTargetRef(tx, {
    projectId: input.projectId,
    taskId: input.taskId,
    codebase: input.codebase,
  }));
  const delivered = await tx.task.findFirst({
    where: { id: input.taskId, ownerId: input.ownerId },
    select: DELIVERED_WORK_COLUMNS,
  });
  const sourceSha = deliveredCommitOffered(delivered, input.session);

  // A refused generation is no attempt: it opens no landing, which nothing would settle.
  const landing = refused ? null : await openTaskLanding(tx, {
    ownerId: input.ownerId,
    projectId: input.projectId,
    codebaseId: input.codebase.id,
    taskId: input.taskId,
  });
  const runnerId = await jobRunnerId(tx, input.session.id);
  const jobId = randomUUID();
  const now = new Date();
  const created = await tx.projectIntegrationJob.createManyAndReturn({
    data: [{
      id: jobId,
      projectId: input.projectId,
      ownerId: input.ownerId,
      codebaseId: input.codebase.id,
      kind: 'STAGE_TASK' satisfies IntegrationJobKind,
      ...(refused ? { state: 'CANCELLED', cancelRequestedAt: now, finishedAt: now } : {}),
      generation,
      taskId: input.taskId,
      landingId: landing?.id ?? null,
      sessionId: input.session.id,
      serialKey: integrationSerialKey({
        kind: 'STAGE_TASK',
        canonicalRepoUrl: input.codebase.canonicalRepoUrl,
        targetRef,
        projectId: input.projectId,
      }),
      targetRef,
      upstreamRef: input.codebase.upstreamRef,
      sourceRef: `refs/heads/${input.session.branch}`,
      ...(sourceSha ? { sourceSha } : {}),
      runnerId,
      idempotencyKey,
      ...(input.retry
        ? {
            retryOfJobId: input.retry.ofJobId,
            retryFailureClass: input.retry.failureClass,
            retryReason: input.retry.reason,
            retryRequestedBySessionId: input.retry.requestedBySessionId ?? null,
            retryRequestedByUserId: input.retry.requestedByUserId ?? null,
          }
        : {}),
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created[0]?.id) {
    if (landing) await discardOpenedLanding(tx, landing);
    return null;
  }
  if (!landing) {
    await appendIntegrationJobEvent(tx, {
      jobId: created[0].id,
      key: 'cancelled',
      kind: 'CANCELLED',
      claim: 0,
      actor: { type: 'PLATFORM' },
      reason: stagingEndedReason({
        mainBranch: shortBranchName(input.codebase.upstreamRef),
        sourceRef: `refs/heads/${input.session.branch}`,
        onMain,
      }),
      data: { cause: PROJECT_DONE_CAUSE, state: 'CANCELLED' },
      text: 'Not staged · the project is done',
      at: now,
    });
    if (onMain) await resolveCandidateItemsOnMain(tx, { itemIds: input.answersItemIds ?? [] }, now);
    return null;
  }
  const cause = input.cause ?? 'DONE';
  await appendIntegrationJobEvent(tx, {
    jobId: created[0].id,
    key: 'enqueued',
    kind: 'ENQUEUED',
    claim: 0,
    data: {
      kind: 'STAGE_TASK',
      generation,
      targetRef,
      sourceRef: `refs/heads/${input.session.branch}`,
      cause,
    },
    text: enqueuedText({
      kind: 'STAGE_TASK',
      sourceRef: `refs/heads/${input.session.branch}`,
      targetRef,
      cause,
    }),
  });
  await notifyRunnerWakeOnCommit(tx, runnerId);
  return { jobId: created[0].id, landingSessionId: landing.sessionId };
}

/**
 * The runner whose heartbeat carries a queued job: the one the job's session checkout lives on.
 */
async function jobRunnerId(tx: Prisma.TransactionClient, sessionId: string | null): Promise<string | null> {
  if (!sessionId) return null;
  const [machine] = await tx.$queryRaw<Array<{ runnerId: string }>>`
    SELECT wm."runner_id" AS "runnerId"
      FROM "session" s
      JOIN "workspace_machine" wm ON wm."id" = ${sessionWorkspaceMachineIdSql(Prisma.sql`s`)}
     WHERE s."id" = ${sessionId}::uuid`;
  return machine?.runnerId ?? null;
}

/**
 * The project's other finished code tasks, given a route at the moment the line starts (L3 step 4).
 *
 * "Finished" is DONE and not yet on this line: not on its target, and not on its upstream. A task
 * whose work already sits there is not offered again — the runner would answer ALREADY_LANDED,
 * which is a correct answer and a wasted claim on a repository's serial slot, and the owner would
 * be shown a card for a merge that has nothing in it.
 *
 * The upstream half is what a project branch makes true by construction: J-S2 MAIN_SYNC merges the
 * upstream into the target whenever the upstream tip is not an ancestor of it, so work that is on
 * the upstream is on the branch already, and a landing for it has nothing to replay — it can only
 * come back as a CONFLICT against a branch that moved on without it. J-S3 cannot tell either,
 * because this platform's own merges are rebases: the source sha those receipts name is an ancestor
 * of nothing. Work that reaches the upstream later arrives on the branch at the next MAIN_SYNC.
 *
 * Which route is the same one the triggering task took, from the same line: a project branch
 * back-fills `LAND_TASK` rows, and a MAIN line back-fills candidates. Without the second half a
 * project whose first integration happened after its code tasks finished would offer the owner
 * exactly one of them and quietly leave the rest on their branches.
 */
async function backfillFinishedCodeTasks(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string; projectId: string; codebase: CodebaseForJob; exceptTaskId: string;
    line: 'MAIN' | 'PROJECT_BRANCH';
    sealedPolicy?: boolean;
  },
): Promise<string[]> {
  const targetBranch = shortBranchName(input.codebase.integrationRef);
  // The branches whose content the line already holds. On a MAIN line this is one branch, because
  // the binding's target and its upstream are the same ref (L3 step 2).
  const landedBranches = [...new Set([targetBranch, shortBranchName(input.codebase.upstreamRef)])];
  const candidates = await tx.task.findMany({
    where: {
      ownerId: input.ownerId,
      projectId: input.projectId,
      status: TaskStatus.DONE,
      id: { not: input.exceptTaskId },
      // §12.15 P-M1: a DONE whose work still moves has no route yet; the finish that freezes its
      // identity decides it (`settleDeliveredIdentity`), with this line started by then.
      sessions: { none: { startsTaskWork: true, deletedAt: null, finishedAt: null } },
    },
    select: {
      id: true,
      sessions: workSessionsOfTaskSelect(),
      deliveredAt: true,
      deliveredSha: true,
      deliveredBaseSha: true,
      deliveredBranch: true,
      deliveredSessionId: true,
      mergeReceipts: {
        where: { targetBranch: { in: landedBranches }, result: { in: ['MERGED', 'ALREADY_MERGED'] } },
        take: 1,
        select: { id: true },
      },
    },
  });
  const queued: string[] = [];
  for (const candidate of candidates) {
    const work = landingWorkSession(candidate.sessions);
    if (!work?.branch) continue;
    // Work in another repository is not this line's (O-L7), as it is not at its own DONE.
    if (!workOnProjectRepository(work.workspace?.repoUrl, input.codebase)) continue;
    if (candidate.mergeReceipts.length > 0) continue;
    // §12.15 P-M1, as its own DONE decided it: a frozen branch with no commit of its own is given no
    // route — nothing, or the WORK_ELSEWHERE item now that there is a line for it to name.
    if (candidate.deliveredAt && candidate.deliveredSha && candidate.deliveredBranch) {
      const route = await emptyBranchRoute(tx, {
        taskId: candidate.id,
        projectId: input.projectId,
        identity: {
          sha: candidate.deliveredSha,
          baseSha: candidate.deliveredBaseSha,
          branch: candidate.deliveredBranch,
          sessionId: candidate.deliveredSessionId,
        },
      });
      if (route !== 'QUEUE') continue;
    }
    const session = { id: work.id, branch: work.branch, runnerId: work.assignedRunnerId };
    if (input.sealedPolicy) {
      const staged = await queueStageTask(tx, {
        ownerId: input.ownerId,
        projectId: input.projectId,
        taskId: candidate.id,
        codebase: input.codebase,
        session,
        cause: 'BACKFILL',
      });
      if (staged) queued.push(candidate.id);
      continue;
    }
    if (input.line === 'MAIN') {
      const made = await queueTaskBranchCandidate(tx, {
        ownerId: input.ownerId,
        projectId: input.projectId,
        taskId: candidate.id,
        codebase: input.codebase,
        session,
        cause: 'BACKFILL',
      });
      if (made) queued.push(candidate.id);
      continue;
    }
    const job = await queueLandTask(tx, {
      ownerId: input.ownerId,
      projectId: input.projectId,
      taskId: candidate.id,
      codebase: input.codebase,
      session,
      cause: 'BACKFILL',
    });
    if (job) queued.push(candidate.id);
  }
  return queued;
}

// ── promotions queued off a DONE (§3.4 M-F2) ─────────────────────────────────────────────────────

/**
 * Offer this task's branch to the owner, in the transaction that wrote DONE (§3.4 M-F2).
 *
 * A MAIN-line project has no branch of its own, so the thing that would go onto the upstream is the
 * task branch itself — which is why the source kind is `TASK_BRANCH` and why the candidate names the
 * task and its session rather than a ref the project owns. The row is `CHECKING` and a
 * `CHECK_PROMOTION` job is queued beside it: nothing here decides whether the merge is any good, and
 * the owner is not asked until a check has said it is.
 *
 * `source_sha` is the commit the task delivered (revision 29, §10.5 O-L5): the identity its DONE froze
 * (O-L4), when that identity is the work this candidate offers — the same session, the same branch.
 * The check and the landing then take that commit out of the source session's runner instead of
 * fetching a branch nobody was asked to publish. Left NULL otherwise, as it was before (0293): an
 * identity not frozen yet names the candidate when the finish that freezes it does
 * (`nameCandidatesByDeliveredCommit`), and a branch the delivered commit is not on is checked by its
 * branch, whose tip the runner resolves and reports on the check's result.
 *
 * Answers null when the partial unique index already holds a live candidate for this ref: one branch
 * is one question, and the one already standing is the one being asked.
 *
 * The second caller is `refileCandidateBehindTheWork` (`project-promotion.service.ts`): a check that
 * found it was handed a branch the task's work did not end on retires that candidate and files this
 * one for the branch the work is on, which is the same row a DONE written after the work settled
 * would have made.
 */
export async function queueTaskBranchCandidate(
  tx: Prisma.TransactionClient,
  input: {
    ownerId: string;
    projectId: string;
    taskId: string;
    codebase: CodebaseForJob;
    session: { id: string; branch: string; runnerId: string | null };
    /** Which door offered it, for the enqueue event's sentence. */
    cause?: EnqueueCause;
    /** Set only for the candidate a task's own work session fixed (§12.5 W7): its check reruns the one that failed. */
    retry?: LandingRetryRequest;
  },
): Promise<{ promotionId: string; jobId: string } | null> {
  const promotionId = randomUUID();
  const sourceRef = `refs/heads/${input.session.branch}`;
  const delivered = await tx.task.findFirst({
    where: { id: input.taskId, ownerId: input.ownerId },
    select: DELIVERED_WORK_COLUMNS,
  });
  const sourceSha = deliveredCommitOffered(delivered, input.session);
  const [created] = await tx.projectPromotion.createManyAndReturn({
    data: [{
      id: promotionId,
      projectId: input.projectId,
      ownerId: input.ownerId,
      codebaseId: input.codebase.id,
      sourceKind: 'TASK_BRANCH' satisfies PromotionSourceKind,
      taskId: input.taskId,
      sessionId: input.session.id,
      sourceRef,
      sourceSha,
      upstreamRef: input.codebase.upstreamRef,
      // The one task this merge would carry. On a MAIN line a candidate is one task's branch, so
      // there is no set to derive the way M-F1 derives one off the receipts.
      includedTaskIds: [input.taskId],
      state: 'CHECKING' satisfies PromotionState,
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created) return null;

  const jobId = await queuePromotionJob(tx, {
    kind: 'CHECK_PROMOTION',
    promotion: {
      id: promotionId,
      projectId: input.projectId,
      ownerId: input.ownerId,
      codebaseId: input.codebase.id,
      sourceRef,
      sourceSha,
      upstreamRef: input.codebase.upstreamRef,
      sessionId: input.session.id,
    },
    canonicalRepoUrl: input.codebase.canonicalRepoUrl,
    retry: input.retry,
    cause: input.cause,
  });
  await tx.projectPromotion.update({ where: { id: promotionId }, data: { checkJobId: jobId } });
  return { promotionId, jobId };
}

/** The task columns that name its delivered work (§10.4): the commit, and where it was read. */
const DELIVERED_WORK_COLUMNS = { deliveredSha: true, deliveredBranch: true, deliveredSessionId: true } as const;

/**
 * The commit a TASK_BRANCH candidate offering `session`'s `branch` is named by (§10.5 O-L5): the
 * task's frozen delivered identity, when it is that work — read from that session, on that branch.
 * Null when nothing is frozen yet, or when the delivered commit is another session's or another
 * branch's: such a candidate is checked by its branch, as every candidate was before revision 29.
 */
function deliveredCommitOffered(
  task: { deliveredSha: string | null; deliveredBranch: string | null; deliveredSessionId: string | null } | null,
  session: { id: string | null; branch: string },
): string | null {
  if (!task?.deliveredSha) return null;
  return task.deliveredSessionId === session.id && task.deliveredBranch === session.branch ? task.deliveredSha : null;
}

/**
 * O-L5 for a candidate its DONE inserted while the work still moved (O-L4 3): the transaction that
 * freezes the task's identity names the candidate, and the check queued for it, by the frozen commit.
 * Nothing has looked at it yet — the claim guard holds a check until the task's work has settled, and
 * the finish that settles it is this transaction — so the first check is already the one by commit.
 *
 * Only a candidate still waiting for that first check (CHECKING, nothing named, its check QUEUED), and
 * only one that offers the delivered work (`deliveredCommitOffered`). Any other is left as it was
 * inserted, to be checked by its branch.
 */
async function nameCandidatesByDeliveredCommit(
  tx: Prisma.TransactionClient,
  input: { ownerId: string; projectId: string; taskId: string },
): Promise<void> {
  const task = await tx.task.findFirst({
    where: { id: input.taskId, ownerId: input.ownerId },
    select: DELIVERED_WORK_COLUMNS,
  });
  if (!task?.deliveredSha) return;
  const waiting = await tx.projectPromotion.findMany({
    where: {
      projectId: input.projectId,
      taskId: input.taskId,
      sourceKind: 'TASK_BRANCH' satisfies PromotionSourceKind,
      state: 'CHECKING' satisfies PromotionState,
      sourceSha: null,
      checkJobId: { not: null },
    },
    select: { id: true, sessionId: true, sourceRef: true, checkJobId: true },
  });
  for (const candidate of waiting) {
    const sourceSha = deliveredCommitOffered(task, {
      id: candidate.sessionId,
      branch: shortBranchName(candidate.sourceRef),
    });
    if (!sourceSha) continue;
    // A check already claimed is resolving the branch, and its answer names the candidate.
    const check = await tx.projectIntegrationJob.findUnique({
      where: { id: candidate.checkJobId! },
      select: { state: true, sourceSha: true },
    });
    if (check?.state !== 'QUEUED' || check.sourceSha !== null) continue;
    // The candidate before its check, the order every writer of both takes them in (rank 60).
    const named = await tx.projectPromotion.updateMany({
      where: { id: candidate.id, state: 'CHECKING', sourceSha: null },
      data: { sourceSha },
    });
    if (named.count === 0) continue;
    await tx.projectIntegrationJob.updateMany({
      where: { id: candidate.checkJobId!, state: 'QUEUED', sourceSha: null },
      data: { sourceSha },
    });
  }
}

/** What a promotion job needs to exist, whichever of the two it is. */
export interface PromotionJobSubject {
  id: string;
  projectId: string;
  ownerId: string;
  codebaseId: string;
  sourceRef: string;
  /** Null only for a `TASK_BRANCH` candidate no delivered commit names whose check has not run yet (0293). */
  sourceSha: string | null;
  upstreamRef: string;
  sessionId: string | null;
}

/**
 * Queue one `CHECK_PROMOTION` or `LAND_PROMOTION` (§3.4).
 *
 * The job carries a session even though a promotion is not one task's: the session is how the queue
 * finds a checkout on a runner to work in (`claimOne` joins it), and a promotion's git work happens
 * in a throwaway worktree beside that checkout like every other job's. For a candidate a DONE made,
 * that session is the finishing task's own work session, which is also where the runner reads the
 * task's acceptance command from (M-S3).
 *
 * A job whose `source_sha` is null leaves the runner to resolve the source ref itself and report the
 * commit it resolved (0293) — what a `TASK_BRANCH` candidate no delivered commit names still does
 * (§10.5 O-L5).
 *
 * `confirmedAutomatically` marks a LAND_PROMOTION the project's Automatic setting queued rather than
 * the owner's press (M-T11) — on the job itself, because the job is the record of what was sent out
 * to be pushed, and because it is what tells the runner the landing is bound to the checked tip.
 */
export async function queuePromotionJob(
  tx: Prisma.TransactionClient,
  input: {
    kind: Extract<IntegrationJobKind, 'CHECK_PROMOTION' | 'LAND_PROMOTION'>;
    promotion: PromotionJobSubject;
    canonicalRepoUrl: string;
    confirmedAutomatically?: boolean;
    /** Set only for the check a coordinator asked to run again (§4.7 H1, migration 0368), or the one a task's own
     *  work session's fix asks for (§12.5 W7). */
    retry?: LandingRetryRequest;
    /** Which door queued it, for the enqueue event's sentence (`enqueuedText`). */
    cause?: EnqueueCause;
    /** Optional backoff instant (migration 2272): claimOne skips this row until `not_before_at <= now()`. */
    notBeforeAt?: Date | null;
  },
): Promise<string> {
  // Raw SQL, never `projectIntegrationJob.aggregate`: Prisma compiles an aggregate to a MAX over an
  // OFFSET subquery the planner cannot flatten, and nothing indexed `promotion_id` before 0421, so
  // the shape read every row of the table (measured on 300,020 jobs: a parallel sequential scan,
  // 4,919 buffers) where this is one index probe on the candidate's own rows.
  const [previous] = await tx.$queryRaw<Array<{ generation: number | null }>>`
    SELECT max("generation") AS "generation" FROM "project_integration_job"
     WHERE "promotion_id" = ${input.promotion.id}::uuid AND "kind" = ${input.kind}
  `;
  const generation = Number(previous?.generation ?? 0) + 1;
  const idempotencyKey = integrationIdempotencyKey({
    kind: input.kind,
    subjectId: input.promotion.id,
    generation,
  });
  const alreadyOwed = await tx.projectIntegrationJob.findUnique({
    where: { idempotencyKey },
    select: { id: true },
  });
  if (alreadyOwed) return alreadyOwed.id;
  // §2.9 LS1 / §2.9's subject table: which subject this attempt belongs to, never read off
  // `project_promotion.task_id` (it always names the last landed task, which is not the round's).
  //
  //  * A later generation of THIS candidate (a rerun, a check after main moved, the owner's
  //    confirmation, the next generation after a push was stolen, Automatic's landing) inherits the
  //    landing its earlier attempts already name. Re-deriving it would let a re-check open a second
  //    session for one candidate.
  //  * A candidate on a MAIN line is one task's branch, so it belongs to that task's segment; the
  //    task is the source session's own.
  //  * A candidate on a PROJECT_BRANCH line is one round of merging the project branch into the
  //    upstream. The first candidate after the last round settled opens the round; every later
  //    candidate joins it.
  const inherited = await tx.projectIntegrationJob.findFirst({
    where: { promotionId: input.promotion.id, landingId: { not: null } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { landingId: true },
  });
  let landingId: string | null = inherited?.landingId ?? null;
  let opened: OpenedLanding | null = null;
  if (!landingId) {
    const codebase = await tx.projectCodebase.findUnique({
      where: { id: input.promotion.codebaseId },
      select: { integrationRef: true, upstreamRef: true },
    });
    const line = codebase && codebase.integrationRef === codebase.upstreamRef ? 'MAIN' : 'PROJECT_BRANCH';
    if (line === 'MAIN') {
      const source = input.promotion.sessionId
        ? await tx.session.findFirst({
            where: { id: input.promotion.sessionId },
            select: { taskId: true },
          })
        : null;
      if (source?.taskId) {
        opened = await openTaskLanding(tx, {
          ownerId: input.promotion.ownerId,
          projectId: input.promotion.projectId,
          codebaseId: input.promotion.codebaseId,
          taskId: source.taskId,
        });
      }
    } else {
      opened = await openPromotionRound(tx, {
        ownerId: input.promotion.ownerId,
        projectId: input.promotion.projectId,
        codebaseId: input.promotion.codebaseId,
        promotionId: input.promotion.id,
      });
    }
    landingId = opened?.id ?? null;
  }
  const jobId = randomUUID();
  const [created] = await tx.projectIntegrationJob.createManyAndReturn({
    data: [{
      id: jobId,
      projectId: input.promotion.projectId,
      ownerId: input.promotion.ownerId,
      codebaseId: input.promotion.codebaseId,
      kind: input.kind,
      generation,
      // No task id, deliberately. A promotion is not one task's landing, and a job row that named
      // one would make "the job of task X" ambiguous for every reader that addresses a job by its
      // task — the acceptance script included. The session is still named, because that is how the
      // queue finds a checkout on a runner to work in and where the task's acceptance command comes
      // from.
      taskId: null,
      sessionId: input.promotion.sessionId,
      promotionId: input.promotion.id,
      landingId,
      serialKey: integrationSerialKey({
        kind: input.kind,
        canonicalRepoUrl: input.canonicalRepoUrl,
        targetRef: input.promotion.upstreamRef,
        projectId: input.promotion.projectId,
      }),
      // A promotion is merged INTO the upstream, so that is the ref it writes and the one it
      // serialises on; the project branch — or the task branch — is its source.
      targetRef: input.promotion.upstreamRef,
      upstreamRef: input.promotion.upstreamRef,
      sourceRef: input.promotion.sourceRef,
      sourceSha: input.promotion.sourceSha,
      confirmedAutomatically: input.confirmedAutomatically === true,
      idempotencyKey,
      ...(input.notBeforeAt ? { notBeforeAt: input.notBeforeAt } : {}),
      ...(input.retry
        ? {
            retryOfJobId: input.retry.ofJobId,
            retryFailureClass: input.retry.failureClass,
            retryReason: input.retry.reason,
            retryRequestedBySessionId: input.retry.requestedBySessionId ?? null,
            retryRequestedByUserId: input.retry.requestedByUserId ?? null,
          }
        : {}),
    }],
    skipDuplicates: true,
    select: { id: true },
  });
  if (!created?.id) {
    // A unique index won a race after the pre-check above. A subject opened for an attempt that
    // was not written goes with it; one that was inherited leaves no trace of this call.
    if (opened) await discardOpenedLanding(tx, opened);
    const raced = await tx.projectIntegrationJob.findUnique({
      where: { idempotencyKey },
      select: { id: true },
    });
    return raced?.id ?? jobId;
  }
  // As for a landing: the runner that will run this check (or landing) is woken when this
  // transaction commits, rather than up to 30s from now on its heartbeat.
  // §2.9 LS2: the enqueue fact, in the transaction that queued it. A promotion job's generation is
  // its section in the round's timeline (`Merge check · 2`, `Merge to main · 1`).
  await appendIntegrationJobEvent(tx, {
    jobId: created.id,
    key: 'enqueued',
    kind: 'ENQUEUED',
    claim: 0,
    data: {
      kind: input.kind,
      generation,
      targetRef: input.promotion.upstreamRef,
      sourceRef: input.promotion.sourceRef,
      ...(input.confirmedAutomatically ? { automatic: true } : {}),
      ...(input.notBeforeAt ? { notBeforeAt: input.notBeforeAt.toISOString() } : {}),
    },
    text: enqueuedText({
      kind: input.kind,
      sourceRef: input.promotion.sourceRef,
      targetRef: input.promotion.upstreamRef,
      cause: input.cause,
      automatic: input.confirmedAutomatically === true,
    }),
  });
  if (!input.notBeforeAt || input.notBeforeAt.getTime() <= Date.now()) {
    await notifyRunnerWakeOnCommit(tx, await jobRunnerId(tx, input.promotion.sessionId));
  }
  return created.id;
}
