import { Prisma } from '@prisma/client';
import {
  type TimelineMarker,
  type TimelineMarkerKind,
  type TimelineMarkerPlacement,
  parseTimelineMarkerId,
} from '@orbit/shared';
import { replayableEventSql } from '../common/system-noise';
import { toolCallSeqSql } from '../common/run-event-tool-calls';
import { truncatePayload } from './truncate-payload';

/**
 * Reading a transcript from the middle: the page around one record, and the pages either side of it.
 *
 * The transcript is read tail-first (`GET /sessions/:id/events/page?tail=N`), so a record from early
 * in a long session is dozens of pages from where the session opens. A link that names one record —
 * a wiki footnote's location link (criterion 10 v2) — needs the page that record sits in, directly,
 * and a way to page out from it in both directions until the reader meets the tail they stream live.
 */

/** A run_event row as the page queries select it. */
export interface PageRow {
  seq: number;
  type: string;
  payload: unknown;
  turnId: string | null;
  createdAt: Date;
}

/** One event of a page, as every page read answers it. */
export interface PageEvent {
  seq: number;
  type: string;
  payload: unknown;
  turnId: string | null;
  ts: Date;
  truncated?: true;
}

/** A row as a page carries it: `maxPayload` clips bulky tool bodies to a preview (truncate-payload). */
export function toPageEvent(row: PageRow, maxPayload: number | undefined): PageEvent {
  const cut = maxPayload
    ? truncatePayload(row.type, row.payload, maxPayload)
    : { payload: row.payload, truncated: false };
  return {
    seq: row.seq,
    type: row.type,
    payload: cut.payload,
    turnId: row.turnId ?? null,
    ts: row.createdAt,
    ...(cut.truncated ? { truncated: true as const } : {}),
  };
}

/**
 * A page read from the middle of a transcript (`around=` or `after=`): the events, seq ascending, and a
 * cursor each way. `before` is what to pass as `before=` for the page older than this one and `after`
 * what to pass as `after=` for the page newer; null when that direction has nothing more. `hasMore`
 * keeps the meaning it has on every page — older events remain — so it is `before !== null`.
 */
export interface TranscriptPage {
  events: PageEvent[];
  markers: TimelineMarker[];
  hasMore: boolean;
  before: number | null;
  after: number | null;
}

/** The records a link can name inside a transcript: first-hand records plus server timeline markers/timestamps. */
export type TranscriptRecordKind = 'turn' | 'event' | 'tool_call' | 'marker' | 'timestamp';

/** The record or timeline target a page was read around, and where it sits in the transcript. */
export interface TranscriptAnchor {
  kind: TranscriptRecordKind;
  id: string;
  seq: number | null;
  afterSeq?: TimelineMarkerPlacement;
  at?: string;
}

/**
 * What an engine's tool_use id is spelled with: on production (2026-12-01) `toolu_…`, `call_…`, `exec-<uuid>`,
 * `bgj_…`, and the same prefixed with a run id and `:`. Letters, digits, `_`, `-`, `.` and `:`.
 */
export const TOOL_USE_ID_RE = /^[A-Za-z0-9_.:-]{1,200}$/;

/**
 * What `?around=` accepts when the value is not a public id / UUID:
 * - tool_use ids (`toolu_...`, `call_...`, `exec-<uuid>`, `bgj_...`)
 * - ISO 8601 timestamps (`2026-12-22T02:15:35.574Z`, `2026-12-22T02:15:35+08:00`)
 * - TimelineMarker ids (`<kind>:<refId>`, including `@` for `<taskId>@<rev>` and `:` for `<scheduleId>:<rev>`).
 */
export const AROUND_VALUE_RE = /^[A-Za-z0-9_.:@+-]{1,200}$/;

export const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type AroundTarget =
  | { kind: 'uuid'; id: string }
  | { kind: 'timestamp'; at: Date; raw: string }
  | { kind: 'marker'; markerId: string; markerKind: TimelineMarkerKind; refId: string }
  | { kind: 'tool_use'; toolUseId: string };

/** Classify an `?around=` query value after `PublicIdPipe.orMatching(AROUND_VALUE_RE)`. */
export function parseAroundTarget(value: string): AroundTarget {
  if (UUID_RE.test(value)) {
    return { kind: 'uuid', id: value };
  }
  if (ISO_TIMESTAMP_RE.test(value)) {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) {
      return { kind: 'timestamp', at: parsed, raw: value };
    }
  }
  const marker = parseTimelineMarkerId(value);
  if (marker) {
    return { kind: 'marker', markerId: value, markerKind: marker.kind, refId: marker.refId };
  }
  return { kind: 'tool_use', toolUseId: value };
}

