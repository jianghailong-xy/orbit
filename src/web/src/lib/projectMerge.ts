import {
  t as englishT,
  type createTranslator,
  type ProjectIntegrationInFlight,
  type ProjectLandTask,
  type ProjectPromotionView,
} from '@orbit/shared';
import { api } from '../api';
import { jobPhases } from '../components/ProjectPanoramaHeader';
import { mainBranchName } from './projectStart';

type TranslateFn = ReturnType<typeof createTranslator>['t'];

/**
 * The merge into main on the project's sessions view (owner decision 2026-10-06): the card under the
 * progress strip while a candidate asks, merges or is blocked; the merge check's live line before
 * any of that; the coordinator conversation's one line in place of the card it used to draw; and
 * every merge already made as a row on the view's own timeline.
 *
 * Mirrors OrbitKit's `PromotionCards` page/event/timeline helpers, `ProjectMergeCard` and
 * `ProjectTimeline` key for key — `ProjectMergeCopyParityTests` reads this file.
 */

/** A branch as a person says it: `main`, not `refs/heads/main`. The branch a candidate merges into is
 *  the project's main branch, and every sentence here names it the one way the project page does,
 *  `mainBranchName(promotion.upstreamRef)`. */
function shortRef(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

const tasksCount = (n: number, t: TranslateFn): string => t('projects.mergeTaskCount', { count: n });
const filesCount = (n: number, t: TranslateFn): string => t('projects.checkoutFiles', { count: n });

/** The merge's fixed words, in the UI language of `t`. */
export function projectMergeCopy(t: TranslateFn = englishT) {
  return {
    /** The line a candidate that is no longer on offer leaves behind. */
    NO_LONGER_ON_OFFER: t('projects.mergeNoLongerOnOffer'),
    /** The trailing word on the conversation's line while the candidate is asking. */
    REVIEW: t('projects.mergeReview'),
    /** The page card's badge while it asks. */
    NEEDS_YOU: t('common.needsYou'),
    /** The page card's way into the full review. */
    DETAILS: t('projects.mergeDetails'),
    /** B's sentence on the page card, where it stands alone rather than as the `You` row's value. */
    PAGE_NOTHING_TO_DO: t('projects.mergeNothingToDo'),
    /** The checking card's last line when a pass is merged by the project's Automatic setting. */
    ON_PASS_MERGES: t('projects.mergeOnPassMerges'),
    /** The checking card's last line when a pass puts the asking card in front of the reader. */
    ON_PASS_ASKS: t('projects.mergeOnPassAsks'),
    /** The card's title once the owner has asked a confirmed merge to stop (§3.3 M-T10). */
    CANCELLING_THE_MERGE: t('projects.mergeCancelling'),
    /** And when the ask came too late: the push is the fact now. */
    TOO_LATE_TO_CANCEL: t('projects.mergeTooLateToCancel'),
    /** What a cancel asked before the push does: the runner stops at its next report. */
    CANCEL_STOPS_SOON: t('projects.mergeCancelStopsSoon'),
    /** And that this is not yet an outcome: the push may still start first. */
    CANCEL_MAY_STILL_MERGE: t('projects.mergeCancelMayStillMerge'),
    /** The cancelled-in-progress card's one press, no longer a press. */
    CANCEL_REQUESTED: t('projects.mergeCancelRequested'),
    /** The head's clause while a stop has been asked for and not yet answered. */
    STOP_REQUESTED: t('projects.mergeStopRequested'),
    /** The owner's re-check of a timed-out merge check (J-T9, revision 16), on the merge card. */
    RERUN_THE_CHECK: t('projects.mergeRerunCheck'),
    /** And the owner's one press that ends a timed-out round (J-T10, §4.6 X-E5). */
    ABANDON: t('projects.mergeAbandon'),
    /** The word the card prints before `promotionBlockedBy`'s sentence. */
    BLOCKED_BY: t('projects.mergeBlockedBy'),
  };
}

/** The same words in English, for the callers that have no translator. */
export const {
  NO_LONGER_ON_OFFER, REVIEW, NEEDS_YOU, DETAILS, PAGE_NOTHING_TO_DO, ON_PASS_MERGES, ON_PASS_ASKS, CANCELLING_THE_MERGE,
  TOO_LATE_TO_CANCEL, CANCEL_STOPS_SOON, CANCEL_MAY_STILL_MERGE, CANCEL_REQUESTED, STOP_REQUESTED, RERUN_THE_CHECK, ABANDON,
  BLOCKED_BY,
} = projectMergeCopy();

/** The others beside the merge job, when the card does not list them: `+1 job queued`. */
export function moreJobsQueued(count: number, t: TranslateFn = englishT): string | null {
  const others = count - 1;
  if (others <= 0) return null;
  return t('projects.mergeMoreJobsQueued', { count: others });
}
/** What the re-check records as its reason, in English for the record: the card's own door, not a decision made elsewhere. */
export const RERUN_CHECK_REASON = 'Re-run the timed-out check from the merge card.';
/** The landing page's own Re-run the check (§2.9 LS6): the same door and the same record, naming the page it
 *  was pressed on. The owner route takes a reason (`RetryIntegrationDto.reason`), so a page that pressed it
 *  without one was refused. */
export const RERUN_LANDING_CHECK_REASON = 'Re-run the timed-out check from the landing page.';

/** The owner's abandon of one running job (J-T10): it ends, and nothing is queued again. */
export function abandonJob(projectId: string, jobId: string): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}/integration/jobs/${encodeURIComponent(jobId)}/abandon`,
    { method: 'POST' });
}

/** The owner's stop of a task's landing or staging job (J-T8): a queued one ends at once. */
export function stopTaskLanding(projectId: string, taskId: string): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}/tasks/${encodeURIComponent(taskId)}/integration/stop`,
    { method: 'POST' });
}

