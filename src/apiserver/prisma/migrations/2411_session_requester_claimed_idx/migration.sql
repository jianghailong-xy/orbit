-- 2411: session_requester_claimed_idx (docs/team-design.md §6.1).
--
-- When a runner last took work for each person who asks a team for it: the claim reads the newest entry per requester to
-- take turns between them while the runner is full (queue/queue.service.ts). Only a team's work has an entry: a personal
-- account's is asked for by its own person, who has nobody to take turns with.
--
-- Built as 1632 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement (a DO block would make the file one transaction, which CONCURRENTLY cannot run in). The drop
-- is asked for 2 s at most and takes no lock on a first run; on a re-run it removes the INVALID index an interrupted
-- build left (then: prisma migrate resolve --rolled-back 2411_session_requester_claimed_idx, and deploy again). The build
-- takes SHARE UPDATE EXCLUSIVE: reads and writes go on.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "session_requester_claimed_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "session_requester_claimed_idx" ON "session" ("assigned_runner_id", "requested_by_id", "run_claimed_at")
  WHERE "requested_by_id" <> "owner_id";

RESET statement_timeout;

RESET lock_timeout;
