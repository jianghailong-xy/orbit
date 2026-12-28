import {
  parseTimelineMarkerId,
  timelineMarkerId,
  type SessionPermissionModeChange,
  type TimelineMarker,
  type TimelineMarkerKind,
  type TimelineMarkerPlacement,
} from '@orbit/shared';
import type {
  CriteriaDecisionReply,
  PendingCriteriaDecisionQueue,
  SettledCriteriaDecision,
} from '../components/CriteriaDecisionCard';
import { encodeId } from './idCodec';

/**
 * SERVER-PROJECTED TIMELINE MARKER PLACEMENT ("pointer-from-page, state-from-door")
 * =================================================================================
 * `GET /sessions/:id/events/page` projects sanitized `TimelineMarker` pointers (`id`, `kind`,
 * `refId`, `at`, `afterSeq`) for each page's time slice without touching runner-owned `run_event`
 * or exposing owner-only capability tokens (`commitToken`, `crossingKey`, or secret material).
 *
 * Web merges `page.markers` across loaded pages by canonical `id`, places timeline cards and
 * receipts strictly by `marker.afterSeq` (`number | 'head'`), and hydrates live mutable standing
 * and action controls from the existing authenticated control-plane reads by `refId`.
 *
 * A minimal legacy timestamp fallback is retained solely for backward compatibility when talking
 * to an older server (or fixture) whose `/events/page` payload omits `markers`.
 */

export type ReceiptPlacement = TimelineMarkerPlacement;

/** Normalize a UUID or base62 public id to its canonical base62 form; leave non-UUID keys intact. */
export function canonicalMarkerRef(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) return trimmed;
  try {
    return encodeId(trimmed);
  } catch {
    return trimmed;
  }
}

/** Normalize a marker `refId` to the canonical `<kind>` reference spelling used by the server. */
export function normalizeTimelineRefId(kind: TimelineMarkerKind, refId: string): string {
  const trimmed = refId.trim();
  switch (kind) {
    case 'evidence_decision_receipt': {
      const sep = trimmed.indexOf('@');
      if (sep <= 0 || sep === trimmed.length - 1) return trimmed;
      return `${canonicalMarkerRef(trimmed.slice(0, sep))}@${trimmed.slice(sep + 1).trim()}`;
    }
    case 'schedule_record': {
      const sep = trimmed.indexOf(':');
      if (sep <= 0 || sep === trimmed.length - 1) return trimmed;
      return `${canonicalMarkerRef(trimmed.slice(0, sep))}:${trimmed.slice(sep + 1).trim()}`;
    }
    case 'crossing_batch': {
      const prefix = 'crossing-batch-';
      const firstId = trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed;
      return `${prefix}${canonicalMarkerRef(firstId)}`;
    }
    case 'permission_mode_change':
    case 'permission_mode_refusal':
      return trimmed;
    default:
      return canonicalMarkerRef(trimmed);
  }
}

/** Build the canonical `<kind>:<normalizedRefId>` marker id used across `page.markers` and `?around=`. */
export function canonicalTimelineMarkerId(kind: TimelineMarkerKind, refId: string): string {
  return timelineMarkerId(kind, normalizeTimelineRefId(kind, refId));
}

function canonicalKeyOfMarker(marker: TimelineMarker): string {
  const parsed = parseTimelineMarkerId(marker.id);
  if (parsed) return canonicalTimelineMarkerId(parsed.kind, parsed.refId);
  return canonicalTimelineMarkerId(marker.kind, marker.refId);
}

function compareTimelineMarkers(a: TimelineMarker, b: TimelineMarker): number {
  if (a.afterSeq !== b.afterSeq) {
    if (a.afterSeq === 'head') return -1;
    if (b.afterSeq === 'head') return 1;
    return a.afterSeq - b.afterSeq;
  }
  const timeA = Date.parse(a.at);
  const timeB = Date.parse(b.at);
  if (Number.isFinite(timeA) && Number.isFinite(timeB) && timeA !== timeB) {
    return timeA - timeB;
  }
  return a.id.localeCompare(b.id);
}

function sameMarker(a: TimelineMarker, b: TimelineMarker): boolean {
  return (
    a.id === b.id
    && a.kind === b.kind
    && a.refId === b.refId
    && a.at === b.at
    && a.afterSeq === b.afterSeq
  );
}

