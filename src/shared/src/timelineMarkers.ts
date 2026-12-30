/**
 * Server-projected timeline markers ("pointer-from-page, state-from-door", Tier 2 Option B2).
 *
 * `GET /sessions/:id/events/page` returns `markers` alongside `events` for the page's time slice
 * without ever writing control-plane rows into runner-owned `run_event` or exposing live owner-only
 * capability tokens (`commitToken`, `crossingKey`, secret values, or action credentials).
 *
 * Clients place markers strictly by `afterSeq` (`number | 'head'`) and join `refId` against their
 * authenticated control-plane reads to hydrate live mutable standing and action controls.
 */

export const TIMELINE_MARKER_KINDS = [
  'criteria_decision_receipt',
  'evidence_decision_receipt',
  'acceptance_confirmation_receipt',
  'owner_decision_receipt',
  'reviewer_return',
  'promotion_receipt',
  'promotion_blocked',
  'closed_question',
  'project_ruling',
  'project_done_receipt',
  'permission_mode_change',
  'permission_mode_refusal',
  'open_item',
  'owner_request',
  'crossing_batch',
  'schedule_card',
  'schedule_record',
  'schedule_run_report',
] as const;

export type TimelineMarkerKind = (typeof TIMELINE_MARKER_KINDS)[number];

const TIMELINE_MARKER_KIND_SET: ReadonlySet<string> = new Set(TIMELINE_MARKER_KINDS);

/**
 * Marker kinds safe to project and render as read-only summaries on non-owner surfaces
 * (public share pages, guest views, and offline HTML exports). Deliberately excludes
 * owner-only live action/request cards (`open_item`, `owner_request`, `crossing_batch`,
 * `schedule_card`) so non-owner surfaces never leak owner-only requests or cross-project scope.
 */
export const VIEWER_TIMELINE_MARKER_KINDS = [
  'criteria_decision_receipt',
  'evidence_decision_receipt',
  'acceptance_confirmation_receipt',
  'owner_decision_receipt',
  'reviewer_return',
  'promotion_receipt',
  'promotion_blocked',
  'closed_question',
  'project_ruling',
  'project_done_receipt',
  'permission_mode_change',
  'permission_mode_refusal',
  'schedule_record',
  'schedule_run_report',
] as const;

export type ViewerTimelineMarkerKind = (typeof VIEWER_TIMELINE_MARKER_KINDS)[number];

const VIEWER_TIMELINE_MARKER_KIND_SET: ReadonlySet<string> = new Set(VIEWER_TIMELINE_MARKER_KINDS);

/** Scalar `summary.meta` keys permitted on non-owner marker projections (excludes red-line/internal fields). */
const VIEWER_MARKER_META_KEYS: ReadonlySet<string> = new Set([
  'seq',
  'fromMode',
  'toMode',
  'cause',
  'client',
  'requestedMode',
  'reason',
  'mode',
  'requested',
  'sourceKind',
  'commitsAhead',
  'filesChanged',
  'blockedReason',
  'confirmedAt',
  'started',
  'evidenceRevision',
  'revision',
  'changedBy',
]);

export function isViewerTimelineMarkerKind(value: string): value is ViewerTimelineMarkerKind {
  return VIEWER_TIMELINE_MARKER_KIND_SET.has(value);
}

/**
 * Sanitize a `TimelineMarker` for non-owner and offline surfaces (public share pages, guest views,
 * HTML exports). Returns null for owner-only marker families and strips `live` plus any non-allowlisted
 * metadata or capability fields.
 */