/** The owner's re-check of a candidate's failed-or-timed-out check (J-T9, §4.7 H1). */
export function recheckPromotion(projectId: string, promotionId: string): Promise<unknown> {
  return api(`/projects/${encodeURIComponent(projectId)}/promotions/${encodeURIComponent(promotionId)}/integration/retry`,
    { method: 'POST', body: { reason: RERUN_CHECK_REASON } });
}

type Stage = 'asking' | 'merging' | 'merged' | 'blocked';

/** Which of the card's four states a candidate is in, or null for one nothing is waiting on. */
function stage(promotion: ProjectPromotionView | null | undefined): Stage | null {
  switch (promotion?.state) {
    case 'READY':
      return 'asking';
    case 'CONFIRMED':
    case 'RECHECKING':
      return 'merging';
    case 'MERGED':
      return 'merged';
    case 'BLOCKED':
      return 'blocked';
    default:
      return null;
  }
}

/** The two job kinds that are about main: their live line belongs to the merge card, while a task
 *  landing on the project branch keeps the progress strip's line. */
export const MERGE_JOB_KINDS: readonly string[] = ['CHECK_PROMOTION', 'LAND_PROMOTION'];

export function isMergeJob(inFlight: Pick<ProjectIntegrationInFlight, 'kind'> | null | undefined): boolean {
  return inFlight?.kind != null && MERGE_JOB_KINDS.includes(inFlight.kind);
}

export type MergeCardShape = 'checking' | 'asking' | 'merging' | 'blocked';

/** What the sessions view draws under its progress strip about main, or null for nothing. */
export function mergeCardShape(
  promotion: ProjectPromotionView | null | undefined,
  inFlight: Pick<ProjectIntegrationInFlight, 'kind'> | null | undefined,
): MergeCardShape | null {
  const at = stage(promotion);
  if (at === 'asking' || at === 'merging' || at === 'blocked') return at;
  return isMergeJob(inFlight) ? 'checking' : null;
}

