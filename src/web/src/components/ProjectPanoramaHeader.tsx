import type { ReactNode } from 'react';
import { queryOptions, useQuery } from '@tanstack/react-query';
import {
  INTEGRATION_CLAIM_STALE_MS,
  LAND_TASK_ROUNDS_PER_CLAIM,
  type IntegrationJobKind,
  type IntegrationJobPhase,
  type ProjectIntegrationJob,
  type ProjectIntegrationView,
  type ProjectManualReady,
} from '@orbit/shared';
import { api } from '../api';
import { streamPoll } from '../lib/listBudget';
import { DEFAULT_MAIN_BRANCH, mainBranchName } from '../lib/projectStart';
import { projectReadyToRunQuery } from '../lib/queries';
import { ProjectTaskLink } from './ProjectTaskLink';
import { Alert } from './ui/Alert';
import { Button } from './ui/Button';
import { Spinner } from './ui/Spinner';
import './ui/Typography.css';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { useLocale } from '../lib/locale';
import { t as englishT, type createTranslator, type PlainMessageKey } from '@orbit/shared';
import { DECIDED_BY_READER, type DecidedBy } from '../lib/teamAccount';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * Where a project's work stands, and — when none of it is moving — why (the header card of the
 * project page).
 *
 * Three parts, in one card because they answer one question between them:
 *
 *  1. **Exhaustive work lanes.** Running / Ready / Blocked / Awaiting verification / Done /
 *     Failed / Cancelled. Ready means the server's task_start predicate accepts the row; the
 *     explicit terminal lanes keep every task in the denominator.
 *  2. **A stacked meter.** The same lanes as one 9px bar, so the proportion is readable without
 *     doing arithmetic on seven figures.
 *  3. **Manual work to start.** The run queue names tasks with no automatic dispatch or schedule.
 *     Ready/running totals alone cannot diagnose a dispatch failure.
 *
 * `Running` counts task work in progress: a live session or an IN_PROGRESS task row. Landing jobs
 * are reported separately, and neither number diagnoses whether dispatch needs attention.
 *
 * FETCHES ITS OWN DATA, deliberately: it is mounted next to four other cards that each read a
 * different endpoint, and a header that took its numbers as props would make the page decide when
 * to poll for a card it does not otherwise know anything about. It takes the project id and
 * nothing else, so it can be mounted (and tested) alone.
 *
 * COLOUR IS NEVER THE ONLY CHANNEL. Each bucket carries a distinct SHAPE — filled disc, right
 * triangle, hollow square, check — because Orbit's own tokens do not separate under CVD:
 * `--success-solid` against `--warning-solid` is OKLab ΔE 2.4 under protanopia, and green against
 * amber in dark mode is 6.4 (both measured by `src/lib/statusPalette.test.ts`'s pipeline, and both
 * under the ΔE 8 floor). Two consequences are baked into the palette below: `Done` wears
 * `--success` rather than `--success-solid`, and `Blocked` wears neutral `--text-3` rather than a
 * fifth hue. Ready is also neutral in this card: readiness is not an error. The meter, which has
 * no room for a shape, carries the numbers in its `aria-label`.
 */

export interface ProjectPanoramaBuckets {
  running: number;
  ready: number;
  blocked: number;
  /** Optional only for one rolling-deploy window; the current server always reports it. */
  awaitingVerification?: number;
  done: number;
  /** Optional only for one rolling-deploy window; older servers hid FAILED in the remainder. */
  failed?: number;
  /** A distinct terminal decision, kept visible so every task reconciles with the total. */
  cancelled: number;
  /**
   * The three lanes `done` splits across once this project has an integration line, plus the two
   * numbers that make the split readable (contract §7.2 V6).
   *
   * Optional AS A SET, and read as one: a project with no line — and any server from before there
   * were lines — reports none of them, and the card draws the single Done lane it always drew.
   * Reading an absent `integrating` as 0 would instead claim that nothing is in flight, which is
   * a different sentence from "this project does not integrate".
   */
  integrating?: number;
  onIntegrationLine?: number;
  onUpstream?: number;
  doneNotIntegrated?: number;
  waitingForLanding?: number;
}

/** The project's dependency graph as three numbers and the verdict drawn from them. */
export interface ProjectPanoramaShape {
  taskCount: number;
  edgeCount: number;
  ratio: number;
  /** Length in EDGES of the longest dependency path, so a 10-task chain reports 9. */
  maxDepth: number;
  form: 'chain' | 'mesh';
}

export interface ProjectPanorama {
  buckets: ProjectPanoramaBuckets;
  shape: ProjectPanoramaShape;
}

/**
 * Keyed UNDER `['project', projectId]`, like the coordinator surface, so the invalidation a
 * control write already fires for the project document refreshes this too.
 *
 * Polled, because every number on it moves without this tab doing anything — a task is claimed, a
 * prerequisite settles, a run finishes. Slower than the coordinator panel's own 15s: this is four
 * aggregates over the project's whole task graph, and a header that is half a minute stale has
 * never misled anybody.
 */
export const projectPanoramaQuery = (projectId: string) =>
  queryOptions({
    queryKey: ['project', projectId, 'panorama'] as const,
    meta: { entities: ['task', 'session'] },
    queryFn: () => api<ProjectPanorama>(`/projects/${encodeURIComponent(projectId)}/panorama`),
    refetchInterval: streamPoll(30_000),
  });

/** The shapes, in the order they are drawn. Names describe the mark, not the status it stands for. */
export type BucketGlyph =
  | 'disc'
  | 'triangle'
  | 'square'
  | 'hourglass'
  | 'check'
  | 'cross'
  | 'slash'
  // Two more for the lanes `done` splits into: work the platform still has in hand, and work
  // that reached the project's own branch but not main.
  | 'spinner'
  | 'branch'
  // And the landing row's mark for a job whose runner went quiet past its limit — no bucket's.
  | 'exclamation';

/** The seven lanes EVERY project reports, integration line or not. Spelled out rather than
 *  `keyof ProjectPanoramaBuckets`, which now also covers the integration lanes: those are an
 *  alternative set of cells, not extra members of this one, and the table below is what the
 *  projects list draws its meter from. */
type BucketKey =
  | 'running' | 'ready' | 'blocked' | 'awaitingVerification' | 'done' | 'failed' | 'cancelled';

/**
 * One row per bucket, in reading order: what it is called, which shape carries it, and which token
 * colours it. See the file header for why the shape is not decoration and why `done` is `--success`
 * while `blocked` is a neutral.
 */
type MessageKey = PlainMessageKey;

export const PANORAMA_BUCKETS: ReadonlyArray<{
  key: BucketKey;
  /** A catalog key: draw it with `t(label)`. */
  label: MessageKey;
  glyph: BucketGlyph;
  color: string;
}> = [
  { key: 'running', label: 'common.running', glyph: 'disc', color: 'var(--brand)' },
  { key: 'ready', label: 'projects.projectScopeReady', glyph: 'triangle', color: 'var(--warning-solid)' },
  { key: 'blocked', label: 'projects.projectAttentionWaiting', glyph: 'square', color: 'var(--text-3)' },
  {
    key: 'awaitingVerification',
    label: 'projects.projectBucketAwaitingVerification',
    glyph: 'hourglass',
    color: 'var(--brand)',
  },
  { key: 'done', label: 'common.statusDone', glyph: 'check', color: 'var(--success)' },
  { key: 'failed', label: 'common.statusFailed', glyph: 'cross', color: 'var(--error)' },
  { key: 'cancelled', label: 'common.statusCancelled', glyph: 'slash', color: 'var(--text-4)' },
];

/**
 * Whether this project's work is being INTEGRATED, which is what decides the shape of this card
 * (§7.2 V6).
 *
 * The question is answered by the payload, not by the project: a server that reports the three
 * lanes has an integration line and has classified every finished task against it; one that does
 * not is either older than the line or looking at a project that has none. Either way the card
 * draws the single Done lane, which is the thing it can honestly say.
 */
