import { useEffect, useState, type JSX } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { ProjectLandingCandidateDto, ProjectLandingPolicyDto, ProjectPromotionView } from '@orbit/shared';
import { api } from '../api';
import { CandidateReceiptCard } from './CandidateReceiptCard';
import { Dialog } from './ui/Dialog';
import {
  LandingHead,
  landingHead,
  landingJobLines,
  landingLine,
} from './ProjectPanoramaHeader';
import {
  ProjectPromotion,
  decidePromotion,
  mergeTo,
  promotionCriteriaLine,
  promotionHeading,
  promotionItem,
  resolvingPress,
  type PromotionProjectView,
} from './ProjectPromotionCard';
import {
  abandonJob,
  isMergeJob,
  mergeCardShape,
  moreJobsQueued,
  moreTasks,
  projectMergeCopy,
  promotionBlockedBy,
  promotionBlockedLine,
  promotionBranchLine,
  promotionChecksSummary,
  promotionMergingStatus,
  promotionOnPassLine,
  promotionPageCounts,
  promotionPageTitle,
  promotionTaskTitles,
  recheckPromotion,
} from '../lib/projectMerge';
import { projectIntegrationQuery, projectOpenItemsQuery, projectPromotionQuery } from '../lib/queries';
import {
  activeLandingsPollInterval,
  isCandidateTerminal,
  projectActiveLandingsQuery,
  projectLandingPolicyQuery,
} from '../lib/landingPolicy';
import { integrationInFlight, pollWhileInFlight, promotionInFlight, streamPoll } from '../lib/listBudget';
import { mainBranchName } from '../lib/projectStart';
import { cardAgo } from '../lib/cardAgo';
import { useLocale } from '../lib/locale';
import { useProjectIntegration } from '../lib/pollOwner';
import { Tooltip, TEXT_TOOLTIP_DELAY_MS } from './ui/Tooltip';
import { useDecidedBy } from '../lib/teamAccount';

/** A read the page can draw from: the door answers a candidate or `null`, and anything else is no
 *  candidate rather than one with every field missing. */
function asPromotion(value: unknown): ProjectPromotionView | null {
  return value && typeof value === 'object' && 'promotionId' in value ? (value as ProjectPromotionView) : null;
}

/** The merge into main's mark (iOS `arrow.triangle.merge`), on the asking card and the timeline. */
function MergeGlyph({ size = 14 }: { size?: number }): JSX.Element {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth={2.2}
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M8 7l4-4 4 4" />
      <path d="M12 3v8" />
      <path d="M12 11c0 3.5-5 4.5-5 9.5" />
      <path d="M12 11c0 3.5 5 4.5 5 9.5" />
    </svg>
  );
}

type MergeSlotResolution =
  | { kind: 'candidate'; candidate: ProjectLandingCandidateDto }
  | { kind: 'empty' }
  | { kind: 'legacy' };

/**
 * Single-slot Project Merge takeover shared by `ProjectMergeStrip` and `ProjectsPage`
 * (`<ProjectPageBlock name="promotion">`):
 *  1. Active (non-terminal) `ProjectLandingCandidate` -> render `CandidateReceiptCard`.
 *  2. Sealed Landing Policy (`landingPolicy?.confirmedAt != null`) with no active candidate ->
 *     render nothing and do NOT poll legacy `GET /projects/:id/merge`.
 *  3. Otherwise -> preserve existing legacy `ProjectMergeStrip` / `ProjectPromotionCard`.
 */
function useProjectMergeSlot(projectId: string | null | undefined): MergeSlotResolution {
  const qc = useQueryClient();
  const enabled = Boolean(projectId);
  const integration = useProjectIntegration(projectId ?? '', enabled);
  const activeLandings = useQuery({
    ...projectActiveLandingsQuery(projectId ?? ''),
    enabled,
    refetchIntervalInBackground: false,
    refetchInterval: (q) => activeLandingsPollInterval(integration.data, q.state.data),
  });
  if (!projectId) return { kind: 'empty' };

  const activeCandidate =
    (activeLandings.data?.candidates ?? []).find((candidate) => !isCandidateTerminal(candidate.state)) ?? null;
  if (activeCandidate) {
    return { kind: 'candidate', candidate: activeCandidate };
  }

  const cachedPolicy = qc.getQueryData<ProjectLandingPolicyDto>(projectLandingPolicyQuery(projectId).queryKey);
  const sealedLandingPolicy =
    (activeLandings.data?.landingPolicy?.confirmedAt ?? cachedPolicy?.confirmedAt ?? null) != null;
  if (sealedLandingPolicy) {
    return { kind: 'empty' };
  }

  // Wait for activeLandings before mounting legacy /merge so a sealed Agent-First project never
  // polls GET /projects/:id/merge, while allowing pre-seeded legacy promotion cache (e.g. SSR tests).
  const hasLegacyPromotionCache =
    qc.getQueryData(projectPromotionQuery(projectId).queryKey) !== undefined;
  if (activeLandings.isPending && !hasLegacyPromotionCache) {
    return { kind: 'empty' };
  }

  return { kind: 'legacy' };
}

