/**
 * Every tool-call question, answered from `run_event` (project 356v5h8LCV5f0GRibgpOd, "Remove the tool_call table").
 *
 * `tool_call` was a copy: until it stopped, ingest (runner-api.controller.ts, `ingestSteps`) wrote a row for each
 * tool_use event and put each tool_result's outcome on the rows of its call. This module reads the same answer out of
 * the events themselves, so that every reader moved off the table before ingest stopped writing it. It is
 * the one place that spells a tool-call read of `run_event`: a reader calls a function here, or interpolates one of the
 * SQL fragments below, and writes no `payload->>'id'` of its own.
 *
 * HOW A CALL IS PAIRED, AS INGEST PAIRS IT
 * ----------------------------------------
 *   - A call is a `tool_use` event. Its name is `payload.name` ('unknown' when absent), its input `payload.input`, its
 *     tool_use id `payload.id` (none when absent or empty), its turn the event's `turn_id`.
 *   - Its result is a `tool_result` event of the same session whose `payload.toolUseId` is that id. The output is the
 *     result's `payload.content`, the error flag its `payload.isError` read as JavaScript truthiness (ingest's
 *     `!!p.isError`, spelled in SQL by `jsonTruthy`), the finish time the result event's time.
 *   - Of two results of one call, the later one wins: the one with the higher seq. Ingest applies results in the order
 *     it receives them, which is seq order (a session's events are numbered, and a batch is stored in order), so the
 *     row ends with the higher seq's outcome. A result may arrive in a later batch than its call: here both are simply
 *     rows of the session.
 *   - A tool_use with no id has no result: nothing can name it, and the pairing never matches an empty id.
 *
 * WHICH CLOCK REPLACES started_at
 * -------------------------------
 * `startedAt` is the tool_use event's `created_at`, and `finishedAt` the result event's. Ingest wrote both columns of
 * both tables from the same value, `new Date(e.ts)`, the runner's own timestamp of the event: `tool_call.started_at`
 * and the tool_use's `run_event.created_at` are equal on every row, as are `finished_at` and the result's
 * `created_at`. A count over a time window (coordinator convergence, the project fuse's newest call) therefore counts
 * exactly the calls it counted before. `ingested_at` (the database's receive time) is not used: it is a different
 * clock, which would move a call whose batch was delayed (a spool sent after a reconnect) across a window's edge, and
 * it is null on the rows ingested before migration 0201, so a window over it would lose them.
 *
 * WHERE THE ANSWER CAN DIFFER FROM THE tool_call TABLE, AND WHY run_event IS THE RIGHT ONE
 * -----------------------------------------------------------------------------------------
 *   - A batch sent again over HTTPS (before the runner link) inserted its tool_call rows again; `run_event` keeps one
 *     row per seq. Over the link, the only ingest production takes, a batch is stored once per seq, tool calls included.
 *   - A tool_result whose batch arrived before its tool_use's batch found no row to update, and the table lost it; here
 *     it is paired. Ingest's own comment holds that a tool_use is always delivered first.
 *   - `output` limited by size (`{ maxBytes }`) compares the size of the result's whole stored payload, not of its
 *     content alone: a few dozen bytes more, so a reader never gets an output larger than its limit.
 *
 * WHAT A READ COSTS
 * -----------------
 * Each lookup uses an index of migration 1943 (scripts/run-event-tool-call-lookups.sql holds the plans, and
 * run-event-tool-call-indexes.pg.spec.ts pins them), or 0420's `(session_id, type)` for a count. Reading `output` or
 * `isError` reads the result's whole payload, out of TOAST when it is large (a screenshot returned by Read), because
 * jsonb has no partial read: a question that needs only "has the call returned" asks `returnedToolCalls` or
 * `toolCallReturnedSql`, which read no payload at all, and `listToolCalls` with `isError: true` starts from 1947's
 * index of error results (`readErrored`), so it reads the payloads of errors and of nothing else. `countToolCalls` with
 * `isError: false` counts the returned calls less the errored ones, from those two indexes, and the newest call of a
 * session (`newestToolCallEventId`) reads no result.
 *
 * run-event-tool-calls.pg.spec.ts (src/runner-api) seeds calls through the real ingest and holds every answer here to
 * the `tool_call` rows that ingest wrote for them, which the spec now writes itself as ingest did.
 */