export function reportsIntegrationLanes(buckets: ProjectPanoramaBuckets): boolean {
  return buckets.integrating !== undefined
    && buckets.onIntegrationLine !== undefined
    && buckets.onUpstream !== undefined;
}

/**
 * The cells this card draws, in reading order, for a project that integrates (§7.2 V6's table).
 *
 * `Done` is replaced rather than joined: the three lanes sum to it, and a card showing both would
 * invite a reader to add 28 and 28. The lanes that are NOT part of that sum — work that never had
 * anything to land, failures, cancellations, verification — appear only when they are non-zero,
 * because a project page carrying four permanent zeroes is a page where a one stops being visible.
 *
 * `On project branch` is dropped on a `MAIN` line rather than shown as a zero: a project landing
 * straight into main has no branch for work to be stranded on, and a lane saying "0 stranded"
 * answers a question nobody asked.
 *
 * `main` is the project's main branch by name, which the lanes about it say.
 */
export function integrationLanes(
  buckets: ProjectPanoramaBuckets,
  line: 'MAIN' | 'PROJECT_BRANCH' | null,
  main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT,
): ReadonlyArray<{ key: string; label: string; value: number; footnote: string; glyph: BucketGlyph; color: string }> {
  const at = (value: number | undefined) => value ?? 0;
  const lanes = [
    { key: 'running', label: t('common.running'), value: buckets.running, footnote: t('projects.projectLaneInProgress'),
      glyph: 'disc' as BucketGlyph, color: 'var(--brand)' },
    { key: 'ready', label: t('projects.projectScopeReady'), value: buckets.ready, footnote: t('projects.projectLaneCanStart'),
      glyph: 'triangle' as BucketGlyph, color: 'var(--text-3)' },
    { key: 'blocked', label: t('projects.projectAttentionWaiting'), value: buckets.blocked,
      footnote: at(buckets.waitingForLanding) > 0
        ? t('projects.projectLaneWaitingLanding', { count: String(at(buckets.waitingForLanding)) })
        : t('projects.projectLaneWaitingDependencies'),
      glyph: 'square' as BucketGlyph, color: 'var(--text-3)' },
    { key: 'integrating', label: t('projects.projectGroupPendingLanding'), value: at(buckets.integrating),
      footnote: t('projects.projectLaneNoReceipt'),
      glyph: 'hourglass' as BucketGlyph, color: 'var(--text-3)' },
    ...(line === 'MAIN' ? [] : [{
      key: 'onIntegrationLine', label: t('projects.projectLaneOnProjectBranch'), value: at(buckets.onIntegrationLine),
      footnote: t('projects.projectLaneNotOnMain', { branch: main }), glyph: 'branch' as BucketGlyph, color: 'var(--success)',
    }]),
    // The two greens are deliberately different, and the meter is why: these lanes are adjacent
    // segments on one bar, and two touching blocks of the same colour read as a single larger
    // block — which is exactly the reading this split exists to break up. `--success-solid` is the
    // brighter of the pair, so main is the one that stands out.
    { key: 'onUpstream', label: t('projects.projectLandedOn',  { branch: main }), value: at(buckets.onUpstream), footnote: t('projects.projectLaneLandedOn', { branch: main }),
      glyph: 'check' as BucketGlyph, color: 'var(--success-solid)' },
  ];
  const extras = [
    { key: 'doneNotIntegrated', label: t('common.statusDone'), value: at(buckets.doneNotIntegrated),
      footnote: t('projects.projectLaneNothingToLand'), glyph: 'check' as BucketGlyph, color: 'var(--success)' },
    { key: 'awaitingVerification', label: t('projects.projectBucketAwaitingVerification'), value: at(buckets.awaitingVerification),
      footnote: t('projects.projectLaneVerifier'), glyph: 'hourglass' as BucketGlyph, color: 'var(--brand)' },
    { key: 'failed', label: t('common.statusFailed'), value: at(buckets.failed), footnote: t('projects.projectLaneContinuation'),
      glyph: 'cross' as BucketGlyph, color: 'var(--error)' },
    { key: 'cancelled', label: t('common.statusCancelled'), value: buckets.cancelled,
      footnote: t('projects.projectLaneClosed'), glyph: 'slash' as BucketGlyph, color: 'var(--text-4)' },
  ].filter((lane) => lane.value > 0);
  return [...lanes, ...extras];
}

/** Rolling compatibility without letting an absent new field become NaN in a meter. */
export function panoramaBucketValue(buckets: ProjectPanoramaBuckets, key: BucketKey): number {
  return buckets[key] ?? 0;
}

/**
 * What Ready's footnote says on a project nobody has started (mock board3 ②): its ready tasks start
 * when the owner starts the project and not before, so "can start now" would be the one untrue
 * thing about them.
 */
export const READY_UNTIL_STARTED = englishT('projects.projectReadyUntilStarted');

/** A paused project intentionally leaves ready work undispatched. */
export const READY_WHILE_PAUSED = englishT('projects.projectReadyWhilePaused');

/**
 * The landing in flight, in the words the card's live line uses — the one row that says what the
 * platform itself is doing while a project's numbers stand still.
 *
 * The card needed it because its own counts cannot say it: a landing holds no task session, so
 * `Running` is 0 through the four minutes it takes, and the only non-zero cell is `Integrating`
 * whose footnote is a term of art. The owner read exactly that page on 2026-09-25 and concluded the
 * project had stopped.
 */
export interface LandingLine {
  word: string;
  /** The task being landed, `N jobs` (and how many of them timed out) when more than one is in
   *  flight, or null when the job names no single task (a promotion, a merge check) — the row then
   *  draws its word and state alone. */
  what: string | null;
  /** Whether the job is running, as opposed to still waiting its turn.
   *  What the ring's spin and the two brand-blue words are drawn from; the `state` word is what
   *  carries the same fact to a reader who cannot use motion. */
  running: boolean;
  /** Whether the server judged the job timed out: its runner said nothing for longer than the
   *  step's limit. Drawn as a still warning mark in amber instead of the ring; "Timed out" is the
   *  word that says it without colour. */
  timedOut: boolean;
  /** The runner's current phase, "queued", or "Timed out". */
  state: string;
  /** "1m 20s" (see `landingClock`), or "110m" without a report on a timed-out job. */
  clock: string;
  clockLabel: string;
  /** How fresh the line is, or the limit a timed-out job ran over ("limit 10m"). */
  updated: string | null;
  /** "2m 24s" — what the job waited for a runner before it was claimed, or null when it never
   *  waited, the read does not say, or it has not been claimed at all (a queued job's whole clock
   *  is that wait, said by `clockLabel`). */
  wait: string | null;
  /** §7.2 V6's facts, once the server sends them. Absent from a server that predates the fields,
   *  and the whole line is then worded exactly as it was before they existed. */
  liveness?: LandingLiveness | null;
}

/** §7.2 V6's read-time liveness of an integration claim, as the server derives it. */
export type LandingLivenessWord = 'LIVE' | 'QUIET' | 'SILENT' | 'LEASE_EXPIRED' | 'LEGACY';

/** The check a v2 claim is running (§2.2 J-T4), as `inFlight.check` carries it. */
export interface LandingCheck {
  name: string;
  index: number;
  count: number;
  budgetSeconds: number;
  startedAt: string;
}

/**
 * What a head draws from §7.2 V6 when the server sends it: the current step's own clock against
 * its budget (the head's main number, "2m 40s of 60m"), the clauses that follow the state in the
 * head's one line, and whether the local clock may advance between reads — only LIVE and QUIET,
 * and only while the read itself is fresh.
 */
export interface LandingLiveness {
  /** The right slot's number: the step's clock, with its budget while a check is in flight. */
  clock: string;
  /** The facts after the state word, in the order the board draws them. */
  clauses: string[];
  /** Whether the local clock runs: LIVE / QUIET on a read no older than 90 s. */
  ticking: boolean;
}

export const JOB_WORDS: Record<IntegrationJobKind, string> = {
  LAND_TASK: 'Landing',
  STAGE_TASK: 'Staging',
  CHECK_PROMOTION: 'Merge check',
  LAND_PROMOTION: 'Merge to main',
  OBSERVE_LANDING: 'Observation',
  PREPARE_CANDIDATE: 'Preparing candidate',
  LANDING_STEP_SHELL: 'Verifying',
  LAND_CANDIDATE: 'Landing to main',
};