/**
 * What the merge check running now leads to when it passes, under its live line (owner decision
 * 2026-10-15, from the 2026-10-06 board docs/mocks/project-merge-sessions-page/02-card-states.html):
 * merged by the project's Automatic setting, or the asking card. The server's answer (`onPass`), as
 * the project stands; null for a candidate that is not being checked, and from a server that does
 * not say.
 */
export function promotionOnPassLine(
  promotion: ProjectPromotionView | null | undefined,
  t: TranslateFn = englishT,
): string | null {
  if (promotion?.state !== 'CHECKING') return null;
  if (promotion.onPass === 'MERGE') return t('projects.mergeOnPassMerges');
  if (promotion.onPass === 'ASK') return t('projects.mergeOnPassAsks');
  return null;
}

/** The card's heading on the sessions view. The branch is the line under it — the view is the
 *  project's own, so the heading says only what is being asked of main. */
export function promotionPageTitle(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  const into = mainBranchName(promotion.upstreamRef);
  switch (stage(promotion)) {
    case 'asking':
      return t('projects.mergePageAsk', { branch: into });
    case 'merging':
      if (promotion.execution?.state === 'QUEUED') return t('projects.mergePageQueued', { branch: into });
      if (promotion.execution?.state !== 'RUNNING') return t('projects.mergePageConfirmed', { branch: into });
      if (promotion.execution.phase === 'CHECK') return t('projects.mergePageRechecking', { branch: into });
      return t('projects.mergePageMerging', { branch: into });
    case 'merged':
      return t(promotion.merged?.automatic ? 'projects.mergePageMergedAuto' : 'projects.mergePageMerged', { branch: into });
    case 'blocked':
      return t('projects.mergePageBlocked', { branch: into });
    default:
      return t('projects.mergeNoLongerOnOffer');
  }
}

/** `2 tasks · 10 files` — what the card carries, under the branch line that says how many commits. */
export function promotionPageCounts(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  const tasks = tasksCount(promotion.taskIds.length, t);
  return promotion.filesChanged != null ? `${tasks} · ${filesCount(promotion.filesChanged, t)}` : tasks;
}

/** The titles of the tasks a candidate carries, at most `limit`, and how many more there are. */
export function promotionTaskTitles(
  promotion: ProjectPromotionView,
  limit = 3,
): { shown: string[]; more: number } {
  const shown = (promotion.tasks ?? []).slice(0, Math.max(0, limit)).map((task) => task.title);
  return { shown, more: Math.max(promotion.taskIds.length, promotion.tasks?.length ?? 0) - shown.length };
}

/** `project/bg-jobs · 7 commits ahead of main`. */
export function promotionBranchLine(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  const branch = shortRef(promotion.sourceRef);
  if (promotion.commitsAhead == null) return branch;
  return `${branch} · ${t('projects.mergeCommitsAhead', { count: promotion.commitsAhead, branch: mainBranchName(promotion.upstreamRef) })}`;
}

/** `✓ Checks passed · no conflicts` — the proof the asking card is drawn on, in one line. */
export function promotionChecksSummary(promotion: ProjectPromotionView, t: TranslateFn = englishT): { text: string; clean: boolean } {
  const passed = (check: ProjectPromotionView['checks'][number]): boolean =>
    !check.timedOut && check.exitCode === check.expectedExitCode;
  const checks = promotion.checks.length === 0
    ? t('projects.mergeNoChecks')
    : promotion.checks.some((check) => check.timedOut)
      ? t('projects.mergeChecksTimedOut')
      : promotion.checks.every(passed) ? t('projects.mergeChecksPassed') : t('projects.mergeChecksFailed');
  const upstream = promotion.conflicts.length > 0
    ? t('projects.mergeFilesConflictWith', { count: promotion.conflicts.length, branch: mainBranchName(promotion.upstreamRef) })
    : t('projects.mergeNoConflicts');
  return {
    text: `${checks} · ${upstream}`,
    clean: promotion.checks.length > 0 && promotion.checks.every(passed) && promotion.conflicts.length === 0,
  };
}