/**
 * What an `around=` value names, once the pipe has resolved it: a turn or an event by its id (a UUID), or a tool call
 * by the runtime's tool_use id (anything else).
 *
 * A tool call is named by its tool_use id because that is what `run_event` holds of it. The `tool_call` table's own
 * row id no longer names anything (owner decision, 2026-12-01, project "Remove the tool_call table"): a link shared
 * with one is read as a turn or an event, and answers 404 as a record the session does not have. A tool_use id of
 * letters and digits alone would decode as a public id and be read as one; no engine's ids were seen so on production.
 */
export function transcriptRecordOf(value: string): { id: string | null; toolUseId: string | null } {
  return UUID_RE.test(value) ? { id: value, toolUseId: null } : { id: null, toolUseId: value };
}

/**
 * The seq a record sits at in its session's transcript, or no row when it is not this session's.
 *
 * One query answers all three kinds — a record id is a UUIDv7 and names exactly one row of one table,
 * and a tool_use id names a call of the session — and every branch is keyed by the session as well,
 * so a record of another session (and so of another owner) resolves to nothing:
 *
 *   - an event is its own row;
 *   - a turn is its `user` event — the message as it entered the transcript — or, for a turn whose
 *     echo never arrived, the first event the turn produced;
 *   - a tool call is its `tool_use` event — or its result, for a call whose use is not in the stream
 *     (common/run-event-tool-calls.ts, `toolCallSeqSql`).
 *
 * A turn the transcript shows nothing of resolves with a null seq: the record is real but has nowhere
 * to be scrolled to, and the caller answers it as the absent record it is to a reader. A tool_use id
 * the session has no event of resolves to no row.
 */
export function transcriptAnchorSql(sessionId: string, record: { id: string | null; toolUseId: string | null }): Prisma.Sql {
  const branches: Prisma.Sql[] = [];
  if (record.id !== null) {
    branches.push(Prisma.sql`
    SELECT 'event' AS "kind", e.seq AS "seq"
      FROM run_event e
     WHERE e.id = ${record.id}::uuid AND e.session_id = ${sessionId}::uuid`);
    branches.push(Prisma.sql`
    SELECT 'turn' AS "kind", (
             SELECT e.seq
               FROM run_event e
              WHERE e.session_id = ${sessionId}::uuid
                AND e.turn_id = t.id
                AND ${replayableEventSql}
              ORDER BY (e.type = 'user') DESC, e.seq ASC
              LIMIT 1
           ) AS "seq"
      FROM conversation_turn t
     WHERE t.id = ${record.id}::uuid AND t.session_id = ${sessionId}::uuid`);
  }
  if (record.toolUseId !== null) {
    branches.push(Prisma.sql`
    SELECT 'tool_call' AS "kind", c.seq AS "seq"
      FROM (SELECT ${toolCallSeqSql(Prisma.sql`${sessionId}::uuid`, Prisma.sql`${record.toolUseId}`)} AS seq) c
     WHERE c.seq IS NOT NULL`);
  }
  return Prisma.join(branches, ' UNION ALL ');
}

/**
 * The page around an anchor, cut from the rows either side of it: `older` newest-first (seq below
 * the anchor), `newer` oldest-first (the anchor's own seq and above), each read one row past `take`.
 *
 * Half the page goes to each side, and a side that runs out hands its room to the other — so a record
 * near either end of the session still comes back in a full page rather than half of one. A side's
 * cursor is set exactly when rows remain past what the page kept.
 */
export function pageAround<T extends { seq: number }>(
  older: readonly T[],
  newer: readonly T[],
  take: number,
): { events: T[]; before: number | null; after: number | null; nextAfter: T | null } {
  let olderKept = Math.min(older.length, Math.floor(take / 2));
  const newerKept = Math.min(newer.length, take - olderKept);
  olderKept = Math.min(older.length, take - newerKept);
  const events = [...older.slice(0, olderKept).reverse(), ...newer.slice(0, newerKept)];
  const first = events[0]?.seq ?? null;
  const last = events[events.length - 1]?.seq ?? null;
  return {
    events,
    before: older.length > olderKept ? first : null,
    after: newer.length > newerKept ? last : null,
    nextAfter: newer.length > newerKept ? (newer[newerKept] ?? null) : null,
  };
}