/** The two kinds that are about main: a check of a round, and the round's own push. Their rows are
 *  the merge card's, and the landing into which they are read is the ROUND's (contract §2.9). */
const MERGE_JOB_KINDS: ReadonlySet<string> = new Set<string>(['CHECK_PROMOTION', 'LAND_PROMOTION']);

/** The words above for a project whose main branch is `main` by name: a merge names the branch it
 *  goes into. */
export function jobWords(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): Record<IntegrationJobKind, string> {
  return {
    LAND_TASK: t('sessions.projectJobLanding'),
    STAGE_TASK: t('sessions.projectJobStaging'),
    CHECK_PROMOTION: t('projects.projectJobMergeCheck'),
    LAND_PROMOTION: t('projects.projectJobMergeTo', { branch: main }),
    OBSERVE_LANDING: t('sessions.projectJobObservation'),
    PREPARE_CANDIDATE: t('sessions.projectJobPreparing'),
    LANDING_STEP_SHELL: t('sessions.projectJobVerifying'),
    LAND_CANDIDATE: t('sessions.projectJobLandingTo', { branch: main }),
  };
}

/**
 * The state word for a job whose runner has stopped reporting.
 *
 * A fact about the REPORTS and nothing else: the runner is silent, which is not the same claim as
 * "this job is broken", and emphatically not the same claim as "this job timed out" — a timeout is
 * the job's own verdict, and only the server's `blockingReason` ever words one.
 */
export const LANDING_NO_REPORT = 'No report';
/** The same fact with its age, for the row's right-hand slot: `No report for 11m`. */
export const landingNoReportFor = (minutes: number, t: TranslateFn = englishT): string => t('projects.projectLandingNoReportFor', { count: String(minutes) });
/** And for a job claimed whose runner has never reported at all — the report that never came. */
export const LANDING_NO_REPORT_YET = 'No report yet';

export const JOB_PHASES = {
  FETCH: 'fetching',
  MAIN_SYNC: 'syncing main',
  REBASE: 'rebasing',
  MERGE: 'merging',
  CHECK: 'checking',
  VERIFY: 'verifying',
  PUSH: 'pushing',
  OBSERVE: 'observing',
};

/** The phases above for a project whose main branch is `main` by name: the sync takes that branch in. */
export function jobPhases(main: string = DEFAULT_MAIN_BRANCH, t: TranslateFn = englishT): typeof JOB_PHASES {
  return {
    FETCH: t('sessions.projectPhaseFetching'),
    MAIN_SYNC: t('sessions.projectPhaseSyncing', { branch: main }),
    REBASE: t('sessions.projectPhaseRebasing'),
    MERGE: t('sessions.projectPhaseMerging'),
    CHECK: t('sessions.projectPhaseChecking'),
    VERIFY: t('projects.projectPhaseVerifying'),
    PUSH: t('sessions.projectPhasePushing'),
    OBSERVE: t('sessions.projectPhaseObserving'),
  };
}

/** The words of a landing the page draws, in one language. */
export const landingWords = (t: TranslateFn) => ({
  TIMED_OUT: t('projects.projectLandingTimedOut'),
  NO_REPORT_FOR: t('projects.projectLandingNoReportForLabel'),
  RETRY: t('common.retry'),
  RETRY_FAILED: t('projects.projectLandingRetryFailed'),
  NO_PUSH_RECORDED: t('projects.projectLandingNoPush'),
  MAY_HAVE_BEEN_PUSHED: t('projects.projectLandingMayHavePushed'),
  RETRIED_BY_OWNER: t('projects.projectLandingRetriedByYou'),
  RETRIED_BY_COORDINATOR: t('projects.projectLandingRetriedByCoordinator'),
  /** The owner's skip of a landing still in flight (§2.4 J-S5): the check does not run for it. */
  SKIP_CHECK: t('projects.projectLandingSkipCheck'),
  SKIP_CHECK_CONFIRM: t('projects.projectLandingSkipCheckConfirm'),
  SKIP_CHECK_GO: t('projects.projectLandingSkipCheckGo'),
  SKIP_CHECK_CANCEL: t('projects.projectLandingSkipCheckCancel'),
  SKIP_CHECK_FAILED: t('projects.projectLandingSkipCheckFailed'),
  /** Where a skip stands, in the place of "Nothing to do": the stopped generation still answering… */
  SKIP_CHECK_STOPPING: t('projects.projectLandingSkipCheckStopping'),
  /** …and the generation that runs without it. */
  SKIP_CHECK_SKIPPED: t('projects.projectLandingSkipCheckSkipped'),
  /** What the owner's press records as the reason on the landing (the door requires one). */
  SKIP_CHECK_REASON: 'The owner chose to land this without waiting for the landing check.',
});

/** {@link landingWords} in English. */
export const LANDING_WORDS = landingWords(englishT);

/**
 * §7.2 V6's words, held to the Swift `ProjectPage` constants by
 * `ProjectPageSectionsCopyParityTests` and to the Kotlin `ProjectPage` object by
 * `ProjectCopyParityTest`. The board (docs/mocks/landing-session/v4, 05) writes them capitalized
 * where they open a line and folded into the sentence elsewhere; `lowerFirst` does the folding, as
 * the freshness clause has always done.
 */
export const LANDING_LIVENESS_WORDS = {
  OUTPUT: 'Output',
  NO_OUTPUT_FOR: 'No output for',
  WITHIN_ITS: 'within its',
  BUDGET: 'budget',
  NO_WORD_FROM_RUNNER: 'No word from runner',
  NO_WORD_FROM_THE_RUNNER: 'No word from the runner',
  REPORTS_ONLY_BETWEEN_STEPS: 'Reports only between steps',
  CLAIM: 'claim',
  ROUND: 'round',
  OF: 'of',
  TAKEN_OVER: 'Taken over',
  FIRST_STARTED: 'first started',
  USUALLY: 'usually',
  /** The state word of a claimed job waiting for its runner's local lock: it has not started its
   *  work, so it has no output to be quiet about and is not fetching. */
  WAITING: 'waiting',
};

/**
 * The server's sentence about a claimed job waiting for its runner's local lock, naming the job
 * that holds it — or null for any other job. A SILENT runner is a different fact (the runner, not
 * the lock) and keeps its own words.
 */
function localLockWait(job: Pick<LandingJobFacts, 'state' | 'liveness' | 'blockingReason'>): string | null {
  if (job.state !== 'RUNNING' || job.liveness === 'SILENT' || job.liveness === 'LEASE_EXPIRED') return null;
  return job.blockingReason?.code === 'WAITING_LOCAL_LOCK' ? job.blockingReason.summary : null;
}

/**
 * "round 2 of 3" for a task's landing, "round 1" for a merge check or a merge into main (§7.2 V6):
 * the M is the most rounds one claim of that kind can run (`LAND_TASK_ROUNDS_PER_CLAIM`), never the
 * check's count, and a kind with one round — or one this client does not know — names no M.
 */
export function landingRoundClause(round: number, kind: string | null | undefined, t: TranslateFn = englishT): string {
  return kind === 'LAND_TASK'
    ? t('projects.projectLivenessRoundOf', { round: String(round), total: String(LAND_TASK_ROUNDS_PER_CLAIM) })
    : t('projects.projectLivenessRound', { round: String(round) });
}

/** The words above mid-sentence: "output 6s ago", "no word from runner …". */
function lowerFirst(text: string): string {
  return text ? text[0].toLowerCase() + text.slice(1) : text;
}

/** "2 jobs · 1 timed out" — the row's name slot while several jobs are in flight; "2 jobs" when none timed out. */
export function landingJobsCount(jobs: number, timedOut: number, t: TranslateFn = englishT): string {
  return timedOut > 0 ? t('projects.projectLandingJobsTimedOut', { count: String(jobs), timedOut: String(timedOut) }) : t('projects.projectLandingJobs', { count: String(jobs) });
}