/**
 * WHO IS IN FRONT OF THIS MERGE, when the project's own line is busy — the sentence that turns
 * "Coordinator is resolving it" into an answer.
 *
 * A blocked candidate says why IT cannot merge (`promotionBlockedLine`); this says what the platform
 * is doing about the branch until it can. The landings a project has in flight are the project's own
 * read (`ProjectIntegrationView.landTasks`), and one of them is holding the line this merge has to
 * go through — it targets either the branch the candidate merges FROM or the branch it merges INTO.
 * Its `blockingReason` is the server's sentence about what holds THAT landing, and it names the job
 * or the task in front of it, so the chain is read off two rows rather than inferred here: nothing
 * in this function looks at a clock, a heartbeat or a task status.
 *
 * Null when the line is doing nothing on those branches: a card with nothing to name says nothing,
 * rather than inventing a step to point at.
 */
export function promotionBlockedBy(
  promotion: ProjectPromotionView,
  landings: readonly ProjectLandTask[] | null | undefined,
  t: TranslateFn = englishT,
): string | null {
  const sameBranch = (a: string, b: string): boolean => shortRef(a) === shortRef(b);
  const holding = (landings ?? []).find((landing) => {
    const job = landing.integration?.landTask;
    if (!job || (job.state !== 'QUEUED' && job.state !== 'RUNNING')) return false;
    return sameBranch(job.targetRef, promotion.sourceRef) || sameBranch(job.targetRef, promotion.upstreamRef);
  });
  const job = holding?.integration.landTask;
  if (!holding || !job) return null;
  const state = job.state === 'RUNNING'
    ? (job.phase ? jobPhases(mainBranchName(promotion.upstreamRef), t)[job.phase] ?? t('projects.mergeInFrontRunning') : t('projects.mergeInFrontRunning'))
    : t('projects.mergeInFrontQueued');
  const parts = [
    t('projects.mergeInFrontLanding', { task: holding.taskTitle }),
    state,
    job.blockingReason?.summary ?? null,
  ].filter((part): part is string => part !== null);
  return parts.join(' · ');
}

/**
 * D's reason with its files: `2 files conflict with main: a.go, b.go`, three named at most.
 *
 * The reason the job gave comes first (`blockedReason`, migration 0409): a candidate whose branch
 * is already on main, and one whose job errored, are blocked with no checks and no conflicts, and
 * reading those two arrays said a check had failed when none had run. A candidate blocked before the
 * reason was recorded has none, and is read off the two arrays as it always was.
 */
export function promotionBlockedLine(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  if (promotion.blockedReason === 'ALREADY_LANDED') {
    return t('projects.mergeNothingAlreadyOn', { source: shortRef(promotion.sourceRef), branch: mainBranchName(promotion.upstreamRef) });
  }
  if (promotion.blockedReason === 'ERROR') return t('projects.mergeStoppedOnError');
  if (promotion.conflicts.length === 0) return t('projects.mergeTreeDidNotPass');
  const n = promotion.conflicts.length;
  const files = promotion.conflicts.slice(0, 3).join(t('projects.checkoutPathsSeparator'));
  const branch = mainBranchName(promotion.upstreamRef);
  return n > 3
    ? t('projects.mergeFilesConflictMore', { count: n, branch, files, more: String(n - 3) })
    : t('projects.mergeFilesConflictNamed', { count: n, branch, files });
}

/** B's status, by the merge job's own phase. */
export function promotionMergingStatus(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  const into = mainBranchName(promotion.upstreamRef);
  const execution = promotion.execution;
  if (execution?.state === 'QUEUED') return t('projects.mergeStatusQueued', { branch: into });
  if (execution?.state !== 'RUNNING') return t('projects.mergeStatusWaiting');
  switch (execution.phase) {
    case 'CHECK':
      return promotion.state === 'RECHECKING'
        ? t('projects.mergeStatusMovedRechecking', { branch: into })
        : t('projects.mergeStatusRechecking');
    case 'FETCH': return t('projects.mergeStatusFetching');
    case 'MAIN_SYNC': return t('projects.mergeStatusSyncing');
    case 'REBASE': return t('projects.mergeStatusRebasing');
    case 'MERGE': return t('projects.mergeStatusPreparing');
    case 'VERIFY': return t('projects.mergeStatusVerifying');
    case 'PUSH': return t('projects.mergeStatusPublishing', { branch: into });
    default: return t('projects.mergeStatusStarting');
  }
}

