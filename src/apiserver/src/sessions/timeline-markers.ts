import { Prisma } from '@prisma/client';
import {
  PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE,
  type TimelineMarker,
  type TimelineMarkerKind,
  type TimelineMarkerPlacement,
  type TimelineMarkerSummary,
  parseTimelineMarkerId,
  sanitizeTimelineMarkerForViewer,
  timelineMarkerId,
  toUuid,
  uuidToBase62,
} from '@orbit/shared';
import type { PrismaService } from '../prisma/prisma.service';
import { LIVE_PROMOTION_STATES } from '../projects/project-promotion';
import { type NormalizedSearchQuery, stripEmphasis } from './search-query';

/**
 * Server-projected timeline markers ("pointer-from-page, state-from-door", Tier 2 Option B2).
 *
 * Architectural invariants:
 * - Never writes to `run_event` or touches runner-owned `run_event.seq`.
 * - Never selects or returns `commitToken`, `crossingKey`, secret ciphertexts/values, or owner-only
 *   action credentials. Marker payloads carry stable pointers (`id`, `kind`, `refId`, `at`, `afterSeq`)
 *   and sanitized read-only display summaries only.
 * - Emits `afterSeq: 'head'` ONLY when `window.before === null` (page 1).
 * - Enforces `session.createdAt` clean-start boundaries on historical/terminal records so successor
 *   coordinator conversations never inherit pre-handoff history at their head.
 * - Uses `[windowStartTs, nextEventTs)` for bounded pages (`after !== null`) and `[windowStartTs, +inf)`
 *   when `after === null` so contiguous pages partition the timeline with zero gaps and zero duplicates.
 */

export const TIMELINE_SESSION_SELECT = {
  id: true,
  ownerId: true,
  createdAt: true,
  taskId: true,
  runSource: true,
  scheduleRunId: true,
  coordinatorForProject: {
    select: {
      id: true,
      status: true,
      doneBy: true,
      doneAt: true,
    },
  },
} as const;

export interface TimelineSessionRow {
  id: string;
  ownerId?: string;
  createdAt?: Date;
  taskId?: string | null;
  runSource?: string | null;
  scheduleRunId?: string | null;
  coordinatorForProject?: {
    id: string;
    status: string;
    doneBy: string | null;
    doneAt: Date | null;
  } | null;
}

export interface TimelineMarkerSessionContext {
  id: string;
  ownerId: string;
  createdAt: Date;
  taskId: string | null;
  runSource: string | null;
  scheduleRunId: string | null;
  coordinatedProject: {
    id: string;
    status: string;
    doneBy: string | null;
    doneAt: Date | null;
  } | null;
}

export function toTimelineSessionContext(
  ownerId: string,
  row: TimelineSessionRow,
): TimelineMarkerSessionContext {
  return {
    id: row.id,
    ownerId: row.ownerId ?? ownerId,
    createdAt: row.createdAt ?? new Date(0),
    taskId: row.taskId ?? null,
    runSource: row.runSource ?? null,
    scheduleRunId: row.scheduleRunId ?? null,
    coordinatedProject: row.coordinatorForProject ?? null,
  };
}

export interface TimelineWindowEvent {
  seq: number;
  type: string;
  payload: unknown;
  ts: Date;
}

export interface TimelineMarkerWindow {
  events: readonly TimelineWindowEvent[];
  /** Null iff this page reaches the very beginning of the session (page 1). */
  before: number | null;
  /** Null iff this page reaches the live tail of the session. */
  after: number | null;
  /** Timestamp of the first replayable event strictly newer than this page, or null at the live tail. */
  nextEventTs: Date | null;
}

export interface RawTimelineMarker {
  id: string;
  kind: TimelineMarkerKind;
  refId: string;
  at: Date;
  /** Historical/terminal records obey the `session.createdAt` clean-start boundary. */
  historical: boolean;
  /** Exact event seq when the marker corresponds directly to a `run_event` (e.g. mode refusal). */
  exactSeq?: number;
  summary: TimelineMarkerSummary;
}

const EXCLUDED_OPEN_ITEM_KINDS = [
  'START_REQUEST',
  'DONE_REQUEST',
  'COORDINATOR_QUESTION',
  'PROMOTION_APPROVAL',
] as const;

const ENDED_SCHEDULE_RUN_STATES: ReadonlySet<string> = new Set([
  'NO_CHANGE',
  'CHANGED',
  'FAILED',
  'MISSED',
  'SKIPPED',
  'HELD',
  'CANCELLED',
]);

const MAX_SUMMARY_TEXT = 240;

function cleanText(value: unknown, maxLen = MAX_SUMMARY_TEXT): string | undefined {
  if (typeof value !== 'string') return undefined;
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return undefined;
  if (collapsed.length <= maxLen) return collapsed;
  return `${collapsed.slice(0, maxLen - 3)}...`;
}

function shortRef(ref: string): string {
  return ref.startsWith('refs/heads/') ? ref.slice('refs/heads/'.length) : ref;
}

function decisionVerb(decision: string): string {
  switch (decision) {
    case 'CONFIRM':
      return 'confirmed';
    case 'SEND_BACK':
      return 'sent back';
    case 'APPROVE':
      return 'approved';
    case 'REJECT':
      return 'rejected';
    default:
      return decision.toLowerCase().replace(/_/g, ' ');
  }
}

function crossingTitleSummary(kind: string, count: number, sourceTitle: string, out: boolean, targetTitle?: string | null): string {
  const noun = kind === 'DEPEND_ON_TASK'
    ? (count === 1 ? 'dependency' : 'dependencies')
    : (count === 1 ? 'task' : 'tasks');
  if (out) return `${count} ${noun} to take out of ${sourceTitle}`;
  if (kind === 'FILE_TASK') return `${count} ${noun} to file from ${sourceTitle}`;
  if (kind === 'DEPEND_ON_TASK') return `${count} ${noun} from ${sourceTitle}`;
  if (targetTitle) return `${count} ${noun} to move from ${sourceTitle} to ${targetTitle}`;
  return `${count} ${noun} to move from ${sourceTitle}`;
}

/**
 * Compute where a marker at `at` sits inside `window`, or null when it belongs outside this page.
 *
 * Rules:
 * 1. `exactSeq` markers (e.g. `permission_mode_refusal`) sit on that exact event iff it is in `window.events`.
 * 2. Empty `window.events`: only emits `'head'` when `window.before === null` and (`window.nextEventTs === null || at < nextEventTs`).
 * 3. Lower bound: when `window.before !== null`, markers strictly older than the page's oldest event are
 *    excluded (so `'head'` is NEVER emitted when `before !== null`).
 * 4. Upper bound: when `window.nextEventTs !== null`, markers at or after `nextEventTs` are excluded
 *    (so bounded/detached pages never leak future markers, and contiguous pages partition `[t_a, t_{b+1})`
 *    without gaps or duplicates). When `window.after === null && window.nextEventTs === null`, the tail is open.
 * 5. Otherwise, returns the largest `seq` in `window.events` with `event.ts <= at`, or `'head'` (only possible
 *    when `window.before === null`).
 */
export function placeMarkerInWindow(
  at: Date,
  window: TimelineMarkerWindow,
  exactSeq?: number,
): TimelineMarkerPlacement | null {
  const atMs = at.getTime();
  if (!Number.isFinite(atMs)) return null;

  if (exactSeq !== undefined) {
    return window.events.some((event) => event.seq === exactSeq) ? exactSeq : null;
  }

  if (window.nextEventTs !== null && atMs >= window.nextEventTs.getTime()) {
    return null;
  }

  if (window.events.length === 0) {
    return window.before === null ? 'head' : null;
  }

  let minEventMs = Infinity;
  let anchorSeq: number | null = null;
  for (const event of window.events) {
    const eventMs = event.ts.getTime();
    if (!Number.isFinite(eventMs)) continue;
    if (eventMs < minEventMs) minEventMs = eventMs;
    if (eventMs <= atMs && (anchorSeq === null || event.seq > anchorSeq)) {
      anchorSeq = event.seq;
    }
  }

  if (anchorSeq !== null) {
    return anchorSeq;
  }

  // Strictly older than every event in this page: emit `'head'` ONLY on page 1 (`before === null`).
  if (window.before !== null || atMs >= minEventMs) {
    return null;
  }
  return 'head';
}

