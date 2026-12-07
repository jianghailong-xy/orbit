-- 1943: three partial indexes on run_event that find one tool call, so the tool_call table can go
-- (project 356v5h8LCV5f0GRibgpOd, "Remove the tool_call table").
--
-- WHAT EACH ONE ANSWERS
-- ---------------------
-- Until now the only indexed way to find a tool call was tool_call_session_id_tool_use_id_idx on tool_call. run_event
-- had (session_id, seq), turn_id, the renderable and text indexes, and (session_id, type) over four types: none of
-- them reaches a call by its tool_use id. These do, over the rows the ingest copies into tool_call:
--   - run_event_tool_use_session_call_idx (session_id, (payload->>'id')) WHERE type = 'tool_use':
--     a session's calls by tool_use id (ingest's launch read-back, approval clean-up).
--   - run_event_tool_result_session_call_idx (session_id, (payload->>'toolUseId')) WHERE type = 'tool_result':
--     a session's results of those calls (approval clean-up: has the call returned; the result a call ended with).
--   - run_event_tool_use_call_idx ((payload->>'id')) WHERE type = 'tool_use':
--     a call by tool_use id across an owner's sessions (task evidence citations, the wiki's tool_call source).
-- A per-session count of calls (attempt budget, coordinator convergence, project fuse) needs no index of its own:
-- run_event_session_type_idx (0420) is (session_id, type) over 'tool_use' among its four types and answers
-- `WHERE session_id = $1 AND type = 'tool_use'` as an index-only scan (22.6 MB on production on 2026-12-01).
-- scripts/run-event-tool-call-lookups.sql holds the exact SQL of each lookup; run-event-tool-call-indexes.pg.spec.ts
-- (src/runner-api) runs it on seeded data and pins each plan to its index.
--
-- A query reaches one of these only when it states the predicate and the expression as written here: the type as the
-- literal 'tool_use' or 'tool_result', and the key as payload->>'id' or payload->>'toolUseId' (jsonb ->> text).
-- payload->'id' (jsonb), a cast, or a type passed as a parameter of a prepared plan does not match, and the read falls
-- back to a scan of the session or of the table.
--
-- schema.prisma cannot spell an expression index or a partial one, so these live here alone and RunEvent's model names
-- them in a comment, as 0420 and 0069 do.
--
-- HOW PRISMA RUNS IT
-- ------------------
-- CREATE INDEX CONCURRENTLY cannot run inside a transaction block, an implicit one included. Prisma 7.10 sends a file
-- statement by statement, each on its own, only while it can read every statement in it; a DO block, a CREATE
-- PROCEDURE, or a DROP / REINDEX CONCURRENTLY makes it send the whole file as one statement, which PostgreSQL runs as
-- one transaction, and the build would then fail with 25001. This file holds only SET, DROP INDEX IF EXISTS, CREATE
-- INDEX CONCURRENTLY and RESET (as 0479, 1426 and 1900). That pg spec runs on a database this file was applied to
-- by `prisma migrate deploy` and checks that the three indexes exist and are valid.
--
-- WHAT EACH STATEMENT LOCKS, AND WHAT IT COSTS ON PRODUCTION
-- ---------------------------------------------------------
--   - DROP INDEX IF EXISTS, under lock_timeout 2 s: on a first run there is nothing to drop and it takes no lock. On a
--     re-run it drops what an interrupted build left (below): ACCESS EXCLUSIVE on run_event for an instant, asked for
--     2 s at most, so a re-run that cannot have it fails at once and is run again; nobody queues behind it for longer.
--   - CREATE INDEX CONCURRENTLY: SHARE UPDATE EXCLUSIVE on run_event through both of its heap scans, so the ingest goes
--     on writing and every reader goes on reading; it conflicts with schema changes and VACUUM only. It waits for the
--     transactions older than it to end, which holds up nobody. lock_timeout and statement_timeout are lifted for it: a
--     timeout there does not shorten anyone's wait, it only leaves an INVALID index.
--   - What it costs on production (read-only sample, 2026-12-01): run_event's heap is 6.8 GB (18.76M rows) and each
--     build reads it twice. The key is read out of the payload, so a build also reads the TOAST of the rows it indexes
--     whose payload is stored out of line: about 0.24 GB for each tool_use index, and about 7 GB for the tool_result
--     one (screenshots returned by Read). tool_use and tool_result are about 1.47M rows each, with a 33-byte key on
--     average. Built at those counts and key widths on PostgreSQL 16, the indexes are about 103 MB
--     (tool_use_session_call), 103 MB (tool_result_session_call) and 77 MB (tool_use_call): 283 MB together, growing
--     with run_event (tool_call's own (session_id, tool_use_id) index, grown by inserts, is 146 MB).
--   - RESET gives the connection back the server's settings.
--
-- IF IT IS INTERRUPTED
-- --------------------
-- A concurrent build that is cancelled or loses its connection after its catalog entry was written leaves that index
-- in place and INVALID (pg_index.indisvalid = false); the planner never reads it. Prisma records the migration as
-- failed, and every later deploy stops on P3009 until an operator runs
--   prisma migrate resolve --rolled-back 1943_run_event_tool_call_lookup_idx
-- and deploys again. The re-run's DROP INDEX IF EXISTS removes all three, whatever state each was left in, and the
-- builds make them again, valid. To find an invalid one:
--   SELECT indexrelid::regclass FROM pg_index WHERE NOT indisvalid AND indrelid = 'run_event'::regclass;
-- IF NOT EXISTS is deliberately not used: it would take an INVALID index for a built one and record success.
--
-- NUMBERING
-- ---------
-- 1943: main, every project/* and every pushed orbit/* branch used up to 1930 (scanned 2026-12-01). Not a multiple
-- of 10, and with headroom above 1930.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "run_event_tool_use_session_call_idx";

DROP INDEX IF EXISTS "run_event_tool_result_session_call_idx";

DROP INDEX IF EXISTS "run_event_tool_use_call_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "run_event_tool_use_session_call_idx" ON "run_event" ("session_id", (payload->>'id'))
  WHERE "type" = 'tool_use';

CREATE INDEX CONCURRENTLY "run_event_tool_result_session_call_idx" ON "run_event" ("session_id", (payload->>'toolUseId'))
  WHERE "type" = 'tool_result';

CREATE INDEX CONCURRENTLY "run_event_tool_use_call_idx" ON "run_event" ((payload->>'id'))
  WHERE "type" = 'tool_use';

RESET statement_timeout;

RESET lock_timeout;