export function sanitizeTimelineMarkerForViewer(marker: TimelineMarker): TimelineMarker | null {
  if (!isViewerTimelineMarkerKind(marker.kind)) return null;
  let sanitizedSummary: TimelineMarkerSummary | undefined;
  if (marker.summary) {
    const title = typeof marker.summary.title === 'string' ? marker.summary.title : '';
    const outcome = typeof marker.summary.outcome === 'string' ? marker.summary.outcome : undefined;
    const detail = typeof marker.summary.detail === 'string' ? marker.summary.detail : undefined;
    let safeMeta: Record<string, string | number | boolean | null> | undefined;
    if (marker.summary.meta && typeof marker.summary.meta === 'object') {
      const picked: Record<string, string | number | boolean | null> = {};
      for (const [key, val] of Object.entries(marker.summary.meta)) {
        if (!VIEWER_MARKER_META_KEYS.has(key)) continue;
        if (val === null || typeof val === 'string' || typeof val === 'number' || typeof val === 'boolean') {
          picked[key] = val;
        }
      }
      if (Object.keys(picked).length > 0) safeMeta = picked;
    }
    sanitizedSummary = {
      title,
      ...(outcome !== undefined ? { outcome } : {}),
      ...(detail !== undefined ? { detail } : {}),
      ...(safeMeta !== undefined ? { meta: safeMeta } : {}),
    };
  }
  return {
    id: marker.id,
    kind: marker.kind,
    refId: marker.refId,
    at: marker.at,
    afterSeq: marker.afterSeq,
    ...(sanitizedSummary ? { summary: sanitizedSummary } : {}),
  };
}

export type TimelineMarkerPlacement = number | 'head';

/**
 * Sanitized, read-only display metadata carried on a timeline marker for share pages, guest views,
 * HTML exports, and in-session search. Never carries `commitToken`, `crossingKey`, secret material,
 * or owner-only action credentials.
 */
export interface TimelineMarkerSummary {
  /** Short English heading for read-only displays and search hits. */
  title: string;
  /** Short outcome or state token (e.g. 'APPROVE', 'REJECT', 'MERGED', 'BLOCKED', 'ANSWERED', 'PENDING'). */
  outcome?: string;
  /** Optional short sanitized detail text (never secrets or capability tokens). */
  detail?: string;
  /** Whether the underlying record is still live/actionable at projection time. */
  live?: boolean;
  /** Optional sanitized scalar metadata (e.g. permission mode fields, item kind, crossing kind/count). */
  meta?: Readonly<Record<string, string | number | boolean | null>>;
}

export interface TimelineMarker {
  /** Stable marker identifier (`<kind>:<refId>`), usable as `?around=<markerId>`. */
  id: string;
  /** Marker family telling clients which control-plane read `refId` joins against. */
  kind: TimelineMarkerKind;
  /** Domain reference id (public base62 id, seq, or composite key) for state-from-door hydration. */
  refId: string;
  /** ISO 8601 UTC timestamp of the moment this marker belongs to. */
  at: string;
  /**
   * Server-computed placement within the returned page:
   * - `number`: render immediately after the event with this `seq`
   * - `'head'`: render before the first event of page 1 (emitted ONLY when `before === null`).
   */
  afterSeq: TimelineMarkerPlacement;
  /** Sanitized read-only summary metadata (never capability tokens or owner-only credentials). */
  summary?: TimelineMarkerSummary;
}

export function isTimelineMarkerKind(value: string): value is TimelineMarkerKind {
  return TIMELINE_MARKER_KIND_SET.has(value);
}

/** Build the canonical `<kind>:<refId>` marker id used across page responses and `?around=`. */
export function timelineMarkerId(kind: TimelineMarkerKind, refId: string): string {
  return `${kind}:${refId}`;
}

/** Parse `<kind>:<refId>` back into its components, or null when the value is not a marker id. */
export function parseTimelineMarkerId(
  value: string,
): { kind: TimelineMarkerKind; refId: string } | null {
  const sep = value.indexOf(':');
  if (sep <= 0 || sep === value.length - 1) return null;
  const kind = value.slice(0, sep);
  if (!isTimelineMarkerKind(kind)) return null;
  const refId = value.slice(sep + 1);
  if (!refId || refId.trim() !== refId) return null;
  return { kind, refId };
}
