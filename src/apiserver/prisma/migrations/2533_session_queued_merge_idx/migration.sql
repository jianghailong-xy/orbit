-- 2533: session_queued_merge_idx (docs/design/parallel-landing-queue.md §3.12.2).
--
-- The few sessions whose merge waits for a held branch, or whose waited merge has still to be told about. Every pass over
-- the lines asks for them; without this it would read the whole table once a minute.
--
-- Built as 1632 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement (a DO block would make the file one transaction, which CONCURRENTLY cannot run in). The drop
-- is asked for 2 s at most and takes no lock on a first run; on a re-run it removes the INVALID index an interrupted
-- build left (then: prisma migrate resolve --rolled-back 2533_session_queued_merge_idx, and deploy again). The build takes
-- SHARE UPDATE EXCLUSIVE: reads and writes go on. IF NOT EXISTS is not used: it would take an INVALID index for a built one.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "session_queued_merge_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "session_queued_merge_idx" ON "session" ("owner_id")
  WHERE "merge_held_at" IS NOT NULL OR "merge_waited_hold_id" IS NOT NULL;

RESET statement_timeout;

RESET lock_timeout;