/** "limit 10m" — how long a timed-out job's step could go without a report, in whole minutes. */
export function landingLimit(seconds: number, t: TranslateFn = englishT): string {
  return t('projects.projectLandingLimit', { count: String(Math.round(seconds / 60)) });
}

/** "2 jobs in flight" — the title of the list the landing row opens; "1 job" when there is one. */
export function landingJobsTitle(jobs: number): string {
  return `${jobs} ${jobs === 1 ? 'job' : 'jobs'} in flight`;
}

/** "20:07" — an instant on the reader's own 24-hour clock, or "--:--" for one it cannot read. */
export function landingClockTime(iso: string): string {
  const at = new Date(iso);
  if (Number.isNaN(at.getTime())) return '--:--';
  return `${String(at.getHours()).padStart(2, '0')}:${String(at.getMinutes()).padStart(2, '0')}`;
}

/**
 * "1m 20s" — the landing clock, minutes and seconds ALWAYS, at every length.
 *
 * Not `formatSpan`, deliberately, and the difference is the point: that one rounds to the largest
 * unit it needs, so a landing two minutes in reads "2m" and then "2m" again a minute later. This
 * number is watched while it moves — it is what says the four minutes are passing rather than
 * stalled — so the seconds are the part that has to be there. Minutes are not folded into hours
 * either: a wait is read here in the unit it started in, and "65m 0s" says "over an hour" as
 * honestly as "1h 5m" does.
 */
export function landingClock(ms: number, t: TranslateFn = englishT): string {
  const whole = Math.max(0, Math.floor(ms / 1000));
  return t('projects.projectClock', { minutes: String(Math.floor(whole / 60)), seconds: String(whole % 60) });
}

/**
 * The line, or null when nothing is landing — which is what removes the row from the card.
 *
 * `inFlight` is the server's answer to "is anything in flight", so the whole row is drawn from it
 * rather than from the two counts: the counts and the job they count are read together, and a row
 * that appeared on a count while having no job to describe would have to invent one.
 *
 * The name slot takes the job's task, or the COUNT when there is more than one: "Landing 2 jobs"
 * says what a single task's title would have pretended to — that this is the oldest of several, not
 * the only thing the queue is doing.
 *
 * A server that lists its jobs (`inFlightJobs`) also judges which of them timed out, and the row
 * takes its word: "Timed out" when the job it describes did, and the count says how many did.
 * "Update unavailable" then means only that this app cannot read the server. A server older than the
 * list leaves the reading of the reports here, from the runner's heartbeat: a claimed job whose
 * runner has gone quiet reads "No report" for as long as it stays quiet — never "timed out", which
 * is the job's own verdict to give and arrives as the server's `blockingReason`.
 */
export function landingLine(
  view: ProjectIntegrationView,
  now: number,
  observation: { updatedAt?: number; failed?: boolean } = {}, t: TranslateFn = englishT,
): LandingLine | null {
  const inFlight = view.inFlight;
  if (!inFlight) return null;
  const running = inFlight.state === 'RUNNING';
  const jobs = view.integratingCount + view.queuedCount;
  const listed = view.inFlightJobs;
  const lead = listed?.[0];
  const timedOutJobs = listed ? listed.filter((job) => job.timedOut).length : 0;
  const heartbeatAt = Date.parse(inFlight.heartbeatAt ?? '');
  // A claimed job whose runner has gone quiet: no report at all, or none since the claim lease the
  // server itself uses (`INTEGRATION_CLAIM_STALE_MS`). Read only where the server hands over no
  // verdict of its own (a server that does not list its jobs) — one that lists them judges the
  // timeouts, and this row takes that word instead. Even here it is a fact about the REPORTS and
  // never a verdict: "No report", not "timed out", which is the job's own to say.
  // Only where the server hands over no liveness of its own: one that sends it has already judged
  // the claim, and LEGACY's quiet is the protocol, not a stall.
  const silent = inFlight.liveness == null && !listed && running
    && (!Number.isFinite(heartbeatAt) || now - heartbeatAt > INTEGRATION_CLAIM_STALE_MS);
  const unavailable = unreadable(now, observation);
  const main = mainBranchName(view.upstreamRef);
  const named = {
    word: inFlight.kind ? jobWords(main, t)[inFlight.kind] ?? t('sessions.projectJobIntegration') : t('sessions.projectJobIntegration'),
    what: jobs > 1 ? landingJobsCount(jobs, timedOutJobs, t) : inFlight.taskTitle,
  };
  // What the job waited for a runner before it was claimed — the row's own `inFlight` carries it,
  // and only a CLAIMED job has one to show: a queued job's whole clock already is that wait.
  const waitMs = running ? inFlight.waitMs : null;
  if (!unavailable && lead?.timedOut) return { ...named, ...timedOutLine(lead, now, waitMs, t) };
  return {
    ...named,
    ...liveLine(inFlight, now, observation, unavailable, silent, main, waitMs,
      firstStartedAt(view, inFlight.jobId), inFlight.runner ?? null, t),
  };
}

/**
 * When the attempt behind a job FIRST started: the `landTask` row's own `startedAt` is the column
 * the claim leaves alone across a takeover (`started_at = COALESCE(started_at, now())`), while the
 * integration line's `startedAt` is the claim now holding it. That is the fact "Taken over 17:31 ·
 * first started 17:03" needs, and it exists only for a job that lands a task — a promotion and a
 * merge check have no landTask row, and a server that predates the field sends none.
 */
function firstStartedAt(view: ProjectIntegrationView, jobId: string | null | undefined): string | null {
  if (!jobId) return null;
  for (const task of view.landTasks ?? []) {
    const land = task.integration?.landTask;
    if (land?.jobId === jobId) return land.startedAt ?? null;
  }
  return null;
}

/** Whether this app has lost the server: its last read failed, or is more than 90 s old. */
function unreadable(now: number, observation: { updatedAt?: number; failed?: boolean }): boolean {
  const readStale = observation.updatedAt !== undefined && now - observation.updatedAt > 90_000;
  return observation.failed === true || readStale;
}

/** A running or queued job's half of a line: its state, its clock and how fresh the line is —
 *  frozen at the last word anyone had when `unavailable`, and at the last report when `silent`
 *  (the same freeze, reached from the runner's silence rather than this app's read). `main` is the
 *  project's main branch by name, which a sync names. */
/** The job facts §7.2 V6 reads, as both `inFlight` and every `inFlightJobs` entry carry them. */
interface LandingJobFacts {
  /** `PULL_REQUEST`: no runner holds it, so no liveness is drawn (docs/design/protected-branch-landing.md §4.2). */
  state: 'RUNNING' | 'QUEUED' | 'PULL_REQUEST';
  phase?: IntegrationJobPhase | null;
  startedAt: string;
  heartbeatAt?: string | null;
  kind?: IntegrationJobKind | null;
  claim?: number;
  round?: number | null;
  check?: LandingCheck | null;
  stepStartedAt?: string | null;
  outputMovedAt?: string | null;
  typicalMs?: number | null;
  liveness?: string | null;
  blockingReason?: { code: string; summary: string } | null;
}

/**
 * §7.2 V6's head facts, or null for a server that does not send them (or a claim the server gave
 * no liveness: a queued job, and LEASE_EXPIRED, which the timed-out line words).
 *
 * The main number is the CURRENT STEP's own clock — from `stepStartedAt`, not the claim — against
 * the check's budget: "2m 40s of 60m". The local clock runs only for LIVE and QUIET on a read no
 * older than 90 s; SILENT freezes it at the runner's last word, and LEGACY at the read it came
 * with. Nothing here infers a timeout: LEASE_EXPIRED is the server's word and the timed-out line
 * draws it.
 */