/** `+2 more`, under the titles — null when they were all named. */
export function moreTasks(more: number, t: TranslateFn = englishT): string | null {
  return more > 0 ? t('projects.mergeMoreTasks', { count: String(more) }) : null;
}

export type PromotionEventTone = 'needsYou' | 'working' | 'blocked' | 'quiet';

/** D's reason in a few words, for a line too short for the files — the job's own reason first, as
 *  in `promotionBlockedLine`. */
export function promotionBlockedReason(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  if (promotion.blockedReason === 'ALREADY_LANDED') return t('projects.mergeReasonNothing');
  if (promotion.blockedReason === 'ERROR') return t('projects.mergeReasonErrored');
  return promotion.conflicts.length > 0 ? t('projects.mergeReasonConflict', { count: promotion.conflicts.length })
    : t('projects.mergeReasonChecksFailed');
}

/** The coordinator conversation's one line for a candidate: same states, same words as the card
 *  on the sessions view, orange only while it waits on the reader. */
export function promotionEventLine(
  promotion: ProjectPromotionView | null | undefined,
  t: TranslateFn = englishT,
): { text: string; tone: PromotionEventTone } {
  const at = stage(promotion);
  if (!promotion || at === null) return { text: t('projects.mergeNoLongerOnOffer'), tone: 'quiet' };
  switch (at) {
    case 'asking':
      return { text: t('projects.mergeWaitingForYou', { branch: mainBranchName(promotion.upstreamRef) }), tone: 'needsYou' };
    case 'merging':
      return { text: promotionPageTitle(promotion, t), tone: 'working' };
    case 'blocked':
      return { text: `${promotionPageTitle(promotion, t)} · ${promotionBlockedReason(promotion, t)}`, tone: 'blocked' };
    case 'merged':
      return { text: promotionReceiptLine(promotion, t), tone: 'quiet' };
  }
}

/** The record's one line in the conversation: `✓ Merged into main · 8d5a868 · 2 tasks`, and
 *  ` · automatically` when nobody pressed Merge. */
export function promotionReceiptLine(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  return [
    t('projects.mergePageMerged', { branch: mainBranchName(promotion.upstreamRef) }),
    promotion.merged ? promotion.merged.sha.slice(0, 7) : null,
    tasksCount(promotion.taskIds.length, t),
    promotion.merged?.automatic ? t('projects.mergeAutomatically') : null,
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** The timeline row's heading; the check mark is the row's icon. */
export function promotionTimelineTitle(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  return t('projects.mergeMergedInto', { branch: mainBranchName(promotion.upstreamRef) });
}

/** The timeline row's second line: `8d5a868 · 2 tasks · by you`, or `· automatically`. */
export function promotionTimelineDetail(promotion: ProjectPromotionView, t: TranslateFn = englishT): string {
  return [
    promotion.merged ? promotion.merged.sha.slice(0, 7) : null,
    tasksCount(promotion.taskIds.length, t),
    promotion.merged?.automatic ? t('projects.mergeAutomatically') : t('projects.mergeByYou'),
  ]
    .filter((part): part is string => part !== null)
    .join(' · ');
}

/** `5 commits · 10 files`, the receipt's size row — null when the read gave neither. */
export function promotionChangesLine(promotion: ProjectPromotionView, t: TranslateFn = englishT): string | null {
  const parts = [
    promotion.commitsAhead != null ? t('projects.branchCommits', { count: promotion.commitsAhead }) : null,
    promotion.filesChanged != null ? filesCount(promotion.filesChanged, t) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(' · ') : null;
}
