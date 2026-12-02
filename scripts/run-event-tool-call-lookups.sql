-- The lookups that find a tool call in run_event, and the indexes of migration 1943 they are meant to use
-- (project 356v5h8LCV5f0GRibgpOd, "Remove the tool_call table").
--
-- One source for two readers:
--   - src/apiserver/src/runner-api/run-event-tool-call-indexes.pg.spec.ts reads every `-- lookup:` block below, runs
--     its PREPARE as written on seeded data, and asserts that the plan reaches run_event only through the index named
--     on its `-- index:` line;
--   - the production measurement runs this whole file, read-only, after 1943 is deployed:
--       ssh root@10.66.0.4 'docker exec -i orbit-postgres sh -c "psql -U \${POSTGRES_USER:-postgres} -d \${POSTGRES_DB:-postgres} -X"' \
--         < scripts/run-event-tool-call-lookups.sql
--     It picks the newest tool call of a task's session, then runs EXPLAIN (ANALYZE, BUFFERS) on each lookup with it.
--
-- A prepared statement's first five executions get a plan for the values they are given, as the Prisma adapter's
-- unnamed statements do, so each EXPLAIN EXECUTE below shows the plan a reader gets. The type is a literal and the key
-- is payload->>'id' / payload->>'toolUseId', exactly as the index predicates and expressions are written: a reader
-- that passes the type as a parameter or compares payload->'id' does not reach these indexes.

BEGIN READ ONLY;
SET LOCAL statement_timeout = '30s';
SET LOCAL jit = off;

-- The newest tool call that has an id, in a session of a task: run_event's id is a UUIDv7, so its primary key walked
-- backwards reaches the newest events first.
SELECT e."session_id" AS sid, e."payload"->>'id' AS tuid, s."owner_id" AS owner, s."task_id" AS task
  FROM "run_event" e JOIN "session" s ON s."id" = e."session_id"
 WHERE e."type" = 'tool_use' AND e."payload"->>'id' IS NOT NULL AND s."task_id" IS NOT NULL
 ORDER BY e."id" DESC LIMIT 1 \gset

-- lookup: tool_use_in_session
-- index: run_event_tool_use_session_call_idx
-- A session's calls by tool_use id: ingest's launch read-back, approval clean-up.
PREPARE tool_use_in_session(uuid, text[]) AS
SELECT e."id", e."seq", e."payload"->>'id' AS "toolUseId", e."payload"->>'name' AS "name", e."payload"->'input' AS "input"
  FROM "run_event" e
 WHERE e."session_id" = $1 AND e."type" = 'tool_use' AND e."payload"->>'id' = ANY($2);
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_use_in_session(:'sid', ARRAY[:'tuid']);

-- lookup: tool_result_in_session
-- index: run_event_tool_result_session_call_idx
-- A session's results of those calls, newest last (of two results of one call, ingest keeps the later one).
PREPARE tool_result_in_session(uuid, text[]) AS
SELECT e."id", e."seq", e."payload"->>'toolUseId' AS "toolUseId", e."payload"->'isError' AS "isError"
  FROM "run_event" e
 WHERE e."session_id" = $1 AND e."type" = 'tool_result' AND e."payload"->>'toolUseId' = ANY($2)
 ORDER BY e."seq";
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_result_in_session(:'sid', ARRAY[:'tuid']);

-- lookup: tool_use_in_sessions
-- index: run_event_tool_use_session_call_idx
-- Calls of several sessions at once, by (session, tool_use id) pairs: a merged link call's launch read-back.
PREPARE tool_use_in_sessions(uuid[], text[]) AS
SELECT e."id", e."session_id", e."seq", e."payload"->>'id' AS "toolUseId"
  FROM unnest($1, $2) AS k("session_id", "tool_use_id")
  JOIN "run_event" e ON e."session_id" = k."session_id" AND e."type" = 'tool_use' AND e."payload"->>'id' = k."tool_use_id";
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_use_in_sessions(ARRAY[:'sid']::uuid[], ARRAY[:'tuid']);

-- lookup: tool_result_in_sessions
-- index: run_event_tool_result_session_call_idx
-- Results of several sessions at once, by (session, tool_use id) pairs: a merged link call's approval clean-up.
PREPARE tool_result_in_sessions(uuid[], text[]) AS
SELECT e."id", e."session_id", e."seq", e."payload"->>'toolUseId' AS "toolUseId"
  FROM unnest($1, $2) AS k("session_id", "tool_use_id")
  JOIN "run_event" e ON e."session_id" = k."session_id" AND e."type" = 'tool_result'
                    AND e."payload"->>'toolUseId' = k."tool_use_id";
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_result_in_sessions(ARRAY[:'sid']::uuid[], ARRAY[:'tuid']);