function landingLiveness(
  job: LandingJobFacts,
  runner: string | null,
  now: number,
  observation: { updatedAt?: number },
  firstStartedAt: string | null, t: TranslateFn,
): LandingLiveness | null {
  const word = job.liveness;
  if (!word || word === 'LEASE_EXPIRED' || job.state !== 'RUNNING') return null;
  const stepStart = Date.parse(job.stepStartedAt ?? job.startedAt);
  const heartbeat = Date.parse(job.heartbeatAt ?? '');
  const outputMoved = Date.parse(job.outputMovedAt ?? '');
  const readAt = observation.updatedAt;
  const fresh = readAt === undefined || now - readAt <= 90_000;
  const ticking = (word === 'LIVE' || word === 'QUIET') && fresh;
  // The clock a reader watches: the local second only for LIVE and QUIET on a fresh read; the
  // runner's last word while it is silent; the read itself for a legacy claim, whose runner
  // reports only between steps and whose silence is not to be inferred.
  const elapsedAt = ticking ? now
    : word === 'SILENT' ? (Number.isFinite(heartbeat) ? heartbeat : stepStart)
      : (readAt ?? now);
  const stepClock = landingClock(Number.isFinite(stepStart) ? Math.max(0, elapsedAt - stepStart) : 0, t);
  const budget = job.check ? Math.round(job.check.budgetSeconds / 60) : null;
  const minutes = (at: number): number => Math.max(0, Math.floor((now - at) / 60_000));
  // The liveness sentence leads the line, right after the step word: the narrow cards (the
  // sessions page's Landing card, the 360 dp Android card) elide everything past it, and the board
  // says the liveness there — "checking · output 1s ago" (v4 04 and 07). The claim, round and the
  // usual duration follow it and are read in full on the wider rows.
  const clauses: string[] = [];
  // A job waiting for its runner's local lock has not started: what holds it leads the line, and
  // the step's clock is the wait's. Its output was never going to move.
  const lockWait = localLockWait(job);
  if (lockWait !== null) {
    clauses.push(lockWait);
  } else if (word === 'LIVE') {
    if (Number.isFinite(outputMoved)) {
      clauses.push(t('projects.projectLivenessOutput', { count: String(Math.max(0, Math.round((now - outputMoved) / 1000))) }));
    }
  } else if (word === 'QUIET') {
    if (Number.isFinite(outputMoved)) {
      clauses.push(t('projects.projectLivenessNoOutput', { count: String(minutes(outputMoved)) }));
    }
    if (budget !== null) {
      clauses.push(t('projects.projectLivenessBudget', { count: String(budget) }));
    }
  } else if (word === 'SILENT') {
    const since = Number.isFinite(heartbeat) ? heartbeat : stepStart;
    clauses.push(runner
      ? t('projects.projectLivenessNoWordFrom', { runner, count: String(minutes(since)) })
      : t('projects.projectLivenessNoWord', { count: String(minutes(since)) }));
  } else if (word === 'LEGACY') {
    clauses.push(t('projects.projectLivenessLegacy'));
  }
  if (job.check?.name === 'MERGE_CHECK' && job.typicalMs != null) {
    clauses.push(t('projects.projectLivenessUsually', { count: String(Math.round(job.typicalMs / 60_000)) }));
  }
  if (typeof job.claim === 'number' && job.claim >= 1) {
    clauses.push(t('projects.projectLivenessClaim', { claim: String(job.claim) }));
    if (job.round != null) clauses.push(landingRoundClause(job.round, job.kind, t));
  }
  if (typeof job.claim === 'number' && job.claim > 1 && Number.isFinite(Date.parse(job.startedAt))) {
    const first = Date.parse(firstStartedAt ?? '');
    clauses.push(Number.isFinite(first)
      ? t('projects.projectLivenessTakenOverFirst', { time: landingClockTime(job.startedAt), first: landingClockTime(firstStartedAt!) })
      : t('projects.projectLivenessTakenOver', { time: landingClockTime(job.startedAt) }));
  }
  return { clock: budget === null ? stepClock : t('projects.projectLivenessClockOf', { clock: stepClock, count: String(budget) }), clauses, ticking };
}

function liveLine(
  job: LandingJobFacts,
  now: number,
  observation: { updatedAt?: number },
  unavailable: boolean,
  silent: boolean,
  main: string,
  waitMs: number | null | undefined,
  firstStartedAt: string | null,
  runner: string | null, t: TranslateFn,
): Omit<LandingLine, 'word' | 'what'> {
  const running = job.state === 'RUNNING';
  const startedAt = Date.parse(job.startedAt);
  const heartbeatAt = Date.parse(job.heartbeatAt ?? '');
  const reported = Number.isFinite(heartbeatAt);
  // What this row has evidence for. A read that failed or went stale is evidence only of itself, so
  // the row freezes at that read; a read that worked carries the runner's own last report, which is
  // what the line's freshness follows — a successful refresh does not make a silent job look active.
  const updatedAt = unavailable ? observation.updatedAt : running && reported ? heartbeatAt : observation.updatedAt;
  const elapsedAt = unavailable || silent ? Math.min(now, updatedAt ?? now) : now;
  const age = updatedAt === undefined ? null : Math.max(0, Math.floor((now - updatedAt) / 60_000));
  const liveness = unavailable ? null : landingLiveness(job, runner, now, observation, firstStartedAt, t);
  return {
    // A legacy claim's runner reports only between steps, so its quiet is not a stall: the ring
    // keeps turning and the line says why. SILENT is the state that stops it.
    running: running && !unavailable && !silent && job.liveness !== 'SILENT',
    timedOut: false,
    state: unavailable ? t('projects.projectLandingUpdateUnavailable')
      : silent ? t('projects.projectLandingNoReport')
        : running && localLockWait(job) !== null ? t('projects.projectLandingWaiting')
          : running ? (job.phase ? jobPhases(main, t)[job.phase] ?? t('projects.projectLandingRunning') : t('projects.projectLandingRunning'))
            // Held on its pull request, not queued: GitHub is what it waits for (design §4.2).
            : job.state === 'PULL_REQUEST' ? t('projects.projectLandingWaitingGitHub') : t('projects.projectLandingQueuedState'),
    // An instant this clock cannot read is no elapsed time rather than `NaN` on the page: the row
    // stays up and counts from zero, which is the one thing it can still say truthfully.
    clock: liveness?.clock ?? landingClock(Number.isFinite(startedAt) ? elapsedAt - startedAt : 0, t),
    clockLabel: running ? t('projects.projectLandingElapsed') : t('projects.projectLandingQueuedFor'),
    // A read that failed or went stale says how old the read is; a read that WORKED says where the
    // reports stand — and a silent job says that rather than putting a false "Updated" on itself.
    updated: silent ? (reported && age !== null ? landingNoReportFor(age, t) : t('projects.projectLandingNoReportYet'))
      : age === null ? null : age === 0 ? t('projects.projectLandingUpdatedNow') : t('projects.projectLandingUpdatedAgo', { count: String(age) }),
    wait: running && waitMs ? landingClock(waitMs, t) : null,
    ...(liveness ? { liveness } : {}),
  };
}

/** A job the server judged timed out: how long its runner has said nothing — since its last report,
 *  or since the claim when it never made one — and the limit it ran over. */
function timedOutLine(
  job: ProjectIntegrationJob,
  now: number,
  waitMs: number | null | undefined, t: TranslateFn,
): Omit<LandingLine, 'word' | 'what'> {
  const silentSince = Date.parse(job.heartbeatAt ?? job.startedAt);
  return {
    running: false,
    timedOut: true,
    state: t('projects.projectLandingTimedOut'),
    clock: Number.isFinite(silentSince) ? t('projects.projectClockMinutes', { count: String(Math.max(0, Math.floor((now - silentSince) / 60_000))) }) : t('projects.projectClockMinutes',  { count: String(0) }),
    clockLabel: t('projects.projectLandingNoReportForLabel'),
    updated: landingLimit(job.limitSeconds ?? 600, t),
    wait: waitMs ? landingClock(waitMs, t) : null,
  };
}