function passesCleanStart(raw: RawTimelineMarker, sessionCreatedAt: Date): boolean {
  if (!raw.historical) return true;
  return raw.at.getTime() >= sessionCreatedAt.getTime();
}

function toWireMarker(raw: RawTimelineMarker, afterSeq: TimelineMarkerPlacement): TimelineMarker {
  return {
    id: raw.id,
    kind: raw.kind,
    refId: raw.refId,
    at: raw.at.toISOString(),
    afterSeq,
    summary: raw.summary,
  };
}

function compareTimelineMarkers(a: TimelineMarker, b: TimelineMarker): number {
  if (a.afterSeq !== b.afterSeq) {
    if (a.afterSeq === 'head') return -1;
    if (b.afterSeq === 'head') return 1;
    return a.afterSeq - b.afterSeq;
  }
  const timeCmp = Date.parse(a.at) - Date.parse(b.at);
  if (timeCmp !== 0) return timeCmp;
  return a.id.localeCompare(b.id);
}

function windowBounds(
  window: TimelineMarkerWindow,
): { minTs: Date | null; maxExclusiveTs: Date | null } {
  let minTs: Date | null = null;
  if (window.before !== null && window.events.length > 0) {
    let minMs = Infinity;
    for (const event of window.events) {
      const ms = event.ts.getTime();
      if (Number.isFinite(ms) && ms < minMs) minMs = ms;
    }
    if (Number.isFinite(minMs)) minTs = new Date(minMs);
  }
  return { minTs, maxExclusiveTs: window.nextEventTs };
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

function dateRangeFilter(
  gte: Date | null,
  lt: Date | null,
  requireNotNull = false,
): Prisma.DateTimeFilter | Prisma.DateTimeNullableFilter | undefined {
  const filter: Record<string, unknown> = {};
  if (requireNotNull) filter.not = null;
  if (gte) filter.gte = gte;
  if (lt) filter.lt = lt;
  return Object.keys(filter).length > 0 ? filter : undefined;
}

function refusalMarkersFromEvents(events: readonly TimelineWindowEvent[]): RawTimelineMarker[] {
  const out: RawTimelineMarker[] = [];
  for (const event of events) {
    if (event.type !== 'system') continue;
    const p = (event.payload ?? {}) as { subtype?: unknown; mode?: unknown; requested?: unknown; reason?: unknown };
    if (p.subtype !== PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE || typeof p.mode !== 'string') continue;
    const requested = typeof p.requested === 'string' ? p.requested : 'auto';
    const reason = cleanText(p.reason);
    const refId = String(event.seq);
    out.push({
      id: timelineMarkerId('permission_mode_refusal', refId),
      kind: 'permission_mode_refusal',
      refId,
      at: event.ts,
      historical: false,
      exactSeq: event.seq,
      summary: {
        title: `Permission mode stayed in ${p.mode}`,
        outcome: 'REFUSED',
        ...(reason ? { detail: reason } : {}),
        meta: {
          seq: event.seq,
          mode: p.mode,
          requested,
        },
      },
    });
  }
  return out;
}

interface CrossingRowForMarker {
  id: string;
  kind: string;
  state: string;
  fromProjectId: string;
  toProjectId: string | null;
  requestedBySessionId: string;
  requestedAt: Date;
  decidedAt: Date | null;
  title: string;
  fromProject: { title: string } | null;
  toProject: { title: string } | null;
}

function buildCrossingBatchMarkers(
  projectCrossings: readonly CrossingRowForMarker[],
  moveRows: readonly CrossingRowForMarker[],
  coordinatedProjectId: string | null,
): RawTimelineMarker[] {
  const out: RawTimelineMarker[] = [];
  const seenRefIds = new Set<string>();

  // 1. Non-MOVE_TASK project crossings targeting the coordinated project, grouped using the same
  // open-overlap batching rule as Web/Apple/Android (`crossingBatches`).
  if (coordinatedProjectId && projectCrossings.length > 0) {
    const groups = new Map<string, CrossingRowForMarker[]>();
    for (const row of projectCrossings) {
      if (row.kind === 'MOVE_TASK' || row.toProjectId !== coordinatedProjectId) continue;
      const key = `${row.fromProjectId}\u0000${row.kind}\u0000in`;
      const group = groups.get(key);
      if (group) group.push(row);
      else groups.set(key, [row]);
    }
    for (const group of groups.values()) {
      group.sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id));
      let current: CrossingRowForMarker[] | null = null;
      const batches: CrossingRowForMarker[][] = [];
      for (const row of group) {
        const overlapsOpen = current !== null && current.some(
          (member) => member.decidedAt === null || member.decidedAt.getTime() > row.requestedAt.getTime(),
        );
        if (overlapsOpen) {
          current!.push(row);
        } else {
          current = [row];
          batches.push(current);
        }
      }
      for (const rows of batches) {
        const first = rows[0]!;
        const refId = `crossing-batch-${uuidToBase62(first.id)}`;
        if (seenRefIds.has(refId)) continue;
        seenRefIds.add(refId);
        out.push(toCrossingBatchMarker(refId, rows, false, coordinatedProjectId));
      }
    }
  }

  // 2. MOVE_TASK batches (matching `ProjectHandoffService.listMovesForSession` + `moveBatches`).
  if (moveRows.length > 0) {
    const batches = new Map<string, CrossingRowForMarker[]>();
    for (const row of moveRows) {
      const answer = row.state === 'PENDING' ? 'PENDING' : `${row.state}|${row.decidedAt?.toISOString() ?? ''}`;
      const key = `${row.requestedBySessionId}|${row.fromProjectId}|${row.toProjectId ?? ''}|${answer}`;
      const list = batches.get(key);
      if (list) list.push(row);
      else batches.set(key, [row]);
    }
    for (const rows of batches.values()) {
      rows.sort((a, b) => a.requestedAt.getTime() - b.requestedAt.getTime() || a.id.localeCompare(b.id));
      const first = rows[0]!;
      const refId = `crossing-batch-${uuidToBase62(first.id)}`;
      if (seenRefIds.has(refId)) continue;
      seenRefIds.add(refId);
      out.push(toCrossingBatchMarker(refId, rows, first.toProjectId === null, coordinatedProjectId));
    }
  }

  return out;
}

function toCrossingBatchMarker(
  refId: string,
  rows: readonly CrossingRowForMarker[],
  out: boolean,
  coordinatedProjectId: string | null,
): RawTimelineMarker {
  const first = rows[0]!;
  const live = rows.some((row) => row.state === 'PENDING');
  const approvedCount = rows.filter((row) => row.state === 'APPROVED' || row.state === 'APPLIED').length;
  const deniedCount = rows.filter((row) => row.state === 'DENIED').length;
  const outcome = live
    ? 'PENDING'
    : approvedCount === rows.length
      ? 'APPROVED'
      : deniedCount === rows.length
        ? 'REFUSED'
        : 'MIXED';
  const sourceTitle = cleanText(first.fromProject?.title, 120) ?? 'unnamed project';
  const targetTitle = out || first.toProjectId === coordinatedProjectId
    ? null
    : cleanText(first.toProject?.title, 120) ?? 'unnamed project';

  return {
    id: timelineMarkerId('crossing_batch', refId),
    kind: 'crossing_batch',
    refId,
    at: first.requestedAt,
    historical: !live,
    summary: {
      title: crossingTitleSummary(first.kind, rows.length, sourceTitle, out, targetTitle),
      outcome,
      live,
      meta: {
        crossingKind: first.kind,
        count: rows.length,
        out,
      },
    },
  };
}