/**
 * Merge `page.markers` across `tail`, `loadOlder`, `loadNewer`, and `?around=` pages by canonical
 * marker `id`, ordered deterministically by `(afterSeq, at, id)`. Returns `existing` unchanged when
 * `incoming` changes nothing, preserving downstream React memoization.
 */
export function mergeTimelineMarkers(
  existing: readonly TimelineMarker[],
  incoming: readonly TimelineMarker[] | undefined,
): TimelineMarker[] {
  if (!incoming || incoming.length === 0) return existing as TimelineMarker[];
  const byId = new Map<string, TimelineMarker>();
  for (const marker of existing) {
    byId.set(canonicalKeyOfMarker(marker), marker);
  }
  for (const marker of incoming) {
    byId.set(canonicalKeyOfMarker(marker), marker);
  }
  const merged = [...byId.values()].sort(compareTimelineMarkers);
  if (
    merged.length === existing.length
    && merged.every((marker, index) => sameMarker(marker, existing[index]!))
  ) {
    return existing as TimelineMarker[];
  }
  return merged;
}

/**
 * Trim cached timeline markers when older events are trimmed away (`hasMoreOlder === true` and
 * `oldestSeq !== null`), dropping markers that belonged to the dropped older pages (`'head'` or
 * `afterSeq < oldestSeq`).
 */
export function trimTimelineMarkersForWindow(
  markers: readonly TimelineMarker[],
  oldestSeq: number | null,
  hasMoreOlder: boolean,
): TimelineMarker[] {
  if (!hasMoreOlder || oldestSeq === null) return [...markers];
  return markers.filter(
    (marker) => typeof marker.afterSeq === 'number' && marker.afterSeq >= oldestSeq,
  );
}

/**
 * Reconstruct `SessionPermissionModeChange` rows across all loaded pages from `permission_mode_change`
 * markers, overlaying live `detailChanges` from the session detail door by `seq` so in-place server
 * rewrites (`ENGINE_REPORT` -> `OWNER_PICK`) win without `/permission-mode-changes` side-pagination.
 */
export function permissionModeChangesFromMarkers(
  markers: readonly TimelineMarker[],
  detailChanges: readonly SessionPermissionModeChange[] | undefined,
): SessionPermissionModeChange[] {
  const bySeq = new Map<number, SessionPermissionModeChange>();
  for (const marker of markers) {
    if (marker.kind !== 'permission_mode_change') continue;
    const rawSeq = marker.summary?.meta?.seq ?? Number(marker.refId);
    const seq = typeof rawSeq === 'number' ? rawSeq : Number(rawSeq);
    if (!Number.isSafeInteger(seq)) continue;
    const meta = marker.summary?.meta ?? {};
    const toMode = typeof meta.toMode === 'string'
      ? meta.toMode
      : typeof marker.summary?.outcome === 'string'
        ? marker.summary.outcome
        : null;
    const cause = typeof meta.cause === 'string' ? meta.cause : null;
    if (!toMode || !cause) continue;
    bySeq.set(seq, {
      seq,
      fromMode: typeof meta.fromMode === 'string' ? meta.fromMode : null,
      toMode,
      cause: cause as SessionPermissionModeChange['cause'],
      client: typeof meta.client === 'string' ? meta.client : null,
      ...(typeof meta.requestedMode === 'string' ? { requestedMode: meta.requestedMode } : {}),
      ...(typeof meta.reason === 'string'
        ? { reason: meta.reason as SessionPermissionModeChange['reason'] }
        : {}),
      at: marker.at,
    });
  }
  for (const change of detailChanges ?? []) {
    if (typeof change.seq === 'number' && Number.isSafeInteger(change.seq)) {
      bySeq.set(change.seq, change);
    }
  }
  return [...bySeq.values()].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
}

export interface FallbackTimelineEvent {
  seq: number;
  ts?: string;
}