/** Status and timing for an integration job. */
export interface LandingJobLine {
  jobId: string;
  /** The task it lands, which its row opens; null for a promotion or a merge check. */
  taskId: string | null;
  line: LandingLine;
  /** Where a timed-out job's runner stopped, or which generation a retried job is; null otherwise. */
  detail: string | null;
  /** Whether the owner's Retry takes this job now — the server's answer, not `line.timedOut`. */
  retryable: boolean;
  /** Whether "Land without the check" takes this job now — the server's `skippable`. */
  skippable: boolean;
  /** Where a skip of this job's check stands — the server's `skipCheck`. */
  skipCheck: 'STOPPING' | 'SKIPPED' | null;
  /** The landing session this job belongs to (§2.9), or null where the server named none — an
   *  older build, or a job whose subject opened no session. */
  landingSessionId: string | null;
  /** Whether this job is a round of merging into main rather than a task's landing: the card's own
   *  row for one carries its word and no way into the landing, which the merge card holds. */
  mergeJob: boolean;
}

/**
 * Every job in flight, one line each, in the server's order — running first, then the queue oldest
 * first — so the first is the job the row outside describes. Empty from a server that does not list
 * them.
 *
 * Each line is drawn as the row draws its own, in the same words: the task's title in the name slot
 * (null for a promotion or a merge check), "Update unavailable" while this app cannot read the
 * server, "Timed out" for a job the server judged so. The detail says what a timed-out job's runner
 * did before it went quiet — who took it, when, where it stopped, and whether a push may already have
 * happened — or which generation a retried job is and who asked for it.
 */
export function landingJobLines(
  view: ProjectIntegrationView,
  now: number,
  observation: { updatedAt?: number; failed?: boolean } = {}, t: TranslateFn = englishT,
  decidedBy: DecidedBy = DECIDED_BY_READER,
): LandingJobLine[] {
  const unavailable = unreadable(now, observation);
  const main = mainBranchName(view.upstreamRef);
  return (view.inFlightJobs ?? []).map((job) => {
    const named = { word: jobWords(main, t)[job.kind] ?? t('sessions.projectJobIntegration'), what: job.taskTitle };
    const stoppedAt = job.phase ? jobPhases(main, t)[job.phase] ?? t('projects.projectLandingRunning') : t('projects.projectLandingRunning');
    const pushed = job.phase === 'PUSH' || job.phase === 'VERIFY';
    const generation = { generation: String(job.generation), time: landingClockTime(job.queuedAt) };
    const retrier = decidedBy(job.retryRequestedByUserId);
    // A merge check never pushes: J12's "may have been pushed" is about a landing's push, and a
    // check that stopped has nothing to say about one.
    const push = job.kind === 'CHECK_PROMOTION' ? null
      : pushed ? t('projects.projectLandingMayHavePushed') : t('projects.projectLandingNoPush');
    return {
      jobId: job.jobId,
      taskId: job.taskId,
      landingSessionId: job.landingSessionId ?? null,
      mergeJob: MERGE_JOB_KINDS.has(job.kind),
      line: !unavailable && job.timedOut
        ? { ...named, ...timedOutLine(job, now, undefined, t) }
        : {
            ...named,
            ...liveLine(job, now, observation, unavailable, false, main, null,
              firstStartedAt(view, job.jobId), job.runnerName, t),
          },
      detail: job.timedOut
        ? (job.runnerName
          ? t('projects.projectLandingTookItRunner', { runner: job.runnerName, time: landingClockTime(job.startedAt), step: stoppedAt })
          : t('projects.projectLandingTookIt', { time: landingClockTime(job.startedAt), step: stoppedAt }))
          + (push ? ` · ${push}` : '')
        : job.retriedBy
          ? job.retriedBy !== 'OWNER' ? t('projects.projectLandingGenerationCoordinator', generation)
            : retrier ? t('projects.projectLandingGenerationMember', { name: retrier, ...generation }) : t('projects.projectLandingGenerationYou', generation)
          : null,
      retryable: job.retryable,
      skippable: job.skippable === true,
      skipCheck: job.skipCheck ?? null,
    };
  });
}

/** "waited 1m 20s" — the wait as a clause of the head's one line rather than a field label: the
 *  label the row used ("Waited") is a column heading, and this is a sentence. */
export const LANDING_WAITED = 'waited';

/**
 * The head's two slots (iOS `ProjectPage.landingHead`), from the row's own facts: the live clock at
 * the right of the title — or the state word for a job that has no clock left that moves — and the
 * one line under it, where the state, the wait and the freshness go.
 *
 * A timed-out job's line is the silence measured against the limit it went past, "No report for
 * 110m · limit 10m". An older server's "No report" is that same fact said once, so the line is its
 * own "No report for 5m" and never "No report · No report for 5m". Everything else reads as one
 * sentence: "checking · waited 1m 20s · updated just now", the freshness's capital folded away.
 */
export interface LandingHeadShape {
  right: string;
  isClock: boolean;
  detail: string;
}

export function landingHead(
  line: Pick<LandingLine, 'state' | 'timedOut' | 'clockLabel' | 'clock' | 'wait' | 'updated' | 'liveness'>, t: TranslateFn = englishT,
): LandingHeadShape {
  if (line.timedOut) {
    const silence = `${line.clockLabel} ${line.clock}`;
    return { right: line.state, isClock: false, detail: [silence, line.updated].filter(Boolean).join(' · ') };
  }
  // The V6 head: the step's clock against its budget at the right, and the state plus the facts
  // the server derived — the check's usual duration, the claim and round, and the liveness
  // sentence — in one line. A server that sends none takes the shape below, word for word.
  if (line.liveness) {
    return {
      right: line.liveness.clock,
      isClock: true,
      detail: [line.state, ...line.liveness.clauses].join(' · '),
    };
  }
  if (line.state === t('projects.projectLandingNoReport')) {
    return { right: line.clock, isClock: true, detail: line.updated ?? line.state };
  }
  const parts = [line.state];
  if (line.wait) parts.push(t('projects.projectLandingWaited', { duration: line.wait }));
  if (line.updated) parts.push(line.updated[0].toLowerCase() + line.updated.slice(1));
  return { right: line.clock, isClock: true, detail: parts.join(' · ') };
}

/**
 * The head the merge check card and the landing card wear over a job in flight (owner decision
 * 2026-10-11, board docs/mocks/project-merge-check-row): the timeline's "Merged into main" row one
 * moment earlier — the same 28px circle, the word, the live clock at the right of it, and one line
 * under both. The check and the merge it becomes are then one shape instead of a card collapsing
 * into a row. iOS draws the same head from the same slots.
 *
 * The chevron the heads used to carry is gone: the whole row is the press (the merged line opens its
 * receipt the same way), and the words beside the clock say what they have to say.
 */
export function LandingHead({ title, head, running, timedOut, done = false, failed = false }: {
  title: string;
  head: LandingHeadShape;
  running: boolean;
  timedOut: boolean;
  /** The head of an outcome rather than of work in hand: the mark turns green and still. */
  done?: boolean;
  /** An attempt that stopped on a failure (board 02 d): the red ✕ the Landings row wears, and its
   *  word in red. */
  failed?: boolean;
}) {
  const shape = timedOut ? ' is-timed-out' : done ? ' is-done' : failed ? ' is-failed' : running ? ' is-running' : '';
  return (
    <span className={`landing-head${shape}`}>
      <span className="landing-head-mark">
        <Glyph shape={timedOut ? 'exclamation' : done ? 'check' : failed ? 'cross' : 'spinner'}
          color="currentColor" size={15} />
      </span>
      <span className="landing-head-body">
        <span className="landing-head-line">
          <span className="landing-head-title">{title}</span>
          <span className={`landing-head-right${head.isClock ? '' : ' is-word'}`}>{head.right}</span>
        </span>
        <span className="landing-head-detail">{head.detail}</span>
      </span>
    </span>
  );
}

/** A status marker as a SHAPE. `aria-hidden` because the cell's own text already names the status —
 *  a second reading of "Running" is noise, and the shape is here for the eye, not the screen reader.
 *
 *  `size` scales the drawing instead of redrawing it: the viewBox is fixed, so the projects list's
 *  8px marks are these four geometries, stroke weights and all, and not a second set that could
 *  drift from them. */
