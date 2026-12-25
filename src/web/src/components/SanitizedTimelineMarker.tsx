import {
  sanitizeTimelineMarkerForViewer,
  type TimelineMarker,
  type TimelineMarkerKind,
} from '@orbit/shared';
import type { TranscriptInsert } from './Transcript';

/** Human-readable English label for a timeline marker family (used in read-only markers and ⌘F hits). */
export function timelineMarkerKindLabel(kind?: TimelineMarkerKind | string): string {
  switch (kind) {
    case 'closed_question':
      return 'Question';
    case 'project_ruling':
      return 'Ruling';
    case 'permission_mode_change':
    case 'permission_mode_refusal':
      return 'Mode change';
    case 'criteria_decision_receipt':
      return 'Criteria decision';
    case 'evidence_decision_receipt':
      return 'Evidence decision';
    case 'acceptance_confirmation_receipt':
      return 'Acceptance';
    case 'owner_decision_receipt':
      return 'Owner decision';
    case 'reviewer_return':
      return 'Reviewer return';
    case 'promotion_receipt':
      return 'Merge receipt';
    case 'promotion_blocked':
      return 'Merge blocked';
    case 'project_done_receipt':
      return 'Project done';
    case 'open_item':
      return 'Exception';
    case 'owner_request':
      return 'Owner request';
    case 'crossing_batch':
      return 'Cross-project handoff';
    case 'schedule_card':
    case 'schedule_record':
      return 'Schedule';
    case 'schedule_run_report':
      return 'Scheduled run';
    default:
      return 'Timeline';
  }
}

function outcomeLabel(outcome: string | undefined): string | null {
  if (!outcome) return null;
  switch (outcome) {
    case 'APPROVE':
    case 'APPROVED':
      return 'Approved';
    case 'REJECT':
    case 'REJECTED':
      return 'Rejected';
    case 'CONFIRM':
    case 'CONFIRMED':
      return 'Confirmed';
    case 'SEND_BACK':
    case 'RETURNED':
      return 'Sent back';
    case 'MERGED':
      return 'Merged';
    case 'BLOCKED':
      return 'Blocked';
    case 'ANSWERED':
      return 'Answered';
    case 'WITHDRAWN':
      return 'Withdrawn';
    case 'STARTED':
      return 'Started';
    case 'DONE':
      return 'Done';
    case 'LIVE':
      return 'Recorded';
    case 'SUPERSEDED':
      return 'Superseded';
    case 'REFUSED':
      return 'Refused';
    case 'RECORDED':
      return 'Updated';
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
  const clean = sanitizeTimelineMarkerForViewer(marker);
  if (!clean) return null;
  const label = timelineMarkerKindLabel(clean.kind);
  const title = clean.summary?.title?.trim() || label;
  const detail = clean.summary?.detail?.trim() || null;
  // Mode change titles already state the target mode; omit redundant mode badge.
  const outcome = clean.kind === 'permission_mode_change'
    ? null
    : outcomeLabel(clean.summary?.outcome);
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
        <time className="timeline-marker-time" dateTime={clean.at} title={at.toLocaleString()}>
          {at.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', hour12: false })}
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