export interface TimelinePlacementSource {
  readonly kind: 'timeline-placement-source';
  /** True once `GET /sessions/:id/events/page` returned a `markers` array. */
  readonly markersSupported: boolean;
  /** Merged server-projected markers across all loaded pages, keyed by canonical marker id. */
  readonly markersById: ReadonlyMap<string, TimelineMarker>;
  /** Merged server-projected markers in timeline order. */
  readonly markers: readonly TimelineMarker[];
  /** Whether older events remain above the loaded window on the server. */
  readonly hasMoreOlder: boolean;
  /** Whether the loaded window stops short of the live tail (`after !== null`). */
  readonly detached: boolean;
  /** Session `createdAt` (used for clean-start checks and older-server fallback). */
  readonly conversationCreatedAt?: string | null;
  /** Loaded events (used for window lower-bound checks and older-server fallback). */
  readonly fallbackEvents: readonly FallbackTimelineEvent[];
  /** Earliest finite event timestamp (ms) in `fallbackEvents`, or `Infinity` when none. */
  readonly earliestEventMs: number;
  /** Live door markers in the current tail window not yet present in `markersById` (`id -> atMs`). */
  readonly missingTailMarkers: Map<string, number>;
}

/**
 * Placement input accepted by timeline card/receipt builders:
 * - `TimelinePlacementSource` (production path: places strictly from `page.markers` `afterSeq` when
 *   `markersSupported` is true, with minimal fallback only when an older server omits `page.markers`).
 * - `ReadonlyArray<FallbackTimelineEvent>` (legacy unit-test convenience for older-server fallback).
 */
export type TimelinePlacementInput =
  | TimelinePlacementSource
  | readonly FallbackTimelineEvent[];

export function isTimelinePlacementSource(
  input: TimelinePlacementInput,
): input is TimelinePlacementSource {
  return !Array.isArray(input) && (input as TimelinePlacementSource).kind === 'timeline-placement-source';
}

export function createTimelinePlacementSource(opts: {
  markers: readonly TimelineMarker[];
  markersSupported: boolean;
  hasMoreOlder?: boolean;
  detached?: boolean;
  conversationCreatedAt?: string | null;
  fallbackEvents?: readonly FallbackTimelineEvent[];
}): TimelinePlacementSource {
  const markersById = new Map<string, TimelineMarker>();
  for (const marker of opts.markers) {
    markersById.set(canonicalKeyOfMarker(marker), marker);
  }
  const fallbackEvents = opts.fallbackEvents ?? [];
  let earliestEventMs = Infinity;
  for (const event of fallbackEvents) {
    if (!Number.isInteger(event.seq)) continue;
    const ms = Date.parse(event.ts ?? '');
    if (Number.isFinite(ms) && ms < earliestEventMs) earliestEventMs = ms;
  }
  return {
    kind: 'timeline-placement-source',
    markersSupported: opts.markersSupported,
    markersById,
    markers: opts.markers,
    hasMoreOlder: opts.hasMoreOlder === true,
    detached: opts.detached === true,
    conversationCreatedAt: opts.conversationCreatedAt ?? null,
    fallbackEvents,
    earliestEventMs,
    missingTailMarkers: new Map<string, number>(),
  };
}

export function placementHasMoreOlder(input: TimelinePlacementInput): boolean {
  return isTimelinePlacementSource(input) ? input.hasMoreOlder : false;
}

/** Whether `stamp` is before the conversation's `createdAt`, both read; false when either is not. */
function beforeConversation(stamp: string, createdAt: string | null | undefined): boolean {
  if (!createdAt) return false;
  const at = Date.parse(stamp);
  const created = Date.parse(createdAt);
  return !Number.isNaN(at) && !Number.isNaN(created) && at < created;
}

/**
 * Minimal backward-compatible fallback used ONLY when talking to an older server whose
 * `/events/page` response omits `markers` (`markersSupported === false`).
 */
function legacyTimestampFallback(
  events: readonly FallbackTimelineEvent[],
  stamp: string,
  opts: {
    createdAt?: string | null;
    historical?: boolean;
    live?: boolean;
    hasMoreOlder?: boolean;
    detached?: boolean;
  },
): ReceiptPlacement | null {
  const at = Date.parse(stamp);
  if (Number.isNaN(at)) return null;
  if (opts.historical !== false && beforeConversation(stamp, opts.createdAt)) return null;
  const clocks = events.map((event) => Date.parse(event.ts ?? '')).filter(Number.isFinite);
  if (opts.detached && !opts.live && clocks.length > 0 && at > Math.max(...clocks)) return null;
  let anchor: number | null = null;
  for (const event of events) {
    const ts = event.ts === undefined ? Number.NaN : Date.parse(event.ts);
    if (ts <= at && (anchor === null || event.seq > anchor)) anchor = event.seq;
  }
  const placement: ReceiptPlacement = anchor ?? 'head';
  if (placement === 'head' && opts.hasMoreOlder && !opts.live) return null;
  return placement;
}

