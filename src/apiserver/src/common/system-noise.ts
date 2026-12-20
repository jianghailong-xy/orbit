import { Prisma } from '@prisma/client';
import { RunEventType } from '@orbit/shared';

/**
 * The two `system` subtypes a bare event is kept for. For a Claude Code `system` message, claude.go
 * copies exactly its subtype, model and sessionId and drops the rest; it adds `compactMetadata` to
 * a compaction boundary and a derived `enginePhase` to a compaction status, and sends
 * task_started / task_progress on as the live-only `task_progress` event instead. So a runtime's
 * progress reports (`thinking_tokens`, `status`, …) come out as bare pings that nothing renders,
 * and those are dropped before they are stored (see `isNoiseSystemEvent`). Codex's `system`
 * events are made by the runner itself, not mapped from Codex messages. A bare `init` or `resumed`
 * is still kept: runtimeInitSessionId reads the runtime's own session id off them, and `resumed`
 * clears the running background/sub-workspace sets.
 */
export const MEANINGFUL_SYSTEM_SUBTYPES: ReadonlySet<string> = new Set(['init', 'resumed']);

/**
 * The three keys a bare progress ping carries — `{model, subtype, sessionId}`, and nothing else.
 * `model` has never once been non-null on one of these and `sessionId` only repeats the runtime
 * id already recorded on the session (from the init/resumed event), so an event holding just
 * these conveys nothing that isn't already known elsewhere.
 */
export const PING_KEYS: ReadonlySet<string> = new Set(['model', 'subtype', 'sessionId']);

/**
 * Is this a progress ping: a `system` event carrying nothing anyone could use? A runtime emits
 * these repeatedly while it works (`thinking_tokens`, `status`, …), and the payload holds only
 * `model` / `subtype` / `sessionId`, with a subtype other than `init` or `resumed`.
 *
 * A ping is not stored. The runner drops it at source (src/runner-go/link_events_kind.go: its fate
 * is `linkDropped`, and it takes no seq), and the server drops it at ingest
 * (runner-api.controller.ts: `const storable = durable.filter((e) => !isNoiseSystemEvent(e))`,
 * since 2026-09-18). The same predicate gates the live broadcast, and `notNoiseSql`, which must
 * select exactly the complement of this function, keeps the pings stored up to then (the newest
 * at 2026-09-18 17:58:14Z) out of the paged and replayed reads.
 *
 * The rule for whoever adds an event producer: `run_event` holds durable events, and a ping is not
 * one. A `system` event that carries only model / subtype / sessionId, with a subtype other than
 * `init` or `resumed`, is a ping and is not stored through the runner's event ingest, so a `system`
 * event that must be stored, or read back later, has to carry a key that says something. The
 * coordinator context boundaries (`compact_boundary`, `compact_summary`, `context_compacted`) are
 * the example: when one arrives bare, the runner adds `provider` to it so that it is stored.
 *
 * Keyed on the payload's SHAPE, not on a list of known-boring subtypes. Codex streams its
 * stderr as `system` events with no subtype at all (codex.go / codex_appserver.go) — "No
 * conversation found with session ID…", "Session ID … is already in use" — which no client
 * renders but which is the only record of why a runtime failed to come up. A subtype blocklist
 * would have swallowed those; requiring "the payload holds nothing but the ping keys" keeps
 * them, and keeps any future system event that carries real content too.
 *
 * Filtering them out of a replay leaves holes in the `seq` the client sees, which is already
 * normal: streaming deltas are broadcast but never persisted, so clients order and dedup by seq
 * without assuming it's gapless.
 */
export function isNoiseSystemEvent(e: { type: string; payload?: unknown }): boolean {
  if (e.type !== RunEventType.SYSTEM) return false;
  const p = e.payload;
  if (!p || typeof p !== 'object') return true; // an empty system event says nothing at all
  const record = p as Record<string, unknown>;
  const subtype = record.subtype;
  if (typeof subtype === 'string' && MEANINGFUL_SYSTEM_SUBTYPES.has(subtype)) return false;
  return Object.keys(record).every((k) => PING_KEYS.has(k));
}

/**
 * The SQL complement of `isNoiseSystemEvent`, for the read paths that page/replay run_event.
 * Applied in the query rather than after it so a `tail=200` page comes back holding 200 events
 * the client can render — filtering in JS would return whatever survived out of 200 rows
 * and make `hasMore` describe the wrong thing.
 *
 * `payload - 'model' - 'subtype' - 'sessionId' = '{}'` is the jsonb spelling of "holds nothing
 * but the ping keys". Kept literally in step with the function above by
 * system-noise-sql-parity.spec.ts, which reads this text apart and holds its two slots to
 * MEANINGFUL_SYSTEM_SUBTYPES and PING_KEYS — those two are exported for that spec and nothing else.
 */
export const notNoiseSql = Prisma.sql`NOT (
  type = 'system'
  AND COALESCE(payload->>'subtype', '') NOT IN ('init', 'resumed')
  AND (payload - 'model' - 'subtype' - 'sessionId') = '{}'::jsonb
)`;

/**
 * The row that holds the seq of an event the runner link refused (runner-api/link-events.ts): stored so the session's
 * events stay numbered without a hole, and never an event anyone reads.
 */
export const TOMBSTONE_EVENT_TYPE = 'tombstone';

/**
 * Event kinds that belong only to a live connection and must never be replayed from `run_event`.
 *
 * Current ingress does not persist these, except the tombstone, which is stored and never replayed.
 * Keep the read fence anyway: a rolling deployment can
 * briefly pair a runner that has learned a new live event with an older API that still treats every
 * unknown kind as durable. That happened for `tool_output`: one session accumulated enough stored
 * snapshots that its newest 200-row page contained no durable event, leaving native clients with no
 * resume cursor and an endless loading row.
 *
 * Parameter values, rather than SQL literals, deliberately make this the single list all historical
 * read paths share. Filtering before ORDER/LIMIT means a page or replay cap counts actual history,
 * not legacy live-only pollution.
 */
export const NON_REPLAYABLE_EVENT_TYPES: readonly string[] = [
  RunEventType.TEXT_DELTA,
  RunEventType.THINKING_DELTA,
  RunEventType.TOOL_OUTPUT,
  RunEventType.APPROVAL_REQUEST,
  RunEventType.APPROVAL_RESOLVED,
  RunEventType.QUEUED_TURNS_CHANGED,
  RunEventType.TRANSLATION,
  RunEventType.BACKGROUND_OUTPUT,
  RunEventType.TASK_PROGRESS,
  RunEventType.RESYNC,
  TOMBSTONE_EVENT_TYPE,
];

/**
 * The durable-event predicate: whether an event may cross a persisted transcript replay/page boundary. One
 * definition, two spellings — `replayableEventSql` for the read paths that filter in the query, and
 * `isReplayableEvent` for the streams that filter event by event (sessions/viewer-stream.ts). Both are built from
 * the same two parts, NON_REPLAYABLE_EVENT_TYPES and the noise test (`notNoiseSql` / `isNoiseSystemEvent`), so a
 * type added to the list leaves both at once. viewer-stream.pg.spec.ts holds the two to the same rows.
 */
export const replayableEventSql = Prisma.sql`
  ${notNoiseSql}
  AND type NOT IN (${Prisma.join(NON_REPLAYABLE_EVENT_TYPES)})
`;

/** `replayableEventSql`, spelled in JS: an event the paged reads would return. */
export function isReplayableEvent(e: { type: string; payload?: unknown }): boolean {
  return !NON_REPLAYABLE_EVENT_TYPES.includes(e.type) && !isNoiseSystemEvent(e);
}