/**
 * Project Detail Page `<ProjectPageBlock name="promotion">` single-slot merge takeover:
 * renders `CandidateReceiptCard` when an active candidate exists, nothing when settled on a
 * sealed Agent-First project (without polling legacy `/merge`), and legacy `<ProjectPromotion>`
 * otherwise.
 */
export function ProjectPromotionSlot({
  projectId,
  onOpenSession,
}: {
  projectId: string | null | undefined;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element | null {
  const slot = useProjectMergeSlot(projectId);
  if (!projectId || slot.kind === 'empty') return null;
  if (slot.kind === 'candidate') {
    return (
      <div id="promotion" className="project-promotion-candidate-slot" data-candidate-slot="true">
        <CandidateReceiptCard
          candidate={slot.candidate}
          projectId={projectId}
          variant="inline"
          onOpenSession={onOpenSession}
        />
      </div>
    );
  }
  return <ProjectPromotion projectId={projectId} />;
}

/**
 * The merge into main on the project's sessions view, in the list under the progress card (owner
 * decisions 2026-10-06; mocks in docs/mocks/project-merge-sessions-page and
 * docs/mocks/project-sessions-page-web). One card at four moments: the merge check running, the
 * candidate asking, merging, or blocked — and nothing at all otherwise.
 *
 * On Agent-First Landing projects, takes over this single slot with `CandidateReceiptCard` while
 * an active candidate exists, and renders nothing (without polling legacy `/merge`) when settled.
 */
export function ProjectMergeStrip({
  projectId,
  onOpenCoordinator,
  onOpenSession,
}: {
  projectId: string;
  /** Where a blocked candidate's handling is: the project's coordinator conversation, opened over
   *  this page the way its row opens it. Null when the page lists no coordinator. */
  onOpenCoordinator: (() => void) | null;
  onOpenSession?: (sessionId: string) => void;
}): JSX.Element | null {
  const slot = useProjectMergeSlot(projectId);
  if (slot.kind === 'empty') return null;
  if (slot.kind === 'candidate') {
    return (
      <div className="session-project-merge-candidate" data-candidate-slot="true">
        {/* The project column is narrow: the conversation's compact card, its receipt in Details. */}
        <CandidateReceiptCard
          candidate={slot.candidate}
          projectId={projectId}
          variant="inline"
          compact
          onOpenSession={onOpenSession}
        />
      </div>
    );
  }
  return <LegacyProjectMergeStrip projectId={projectId} onOpenCoordinator={onOpenCoordinator} />;
}

function LegacyProjectMergeStrip({
  projectId,
  onOpenCoordinator,
}: {
  projectId: string;
  onOpenCoordinator: (() => void) | null;
}): JSX.Element | null {
  const { t } = useLocale();
  const decidedBy = useDecidedBy();
  const copy = projectMergeCopy(t);
  const qc = useQueryClient();
  const integration = useProjectIntegration(projectId);
  // No event says when a merge check or a landing ends, so while one runs the candidate is read on
  // its own cadence; otherwise it follows the stream (listBudget).
  const jobInFlight = integrationInFlight(integration.data);
  const promotion = useQuery({
    ...projectPromotionQuery(projectId),
    refetchInterval: pollWhileInFlight(15_000, (query) => jobInFlight || promotionInFlight(query.state.data)),
  });
  const current = asPromotion(promotion.data);
  const inFlight = integration.data && typeof integration.data === 'object' ? integration.data.inFlight ?? null : null;
  const shape = mergeCardShape(current, inFlight);
  const items = useQuery({
    ...projectOpenItemsQuery(projectId),
    enabled: shape === 'blocked',
    refetchInterval: streamPoll(20_000),
  });
  // How far the criteria have got, for the asking card's line — the project document's own words.
  const project = useQuery({
    queryKey: ['project', projectId],
    meta: { entities: ['project', 'task'] },
    queryFn: () => api<PromotionProjectView>(`/projects/${encodeURIComponent(projectId)}`),
    enabled: shape === 'asking',
  });
  const criteriaLine = project.isError ? null : promotionCriteriaLine(project.data ?? null, t);
  const [now, setNow] = useState(() => Date.now());
  const [detailsOpen, setDetailsOpen] = useState(false);
  // A server that lists the jobs in flight is one whose landing row opens that list.
  const listed = integration.data && typeof integration.data === 'object' && integration.data.inFlightJobs !== undefined;
  // The clocks move while a job runs, once a second and only then.
  const ticking = shape === 'checking' || shape === 'merging';
  useEffect(() => {
    if (!ticking) return undefined;
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [ticking]);
  const decide = useMutation({
    mutationFn: ({ door, candidate }: { door: 'confirm' | 'decline' | 'cancel'; candidate: ProjectPromotionView }) =>
      decidePromotion(projectId, candidate.promotionId, door, door === 'confirm' ? { sourceSha: candidate.sourceSha } : {}),
    // Everything the card is drawn from is read again: the candidate, the item holding it, and the
    // project (the merges on record and the line live under its key).
    onSettled: () =>
      Promise.all([
        qc.invalidateQueries({ queryKey: projectPromotionQuery(projectId).queryKey }),
        qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey }),
        qc.invalidateQueries({ queryKey: ['project', projectId] }),
      ]),
  });

  const mergeJob = (integration.data?.inFlightJobs ?? []).find((job) => isMergeJob(job)) ?? null;
  const mergeJobDetail = integration.data && mergeJob
    ? landingJobLines(integration.data, now, {
        updatedAt: integration.dataUpdatedAt, failed: integration.isError,
      }, t, decidedBy).find((job) => job.jobId === mergeJob.jobId)?.detail ?? null
    : null;
  // How many jobs this round stands for: the merge's own plus everything queued beside it. The card
  // shows the number queued beside it in the footer.
  const jobCount = integration.data
    ? integration.data.integratingCount + integration.data.queuedCount
    : 0;
  const queuedLine = listed ? moreJobsQueued(jobCount, t) : null;
  // §3.3 M-T10: a stop has been asked for and the job has not answered, or the ask came after the
  // push boundary. Both are the card's own facts, never read off the job's phase here.
  const cancelling = current?.cancelRequested === true;
  const tooLate = current?.pushBoundaryPassed === true;
  const abandon = useMutation({
    mutationFn: (jobId: string) => abandonJob(projectId, jobId),
    // The job is over: the card, the item holding it and the round all read again.
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: projectIntegrationQuery(projectId).queryKey }),
      qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey }),
      qc.invalidateQueries({ queryKey: projectPromotionQuery(projectId).queryKey }),
      qc.invalidateQueries({ queryKey: ['project', projectId] }),
    ]).then(() => undefined),
  });
  const recheck = useMutation({
    mutationFn: (candidate: ProjectPromotionView) => recheckPromotion(projectId, candidate.promotionId),
    onSettled: () => Promise.all([
      qc.invalidateQueries({ queryKey: projectIntegrationQuery(projectId).queryKey }),
      qc.invalidateQueries({ queryKey: projectOpenItemsQuery(projectId).queryKey }),
      qc.invalidateQueries({ queryKey: projectPromotionQuery(projectId).queryKey }),
      qc.invalidateQueries({ queryKey: ['project', projectId] }),
    ]).then(() => undefined),
  });
  if (shape === null) return null;
  const line = integration.data && isMergeJob(inFlight)
    ? landingLine(integration.data, now, { updatedAt: integration.dataUpdatedAt, failed: integration.isError }, t)
    : null;
  const headShape = line ? landingHead(line, t) : null;
  const head = line && headShape
    ? <LandingHead title={line.word}
        head={cancelling ? { ...headShape, detail: `${headShape.detail} · ${copy.STOP_REQUESTED}` } : headShape}
        running={line.running} timedOut={line.timedOut} />
    : null;
  // The two doors a TIMED-OUT round offers (board v4 04 c5, c6): a check can be run again — the
  // candidate re-check door, J-T9 through revision 16 — while a merge that stopped at the push has
  // no retry, only the end (J-T10). Both are the owner's; neither is drawn on a live card.
  const timedOut = line?.timedOut === true;
  const timedOutDoors = timedOut ? (
    <div className="session-project-merge-foot">
      {mergeJob?.kind === 'CHECK_PROMOTION' && current ? (
        <button type="button" className="session-project-merge-rerun" disabled={recheck.isPending}
          onClick={() => recheck.mutate(current)}>
          {copy.RERUN_THE_CHECK}
        </button>
      ) : null}
      <span className="spl-spacer" />
      <button type="button" className="session-project-merge-abandon" disabled={abandon.isPending}
        onClick={() => { if (mergeJob) abandon.mutate(mergeJob.jobId); }}>
        {copy.ABANDON}
      </button>
    </div>
  ) : null;
  const item = current ? promotionItem(items.data, current.promotionId) : undefined;
  // Who has it, or null when the read came back and nobody does — then there is no press to draw.
  const resolving = resolvingPress(item, now, t);
  const inFront = current ? promotionBlockedBy(current, integration.data?.landTasks ?? null, t) : null;
  const press = (door: 'confirm' | 'decline' | 'cancel'): void => {
    if (current) decide.mutate({ door, candidate: current });
  };
  // What the check running now leads to: the Automatic setting's merge, or the asking card.
  const onPass = shape === 'checking' ? promotionOnPassLine(current, t) : null;

  return (
    <div className={`session-project-merge is-${shape}${line?.timedOut ? ' is-timed-out' : ''}`} data-shape={shape}>
      {shape === 'checking' ? head : null}
      {shape === 'checking' && timedOut ? (
        <>
          {/* Where the runner stopped, and — for a check — that nothing could have been pushed. */}
          {mergeJobDetail ? <div className="session-project-merge-note">{mergeJobDetail}</div> : null}
          {timedOutDoors}
        </>
      ) : null}
      {onPass && !(shape === 'checking' && timedOut) ? (
        <div className="session-project-merge-note">{onPass}</div>
      ) : null}
      {shape === 'checking' && !timedOut && queuedLine ? (
        <div className="session-project-merge-foot">
          <span className="session-project-merge-queued">{queuedLine}</span>
        </div>
      ) : null}
      {shape === 'asking' && current ? (
        <>
          <div className="session-project-merge-head">
            <span className="session-project-merge-tile"><MergeGlyph /></span>
            <span className="session-project-merge-title">{promotionPageTitle(current, t)}</span>
            <span className="session-project-merge-badge">{copy.NEEDS_YOU}</span>
          </div>
          <Tooltip content={current.sourceRef} align="start" delay={TEXT_TOOLTIP_DELAY_MS}>
            <div className="session-project-merge-ref">{promotionBranchLine(current, t)}</div>
          </Tooltip>
          <div className="session-project-merge-rule" />
          <div className="session-project-merge-counts">{promotionPageCounts(current, t)}</div>
          <TaskTitles promotion={current} />
          <div className={`session-project-merge-checks${promotionChecksSummary(current, t).clean ? ' is-ok' : ''}`}>
            {promotionChecksSummary(current, t).text}
          </div>
          {criteriaLine ? <div className="session-project-merge-criteria">{criteriaLine}</div> : null}
          <div className="session-project-merge-actions">
            <button type="button" className="session-project-merge-primary" disabled={decide.isPending}
              onClick={() => press('confirm')}>{mergeTo(mainBranchName(current.upstreamRef), t)}</button>
            <button type="button" disabled={decide.isPending} onClick={() => press('decline')}>{t('sessions.ownerRequestNotNow')}</button>
          </div>
          <div className="session-project-merge-foot">
            {current.askedAt ? <span>{t('projects.mergeAsked', { ago: cardAgo(current.askedAt, now, t) })}</span> : <span />}
            <button type="button" className="session-project-merge-link" onClick={() => setDetailsOpen(true)}>
              {`${copy.DETAILS} ›`}
            </button>
          </div>
        </>
      ) : null}
      {shape === 'merging' && current ? (
        <>
          <div className="session-project-merge-head">
            <span className="session-project-merge-tile"><MergeGlyph /></span>
            <span className="session-project-merge-title">
              {cancelling ? (tooLate ? copy.TOO_LATE_TO_CANCEL : copy.CANCELLING_THE_MERGE) : promotionPageTitle(current, t)}
            </span>
          </div>
          <div className="session-project-merge-status">
            {cancelling && !tooLate ? copy.CANCEL_STOPS_SOON : promotionMergingStatus(current, t)}
          </div>
          {head}
          {timedOut ? (
            <>
              {mergeJobDetail ? <div className="session-project-merge-note">{mergeJobDetail}</div> : null}
              {timedOutDoors}
            </>
          ) : (
            <>
              <div className="session-project-merge-note">
                {cancelling ? copy.CANCEL_MAY_STILL_MERGE : copy.PAGE_NOTHING_TO_DO}
              </div>
              {/* While a merge job leads, the Landing card is not drawn (it is the merge's own):
                  the landings queued behind it keep their way in here, the same line the checking
                  card uses. */}
              {!cancelling && queuedLine ? (
                <div className="session-project-merge-foot">
                  <span className="session-project-merge-queued">{queuedLine}</span>
                </div>
              ) : null}
              <div className="session-project-merge-foot">
                {cancelling ? (
                  <>
                    <span className="spl-spacer" />
                    <button type="button" disabled>{copy.CANCEL_REQUESTED}</button>
                  </>
                ) : (
                  <>
                    <button type="button" className="session-project-merge-link" onClick={() => setDetailsOpen(true)}>
                      {`${copy.DETAILS} ›`}
                    </button>
                    <span className="spl-spacer" />
                    <button type="button" disabled={decide.isPending || current.execution?.phase === 'PUSH'}
                      onClick={() => press('cancel')}>{t('common.cancel')}</button>
                  </>
                )}
              </div>
            </>
          )}
        </>
      ) : null}
      {shape === 'blocked' && current ? (
        <>
          <div className="session-project-merge-head">
            <span className="session-project-merge-title">{promotionPageTitle(current, t)}</span>
          </div>
          <div className="session-project-merge-status">{promotionBlockedLine(current, t)}</div>
          {/* Who is in front of it, off the same project read this strip already holds. */}
          {inFront ? <div className="session-project-merge-blocked-by">{inFront}</div> : null}
          {resolving ? (
            <div className={`session-project-merge-press${item && item.assignee !== 'COORDINATOR' ? ' is-yours' : ''}`}>
              {resolving.spinning ? <span className="promotion-spin" aria-hidden="true" /> : null}
              {resolving.label}
            </div>
          ) : null}
          <div className="session-project-merge-foot">
            <button type="button" className="session-project-merge-link" onClick={() => setDetailsOpen(true)}>
              {`${copy.DETAILS} ›`}
            </button>
            {onOpenCoordinator ? (
              <button type="button" className="session-project-merge-link" onClick={onOpenCoordinator}>
                {`${t('projects.projectOpenCoordinator')} ›`}
              </button>
            ) : null}
          </div>
        </>
      ) : null}
      {decide.isError && current ? (
        <div className="session-project-merge-error" role="alert">
          {t('projects.mergeNotMerged', { branch: current.sourceRef.replace(/^refs\/heads\//, ''), message: (decide.error as Error).message })}
        </div>
      ) : null}
      {abandon.isError ? (
        <div className="session-project-merge-error" role="alert">
          {t('projects.mergeAttemptNotEnded', { message: (abandon.error as Error).message })}
        </div>
      ) : null}
      {recheck.isError ? (
        <div className="session-project-merge-error" role="alert">
          {t('projects.mergeCheckNotRerun', { message: (recheck.error as Error).message })}
        </div>
      ) : null}
      {current ? (
        <Dialog open={detailsOpen} onClose={() => setDetailsOpen(false)} title={promotionHeading(current, t)}
          className="review-card-dialog" width={720}>
          {/* The project page's card, whole: every row, the criteria tally and the doors. */}
          {detailsOpen ? (
            <div className="review-card-content" data-review-open>
              <ProjectPromotion projectId={projectId} bare />
            </div>
          ) : null}
        </Dialog>
      ) : null}
    </div>
  );
}

/** The tasks the candidate carries, by name — three at most, then how many more. */
function TaskTitles({ promotion }: { promotion: ProjectPromotionView }): JSX.Element | null {
  const { t } = useLocale();
  const { shown, more } = promotionTaskTitles(promotion);
  const rest = moreTasks(more, t);
  if (shown.length === 0 && rest === null) return null;
  return (
    <ul className="session-project-merge-tasks">
      {shown.map((title, index) => (
        <li key={`${index}-${title}`}>{title}</li>
      ))}
      {rest ? <li className="is-more">{rest}</li> : null}
    </ul>
  );
}