export function Glyph({
  shape,
  color,
  size = 12,
}: {
  shape: BucketGlyph;
  color: string;
  size?: number;
}) {
  return (
    <svg
      data-glyph={shape}
      width={size}
      height={size}
      viewBox="0 0 12 12"
      aria-hidden="true"
      focusable="false"
      style={{ color, flex: 'none' }}
    >
      {shape === 'disc' ? (
        <circle cx="6" cy="6" r="5" fill="currentColor" />
      ) : shape === 'triangle' ? (
        <polygon points="2.5,1 11,6 2.5,11" fill="currentColor" />
      ) : shape === 'square' ? (
        <rect x="1.5" y="1.5" width="9" height="9" rx="1.5" fill="none" stroke="currentColor" strokeWidth="2" />
      ) : shape === 'hourglass' ? (
        <path d="M2 1.5 H10 M2 10.5 H10 M3 2 C3 4 5 4.6 6 6 C7 4.6 9 4 9 2 M3 10 C3 8 5 7.4 6 6 C7 7.4 9 8 9 10" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      ) : shape === 'cross' ? (
        <path d="M2.2 2.2 L9.8 9.8 M9.8 2.2 L2.2 9.8" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      ) : shape === 'slash' ? (
        <path d="M2 10 L10 2" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      ) : shape === 'spinner' ? (
        // An open ring with an arrowhead: work in hand, drawn so it is not a second filled disc.
        <path
          d="M10.5 6 A4.5 4.5 0 1 1 6 1.5 M6 1.5 L4 3.4 M6 1.5 L8 3.4"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      ) : shape === 'branch' ? (
        <g fill="none" stroke="currentColor" strokeWidth="1.5">
          <circle cx="3" cy="2.6" r="1.2" />
          <circle cx="3" cy="9.4" r="1.2" />
          <circle cx="9" cy="4.1" r="1.2" />
          <path d="M3 3.8v4.4M9 5.3c0 2.2-2.2 2.4-4.8 3.4" strokeLinecap="round" />
        </g>
      ) : shape === 'exclamation' ? (
        // A warning triangle: drawn still, so it cannot be read as the spinning ring it replaces.
        <g fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round">
          <path d="M6 1.2 L10.9 10.6 H1.1 Z" />
          <path d="M6 5 V6.9" />
          <circle cx="6" cy="8.75" r="0.75" fill="currentColor" stroke="none" />
        </g>
      ) : (
        <path
          d="M1.5 6.4 L4.6 9.5 L10.5 2.6"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      )}
    </svg>
  );
}

/** 4px on the bar's outer ends, 2px everywhere the 2px surface gap does the separating. */
function segmentRadius(index: number, total: number): string {
  if (total === 1) return '4px';
  if (index === 0) return '4px 2px 2px 4px';
  if (index === total - 1) return '2px 4px 4px 2px';
  return '2px';
}

/**
 * The four numbers as one bar: segments in proportion, separated by 2px of the surface behind them
 * rather than by a stroke, rounded 4px at the two outer ends only.
 *
 * An empty bucket is DROPPED rather than drawn as a hairline: a sliver of colour for zero is a
 * value the reader cannot help but see, and this card's whole subject is a zero. A bucket that is
 * NOT empty keeps a 3px floor for the opposite reason — at the projects list's 196px the running
 * task in a 1-of-118 project rounds to under two pixels, and work in flight that renders as
 * nothing is the same lie the other way round.
 *
 * The bar carries no shape channel, so `role="img"` plus every number in the label is what makes
 * it readable at all without colour — including the buckets that have no segment.
 *
 * Exported because the projects list draws the same buckets in the same order from the same
 * table, differing only in how tall the bar is: two implementations of this would be two answers
 * to "is this project blocked?", and the list is where that question gets asked first.
 */
export function BucketMeter({
  buckets,
  height = 9,
  segments,
}: {
  buckets: ProjectPanoramaBuckets;
  height?: number;
  /** The lanes to draw, when they are not the seven above: a project that integrates splits its
   *  done count three ways, and a bar that kept drawing one green block would disagree with the
   *  cells directly over it. Same proportions either way — this only changes what the blocks are. */
  segments?: ReadonlyArray<{ key: string; label: string; value: number; color: string }>;
}) {
  const { t } = useLocale();
  const table = segments ?? PANORAMA_BUCKETS.map((bucket) => ({
    key: bucket.key as string,
    label: t(bucket.label),
    color: bucket.color,
    value: panoramaBucketValue(buckets, bucket.key),
  }));
  const drawn = table.filter((segment) => segment.value > 0);
  const counts = table
    .map((segment) => t('projects.projectTallyCount', { count: String(segment.value), label: segment.label.toLowerCase() }))
    .join(t('projects.projectListSeparator'));
  const label = t('projects.projectMeterLabel', { counts });

  return (
    <div role="img" aria-label={label} style={{ display: 'flex', gap: 2, height }}>
      {drawn.length === 0 ? (
        // Every bucket is zero: an empty track, so the bar reads as "no work" rather than as a
        // rendering failure.
        <span style={{ flex: 1, background: 'var(--fill-muted)', borderRadius: 4 }} />
      ) : (
        drawn.map((segment, index) => (
          <Tooltip key={segment.key} content={`${segment.label} ${segment.value}`} delay={TEXT_TOOLTIP_DELAY_MS}>
            <span
              style={{
                flex: segment.value,
                minWidth: 3,
                background: segment.color,
                borderRadius: segmentRadius(index, drawn.length),
              }}
            />
          </Tooltip>
        ))
      )}
    </div>
  );
}


/** Manual dispatch is a choice, not a runner diagnosis. The named task opens over this project. */
function ManualReadyBanner({ manual, projectId }: { manual: ProjectManualReady; projectId: string }) {
  const { t } = useLocale();
  return (
    <div
      style={{
        display: 'flex',
        gap: '10px 12px',
        alignItems: 'flex-start',
        marginTop: 16,
        padding: '12px 14px',
        background: 'var(--bg-hover)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 8,
      }}
    >
      <span style={{ paddingTop: 3 }}>
        <Glyph shape="triangle" color="var(--text-3)" size={11} />
      </span>
      <div style={{ flex: 1, minWidth: 0, fontSize: 13, lineHeight: 1.55 }}>
        <b style={{ color: 'var(--text-1)' }}>{t('projects.projectManualReadyTitle')}</b>
        <div style={{ color: 'var(--text-2)', marginTop: 2 }}>
          {t('projects.projectManualReady', { count: manual.count })}
        </div>
        <ProjectTaskLink projectId={projectId} taskId={manual.taskId} className="project-manual-task">
          {manual.title}
        </ProjectTaskLink>
        <ProjectTaskLink projectId={projectId} taskId={manual.taskId} className="project-manual-open">
          {t('projects.projectOpenTask')}
        </ProjectTaskLink>
      </div>
    </div>
  );
}

/** Every task has settled but the goal-level project status has not. This is a legitimate
 *  wrapping-up state, not a contradiction between the blue OPEN tag and a full green meter, so
 *  the detail page says the missing sentence explicitly. */
function WrappingUpBanner({ settled }: { settled: number }) {
  const { t } = useLocale();
  return (
    <div
      style={{
        display: 'flex',
        gap: 12,
        alignItems: 'flex-start',
        marginTop: 16,
        padding: '12px 14px',
        background: 'var(--brand-tint)',
        border: '1px solid var(--brand-border)',
        borderRadius: 8,
      }}
    >
      <span style={{ paddingTop: 3 }}>
        <Glyph shape="check" color="var(--brand)" size={12} />
      </span>
      <div style={{ minWidth: 0, fontSize: 13, lineHeight: 1.55 }}>
        <b style={{ color: 'var(--text-1)' }}>{t('projects.projectWrapUpTitle')}</b>
        <div style={{ color: 'var(--text-2)', marginTop: 2 }}>
          {t('projects.projectWrapUp', { count: settled })}
        </div>
      </div>
    </div>
  );
}

/** The card chrome, so the loading, error and loaded states are the same block on the page rather
 *  than three differently-sized ones. */