export interface TimelineMarkerFallback {
  at?: string | null;
  /** Historical/terminal records obey `conversationCreatedAt` in the legacy fallback (default true). */
  historical?: boolean;
  /** Actionable live cards stay reachable in the legacy fallback when `page.markers` is absent. */
  live?: boolean;
  /** Override `conversationCreatedAt` when the caller supplies one explicitly. */
  createdAt?: string | null;
  /** Exact event `seq` for event-backed markers (e.g. `permission_mode_refusal`). */
  exactSeq?: number;
  /** Set false when the caller synthesized a client-only fallback key with no server marker row. */
  trackMissing?: boolean;
}

function recordMissingTailMarker(
  source: TimelinePlacementSource,
  canonicalId: string,
  fallback?: TimelineMarkerFallback,
): void {
  if (!source.markersSupported || source.detached || fallback?.trackMissing === false) return;
  if (!fallback?.at) return;
  const atMs = Date.parse(fallback.at);
  if (!Number.isFinite(atMs)) return;
  const createdAt = fallback.createdAt !== undefined
    ? fallback.createdAt
    : source.conversationCreatedAt;
  if (fallback.historical !== false && beforeConversation(fallback.at, createdAt)) return;
  if (source.hasMoreOlder) {
    if (!Number.isFinite(source.earliestEventMs) || atMs < source.earliestEventMs) return;
  }
  source.missingTailMarkers.set(canonicalId, atMs);
}

/**
 * Build a deterministic signature of live tail markers that arrived in control-plane doors after
 * the initial tail `page.markers` snapshot settled, or empty string when none need a refresh.
 */
export function missingLiveTailMarkersSignature(
  source: TimelinePlacementSource,
  initialBaselineIds: ReadonlySet<string>,
  seededAtWallMs: number,
): string {
  if (!source.markersSupported || source.detached || source.missingTailMarkers.size === 0) {
    return '';
  }
  const fresh: string[] = [];
  for (const [id, atMs] of source.missingTailMarkers) {
    if (!initialBaselineIds.has(id) || atMs >= seededAtWallMs - 2_000) {
      fresh.push(id);
    }
  }
  return fresh.length > 0 ? fresh.sort().join('|') : '';
}

/**
 * Resolve where a timeline marker `(kind, refId)` renders in the currently loaded window:
 * - When `page.markers` is present (`markersSupported === true`), returns `marker.afterSeq`
 *   (`number | 'head'`) strictly from `markersById`, or `null` if absent from loaded pages.
 *   Never performs client-side timestamp joins.
 * - Only when `page.markers` is absent (`markersSupported === false`, older server fallback)
 *   falls back to `legacyTimestampFallback`.
 */
export function placeTimelineMarker(
  input: TimelinePlacementInput,
  kind: TimelineMarkerKind,
  refId: string,
  fallback?: TimelineMarkerFallback,
): ReceiptPlacement | null {
  if (isTimelinePlacementSource(input) && input.markersSupported) {
    const canonicalId = canonicalTimelineMarkerId(kind, refId);
    const marker = input.markersById.get(canonicalId);
    if (!marker) {
      // Event-backed exact-seq markers (e.g. live SSE `permission_mode_refusal`) sit on their own event seq.
      if (
        fallback?.exactSeq !== undefined
        && input.fallbackEvents.some((event) => event.seq === fallback.exactSeq)
      ) {
        return fallback.exactSeq;
      }
      recordMissingTailMarker(input, canonicalId, fallback);
      return null;
    }
    if (marker.afterSeq === 'head' && input.hasMoreOlder) return null;
    return marker.afterSeq;
  }

  const events = isTimelinePlacementSource(input) ? input.fallbackEvents : input;
  if (fallback?.exactSeq !== undefined) {
    return events.some((event) => event.seq === fallback.exactSeq) ? fallback.exactSeq : null;
  }
  if (!fallback?.at) return null;
  const createdAt = fallback.createdAt !== undefined
    ? fallback.createdAt
    : isTimelinePlacementSource(input)
      ? input.conversationCreatedAt
      : null;
  return legacyTimestampFallback(events, fallback.at, {
    createdAt,
    historical: fallback.historical,
    live: fallback.live,
    hasMoreOlder: isTimelinePlacementSource(input) ? input.hasMoreOlder : false,
    detached: isTimelinePlacementSource(input) ? input.detached : false,
  });
}

