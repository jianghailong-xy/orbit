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