function Card({ children }: { children: ReactNode }) {
  const { t } = useLocale();
  return (
    <section
      className="project-work-overview"
      aria-label={t('projects.projectWorkOverview')}
      data-project-block="work-overview"
      style={{
        background: 'var(--bg-raised)',
        border: '1px solid var(--border-subtle)',
        borderRadius: 10,
        padding: '12px 14px',
        marginBottom: 10,
      }}
    >
      {children}
    </section>
  );
}

export function ProjectPanoramaHeader({
  projectId,
  projectStatus,
  integrationLine,
  started,
  paused = false,
}: {
  projectId: string;
  /** Goal-level status. Task completion does not close a project, so this is what lets the card
   *  identify the useful in-between state: every task settled, project still open. */
  projectStatus?: 'OPEN' | 'DONE' | 'CANCELLED';
  /** Which line this project lands on, so the `On project branch` lane is dropped for a project
   *  that has no branch to strand work on. Handed in rather than read again: the integration row
   *  above this card already holds it, and a second read for one boolean is a second request. */
  integrationLine?: 'MAIN' | 'PROJECT_BRANCH' | null;
  /** Whether the project has been started, from the document the page holds. Only `false` changes
   *  anything: ready work on a project nobody has started is waiting for the start. */
  started?: boolean | null;
  paused?: boolean;
}) {
  const { t } = useLocale();
  const panorama = useQuery({ ...projectPanoramaQuery(projectId), enabled: Boolean(projectId) });

  // The landing the line below reports on, from the same read the page's own integration row makes
  // — one query key, so the card mounting this is not a second request. It is read here rather than
  // handed in because the row is drawn inside this card, and a card that only knew there was a line
  // (the `integrationLine` prop) could not say what the line is doing.
  const integration = useProjectIntegration(projectId);
  const ready = useQuery({ ...projectReadyToRunQuery(projectId), enabled: Boolean(projectId) });

  // `isPending`, not `isLoading`: a first render that has not dispatched its fetch yet (which is
  // every static render, and the first paint of a live one) is pending with `fetchStatus: 'idle'`,
  // and `isLoading` is false there — reading it would drop this card straight to its error state
  // while the request it is waiting for has not even been made.
  if (panorama.isPending) {
    return (
      <Card>
        <div style={{ padding: 24, textAlign: 'center' }}>
          <Spinner aria-busy="true" />
        </div>
      </Card>
    );
  }

  if (panorama.isError || !panorama.data) {
    return (
      <Card>
        <Alert
          type="error"
          title={t('projects.projectOverviewLoadFailed')}
          description={panorama.error instanceof Error ? panorama.error.message : undefined}
          action={
            <Button size="small" danger onClick={() => panorama.refetch()}>
              {t('common.retry')}
            </Button>
          }
        />
      </Card>
    );
  }

  return (
      <ProjectPanoramaCard
        panorama={panorama.data}
        projectStatus={projectStatus}
        integrationLine={integrationLine}
        mainBranch={mainBranchName(integration.data?.upstreamRef)}
        started={started}
        paused={paused}
        projectId={projectId}
        landingInFlight={Boolean(integration.data?.inFlight)}
        manualReady={ready.isError ? null : ready.data?.manualReady ?? null}
      />
  );
}

/**
 * The card itself, drawn from a panorama already in hand — the header above once its read answers,
 * and a public project page from the panorama its link carries. `banners: false` leaves out the
 * owner's manual-task and wrap-up actions (docs/share-links-design.md §7).
 */
export function ProjectPanoramaCard({
  panorama,
  projectStatus,
  integrationLine,
  mainBranch = DEFAULT_MAIN_BRANCH,
  banners = true,
  started,
  paused = false,
  projectId,
  landingInFlight = false,
  manualReady = null,
}: {
  panorama: ProjectPanorama;
  projectStatus?: 'OPEN' | 'DONE' | 'CANCELLED';
  integrationLine?: 'MAIN' | 'PROJECT_BRANCH' | null;
  /** The project's main branch by name, which the lanes about it say; main where the page holds no
   *  read that names it. */
  mainBranch?: string;
  banners?: boolean;
  /** Whether the project has been started; `false` says ready work waits for the start. */
  started?: boolean | null;
  paused?: boolean;
  projectId?: string;
  landingInFlight?: boolean;
  manualReady?: ProjectManualReady | null;
}) {
  const { t } = useLocale();
  const { shape } = panorama;
  const loaded = panorama.buckets;
  const notStarted = started === false;
  const manual = !notStarted && !paused && projectStatus !== 'DONE' && projectStatus !== 'CANCELLED'
    && loaded.ready > 0 ? manualReady : null;
  const readyFootnote = notStarted ? t('projects.projectReadyUntilStarted') : paused ? t('projects.projectReadyWhilePaused')
    : manual?.count === loaded.ready ? t('projects.projectLaneCanStartManually') : t('projects.projectLaneCanStart');
  const lanes = reportsIntegrationLanes(loaded)
    ? integrationLanes(loaded, integrationLine ?? null, mainBranch, t).map((lane) =>
        lane.key === 'ready' ? { ...lane, footnote: readyFootnote } : lane)
    : null;
  const awaitingVerification = loaded.awaitingVerification ?? 0;
  const failed = loaded.failed ?? 0;
  const settled = loaded.done + loaded.cancelled;
  const wrappingUp =
    projectStatus === 'OPEN'
    && loaded.running === 0
    && loaded.ready === 0
    && loaded.blocked === 0
    && awaitingVerification === 0
    && failed === 0
    && (loaded.integrating ?? 0) === 0
    && (loaded.onIntegrationLine ?? 0) === 0
    && !landingInFlight
    && settled > 0;
  const footnotes: Record<BucketKey, string> = {
    running: t('projects.projectLaneInProgress'),
    ready: readyFootnote,
    blocked: t('projects.projectLaneWaitingDependencies'),
    awaitingVerification: t('projects.projectLaneVerifier'),
    done:
      shape.taskCount > 0
        ? t('projects.projectPercentComplete', { percent: String(Math.round((loaded.done / shape.taskCount) * 100)) })
        : t('projects.projectLaneNoTasks'),
    failed: t('projects.projectLaneContinuation'),
    cancelled: t('projects.projectLaneClosed'),
  };
  const cells = lanes ?? PANORAMA_BUCKETS.map((bucket) => ({
    key: bucket.key as string,
    label: t(bucket.label),
    value: panoramaBucketValue(loaded, bucket.key),
    footnote: footnotes[bucket.key],
    glyph: bucket.glyph,
    color: bucket.key === 'ready' ? 'var(--text-3)' : bucket.color,
  }));

  return (
    <Card>
      {/* One line of counts, the server's own, for every bucket that holds something: the owner
          reads where the work stands in a sentence rather than across seven tiles of zeros. Each
          count keeps the footnote that says what it counts. */}
      <p className="project-status-line">
        {shape.taskCount === 0 ? (
          <span className="project-status-total">{t('projects.projectNoTasksYet')}</span>
        ) : (
          <>
            <span className="project-status-total">{t('projects.projectTaskCount',  { count: shape.taskCount })}</span>
            {cells.filter((cell) => cell.value > 0).map((cell) => (
              <span key={cell.key} className="project-status-count" title={cell.footnote}>
                <Glyph shape={cell.glyph} color={cell.color} />
                {t('projects.projectTallyCount',  { count: String(cell.value), label: cell.label.toLowerCase() })}
                {/* Ready work that waits on the owner's start, or on a pause, says so in the line:
                    a bare "4 ready" would read as work about to run. */}
                {cell.key === 'ready' && (notStarted || paused) ? ` · ${cell.footnote}` : null}
              </span>
            ))}
          </>
        )}
      </p>

      <div style={{ marginTop: 8 }}>
        <BucketMeter buckets={loaded} segments={cells} height={6} />
      </div>

      {banners && manual && projectId ? (
        <ManualReadyBanner manual={manual} projectId={projectId} />
      ) : null}

      {banners && wrappingUp ? <WrappingUpBanner settled={settled} /> : null}
    </Card>
  );
}