function questionTitleOf(row: { title: string; payload: unknown }): string {
  const payload = row.payload as { summary?: unknown; question?: unknown } | null;
  return cleanText(payload?.summary) ?? cleanText(payload?.question) ?? cleanText(row.title) ?? 'Coordinator question';
}

function questionDetailOf(row: { resolution: string | null; resolutionNote: string | null; answer: unknown }): string | undefined {
  if (row.resolution === 'WITHDRAWN') return cleanText(row.resolutionNote);
  const answer = row.answer as { option?: unknown; text?: unknown } | null;
  return cleanText(answer?.text) ?? cleanText(answer?.option);
}

/**
 * Project all timeline markers that belong in `window` for `session`.
 * Never mutates `run_event`, never returns `commitToken` / `crossingKey` / secrets, and never
 * emits `afterSeq: 'head'` when `window.before !== null`.
 */
export async function projectSessionTimelineMarkers(
  prisma: PrismaService,
  session: TimelineMarkerSessionContext,
  window: TimelineMarkerWindow,
): Promise<TimelineMarker[]> {
  // Empty page with older events behind it (e.g. `?after=<lastSeq>` past the tail): nothing to place.
  if (window.events.length === 0 && window.before !== null) {
    return [];
  }

  const { minTs, maxExclusiveTs } = windowBounds(window);
  const historicalGte = maxDate(session.createdAt, minTs);
  const project = session.coordinatedProject;
  const projectId = project?.id ?? null;

  const [
    criteriaReceipts,
    evidenceReceipts,
    acceptanceConfirmation,
    ownerDecisions,
    reviewerReturns,
    mergedPromotions,
    blockedPromotion,
    closedQuestions,
    projectRulings,
    permissionModeChanges,
    openItems,
    ownerRequests,
    crossingBatches,
    scheduleCards,
    scheduleRecords,
    scheduleRunReport,
  ] = await Promise.all([
    readCriteriaDecisionMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readEvidenceDecisionMarkers(prisma, session.ownerId, session.id, historicalGte, maxExclusiveTs),
    readAcceptanceConfirmationMarker(prisma, session.ownerId, projectId),
    readOwnerDecisionMarkers(prisma, session.ownerId, session.id, session.taskId, historicalGte, maxExclusiveTs),
    readReviewerReturnMarkers(prisma, session.ownerId, session.id, session.taskId),
    readMergedPromotionMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readBlockedPromotionMarker(prisma, session.ownerId, projectId),
    readClosedQuestionMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readProjectRulingMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readPermissionModeChangeMarkers(prisma, session.id, minTs, maxExclusiveTs),
    readOpenItemMarkers(prisma, session.ownerId, projectId),
    readOwnerRequestMarkers(prisma, session.ownerId, session.id, minTs, maxExclusiveTs),
    readCrossingBatchMarkers(prisma, session.ownerId, session.id, projectId),
    readScheduleCardMarkers(prisma, session.ownerId, session.id, minTs, maxExclusiveTs),
    readScheduleRecordMarkers(prisma, session.ownerId, session.id, minTs, maxExclusiveTs),
    readScheduleRunReportMarker(prisma, session),
  ]);

  const raw: RawTimelineMarker[] = [
    ...criteriaReceipts,
    ...evidenceReceipts,
    ...(acceptanceConfirmation ? [acceptanceConfirmation] : []),
    ...ownerDecisions,
    ...reviewerReturns,
    ...mergedPromotions,
    ...(blockedPromotion ? [blockedPromotion] : []),
    ...closedQuestions,
    ...projectRulings,
    ...(project && project.status === 'DONE' && project.doneBy === 'OWNER' && project.doneAt
      ? [projectDoneMarker(project.id, project.doneAt)]
      : []),
    ...permissionModeChanges,
    ...refusalMarkersFromEvents(window.events),
    ...openItems,
    ...ownerRequests,
    ...crossingBatches,
    ...scheduleCards,
    ...scheduleRecords,
    ...(scheduleRunReport ? [scheduleRunReport] : []),
  ];

  const placed: TimelineMarker[] = [];
  for (const item of raw) {
    if (!passesCleanStart(item, session.createdAt)) continue;
    const afterSeq = placeMarkerInWindow(item.at, window, item.exactSeq);
    if (afterSeq === null) continue;
    placed.push(toWireMarker(item, afterSeq));
  }

  placed.sort(compareTimelineMarkers);
  return placed;
}

/**
 * Project sanitized read-only timeline markers for non-owner viewer surfaces (public share pages
 * and guest sessions). Deliberately omits owner-only action/request sources (`open_item`,
 * `owner_request`, `crossing_batch`, `schedule_card`) and strips red-line/internal metadata keys
 * and live action flags through `sanitizeTimelineMarkerForViewer`.
 */
export async function projectViewerTimelineMarkers(
  prisma: PrismaService,
  session: TimelineMarkerSessionContext,
  window: TimelineMarkerWindow,
): Promise<TimelineMarker[]> {
  if (window.events.length === 0 && window.before !== null) {
    return [];
  }

  const { minTs, maxExclusiveTs } = windowBounds(window);
  const historicalGte = maxDate(session.createdAt, minTs);
  const project = session.coordinatedProject;
  const projectId = project?.id ?? null;

  const [
    criteriaReceipts,
    evidenceReceipts,
    acceptanceConfirmation,
    ownerDecisions,
    reviewerReturns,
    mergedPromotions,
    blockedPromotion,
    closedQuestions,
    projectRulings,
    permissionModeChanges,
    scheduleRecords,
    scheduleRunReport,
  ] = await Promise.all([
    readCriteriaDecisionMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readEvidenceDecisionMarkers(prisma, session.ownerId, session.id, historicalGte, maxExclusiveTs),
    readAcceptanceConfirmationMarker(prisma, session.ownerId, projectId),
    readOwnerDecisionMarkers(prisma, session.ownerId, session.id, session.taskId, historicalGte, maxExclusiveTs),
    readReviewerReturnMarkers(prisma, session.ownerId, session.id, session.taskId),
    readMergedPromotionMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readBlockedPromotionMarker(prisma, session.ownerId, projectId),
    readClosedQuestionMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readProjectRulingMarkers(prisma, session.ownerId, projectId, historicalGte, maxExclusiveTs),
    readPermissionModeChangeMarkers(prisma, session.id, minTs, maxExclusiveTs),
    readScheduleRecordMarkers(prisma, session.ownerId, session.id, minTs, maxExclusiveTs),
    readScheduleRunReportMarker(prisma, session),
  ]);

  const raw: RawTimelineMarker[] = [
    ...criteriaReceipts,
    ...evidenceReceipts,
    ...(acceptanceConfirmation ? [acceptanceConfirmation] : []),
    ...ownerDecisions,
    ...reviewerReturns,
    ...mergedPromotions,
    ...(blockedPromotion ? [blockedPromotion] : []),
    ...closedQuestions,
    ...projectRulings,
    ...(project && project.status === 'DONE' && project.doneBy === 'OWNER' && project.doneAt
      ? [projectDoneMarker(project.id, project.doneAt)]
      : []),
    ...permissionModeChanges,
    ...refusalMarkersFromEvents(window.events),
    ...scheduleRecords,
    ...(scheduleRunReport ? [scheduleRunReport] : []),
  ];

  const placed: TimelineMarker[] = [];
  for (const item of raw) {
    if (!passesCleanStart(item, session.createdAt)) continue;
    const afterSeq = placeMarkerInWindow(item.at, window, item.exactSeq);
    if (afterSeq === null) continue;
    const sanitized = sanitizeTimelineMarkerForViewer(toWireMarker(item, afterSeq));
    if (sanitized) placed.push(sanitized);
  }

  placed.sort(compareTimelineMarkers);
  return placed;
}

