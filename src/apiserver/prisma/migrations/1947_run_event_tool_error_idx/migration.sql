-- 1947: a partial index on run_event of the tool results that are errors, so that a read of errored calls opens no
-- other result (project 356v5h8LCV5f0GRibgpOd, "Remove the tool_call table").
--
-- WHY
-- ---
-- tool_call had an is_error column. run_event has the flag inside the result's payload, and reading any key of a jsonb
-- value stored out of line reads the whole value: tool_result payloads include base64 screenshots returned by Read.
-- The wiki's error clusters (every session of a space whose last turn is in the last 14 days, on every maintenance
-- page) and batch errors ask listToolCalls for errored calls. Measured read-only on production on 2026-12-01, the
-- busiest space's window held 246,938 results with 1.6 GB of payloads for 7,571 errors, and asking each result its
-- flag took 18.7 s and 2.13M buffers (154k read from disk); a typical space's 56 sessions took 0.79 s.
--
-- WHAT IT ANSWERS
-- ---------------
-- run_event_tool_error_session_idx (session_id) WHERE type = 'tool_result' AND <the error flag is truthy>: a session's
-- error results. The predicate is RESULT_IS_ERROR of src/apiserver/src/common/run-event-tool-calls.ts, ingest's
-- `!!p.isError` spelled in SQL, written here character for character as that query writes it: the planner uses a
-- partial index only when the query states its predicate, so the two must not drift (run-event-tool-call-indexes
-- .pg.spec.ts runs the helper's read and pins its plan to this index). Errors were 3.1% and 2.8% of the results in the
-- two windows measured, so of production's 1.47M results the index holds about 45k rows: about 1 MB.
--
-- HOW PRISMA RUNS IT
-- ------------------
-- As 1943: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so Prisma sends each statement on its
-- own and the concurrent build is not inside a transaction block (25001).
--
-- WHAT EACH STATEMENT LOCKS, AND WHAT IT COSTS ON PRODUCTION
-- ---------------------------------------------------------
--   - DROP INDEX IF EXISTS, under lock_timeout 2 s: nothing to drop on a first run; on a re-run it drops what an
--     interrupted build left, holding ACCESS EXCLUSIVE on run_event for an instant, asked for 2 s at most.
--   - CREATE INDEX CONCURRENTLY: SHARE UPDATE EXCLUSIVE on run_event, so ingest and every reader go on. The predicate
--     reads every tool_result's payload once per heap pass, so like 1943's result index it reads run_event's heap
--     (6.5 GB) and the results' TOAST (about 7 GB of the 8.9 GB) twice. Build it by hand before the deploy, as the owner
--     ruled for 1943, so the apiserver does not wait for it before it serves.
--   - RESET gives the connection back the server's settings.
--
-- IF IT IS INTERRUPTED
-- --------------------
-- As 1943: an interrupted concurrent build leaves the index INVALID, which the planner never reads; run
--   prisma migrate resolve --rolled-back 1947_run_event_tool_error_idx
-- and deploy again, and the DROP INDEX IF EXISTS clears it. IF NOT EXISTS is not used, as it would take an INVALID index
-- for a built one.
--
-- NUMBERING
-- ---------
-- 1947: main, every project/* and every pushed orbit/* branch used up to 1943 (scanned 2026-12-01).

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "run_event_tool_error_session_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "run_event_tool_error_session_idx" ON "run_event" ("session_id")
  WHERE "type" = 'tool_result' AND (CASE jsonb_typeof(payload->'isError')
    WHEN 'boolean' THEN (payload->'isError')::boolean
    WHEN 'number' THEN (payload->'isError')::numeric <> 0
    WHEN 'string' THEN (payload->'isError' #>> '{}') <> ''
    WHEN 'object' THEN true
    WHEN 'array' THEN true
    ELSE false END);

RESET statement_timeout;

RESET lock_timeout;