import { Prisma } from '@prisma/client';

/** Anything that can run a raw read: the client, or a transaction of it. */
export type ToolCallReader = Pick<Prisma.TransactionClient, '$queryRaw'>;

/** One tool call: its tool_use event and the result it ended with, the answer a `tool_call` row held. */
export interface RunEventToolCall {
  sessionId: string;
  /** The tool_use id the runtime gave it; null for an old runtime's call, which has no result. */
  toolUseId: string | null;
  name: string;
  input: Prisma.JsonValue;
  /** The result's content; null with no result, and when the read did not ask for it. */
  output: Prisma.JsonValue;
  isError: boolean;
  /** The tool_use event's created_at: the runner's timestamp of it, the value tool_call.started_at held. */
  startedAt: Date;
  /** The result event's created_at; null while the call has not returned. */
  finishedAt: Date | null;
  /** The tool_use event's turn. */
  turnId: string | null;
  useEventId: string;
  useSeq: number;
  resultEventId: string | null;
  resultSeq: number | null;
}

/** A call named by its session and tool_use id. */
export interface ToolCallKey {
  sessionId: string;
  toolUseId: string;
}

export interface ToolCallReadOptions {
  /**
   * Read the result's content: true for all of it, `{ maxBytes }` for an output whose stored result is at most that
   * size (null above it). Not read by default: it can be megabytes.
   */
  output?: boolean | { maxBytes: number };
}

export interface ToolCallFilter {
  /** Only calls whose name is one of these. */
  names?: readonly string[];
  /** Only calls whose name is none of these. */
  exceptNames?: readonly string[];
  /** Only calls whose name matches this POSIX regular expression (`~`). */
  nameMatches?: string;
  /** true: only calls that returned an error; false: only calls that returned without one. */
  isError?: boolean;
  /** Only calls started after this time (exclusive). */
  startedAfter?: Date;
  /** Only calls started at or before this time. */
  startedAtOrBefore?: Date;
  /** Only calls whose result's content, as JSON text, contains one of these strings. */
  outputContainsAny?: readonly string[];
  /**
   * Only calls with a result whose stored payload is at most this size: `pg_column_size(tool_call.output) <= n` on
   * the result's whole payload (a few dozen bytes more than its content), so a call kept here is never over the limit.
   */
  outputAtMostBytes?: number;
}

export interface ToolCallListOptions extends ToolCallReadOptions, ToolCallFilter {
  /** Newest first, by start time then seq; oldest first (by seq) otherwise. */
  newestFirst?: boolean;
  limit?: number;
}

/** A key for a call in a Set or a Map: `returnedToolCalls` answers with these. */
export function toolCallKey(sessionId: string, toolUseId: string): string {
  return `${sessionId}:${toolUseId}`;
}

