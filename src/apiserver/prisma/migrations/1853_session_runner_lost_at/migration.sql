-- 1853: session.runner_lost_at — an auto-run task's run kept held for its silent runner (project "Runner disconnects
-- keep their work", plan step 4; sessions/lost-runner-run.ts).
--
-- The reaper used to release such a run `runner offline` at the silence deadline and reclaim its task, and the task
-- scheduler then started a new session (a new worktree and branch, the old one's uncommitted work left behind). It now
-- keeps the run held, fails its turn, arms its retry and reserves its inbox lease for a claim, writing this column: the
-- instant the auto-retry's MAX_OFFLINE_WAIT_MS runs from, and the mark the scheduler's replacement looks for once that
-- retry is spent. The replacement releases the run in the transaction that inserts its own session.
--
-- session_runner_lost_held_idx holds only those runs (held, with the column set): what the scheduler's pass reads every
-- minute, a handful of rows whatever the size of the table.
--
-- Additive: existing rows NULL, no default, nothing rewritten, no constraint or trigger changes. A server one release
-- older neither reads nor writes the column, and reaps as it did. Built as 1628 is: only ALTER TABLE, SET, DROP INDEX IF
-- EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends it statement by statement (a DO block would
-- make the file one transaction, which CONCURRENTLY cannot run in). The ALTER is a catalog change only (a nullable column
-- without a default) and the drop takes no lock on a first run; both are asked for 2 s at most. On a re-run the drop
-- removes the INVALID index an interrupted build left (then: prisma migrate resolve --rolled-back
-- 1853_session_runner_lost_at, and deploy again). The build takes SHARE UPDATE EXCLUSIVE: reads and writes go on. IF NOT
-- EXISTS is not used on the index: it would take an INVALID index for a built one.
--
-- Numbering: main and every remote branch held at most 1840 on 2026-11-30. Not a multiple of 10.

SET lock_timeout = '2s';

ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "runner_lost_at" TIMESTAMPTZ(3);

DROP INDEX IF EXISTS "session_runner_lost_held_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "session_runner_lost_held_idx" ON "session" ("runner_lost_at")
  WHERE "runner_lost_at" IS NOT NULL AND "finished_at" IS NULL;

RESET statement_timeout;

RESET lock_timeout;