/** One sanitized timeline marker that matched an in-session `/events/search` query. */
export interface MatchedTimelineMarker {
  marker: RawTimelineMarker;
  snippet: string;
}

/**
 * Collect all sanitized timeline markers across `session`'s full history (honoring the
 * `session.createdAt` clean-start boundary) for in-session `/events/search`. Never reads
 * `commitToken`, `crossingKey`, secret material, or owner-only credentials.
 */
export async function collectSearchableTimelineMarkers(
  prisma: PrismaService,
  session: TimelineMarkerSessionContext,
): Promise<RawTimelineMarker[]> {
  const historicalGte = session.createdAt;
  const project = session.coordinatedProject;
  const projectId = project?.id ?? null;

  const [
    criteriaReceipts,
    evidenceReceipts,
    acceptanceConfirmation,
    ownerDecisions,
    reviewerReturns,
    mergedPromotions,
    blockedPromotion,
    closedQuestions,
    projectRulings,
    permissionModeChanges,
    permissionModeRefusals,
    openItems,
    ownerRequests,
    crossingBatches,
    scheduleCards,
    scheduleRecords,
    scheduleRunReport,
  ] = await Promise.all([
    readCriteriaDecisionMarkers(prisma, session.ownerId, projectId, historicalGte, null),
    readEvidenceDecisionMarkers(prisma, session.ownerId, session.id, historicalGte, null),
    readAcceptanceConfirmationMarker(prisma, session.ownerId, projectId),
    readOwnerDecisionMarkers(prisma, session.ownerId, session.id, session.taskId, historicalGte, null),
    readReviewerReturnMarkers(prisma, session.ownerId, session.id, session.taskId),
    readMergedPromotionMarkers(prisma, session.ownerId, projectId, historicalGte, null),
    readBlockedPromotionMarker(prisma, session.ownerId, projectId),
    readClosedQuestionMarkers(prisma, session.ownerId, projectId, historicalGte, null),
    readProjectRulingMarkers(prisma, session.ownerId, projectId, historicalGte, null),
    readPermissionModeChangeMarkers(prisma, session.id, null, null),
    readPermissionModeRefusalMarkers(prisma, session.id),
    readOpenItemMarkers(prisma, session.ownerId, projectId),
    readOwnerRequestMarkers(prisma, session.ownerId, session.id, null, null),
    readCrossingBatchMarkers(prisma, session.ownerId, session.id, projectId),
    readScheduleCardMarkers(prisma, session.ownerId, session.id, null, null),
    readScheduleRecordMarkers(prisma, session.ownerId, session.id, null, null),
    readScheduleRunReportMarker(prisma, session),
  ]);

  const raw: RawTimelineMarker[] = [
    ...criteriaReceipts,
    ...evidenceReceipts,
    ...(acceptanceConfirmation ? [acceptanceConfirmation] : []),
    ...ownerDecisions,
    ...reviewerReturns,
    ...mergedPromotions,
    ...(blockedPromotion ? [blockedPromotion] : []),
    ...closedQuestions,
    ...projectRulings,
    ...(project && project.status === 'DONE' && project.doneBy === 'OWNER' && project.doneAt
      ? [projectDoneMarker(project.id, project.doneAt)]
      : []),
    ...permissionModeChanges,
    ...permissionModeRefusals,
    ...openItems,
    ...ownerRequests,
    ...crossingBatches,
    ...scheduleCards,
    ...scheduleRecords,
    ...(scheduleRunReport ? [scheduleRunReport] : []),
  ];

  return raw.filter((item) => passesCleanStart(item, session.createdAt));
}

function searchableMarkerText(marker: RawTimelineMarker): string {
  const parts: string[] = [];
  if (marker.summary.title) parts.push(marker.summary.title);
  if (marker.summary.detail) parts.push(marker.summary.detail);
  if (marker.kind === 'permission_mode_change') {
    const meta = marker.summary.meta;
    if (typeof meta?.fromMode === 'string' && meta.fromMode) parts.push(`from ${meta.fromMode}`);
    if (typeof meta?.reason === 'string' && meta.reason) parts.push(meta.reason);
  }
  if (marker.summary.outcome) parts.push(marker.summary.outcome);
  return stripEmphasis(parts.join(' — ')).replace(/\s+/g, ' ').trim();
}

function markerMatchesQuery(text: string, norm: NormalizedSearchQuery): boolean {
  const lower = text.toLowerCase();
  if (!norm.byWord) {
    return lower.includes(norm.raw.toLowerCase());
  }
  return norm.terms.every((alts) => alts.some((word) => lower.includes(word.toLowerCase())));
}

function markerSnippet(text: string, norm: NormalizedSearchQuery): string {
  const lower = text.toLowerCase();
  let pos = lower.indexOf(norm.raw.toLowerCase());
  if (pos < 0) pos = lower.indexOf(norm.anchor.toLowerCase());
  if (pos < 0) pos = 0;
  const start = Math.max(0, pos - 60);
  return text.slice(start, start + norm.raw.length + 120).replace(/\s+/g, ' ').trim();
}

/**
 * Filter sanitized timeline markers against a normalized search query (phrase or broadened words)
 * and build a collapsed ±60-char snippet matching `SessionsService.searchEvents`.
 */
export function matchTimelineMarkers(
  markers: readonly RawTimelineMarker[],
  norm: NormalizedSearchQuery,
): MatchedTimelineMarker[] {
  const out: MatchedTimelineMarker[] = [];
  for (const marker of markers) {
    const text = searchableMarkerText(marker);
    if (!text || !markerMatchesQuery(text, norm)) continue;
    out.push({ marker, snippet: markerSnippet(text, norm) });
  }
  return out;
}

/**
 * Resolve one `?around=<markerId>` target strictly within `session` (enforcing tenant isolation and
 * `session.createdAt` clean-start boundaries for historical markers). Returns null when the marker
 * does not exist in this session or is hidden by the clean-start boundary.
 */