/** JavaScript truthiness of a jsonb value, as ingest's `!!p.isError` reads it; false for SQL NULL (an absent key). */
function jsonTruthy(value: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(CASE jsonb_typeof(${value})
    WHEN 'boolean' THEN (${value})::boolean
    WHEN 'number' THEN (${value})::numeric <> 0
    WHEN 'string' THEN (${value} #>> '{}') <> ''
    WHEN 'object' THEN true
    WHEN 'array' THEN true
    ELSE false END)`;
}

const RESULT_IS_ERROR = jsonTruthy(Prisma.sql`r."payload"->'isError'`);

/** The output column of a read, as `ToolCallReadOptions.output` asks for it. */
function outputColumn(output: ToolCallReadOptions['output']): Prisma.Sql {
  if (output === true) return Prisma.sql`r."payload"->'content'`;
  if (output && typeof output === 'object') {
    return Prisma.sql`CASE WHEN pg_column_size(r."payload") <= ${output.maxBytes}::int THEN r."payload"->'content' END`;
  }
  return Prisma.sql`NULL::jsonb`;
}

/** The conditions of a filter on the call `u` and its result `r`, each to be ANDed. */
function filterConditions(filter: ToolCallFilter): Prisma.Sql[] {
  const name = Prisma.sql`coalesce(u."payload"->>'name', 'unknown')`;
  const conditions: Prisma.Sql[] = [];
  if (filter.names) conditions.push(Prisma.sql`${name} = ANY(${[...filter.names]}::text[])`);
  if (filter.exceptNames) conditions.push(Prisma.sql`${name} <> ALL(${[...filter.exceptNames]}::text[])`);
  if (filter.nameMatches !== undefined) conditions.push(Prisma.sql`${name} ~ ${filter.nameMatches}`);
  if (filter.isError !== undefined) {
    conditions.push(filter.isError
      ? Prisma.sql`r."id" IS NOT NULL AND ${RESULT_IS_ERROR}`
      : Prisma.sql`r."id" IS NOT NULL AND NOT ${RESULT_IS_ERROR}`);
  }
  if (filter.startedAfter) conditions.push(Prisma.sql`u."created_at" > ${filter.startedAfter}`);
  if (filter.startedAtOrBefore) conditions.push(Prisma.sql`u."created_at" <= ${filter.startedAtOrBefore}`);
  if (filter.outputContainsAny) {
    conditions.push(Prisma.sql`EXISTS (SELECT 1 FROM unnest(${[...filter.outputContainsAny]}::text[]) AS w("word")
                                        WHERE position(w."word" IN (r."payload"->'content')::text) > 0)`);
  }
  if (filter.outputAtMostBytes !== undefined) {
    conditions.push(Prisma.sql`r."id" IS NOT NULL AND pg_column_size(r."payload") <= ${filter.outputAtMostBytes}::int`);
  }
  return conditions;
}

/** Whether a filter reads the result at all, so that a count without one joins no result. */
function filterReadsResult(filter: ToolCallFilter): boolean {
  return filter.isError !== undefined || filter.outputContainsAny !== undefined || filter.outputAtMostBytes !== undefined;
}

/**
 * The newest result of the call `u`, as the lateral `r`: by (session, tool_use id), through
 * run_event_tool_result_session_call_idx. Empty for a call with no id.
 */
const LATEST_RESULT = Prisma.sql`LEFT JOIN LATERAL (
    SELECT r."id", r."seq", r."created_at", r."payload"
      FROM "run_event" r
     WHERE r."session_id" = u."session_id" AND r."type" = 'tool_result'
       AND r."payload"->>'toolUseId' = NULLIF(u."payload"->>'id', '')
     ORDER BY r."seq" DESC
     LIMIT 1
  ) r ON true`;

/**
 * Calls `u` (tool_use events, joined to `join`) that meet `where`, each with its newest result. `from` replaces
 * `"run_event" u` with a sub-select of run_event rows named `u`, for a read that has to choose its rows first.
 */
async function readPaired(
  db: ToolCallReader,
  options: {
    from?: Prisma.Sql; join?: Prisma.Sql; where: Prisma.Sql[]; output?: ToolCallReadOptions['output']; order: Prisma.Sql; limit?: number;
  },
): Promise<RunEventToolCall[]> {
  const rows = await db.$queryRaw<RunEventToolCall[]>(Prisma.sql`
    SELECT u."session_id"::text AS "sessionId",
           NULLIF(u."payload"->>'id', '') AS "toolUseId",
           coalesce(u."payload"->>'name', 'unknown') AS "name",
           u."payload"->'input' AS "input",
           ${outputColumn(options.output)} AS "output",
           (r."id" IS NOT NULL AND ${RESULT_IS_ERROR}) AS "isError",
           u."created_at" AS "startedAt",
           r."created_at" AS "finishedAt",
           u."turn_id"::text AS "turnId",
           u."id"::text AS "useEventId",
           u."seq" AS "useSeq",
           r."id"::text AS "resultEventId",
           r."seq" AS "resultSeq"
      FROM ${options.from ?? Prisma.sql`"run_event" u`}
      ${options.join ?? Prisma.empty}
      ${LATEST_RESULT}
     WHERE u."type" = 'tool_use' AND ${Prisma.join(options.where, ' AND ')}
     ORDER BY ${options.order}
     ${options.limit !== undefined ? Prisma.sql`LIMIT ${options.limit}::int` : Prisma.empty}`);
  return rows.map((row) => ({ ...row, input: row.input ?? null, output: row.output ?? null }));
}

const BY_SEQ = Prisma.sql`u."session_id", u."seq"`;

/**
 * FROM and WHERE of the errored calls of these sessions that meet the filter (its `isError` set to true here): each
 * error result `r` that is its call's newest result, joined to the call or calls `u` that carry its id. readErrored
 * reads them, and countToolCalls counts them; why it is written this way is said at readErrored.
 */
function erroredCalls(sessionIds: readonly string[], filter: ToolCallFilter): Prisma.Sql {
  return Prisma.sql`FROM "run_event" r
      CROSS JOIN LATERAL (
        SELECT u."id", u."session_id", u."seq", u."created_at", u."turn_id", u."payload"
          FROM "run_event" u
         WHERE u."session_id" = r."session_id" AND u."type" = 'tool_use'
           AND u."payload"->>'id' = NULLIF(r."payload"->>'toolUseId', '')
        OFFSET 0
      ) u
     WHERE r."type" = 'tool_result' AND r."session_id" = ANY(${[...sessionIds]}::uuid[])
       AND r."seq" = (SELECT n."seq" FROM "run_event" n
                       WHERE n."session_id" = r."session_id" AND n."type" = 'tool_result'
                         AND n."payload"->>'toolUseId' = r."payload"->>'toolUseId'
                       ORDER BY n."seq" DESC
                       LIMIT 1)
       AND ${Prisma.join(filterConditions({ ...filter, isError: true }), ' AND ')}`;
}

/**
 * The calls of these sessions whose result is an error (`listToolCalls` with `isError: true`: the wiki's error clusters
 * and batch errors), read from the error results rather than from the calls, so that no other result's payload is read.
 *
 * `readPaired` reads every call of the sessions and its newest result, and asks each result whether it is an error, which
 * reads its whole payload: on production (2026-12-01) the busiest space's 14 days held 246,938 results, 1.6 GB of
 * payloads mostly screenshots, for 7,571 errors, and the read took 18.7 s and 2.13M buffers on every maintenance page.
 * Here the error results `r` come first, through run_event_tool_error_session_idx (migration 1947), whose predicate is
 * `type = 'tool_result'` and RESULT_IS_ERROR as written here: the filter's own condition, so the planner matches it.
 * Each is kept only when it is its call's newest result (a later result decides the call, as in LATEST_RESULT), asked
 * by seq through run_event_tool_result_session_call_idx, and then joined to the call or calls that carry its id through
 * run_event_tool_use_session_call_idx: the same pairs readPaired makes, the calls of an id used twice included. Both
 * are subqueries the planner cannot flatten (a scalar sub-select, and a LATERAL with OFFSET 0), so each is a probe per
 * error, never a hash of every result or call of the sessions, which would read their payloads for the key.
 */
async function readErrored(db: ToolCallReader, sessionIds: readonly string[], options: ToolCallListOptions): Promise<RunEventToolCall[]> {
  const rows = await db.$queryRaw<RunEventToolCall[]>(Prisma.sql`
    SELECT u."session_id"::text AS "sessionId",
           NULLIF(u."payload"->>'id', '') AS "toolUseId",
           coalesce(u."payload"->>'name', 'unknown') AS "name",
           u."payload"->'input' AS "input",
           ${outputColumn(options.output)} AS "output",
           (r."id" IS NOT NULL AND ${RESULT_IS_ERROR}) AS "isError",
           u."created_at" AS "startedAt",
           r."created_at" AS "finishedAt",
           u."turn_id"::text AS "turnId",
           u."id"::text AS "useEventId",
           u."seq" AS "useSeq",
           r."id"::text AS "resultEventId",
           r."seq" AS "resultSeq"
      ${erroredCalls(sessionIds, options)}
     ORDER BY ${options.newestFirst ? Prisma.sql`u."created_at" DESC, u."seq" DESC` : BY_SEQ}
     ${options.limit !== undefined ? Prisma.sql`LIMIT ${options.limit}::int` : Prisma.empty}`);
  return rows.map((row) => ({ ...row, input: row.input ?? null, output: row.output ?? null }));
}

/**
 * A session's calls with these tool_use ids, oldest first, each with its result: ingest's launch read-back, the
 * wiki's own-session call. Every call carrying an id comes back, so an id the runtime used twice answers twice.
 */
export async function toolCallsInSession(
  db: ToolCallReader,
  sessionId: string,
  toolUseIds: readonly string[],
  options: ToolCallReadOptions = {},
): Promise<RunEventToolCall[]> {
  if (toolUseIds.length === 0) return [];
  return readPaired(db, {
    where: [Prisma.sql`u."session_id" = ${sessionId}::uuid`, Prisma.sql`u."payload"->>'id' = ANY(${[...toolUseIds]}::text[])`],
    output: options.output,
    order: BY_SEQ,
  });
}

/** One call of a session by its tool_use id: the first the session made with it, or null. */
export async function toolCallInSession(
  db: ToolCallReader,
  sessionId: string,
  toolUseId: string,
  options: ToolCallReadOptions = {},
): Promise<RunEventToolCall | null> {
  return (await toolCallsInSession(db, sessionId, [toolUseId], options))[0] ?? null;
}

/**
 * Calls named by (session, tool_use id) pairs of several sessions, in one read: a merged link call's launch read-back,
 * push's returned calls.
 */
export async function toolCallsOfKeys(
  db: ToolCallReader,
  keys: readonly ToolCallKey[],
  options: ToolCallReadOptions = {},
): Promise<RunEventToolCall[]> {
  if (keys.length === 0) return [];
  const calls = await readPaired(db, {
    join: Prisma.sql`JOIN unnest(${keys.map((k) => k.sessionId)}::uuid[], ${keys.map((k) => k.toolUseId)}::text[])
                       AS k("session_id", "tool_use_id")
                       ON u."session_id" = k."session_id" AND u."payload"->>'id' = k."tool_use_id"`,
    where: [Prisma.sql`true`],
    output: options.output,
    order: BY_SEQ,
  });
  // One row per tool_use event: a key named twice joins its event twice.
  const seen = new Set<string>();
  return calls.filter((call) => !seen.has(call.useEventId) && !!seen.add(call.useEventId));
}

/**
 * Which of these calls have returned: the keys (`toolCallKey`) of those with a tool_use and a result. What approval
 * clean-up and push ask ("tool_call.finished_at IS NOT NULL"), read from the two indexes alone, with no payload.
 */
export async function returnedToolCalls(db: ToolCallReader, keys: readonly ToolCallKey[]): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await db.$queryRaw<Array<{ sessionId: string; toolUseId: string }>>(Prisma.sql`
    SELECT DISTINCT k."session_id"::text AS "sessionId", k."tool_use_id" AS "toolUseId"
      FROM unnest(${keys.map((k) => k.sessionId)}::uuid[], ${keys.map((k) => k.toolUseId)}::text[]) AS k("session_id", "tool_use_id")
     WHERE ${toolCallReturnedSql(Prisma.sql`k."session_id"`, Prisma.sql`k."tool_use_id"`)}`);
  return new Set(rows.map((row) => toolCallKey(row.sessionId, row.toolUseId)));
}

/**
 * The call each of these run events belongs to, as its key (`toolCallKey`): a tool_use's by its own id, a tool_result's
 * by the id it answers. Events of any other type, and a tool_use with no id, are left out. The wiki's question of
 * whether two of its `event` citations name one call (a call's tool_use stored before its result came, and its result).
 */
export async function toolCallKeysOfEvents(db: ToolCallReader, eventIds: readonly string[]): Promise<Map<string, string>> {
  if (eventIds.length === 0) return new Map();
  const rows = await db.$queryRaw<Array<{ id: string; sessionId: string; toolUseId: string | null }>>(Prisma.sql`
    SELECT e."id"::text AS "id", e."session_id"::text AS "sessionId",
           NULLIF(CASE e."type" WHEN 'tool_use' THEN e."payload"->>'id' ELSE e."payload"->>'toolUseId' END, '') AS "toolUseId"
      FROM "run_event" e
     WHERE e."id" = ANY(${[...eventIds]}::uuid[]) AND e."type" IN ('tool_use', 'tool_result')`);
  return new Map(rows.filter((row) => row.toolUseId !== null).map((row) => [row.id, toolCallKey(row.sessionId, row.toolUseId!)]));
}

/**
 * The first call with this tool_use id among an owner's sessions, or, with `taskId`, among the sessions of that task:
 * a task evidence citation (scoped to the task), and "is it somewhere else of mine" (the owner alone).
 *
 * The calls with this id are read first, through run_event_tool_use_call_idx, into a MATERIALIZED CTE; then each one's
 * session is checked, and the first by row id is paired with its result. Written as one join with `ORDER BY u.id
 * LIMIT 1`, the planner walks run_event_pkey in id order instead, filtering every tool_use it passes until one of the
 * owner's matches: 10-60 s on production for an owner with 12.6k sessions (2026-12-01). An id names few calls (at most
 * 22 on production), so reading all of them first costs a few index probes. The session is a sub-select, one
 * session_pkey probe per call, rather than a join: the planner has no statistics on the index's expression until
 * run_event is analyzed again and guesses thousands of calls per id, so a join hashes every session of the owner.
 */
export async function toolCallOfOwner(
  db: ToolCallReader,
  toolUseId: string,
  scope: { ownerId: string; taskId?: string },
  options: ToolCallReadOptions = {},
): Promise<RunEventToolCall | null> {
  const [call] = await readPaired(db, {
    from: Prisma.sql`(
      WITH "candidate" AS MATERIALIZED (
        SELECT c."id", c."session_id", c."seq", c."type", c."payload", c."created_at", c."turn_id"
          FROM "run_event" c
         WHERE c."type" = 'tool_use' AND c."payload"->>'id' = ${toolUseId}
      )
      SELECT c.* FROM "candidate" c
       WHERE (SELECT s."owner_id" = ${scope.ownerId}::uuid
                     ${scope.taskId !== undefined ? Prisma.sql`AND s."task_id" = ${scope.taskId}::uuid` : Prisma.empty}
                FROM "session" s WHERE s."id" = c."session_id")
       ORDER BY c."id"
       LIMIT 1
    ) u`,
    where: [Prisma.sql`true`],
    output: options.output,
    order: Prisma.sql`u."id"`,
  });
  return call ?? null;
}

/**
 * The owner's sessions that made a call with this tool_use id, in id order, at most `take`; with `storedBefore`, only
 * calls stored before that uuid(7) row id. The wiki's question of whether one session alone carries a cited id.
 */
export async function sessionsWithToolUse(
  db: ToolCallReader,
  toolUseId: string,
  ownerId: string,
  options: { take: number; storedBefore?: string },
): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ sessionId: string }>>(Prisma.sql`
    SELECT DISTINCT u."session_id"::text AS "sessionId"
      FROM "run_event" u JOIN "session" s ON s."id" = u."session_id"
     WHERE u."type" = 'tool_use' AND u."payload"->>'id' = ${toolUseId} AND s."owner_id" = ${ownerId}::uuid
       ${options.storedBefore !== undefined ? Prisma.sql`AND u."id" < ${options.storedBefore}::uuid` : Prisma.empty}
     ORDER BY 1
     LIMIT ${options.take}::int`);
  return rows.map((row) => row.sessionId);
}

/**
 * The tool_use ids of this session's calls that another of the owner's sessions made a call with too: ids that name
 * no one call of the owner's, so a citation by tool_use id alone cannot reach them from outside the session (the wiki
 * dossier cites such a call by its tool_use event instead).
 *
 * The other sessions' calls are probed once per id (run_event_tool_use_call_idx) by a LATERAL with LIMIT 1, not asked
 * by EXISTS: with EXISTS the planner hashes every tool_use event of the owner, and one owner holds nearly all of them
 * (on production a 1.5M-row sequential scan spilled to disk, 6.6 s a call, against 10 ms for the probes).
 */
export async function toolUseIdsSharedWithOtherSessions(db: ToolCallReader, sessionId: string, ownerId: string): Promise<Set<string>> {
  const rows = await db.$queryRaw<Array<{ toolUseId: string }>>(Prisma.sql`
    SELECT DISTINCT u."payload"->>'id' AS "toolUseId"
      FROM "run_event" u
     CROSS JOIN LATERAL (SELECT 1 FROM "run_event" o JOIN "session" s ON s."id" = o."session_id"
                          WHERE o."type" = 'tool_use' AND o."payload"->>'id' = u."payload"->>'id'
                            AND o."session_id" <> u."session_id" AND s."owner_id" = ${ownerId}::uuid
                          LIMIT 1) o
     WHERE u."session_id" = ${sessionId}::uuid AND u."type" = 'tool_use' AND NULLIF(u."payload"->>'id', '') IS NOT NULL`);
  return new Set(rows.map((row) => row.toolUseId));
}

/**
 * The calls of these sessions that meet the filter, each with its result: the wiki dossier's calls, a session's web
 * reads, its error outputs, the newest call of a coordinator (`newestFirst`, `limit: 1`).
 */
export async function listToolCalls(
  db: ToolCallReader,
  sessionIds: readonly string[],
  options: ToolCallListOptions = {},
): Promise<RunEventToolCall[]> {
  if (sessionIds.length === 0) return [];
  if (options.isError === true) return readErrored(db, sessionIds, options);
  return readPaired(db, {
    where: [Prisma.sql`u."session_id" = ANY(${[...sessionIds]}::uuid[])`, ...filterConditions(options)],
    output: options.output,
    order: options.newestFirst ? Prisma.sql`u."created_at" DESC, u."seq" DESC` : BY_SEQ,
    limit: options.limit,
  });
}

/**
 * The newest call of a session, as its tool_use event's id, or null: the project fuse's crossing fact. The call
 * listToolCalls answers with `newestFirst` and `limit: 1`, read from the tool_use events alone: that read pairs each
 * call with its result and asks the result its error flag, which reads the newest result's whole payload, and the fuse
 * needs neither.
 */
export async function newestToolCallEventId(db: ToolCallReader, sessionId: string): Promise<string | null> {
  const [row] = await db.$queryRaw<Array<{ id: string }>>(Prisma.sql`
    SELECT u."id"::text AS "id"
      FROM "run_event" u
     WHERE u."type" = 'tool_use' AND u."session_id" = ${sessionId}::uuid
     ORDER BY u."created_at" DESC, u."seq" DESC
     LIMIT 1`);
  return row?.id ?? null;
}

/**
 * The distinct names of the tools a session called: what asks a rule about tool names (the wiki's web taint) once per
 * tool. A long regular expression over every call costs 15-25 us a call, which a long session pays in full whenever
 * none of its calls match.
 */
export async function toolNamesOfSession(db: ToolCallReader, sessionId: string): Promise<string[]> {
  const rows = await db.$queryRaw<Array<{ name: string }>>(Prisma.sql`
    SELECT DISTINCT coalesce(u."payload"->>'name', 'unknown') AS "name"
      FROM "run_event" u
     WHERE u."type" = 'tool_use' AND u."session_id" = ${sessionId}::uuid`);
  return rows.map((row) => row.name);
}

/**
 * How many calls each of these sessions made that meet the filter; a session with none is 0. The attempt budget (no
 * filter), coordinator convergence (a name, `isError: false` and a window over `startedAt`, the tool_use's created_at).
 *
 * `isError: false` (with no filter on the output) is counted as the calls that returned less the calls that returned an
 * error, so that no result's payload is read but an error's: asking each returned call's newest result its flag reads
 * that whole payload, out of TOAST when it is large. The calls that returned are found by their results' index alone
 * (run_event_tool_result_session_call_idx: does the call have a result), and the errored ones from 1947's index of
 * error results, as listToolCalls reads them (erroredCalls). A call's newest result is an error or it is not, so the
 * difference is the calls whose newest result is not an error: the same count, read in one statement, one snapshot.
 */
export async function countToolCalls(
  db: ToolCallReader,
  sessionIds: readonly string[],
  filter: ToolCallFilter = {},
): Promise<Map<string, number>> {
  const counts = new Map(sessionIds.map((id) => [id, 0]));
  if (sessionIds.length === 0) return counts;
  if (filter.isError === false && filter.outputContainsAny === undefined && filter.outputAtMostBytes === undefined) {
    const callFilter = { ...filter, isError: undefined };
    const rows = await db.$queryRaw<Array<{ sessionId: string; calls: number }>>(Prisma.sql`
      WITH "returned" AS (
        SELECT u."session_id", count(*) AS "calls"
          FROM "run_event" u
         WHERE u."type" = 'tool_use' AND u."session_id" = ANY(${[...sessionIds]}::uuid[])
           ${Prisma.join([Prisma.empty, ...filterConditions(callFilter)], ' AND ')}
           AND EXISTS (SELECT 1 FROM "run_event" r
                        WHERE r."session_id" = u."session_id" AND r."type" = 'tool_result'
                          AND r."payload"->>'toolUseId' = NULLIF(u."payload"->>'id', ''))
         GROUP BY u."session_id"
      ), "errored" AS (
        SELECT u."session_id", count(*) AS "calls"
          ${erroredCalls(sessionIds, callFilter)}
         GROUP BY u."session_id"
      )
      SELECT t."session_id"::text AS "sessionId", (t."calls" - coalesce(e."calls", 0))::int AS "calls"
        FROM "returned" t LEFT JOIN "errored" e ON e."session_id" = t."session_id"`);
    for (const row of rows) counts.set(row.sessionId, row.calls);
    return counts;
  }
  const rows = await db.$queryRaw<Array<{ sessionId: string; calls: number }>>(Prisma.sql`
    SELECT u."session_id"::text AS "sessionId", count(*)::int AS "calls"
      FROM "run_event" u
      ${filterReadsResult(filter) ? LATEST_RESULT : Prisma.empty}
     WHERE u."type" = 'tool_use' AND u."session_id" = ANY(${[...sessionIds]}::uuid[])
       ${Prisma.join([Prisma.empty, ...filterConditions(filter)], ' AND ')}
     GROUP BY u."session_id"`);
  for (const row of rows) counts.set(row.sessionId, row.calls);
  return counts;
}

/**
 * SQL, true when the call named by `sessionId` and `toolUseId` (expressions of the enclosing query) has a tool_use and
 * a result: `EXISTS (… tool_call … finished_at IS NOT NULL)` for a reader that asks it row by row inside a larger
 * statement (link hints). Reads the two indexes, no payload.
 */
export function toolCallReturnedSql(sessionId: Prisma.Sql, toolUseId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(EXISTS (SELECT 1 FROM "run_event" tc_r
                      WHERE tc_r."session_id" = ${sessionId} AND tc_r."type" = 'tool_result'
                        AND tc_r."payload"->>'toolUseId' = ${toolUseId})
                 AND EXISTS (SELECT 1 FROM "run_event" tc_u
                      WHERE tc_u."session_id" = ${sessionId} AND tc_u."type" = 'tool_use'
                        AND tc_u."payload"->>'id' = ${toolUseId}))`;
}

/**
 * SQL, the session (uuid) of the one session of the owner's that made a call with this tool_use id (`toolUseId` and
 * `ownerId`, expressions of the enclosing query), or NULL when none did or two or more did: where a `tool_call` wiki
 * source named by its tool_use id is, read inside a larger statement (the docs material's projects of an entry).
 */
export function soleToolUseSessionSql(toolUseId: Prisma.Sql, ownerId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT CASE WHEN count(DISTINCT tc_u."session_id") = 1 THEN (array_agg(tc_u."session_id"))[1] END
                       FROM "run_event" tc_u JOIN "session" tc_s ON tc_s."id" = tc_u."session_id"
                      WHERE tc_u."type" = 'tool_use' AND tc_u."payload"->>'id' = ${toolUseId}
                        AND tc_s."owner_id" = ${ownerId})`;
}

/**
 * SQL, the input (jsonb) of the newest call named by `sessionId` and `toolUseId` (expressions of the enclosing query),
 * or NULL: the session list's sub-agent title reads its `description`, row by row.
 */
export function toolUseInputSql(sessionId: Prisma.Sql, toolUseId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`(SELECT tc_u."payload"->'input' FROM "run_event" tc_u
                      WHERE tc_u."session_id" = ${sessionId} AND tc_u."type" = 'tool_use'
                        AND tc_u."payload"->>'id' = ${toolUseId}
                      ORDER BY tc_u."created_at" DESC, tc_u."seq" DESC
                      LIMIT 1)`;
}

/**
 * SQL, the seq the call named by `sessionId` and `toolUseId` (expressions of the enclosing query) sits at in its
 * transcript: its first tool_use event, or, for a call whose use is not in the stream, its first result; NULL when the
 * session has neither. A transcript link to a call (`?around=<tool_use id>`, sessions/transcript-around.ts). Reads the
 * two indexes, no payload.
 */
export function toolCallSeqSql(sessionId: Prisma.Sql, toolUseId: Prisma.Sql): Prisma.Sql {
  return Prisma.sql`coalesce(
    (SELECT min(tc_u."seq") FROM "run_event" tc_u
      WHERE tc_u."session_id" = ${sessionId} AND tc_u."type" = 'tool_use' AND tc_u."payload"->>'id' = ${toolUseId}),
    (SELECT min(tc_r."seq") FROM "run_event" tc_r
      WHERE tc_r."session_id" = ${sessionId} AND tc_r."type" = 'tool_result' AND tc_r."payload"->>'toolUseId' = ${toolUseId}))`;
}