-- lookup: tool_use_of_task
-- index: run_event_tool_use_call_idx or run_event_tool_use_session_call_idx
-- A call by tool_use id in the sessions of one task of one owner: a task evidence citation. A task has few sessions,
-- so the planner may start from them (session's task_id index) and probe each by (session, id), or start from the id.
PREPARE tool_use_of_task(text, uuid, uuid) AS
SELECT e."id", e."session_id", e."payload"->>'name' AS "name", e."payload"->'input' AS "input"
  FROM "run_event" e JOIN "session" s ON s."id" = e."session_id"
 WHERE e."type" = 'tool_use' AND e."payload"->>'id' = $1 AND s."owner_id" = $2 AND s."task_id" = $3
 LIMIT 1;
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_use_of_task(:'tuid', :'owner', :'task');

-- lookup: tool_use_of_owner
-- index: run_event_tool_use_call_idx
-- A call by tool_use id across all of one owner's sessions: "is it somewhere else of mine", the wiki's tool_call source.
PREPARE tool_use_of_owner(text, uuid) AS
SELECT e."id", e."session_id"
  FROM "run_event" e JOIN "session" s ON s."id" = e."session_id"
 WHERE e."type" = 'tool_use' AND e."payload"->>'id' = $1 AND s."owner_id" = $2
 LIMIT 1;
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_use_of_owner(:'tuid', :'owner');

-- lookup: tool_errors_in_sessions
-- index: run_event_tool_error_session_idx or run_event_tool_result_session_call_idx or run_event_tool_use_session_call_idx
-- The calls of these sessions whose newest result is an error, with their output: the wiki's error clusters and batch
-- errors (listToolCalls with { isError: true, output: true }, readErrored). It starts from 1947's index of error results
-- and probes the newest result and the call per error, so no result that is not an error is read.
PREPARE tool_errors_in_sessions(uuid[]) AS
SELECT u."session_id"::text AS "sessionId",
       NULLIF(u."payload"->>'id', '') AS "toolUseId",
       coalesce(u."payload"->>'name', 'unknown') AS "name",
       u."payload"->'input' AS "input",
       r."payload"->'content' AS "output",
       u."seq" AS "useSeq",
       r."seq" AS "resultSeq"
  FROM "run_event" r
  CROSS JOIN LATERAL (
    SELECT u."id", u."session_id", u."seq", u."created_at", u."turn_id", u."payload"
      FROM "run_event" u
     WHERE u."session_id" = r."session_id" AND u."type" = 'tool_use'
       AND u."payload"->>'id' = NULLIF(r."payload"->>'toolUseId', '')
    OFFSET 0
  ) u
 WHERE r."type" = 'tool_result' AND r."session_id" = ANY($1::uuid[])
   AND r."seq" = (SELECT n."seq" FROM "run_event" n
                   WHERE n."session_id" = r."session_id" AND n."type" = 'tool_result'
                     AND n."payload"->>'toolUseId' = r."payload"->>'toolUseId'
                   ORDER BY n."seq" DESC
                   LIMIT 1)
   AND r."id" IS NOT NULL AND (CASE jsonb_typeof(r."payload"->'isError')
    WHEN 'boolean' THEN (r."payload"->'isError')::boolean
    WHEN 'number' THEN (r."payload"->'isError')::numeric <> 0
    WHEN 'string' THEN (r."payload"->'isError' #>> '{}') <> ''
    WHEN 'object' THEN true
    WHEN 'array' THEN true
    ELSE false END)
 ORDER BY u."session_id", u."seq";
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_errors_in_sessions(ARRAY[:'sid']::uuid[]);

-- lookup: tool_use_count
-- index: run_event_session_type_idx or run_event_tool_use_session_call_idx
-- How many calls a session made: attempt budget. No index of its own: 0420's (session_id, type) holds 'tool_use'.
PREPARE tool_use_count(uuid) AS
SELECT count(*)::int AS "toolCalls"
  FROM "run_event" e
 WHERE e."session_id" = $1 AND e."type" = 'tool_use';
EXPLAIN (ANALYZE, BUFFERS) EXECUTE tool_use_count(:'sid');

ROLLBACK;