/**
 * Place the singleton `acceptance_confirmation_receipt` marker for a project's confirmed standard set.
 * `RecordedStandardSetConfirmation` on the acceptance-confirmation door carries `confirmedAt` rather
 * than the confirmation row's UUID, so when `markersSupported` is true we match the server's
 * `acceptance_confirmation_receipt` marker by kind and `confirmedAt` instant.
 */
export function placeAcceptanceConfirmationMarker(
  input: TimelinePlacementInput,
  confirmedAt: string,
  createdAt?: string | null,
): ReceiptPlacement | null {
  if (isTimelinePlacementSource(input) && input.markersSupported) {
    const targetMs = Date.parse(confirmedAt);
    const matches = input.markers.filter((m) => m.kind === 'acceptance_confirmation_receipt');
    const marker = Number.isFinite(targetMs)
      ? matches.find((m) => Date.parse(m.at) === targetMs)
      : matches[0];
    if (!marker) {
      recordMissingTailMarker(input, `acceptance_confirmation_receipt:${confirmedAt}`, {
        at: confirmedAt,
        historical: true,
        ...(createdAt !== undefined ? { createdAt } : {}),
      });
      return null;
    }
    if (marker.afterSeq === 'head' && input.hasMoreOlder) return null;
    return marker.afterSeq;
  }
  return placeTimelineMarker(input, 'acceptance_confirmation_receipt', confirmedAt, {
    at: confirmedAt,
    historical: true,
    ...(createdAt !== undefined ? { createdAt } : {}),
  });
}

/**
 * Whether an unmounted actionable card's moment sits above (older than) the currently loaded
 * transcript window so `DecisionRail` can point its caret `↑` before `?around=` loads that page.
 */
export function isPreWindowMoment(
  moment: string | null | undefined,
  events: readonly FallbackTimelineEvent[],
  hasMoreOlder: boolean,
): boolean {
  if (!hasMoreOlder || !moment) return false;
  const at = Date.parse(moment);
  if (!Number.isFinite(at)) return false;
  let earliest = Infinity;
  for (const event of events) {
    if (!Number.isInteger(event.seq)) continue;
    const ts = Date.parse(event.ts ?? '');
    if (Number.isFinite(ts) && ts < earliest) earliest = ts;
  }
  return !Number.isFinite(earliest) || at < earliest;
}

/**
 * How many of the project's decisions and merges are stamped before this conversation was created —
 * the records it does not draw — for the successor's note card line (board 3: "12 decisions and 3
 * merges before this conversation"). A stamp nothing can read is counted nowhere.
 */
export function recordsBeforeConversation(
  createdAt: string | null | undefined,
  decisions: ReadonlyArray<string | null | undefined>,
  merges: ReadonlyArray<string | null | undefined>,
): { decisions: number; merges: number } {
  const count = (stamps: ReadonlyArray<string | null | undefined>) =>
    stamps.filter((stamp) => !!stamp && beforeConversation(stamp, createdAt)).length;
  return { decisions: count(decisions), merges: count(merges) };
}

/** One answer the read says belongs in this conversation, and where in its flow it goes. */
export interface CriteriaDecisionReceiptRow {
  settled: SettledCriteriaDecision;
  /** Where the answer went, when the window that pressed it knows — the door's own response. */
  reply: CriteriaDecisionReply | null;
  placement: ReceiptPlacement;
}

/**
 * The receipts an open coordinator conversation draws for the proposals it was asked about and no
 * longer holds, placed strictly from `page.markers` (`criteria_decision_receipt`) while hydrating
 * `settled` and local `replies` from the control-plane criteria read.
 */
export function criteriaDecisionReceiptRows(
  queue: PendingCriteriaDecisionQueue | null | undefined,
  placementInput: TimelinePlacementInput,
  replies: Readonly<Record<string, CriteriaDecisionReply | null | undefined>> = {},
  createdAt?: string | null,
): CriteriaDecisionReceiptRow[] {
  return (queue?.settled ?? []).flatMap((settled) => {
    const placement = placeTimelineMarker(
      placementInput,
      'criteria_decision_receipt',
      settled.intentId,
      { at: settled.decidedAt, historical: true, ...(createdAt !== undefined ? { createdAt } : {}) },
    );
    return placement === null
      ? []
      : [{ settled, reply: replies[settled.intentId] ?? null, placement }];
  });
}
