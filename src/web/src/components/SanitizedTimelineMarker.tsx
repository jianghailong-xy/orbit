import {
  formatUiDate,
  formatUiTime,
  sanitizeTimelineMarkerForViewer,
  type TimelineMarker,
  type TimelineMarkerKind,
} from '@orbit/shared';
import { englishTranslator, useLocale, type Translator } from '../lib/locale';
import type { TranscriptInsert } from './Transcript';

type TranslateFn = Translator['t'];

/** Human-readable label for a timeline marker family (used in read-only markers and ⌘F hits). */
export function timelineMarkerKindLabel(
  kind?: TimelineMarkerKind | string,
  t: TranslateFn = englishTranslator.t,
): string {
  switch (kind) {
    case 'closed_question':
      return t('sessions.timelineMarkerKindQuestion');
    case 'project_ruling':
      return t('sessions.timelineMarkerKindRuling');
    case 'permission_mode_change':
    case 'permission_mode_refusal':
      return t('sessions.timelineMarkerKindModeChange');
    case 'criteria_decision_receipt':
      return t('sessions.timelineMarkerKindCriteriaDecision');
    case 'evidence_decision_receipt':
      return t('sessions.timelineMarkerKindEvidenceDecision');
    case 'acceptance_confirmation_receipt':
      return t('sessions.timelineMarkerKindAcceptance');
    case 'owner_decision_receipt':
      return t('sessions.timelineMarkerKindOwnerDecision');
    case 'reviewer_return':
      return t('sessions.timelineMarkerKindReviewerReturn');
    case 'promotion_receipt':
      return t('sessions.timelineMarkerKindMergeReceipt');
    case 'promotion_blocked':
      return t('sessions.timelineMarkerKindMergeBlocked');
    case 'project_done_receipt':
      return t('sessions.timelineMarkerKindProjectDone');
    case 'open_item':
      return t('sessions.timelineMarkerKindException');
    case 'owner_request':
      return t('sessions.timelineMarkerKindOwnerRequest');
    case 'crossing_batch':
      return t('sessions.timelineMarkerKindCrossing');
    case 'schedule_card':
    case 'schedule_record':
      return t('sessions.timelineMarkerKindSchedule');
    case 'schedule_run_report':
      return t('sessions.timelineMarkerKindScheduledRun');
    default:
      return t('sessions.timelineMarkerKindDefault');
  }
}

function outcomeLabel(outcome: string | undefined, t: TranslateFn): string | null {
  if (!outcome) return null;
  switch (outcome) {
    case 'APPROVE':
    case 'APPROVED':
      return t('sessions.timelineOutcomeApproved');
    case 'REJECT':
    case 'REJECTED':
      return t('sessions.timelineOutcomeRejected');
    case 'CONFIRM':
    case 'CONFIRMED':
      return t('sessions.timelineOutcomeConfirmed');
    case 'SEND_BACK':
    case 'RETURNED':
      return t('sessions.timelineOutcomeSentBack');
    case 'MERGED':
      return t('sessions.timelineOutcomeMerged');
    case 'BLOCKED':
      return t('sessions.timelineOutcomeBlocked');
    case 'ANSWERED':
      return t('sessions.timelineOutcomeAnswered');
    case 'WITHDRAWN':
      return t('sessions.timelineOutcomeWithdrawn');
    case 'STARTED':
      return t('sessions.timelineOutcomeStarted');
    case 'DONE':
      return t('sessions.timelineOutcomeDone');
    case 'LIVE':
      return t('sessions.timelineOutcomeRecorded');
    case 'SUPERSEDED':
      return t('sessions.timelineOutcomeSuperseded');
    case 'REFUSED':
      return t('sessions.timelineOutcomeRefused');
    case 'RECORDED':
      return t('sessions.timelineOutcomeUpdated');
    default:
      return outcome.replace(/_/g, ' ').toLowerCase().replace(/^./, (c) => c.toUpperCase());
  }
}

function markerTone(marker: TimelineMarker): 'neutral' | 'positive' | 'warning' {
  const outcome = marker.summary?.outcome;
  if (
    marker.kind === 'permission_mode_refusal'
    || marker.kind === 'promotion_blocked'
    || marker.kind === 'reviewer_return'
    || outcome === 'REJECT'
    || outcome === 'SEND_BACK'
    || outcome === 'BLOCKED'
    || outcome === 'REFUSED'
    || outcome === 'FAILED'
  ) {
    return 'warning';
  }
  if (
    marker.kind === 'promotion_receipt'
    || marker.kind === 'project_done_receipt'
    || outcome === 'APPROVE'
    || outcome === 'CONFIRM'
    || outcome === 'CONFIRMED'
    || outcome === 'STARTED'
    || outcome === 'MERGED'
    || outcome === 'DONE'
  ) {
    return 'positive';
  }
  return 'neutral';
}

/**
 * Strictly read-only timeline marker summary for public share pages, guest views, and offline
 * HTML exports. Never renders owner-only action controls, live capability tokens, or router links.
 */
export function SanitizedTimelineMarker({ marker }: { marker: TimelineMarker }) {
  const { t, resolved } = useLocale();
  const clean = sanitizeTimelineMarkerForViewer(marker);
  if (!clean) return null;
  const label = timelineMarkerKindLabel(clean.kind, t);
  const title = clean.summary?.title?.trim() || label;
  const detail = clean.summary?.detail?.trim() || null;
  // Mode change titles already state the target mode; omit redundant mode badge.
  const outcome = clean.kind === 'permission_mode_change'
    ? null
    : outcomeLabel(clean.summary?.outcome, t);
  const tone = markerTone(clean);
  const at = new Date(clean.at);
  const validTime = !Number.isNaN(at.getTime());

  return (
    <div
      className={`timeline-marker-summary is-${tone}`}
      data-timeline-marker={clean.id}
      data-marker-kind={clean.kind}
    >
      <span className="timeline-marker-kind">{label}</span>
      <span className="timeline-marker-body">
        <span className="timeline-marker-title">{title}</span>
        {outcome && <span className="timeline-marker-outcome">{outcome}</span>}
        {detail && <span className="timeline-marker-detail">{detail}</span>}
      </span>
      {validTime && (
        <time className="timeline-marker-time" dateTime={clean.at} title={formatUiDate(at, resolved, { dateStyle: 'medium', timeStyle: 'short' })}>
          {formatUiTime(at, resolved, { hour: '2-digit', minute: '2-digit', hour12: false })}
        </time>
      )}
    </div>
  );
}

/**
 * Project sanitized, viewer-safe timeline markers into read-only `<Transcript>` inserts placed
 * strictly by server `afterSeq` (`number | 'head'`). Owner-only marker kinds are filtered out.
 */
export function sanitizedTimelineMarkerInserts(
  markers: readonly TimelineMarker[] | undefined,
): TranscriptInsert[] {
  if (!markers || markers.length === 0) return [];
  const out: TranscriptInsert[] = [];
  for (const marker of markers) {
    const clean = sanitizeTimelineMarkerForViewer(marker);
    if (!clean) continue;
    out.push({
      anchor: clean.afterSeq,
      moment: clean.at,
      key: `timeline-marker:${clean.id}`,
      element: <SanitizedTimelineMarker marker={clean} />,
    });
  }
  return out;
}