export async function resolveTimelineMarkerTarget(
  prisma: PrismaService,
  session: TimelineMarkerSessionContext,
  markerId: string,
): Promise<RawTimelineMarker | null> {
  const parsed = parseTimelineMarkerId(markerId);
  if (!parsed) return null;

  const { kind, refId } = parsed;
  const project = session.coordinatedProject;
  const projectId = project?.id ?? null;

  let found: RawTimelineMarker | null = null;
  switch (kind) {
    case 'criteria_decision_receipt': {
      if (!projectId || !prisma.projectCriteriaDecision?.findFirst) return null;
      const intentId = tryDecodeUuid(refId);
      if (!intentId) return null;
      const row = await prisma.projectCriteriaDecision.findFirst({
        where: { ownerId: session.ownerId, projectId, intentId },
        select: { intentId: true, decision: true, decidedAt: true, note: true },
      });
      if (row) found = criteriaDecisionMarker(row);
      break;
    }
    case 'evidence_decision_receipt': {
      if (!prisma.taskEvidenceDecision?.findFirst) return null;
      const sep = refId.indexOf('@');
      if (sep <= 0 || sep === refId.length - 1) return null;
      const taskId = tryDecodeUuid(refId.slice(0, sep));
      const revRaw = refId.slice(sep + 1);
      if (!taskId || !/^\d+$/.test(revRaw)) return null;
      const row = await prisma.taskEvidenceDecision.findFirst({
        where: {
          ownerId: session.ownerId,
          decidingSessionId: session.id,
          taskId,
          evidence: { revision: BigInt(revRaw) },
        },
        select: {
          id: true,
          taskId: true,
          decision: true,
          decidedAt: true,
          note: true,
          task: { select: { title: true } },
          evidence: { select: { revision: true } },
        },
      });
      if (row) found = evidenceDecisionMarker(row);
      break;
    }
    case 'acceptance_confirmation_receipt': {
      if (!projectId || !prisma.projectStandardSetConfirmation?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const latest = await readAcceptanceConfirmationMarker(prisma, session.ownerId, projectId);
      if (latest && tryDecodeUuid(latest.refId) === id) found = latest;
      break;
    }
    case 'owner_decision_receipt': {
      if (!session.taskId || !prisma.taskOwnerDecision?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.taskOwnerDecision.findFirst({
        where: {
          id,
          ownerId: session.ownerId,
          taskId: session.taskId,
          request: { sessionId: session.id },
        },
        select: { id: true, decision: true, note: true, decidedAt: true, requestId: true },
      });
      if (row) found = ownerDecisionMarker(row);
      break;
    }
    case 'reviewer_return': {
      if (!session.taskId || !prisma.taskOwnerConfirmationRequest?.findFirst) return null;
      const requestId = tryDecodeUuid(refId);
      if (!requestId) return null;
      const row = await prisma.taskOwnerConfirmationRequest.findFirst({
        where: {
          id: requestId,
          ownerId: session.ownerId,
          taskId: session.taskId,
          sessionId: session.id,
          reviews: { some: { records: { some: { kind: 'RETURN' } } } },
        },
        select: {
          id: true,
          requestedAt: true,
          reviews: {
            select: {
              records: {
                where: { kind: 'RETURN' },
                orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
                take: 1,
                select: { recordedAt: true, reason: true },
              },
            },
          },
        },
      });
      if (row) found = reviewerReturnMarker(row);
      break;
    }
    case 'promotion_receipt': {
      if (!projectId || !prisma.projectPromotion?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.projectPromotion.findFirst({
        where: {
          id,
          ownerId: session.ownerId,
          projectId,
          state: 'MERGED',
          mergedSha: { not: null },
          mergedAt: { not: null },
        },
        select: { id: true, upstreamRef: true, mergedSha: true, mergedAt: true, commitsAhead: true, filesChanged: true },
      });
      if (row && row.mergedAt) found = mergedPromotionMarker(row);
      break;
    }
    case 'promotion_blocked': {
      if (!projectId || !prisma.projectPromotion?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const blocked = await readBlockedPromotionMarker(prisma, session.ownerId, projectId);
      if (blocked && tryDecodeUuid(blocked.refId) === id) found = blocked;
      break;
    }
    case 'closed_question': {
      if (!projectId || !prisma.projectOpenItem?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.projectOpenItem.findFirst({
        where: {
          id,
          ownerId: session.ownerId,
          projectId,
          kind: 'COORDINATOR_QUESTION',
          state: 'RESOLVED',
          resolution: { in: ['ANSWERED', 'WITHDRAWN'] },
          resolvedAt: { not: null },
        },
        select: { id: true, title: true, resolution: true, resolvedAt: true, resolutionNote: true, payload: true, answer: true },
      });
      if (row && row.resolvedAt) found = closedQuestionMarker(row);
      break;
    }
    case 'project_ruling': {
      if (!projectId || !prisma.projectRuling?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.projectRuling.findFirst({
        where: { id, ownerId: session.ownerId, projectId },
        select: { id: true, ruling: true, quote: true, sourceKind: true, supersededById: true, createdAt: true },
      });
      if (row) found = projectRulingMarker(row);
      break;
    }
    case 'project_done_receipt': {
      if (!project || project.status !== 'DONE' || project.doneBy !== 'OWNER' || !project.doneAt) return null;
      const id = tryDecodeUuid(refId);
      if (!id || id !== project.id) return null;
      found = projectDoneMarker(project.id, project.doneAt);
      break;
    }
    case 'permission_mode_change': {
      if (!prisma.sessionPermissionModeChange?.findFirst || !/^\d+$/.test(refId)) return null;
      const row = await prisma.sessionPermissionModeChange.findFirst({
        where: { sessionId: session.id, seq: BigInt(refId) },
        select: {
          seq: true,
          fromMode: true,
          toMode: true,
          cause: true,
          client: true,
          requestedMode: true,
          reason: true,
          createdAt: true,
        },
      });
      if (row) found = permissionModeChangeMarker(row);
      break;
    }
    case 'permission_mode_refusal': {
      if (!/^\d+$/.test(refId)) return null;
      const seq = Number(refId);
      if (!Number.isSafeInteger(seq) || seq < 0) return null;
      const [row] = await prisma.$queryRaw<Array<{ seq: number; payload: unknown; createdAt: Date }>>`
        SELECT seq, payload, created_at AS "createdAt"
        FROM run_event
        WHERE session_id = ${session.id}::uuid
          AND seq = ${seq}
          AND type = 'system'
          AND payload->>'subtype' = ${PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE}
        LIMIT 1
      `;
      if (row) {
        const [marker] = refusalMarkersFromEvents([{ seq: row.seq, type: 'system', payload: row.payload, ts: row.createdAt }]);
        found = marker ?? null;
      }
      break;
    }
    case 'open_item': {
      if (!projectId || !prisma.projectOpenItem?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.projectOpenItem.findFirst({
        where: {
          id,
          ownerId: session.ownerId,
          projectId,
          assignee: 'OWNER',
          kind: { notIn: [...EXCLUDED_OPEN_ITEM_KINDS] },
        },
        select: {
          id: true,
          kind: true,
          title: true,
          state: true,
          assignee: true,
          resolution: true,
          waitingSince: true,
          escalatedAt: true,
          workSessionOfferedAt: true,
          workSessionReturnedAt: true,
        },
      });
      if (row && !isHeldByWorkSession(row)) found = openItemMarker(row);
      break;
    }
    case 'owner_request': {
      if (!prisma.ownerRequest?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.ownerRequest.findFirst({
        where: { id, ownerId: session.ownerId, askedBySessionId: session.id },
        select: { id: true, kind: true, state: true, title: true, createdAt: true },
      });
      if (row) found = ownerRequestMarker(row);
      break;
    }
    case 'crossing_batch': {
      if (!refId.startsWith('crossing-batch-')) return null;
      const firstId = tryDecodeUuid(refId.slice('crossing-batch-'.length));
      if (!firstId) return null;
      const normalizedRefId = `crossing-batch-${uuidToBase62(firstId)}`;
      const batches = await readCrossingBatchMarkers(prisma, session.ownerId, session.id, projectId);
      found = batches.find((batch) => batch.refId === normalizedRefId) ?? null;
      break;
    }
    case 'schedule_card': {
      if (!prisma.scheduleChangeRequest?.findFirst) return null;
      const id = tryDecodeUuid(refId);
      if (!id) return null;
      const row = await prisma.scheduleChangeRequest.findFirst({
        where: { id, ownerId: session.ownerId, askedBySessionId: session.id },
        select: { id: true, kind: true, state: true, createdAt: true, proposed: true, schedule: { select: { title: true } } },
      });
      if (row) found = scheduleCardMarker(row);
      break;
    }
    case 'schedule_record': {
      if (!prisma.scheduleRevision?.findFirst) return null;
      const sep = refId.indexOf(':');
      if (sep <= 0 || sep === refId.length - 1) return null;
      const scheduleId = tryDecodeUuid(refId.slice(0, sep));
      const revRaw = refId.slice(sep + 1);
      if (!scheduleId || !/^\d+$/.test(revRaw)) return null;
      const row = await prisma.scheduleRevision.findFirst({
        where: {
          sessionId: session.id,
          scheduleId,
          revision: Number(revRaw),
          schedule: { ownerId: session.ownerId },
        },
        select: { scheduleId: true, revision: true, changedBy: true, createdAt: true, schedule: { select: { title: true } } },
      });
      if (row) found = scheduleRecordMarker(row);
      break;
    }
    case 'schedule_run_report': {
      const id = tryDecodeUuid(refId);
      if (!id || session.scheduleRunId !== id) return null;
      const report = await readScheduleRunReportMarker(prisma, session);
      if (report) found = report;
      break;
    }
  }

  if (!found || !passesCleanStart(found, session.createdAt)) return null;
  return found;
}

function tryDecodeUuid(value: string): string | null {
  try {
    return toUuid(value);
  } catch {
    return null;
  }
}

function isHeldByWorkSession(row: {
  state: string;
  workSessionOfferedAt: Date | null;
  workSessionReturnedAt: Date | null;
}): boolean {
  return row.state === 'OPEN' && row.workSessionOfferedAt !== null && row.workSessionReturnedAt === null;
}

// ── Source readers ──────────────────────────────────────────────────────────────────────────────

function criteriaDecisionMarker(row: {
  intentId: string;
  decision: string;
  decidedAt: Date;
  note: string | null;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.intentId);
  const detail = cleanText(row.note);
  return {
    id: timelineMarkerId('criteria_decision_receipt', refId),
    kind: 'criteria_decision_receipt',
    refId,
    at: row.decidedAt,
    historical: true,
    summary: {
      title: row.decision === 'APPROVE' ? 'Criteria proposal approved' : 'Criteria proposal rejected',
      outcome: row.decision,
      ...(detail ? { detail } : {}),
    },
  };
}

async function readCriteriaDecisionMarkers(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!projectId || !prisma.projectCriteriaDecision?.findMany) return [];
  const rows = await prisma.projectCriteriaDecision.findMany({
    where: {
      ownerId,
      projectId,
      ...(dateRangeFilter(gte, lt) ? { decidedAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ decidedAt: 'asc' }, { intentId: 'asc' }],
    select: { intentId: true, decision: true, decidedAt: true, note: true },
  });
  return rows.map(criteriaDecisionMarker);
}

function evidenceDecisionMarker(row: {
  id: string;
  taskId: string;
  decision: string;
  decidedAt: Date;
  note: string | null;
  task: { title: string } | null;
  evidence: { revision: bigint };
}): RawTimelineMarker {
  const taskPublicId = uuidToBase62(row.taskId);
  const revision = row.evidence.revision.toString();
  const refId = `${taskPublicId}@${revision}`;
  const taskTitle = cleanText(row.task?.title, 120);
  const detail = cleanText(row.note);
  return {
    id: timelineMarkerId('evidence_decision_receipt', refId),
    kind: 'evidence_decision_receipt',
    refId,
    at: row.decidedAt,
    historical: true,
    summary: {
      title: taskTitle ? `Evidence ${decisionVerb(row.decision)}: ${taskTitle}` : `Evidence ${decisionVerb(row.decision)}`,
      outcome: row.decision,
      ...(detail ? { detail } : {}),
      meta: {
        taskId: taskPublicId,
        evidenceRevision: revision,
      },
    },
  };
}

async function readEvidenceDecisionMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!prisma.taskEvidenceDecision?.findMany) return [];
  const rows = await prisma.taskEvidenceDecision.findMany({
    where: {
      ownerId,
      decidingSessionId: sessionId,
      ...(dateRangeFilter(gte, lt) ? { decidedAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      taskId: true,
      decision: true,
      decidedAt: true,
      note: true,
      task: { select: { title: true } },
      evidence: { select: { revision: true } },
    },
  });
  return rows.map(evidenceDecisionMarker);
}

async function readAcceptanceConfirmationMarker(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
): Promise<RawTimelineMarker | null> {
  if (!projectId || !prisma.projectStandardSetConfirmation?.findFirst) return null;
  const row = await prisma.projectStandardSetConfirmation.findFirst({
    where: { ownerId, projectId },
    orderBy: [{ confirmedAt: 'desc' }, { id: 'desc' }],
    select: { id: true, confirmedAt: true, startedWith: true },
  });
  if (!row) return null;
  const refId = uuidToBase62(row.id);
  const started = Boolean(row.startedWith);
  return {
    id: timelineMarkerId('acceptance_confirmation_receipt', refId),
    kind: 'acceptance_confirmation_receipt',
    refId,
    at: row.confirmedAt,
    historical: true,
    summary: {
      title: started ? 'Project started' : 'Acceptance criteria confirmed',
      outcome: started ? 'STARTED' : 'CONFIRMED',
      meta: {
        confirmedAt: row.confirmedAt.toISOString(),
        started,
      },
    },
  };
}

function ownerDecisionMarker(row: {
  id: string;
  decision: string;
  note: string | null;
  decidedAt: Date;
  requestId: string | null;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const detail = cleanText(row.note);
  return {
    id: timelineMarkerId('owner_decision_receipt', refId),
    kind: 'owner_decision_receipt',
    refId,
    at: row.decidedAt,
    historical: true,
    summary: {
      title: row.decision === 'CONFIRM' ? 'Owner confirmed task' : 'Owner sent task back',
      outcome: row.decision,
      ...(detail ? { detail } : {}),
      ...(row.requestId ? { meta: { requestId: uuidToBase62(row.requestId) } } : {}),
    },
  };
}

async function readOwnerDecisionMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  taskId: string | null,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!taskId || !prisma.taskOwnerDecision?.findMany) return [];
  const rows = await prisma.taskOwnerDecision.findMany({
    where: {
      ownerId,
      taskId,
      request: { sessionId },
      ...(dateRangeFilter(gte, lt) ? { decidedAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ decidedAt: 'asc' }, { id: 'asc' }],
    select: { id: true, decision: true, note: true, decidedAt: true, requestId: true },
  });
  return rows.map(ownerDecisionMarker);
}

function reviewerReturnMarker(row: {
  id: string;
  requestedAt: Date;
  reviews: Array<{ records: Array<{ recordedAt: Date; reason: string | null }> }>;
}): RawTimelineMarker {
  const returned = row.reviews[0]?.records[0] ?? null;
  const refId = uuidToBase62(row.id);
  const detail = cleanText(returned?.reason);
  return {
    id: timelineMarkerId('reviewer_return', refId),
    kind: 'reviewer_return',
    refId,
    at: returned?.recordedAt ?? row.requestedAt,
    historical: true,
    summary: {
      title: 'Report sent back by reviewer',
      outcome: 'RETURNED',
      ...(detail ? { detail } : {}),
    },
  };
}

async function readReviewerReturnMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  taskId: string | null,
): Promise<RawTimelineMarker[]> {
  if (!taskId || !prisma.taskOwnerConfirmationRequest?.findMany) return [];
  const rows = await prisma.taskOwnerConfirmationRequest.findMany({
    where: {
      ownerId,
      taskId,
      sessionId,
      reviews: { some: { records: { some: { kind: 'RETURN' } } } },
    },
    orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      requestedAt: true,
      reviews: {
        select: {
          records: {
            where: { kind: 'RETURN' },
            orderBy: [{ recordedAt: 'desc' }, { id: 'desc' }],
            take: 1,
            select: { recordedAt: true, reason: true },
          },
        },
      },
    },
  });
  return rows.map(reviewerReturnMarker);
}

function mergedPromotionMarker(row: {
  id: string;
  upstreamRef: string;
  mergedSha: string | null;
  mergedAt: Date | null;
  commitsAhead: number | null;
  filesChanged: number | null;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const branch = shortRef(row.upstreamRef);
  return {
    id: timelineMarkerId('promotion_receipt', refId),
    kind: 'promotion_receipt',
    refId,
    at: row.mergedAt!,
    historical: true,
    summary: {
      title: `Merged into ${branch}`,
      outcome: 'MERGED',
      ...(row.mergedSha ? { detail: row.mergedSha.slice(0, 7) } : {}),
      meta: {
        upstreamRef: branch,
        ...(row.commitsAhead != null ? { commitsAhead: row.commitsAhead } : {}),
        ...(row.filesChanged != null ? { filesChanged: row.filesChanged } : {}),
      },
    },
  };
}

async function readMergedPromotionMarkers(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!projectId || !prisma.projectPromotion?.findMany) return [];
  const rows = await prisma.projectPromotion.findMany({
    where: {
      ownerId,
      projectId,
      state: 'MERGED',
      mergedSha: { not: null },
      mergedAt: dateRangeFilter(gte, lt, true) as Prisma.DateTimeNullableFilter,
    },
    orderBy: [{ mergedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      upstreamRef: true,
      mergedSha: true,
      mergedAt: true,
      commitsAhead: true,
      filesChanged: true,
    },
  });
  return rows.filter((row) => row.mergedAt !== null).map(mergedPromotionMarker);
}

async function readBlockedPromotionMarker(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
): Promise<RawTimelineMarker | null> {
  if (!projectId || !prisma.projectPromotion?.findFirst) return null;
  const select = { id: true, state: true, upstreamRef: true, blockedReason: true, decidedAt: true } as const;
  const live = await prisma.projectPromotion.findFirst({
    where: { projectId, ownerId, state: { in: [...LIVE_PROMOTION_STATES] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select,
  });
  const current = live ?? await prisma.projectPromotion.findFirst({
    where: { projectId, ownerId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select,
  });
  if (!current || current.state !== 'BLOCKED' || !current.decidedAt) return null;
  const refId = uuidToBase62(current.id);
  const branch = shortRef(current.upstreamRef);
  return {
    id: timelineMarkerId('promotion_blocked', refId),
    kind: 'promotion_blocked',
    refId,
    at: current.decidedAt,
    historical: true,
    summary: {
      title: `Merge to ${branch} blocked`,
      outcome: 'BLOCKED',
      ...(current.blockedReason ? { detail: current.blockedReason } : {}),
      meta: {
        upstreamRef: branch,
        ...(current.blockedReason ? { blockedReason: current.blockedReason } : {}),
      },
    },
  };
}

function closedQuestionMarker(row: {
  id: string;
  title: string;
  resolution: string | null;
  resolvedAt: Date | null;
  resolutionNote: string | null;
  payload: unknown;
  answer: unknown;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const detail = questionDetailOf(row);
  return {
    id: timelineMarkerId('closed_question', refId),
    kind: 'closed_question',
    refId,
    at: row.resolvedAt!,
    historical: true,
    summary: {
      title: questionTitleOf(row),
      outcome: row.resolution ?? 'RESOLVED',
      ...(detail ? { detail } : {}),
    },
  };
}

async function readClosedQuestionMarkers(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!projectId || !prisma.projectOpenItem?.findMany) return [];
  const rows = await prisma.projectOpenItem.findMany({
    where: {
      ownerId,
      projectId,
      kind: 'COORDINATOR_QUESTION',
      state: 'RESOLVED',
      resolution: { in: ['ANSWERED', 'WITHDRAWN'] },
      resolvedAt: dateRangeFilter(gte, lt, true) as Prisma.DateTimeNullableFilter,
    },
    orderBy: [{ resolvedAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      title: true,
      resolution: true,
      resolvedAt: true,
      resolutionNote: true,
      payload: true,
      answer: true,
    },
  });
  return rows.filter((row) => row.resolvedAt !== null).map(closedQuestionMarker);
}

function projectRulingMarker(row: {
  id: string;
  ruling: string;
  quote: string;
  sourceKind: string;
  supersededById: string | null;
  createdAt: Date;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const detail = cleanText(row.quote);
  return {
    id: timelineMarkerId('project_ruling', refId),
    kind: 'project_ruling',
    refId,
    at: row.createdAt,
    historical: true,
    summary: {
      title: cleanText(row.ruling) ?? 'Owner ruling',
      outcome: row.supersededById ? 'SUPERSEDED' : 'LIVE',
      ...(detail ? { detail } : {}),
      meta: {
        sourceKind: row.sourceKind,
      },
    },
  };
}

async function readProjectRulingMarkers(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!projectId || !prisma.projectRuling?.findMany) return [];
  const rows = await prisma.projectRuling.findMany({
    where: {
      ownerId,
      projectId,
      ...(dateRangeFilter(gte, lt) ? { createdAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      ruling: true,
      quote: true,
      sourceKind: true,
      supersededById: true,
      createdAt: true,
    },
  });
  return rows.map(projectRulingMarker);
}

async function readPermissionModeRefusalMarkers(
  prisma: PrismaService,
  sessionId: string,
): Promise<RawTimelineMarker[]> {
  if (!prisma.runEvent?.findMany) return [];
  const rows = await prisma.runEvent.findMany({
    where: {
      sessionId,
      type: 'system',
      payload: { path: ['subtype'], equals: PERMISSION_MODE_CORRECTION_FAILED_EVENT_SUBTYPE },
    },
    orderBy: [{ seq: 'asc' }],
    select: { seq: true, type: true, payload: true, createdAt: true },
  });
  return refusalMarkersFromEvents(
    rows.map((row) => ({ seq: row.seq, type: row.type, payload: row.payload, ts: row.createdAt })),
  );
}

function projectDoneMarker(projectId: string, doneAt: Date): RawTimelineMarker {
  const refId = uuidToBase62(projectId);
  return {
    id: timelineMarkerId('project_done_receipt', refId),
    kind: 'project_done_receipt',
    refId,
    at: doneAt,
    historical: true,
    summary: {
      title: 'Project marked done',
      outcome: 'DONE',
    },
  };
}

function permissionModeChangeMarker(row: {
  seq: bigint;
  fromMode: string | null;
  toMode: string;
  cause: string;
  client: string | null;
  requestedMode: string | null;
  reason: string | null;
  createdAt: Date;
}): RawTimelineMarker {
  const refId = row.seq.toString();
  return {
    id: timelineMarkerId('permission_mode_change', refId),
    kind: 'permission_mode_change',
    refId,
    at: row.createdAt,
    historical: false,
    summary: {
      title: `Permission mode changed to ${row.toMode}`,
      outcome: row.toMode,
      meta: {
        seq: Number(row.seq),
        fromMode: row.fromMode,
        toMode: row.toMode,
        cause: row.cause,
        client: row.client,
        requestedMode: row.requestedMode,
        reason: row.reason,
      },
    },
  };
}

async function readPermissionModeChangeMarkers(
  prisma: PrismaService,
  sessionId: string,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!prisma.sessionPermissionModeChange?.findMany) return [];
  const rows = await prisma.sessionPermissionModeChange.findMany({
    where: {
      sessionId,
      ...(dateRangeFilter(gte, lt) ? { createdAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ seq: 'asc' }],
    select: {
      seq: true,
      fromMode: true,
      toMode: true,
      cause: true,
      client: true,
      requestedMode: true,
      reason: true,
      createdAt: true,
    },
  });
  return rows.map(permissionModeChangeMarker);
}

function openItemMarker(row: {
  id: string;
  kind: string;
  title: string;
  state: string;
  assignee: string;
  resolution: string | null;
  waitingSince: Date;
  escalatedAt: Date | null;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const live = row.state === 'OPEN';
  return {
    id: timelineMarkerId('open_item', refId),
    kind: 'open_item',
    refId,
    at: row.escalatedAt ?? row.waitingSince,
    historical: !live,
    summary: {
      title: cleanText(row.title) ?? 'Project exception',
      outcome: row.resolution ?? row.state,
      live,
      meta: {
        itemKind: row.kind,
        state: row.state,
        assignee: row.assignee,
      },
    },
  };
}

async function readOpenItemMarkers(
  prisma: PrismaService,
  ownerId: string,
  projectId: string | null,
): Promise<RawTimelineMarker[]> {
  if (!projectId || !prisma.projectOpenItem?.findMany) return [];
  const rows = await prisma.projectOpenItem.findMany({
    where: {
      ownerId,
      projectId,
      assignee: 'OWNER',
      kind: { notIn: [...EXCLUDED_OPEN_ITEM_KINDS] },
      OR: [
        { state: 'OPEN' },
        { state: 'RESOLVED', resolution: 'HANDLED' },
        { state: 'SUPERSEDED', resolution: 'RETRIED' },
      ],
    },
    orderBy: [{ waitingSince: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      kind: true,
      title: true,
      state: true,
      assignee: true,
      resolution: true,
      waitingSince: true,
      escalatedAt: true,
      workSessionOfferedAt: true,
      workSessionReturnedAt: true,
    },
  });
  return rows.filter((row) => !isHeldByWorkSession(row)).map(openItemMarker);
}

function ownerRequestMarker(row: {
  id: string;
  kind: string;
  state: string;
  title: string;
  createdAt: Date;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const live = row.state === 'PENDING';
  return {
    id: timelineMarkerId('owner_request', refId),
    kind: 'owner_request',
    refId,
    at: row.createdAt,
    historical: false,
    summary: {
      title: cleanText(row.title) ?? 'Owner request',
      outcome: row.state,
      live,
      meta: {
        requestKind: row.kind,
        state: row.state,
      },
    },
  };
}

async function readOwnerRequestMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!prisma.ownerRequest?.findMany) return [];
  const rows = await prisma.ownerRequest.findMany({
    where: {
      ownerId,
      askedBySessionId: sessionId,
      ...(dateRangeFilter(gte, lt) ? { createdAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    // Deliberately excludes secretSpec/secretGrants/payload: never expose owner secret metadata.
    select: {
      id: true,
      kind: true,
      state: true,
      title: true,
      createdAt: true,
    },
  });
  return rows.map(ownerRequestMarker);
}

async function readCrossingBatchMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  projectId: string | null,
): Promise<RawTimelineMarker[]> {
  if (!prisma.projectHandoffApproval?.findMany) return [];
  // Deliberately excludes `crossingKey` and `payloadDigest`.
  const select = {
    id: true,
    kind: true,
    state: true,
    fromProjectId: true,
    toProjectId: true,
    requestedBySessionId: true,
    requestedAt: true,
    decidedAt: true,
    title: true,
    fromProject: { select: { title: true } },
    toProject: { select: { title: true } },
  } as const;

  const [projectCrossings, moveRows] = await Promise.all([
    projectId
      ? prisma.projectHandoffApproval.findMany({
          where: { ownerId, kind: { not: 'MOVE_TASK' }, toProjectId: projectId },
          orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
          select,
        })
      : Promise.resolve([]),
    prisma.projectHandoffApproval.findMany({
      where: {
        ownerId,
        kind: 'MOVE_TASK',
        OR: [
          { requestedBySessionId: sessionId },
          ...(projectId ? [{ toProjectId: projectId }, { toProjectId: null, fromProjectId: projectId }] : []),
        ],
      },
      orderBy: [{ requestedAt: 'asc' }, { id: 'asc' }],
      select,
    }),
  ]);

  return buildCrossingBatchMarkers(projectCrossings, moveRows, projectId);
}

function scheduleCardMarker(row: {
  id: string;
  kind: string;
  state: string;
  createdAt: Date;
  proposed: unknown;
  schedule: { title: string } | null;
}): RawTimelineMarker {
  const refId = uuidToBase62(row.id);
  const live = row.state === 'PENDING';
  const proposedTitle = cleanText((row.proposed as { title?: unknown } | null)?.title, 120);
  const title = cleanText(row.schedule?.title, 120) ?? proposedTitle;
  return {
    id: timelineMarkerId('schedule_card', refId),
    kind: 'schedule_card',
    refId,
    at: row.createdAt,
    historical: false,
    summary: {
      title: title ? `Schedule request: ${title}` : 'Schedule change request',
      outcome: row.state,
      live,
      meta: {
        requestKind: row.kind,
        state: row.state,
      },
    },
  };
}

async function readScheduleCardMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!prisma.scheduleChangeRequest?.findMany) return [];
  const rows = await prisma.scheduleChangeRequest.findMany({
    where: {
      ownerId,
      askedBySessionId: sessionId,
      ...(dateRangeFilter(gte, lt) ? { createdAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      id: true,
      kind: true,
      state: true,
      createdAt: true,
      proposed: true,
      schedule: { select: { title: true } },
    },
  });
  return rows.map(scheduleCardMarker);
}

function scheduleRecordMarker(row: {
  scheduleId: string;
  revision: number;
  changedBy: string;
  createdAt: Date;
  schedule: { title: string };
}): RawTimelineMarker {
  const schedulePublicId = uuidToBase62(row.scheduleId);
  const refId = `${schedulePublicId}:${row.revision}`;
  const scheduleTitle = cleanText(row.schedule.title, 120) ?? 'Schedule';
  return {
    id: timelineMarkerId('schedule_record', refId),
    kind: 'schedule_record',
    refId,
    at: row.createdAt,
    historical: false,
    summary: {
      title: `Schedule updated: ${scheduleTitle}`,
      outcome: 'RECORDED',
      meta: {
        scheduleId: schedulePublicId,
        revision: row.revision,
        changedBy: row.changedBy,
      },
    },
  };
}

async function readScheduleRecordMarkers(
  prisma: PrismaService,
  ownerId: string,
  sessionId: string,
  gte: Date | null,
  lt: Date | null,
): Promise<RawTimelineMarker[]> {
  if (!prisma.scheduleRevision?.findMany) return [];
  const rows = await prisma.scheduleRevision.findMany({
    where: {
      sessionId,
      schedule: { ownerId },
      ...(dateRangeFilter(gte, lt) ? { createdAt: dateRangeFilter(gte, lt) as Prisma.DateTimeFilter } : {}),
    },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    select: {
      scheduleId: true,
      revision: true,
      changedBy: true,
      createdAt: true,
      schedule: { select: { title: true } },
    },
  });
  return rows.map(scheduleRecordMarker);
}

async function readScheduleRunReportMarker(
  prisma: PrismaService,
  session: TimelineMarkerSessionContext,
): Promise<RawTimelineMarker | null> {
  if (session.runSource !== 'SCHEDULE' || !session.scheduleRunId || !prisma.scheduleRun?.findFirst) return null;
  const run = await prisma.scheduleRun.findFirst({
    where: { id: session.scheduleRunId, schedule: { ownerId: session.ownerId } },
    select: {
      id: true,
      state: true,
      endedAt: true,
      summary: true,
      schedule: { select: { title: true } },
    },
  });
  if (!run || !run.endedAt || !ENDED_SCHEDULE_RUN_STATES.has(run.state)) return null;
  const refId = uuidToBase62(run.id);
  const scheduleTitle = cleanText(run.schedule.title, 120) ?? 'Scheduled run';
  const detail = cleanText(run.summary);
  return {
    id: timelineMarkerId('schedule_run_report', refId),
    kind: 'schedule_run_report',
    refId,
    at: run.endedAt,
    historical: false,
    summary: {
      title: `Scheduled run ${run.state.toLowerCase().replace(/_/g, ' ')}: ${scheduleTitle}`,
      outcome: run.state,
      ...(detail ? { detail } : {}),
    },
  };
}
