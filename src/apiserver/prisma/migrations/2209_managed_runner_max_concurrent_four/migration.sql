-- 2209 — a Cloud Runner still at the old default Max Concurrent 2 runs 4.
--
-- On 2026-12-04 the owner made 4 the Cloud Runner's default (the profile's runner.maxConcurrent seed) and asked that the
-- managed runners already at 2 move with it. Only a runner that is an account's managed runner and holds exactly 2:
-- one its owner set to anything else keeps it, and a runner somebody runs themselves is untouched. A memory ceiling
-- below 4 still holds: the heartbeat answer clamps what the daemon runs (managed-runner-concurrency.ts).
--
-- LOCKS. One UPDATE of the matching runner rows; no trigger on "runner" names max_concurrent (0118's availability
-- trigger was dropped in 0164). No catalog change.
--
-- NUMBERING, RE-RUNNABILITY. 2209: the highest on main and every local worktree was 2208 on 2026-12-04. A second run
-- finds no managed runner at 2 that the first did not already raise.

UPDATE "runner" r
   SET "max_concurrent" = 4
  FROM "managed_runner" m
 WHERE m."runner_id" = r."id"
   AND r."max_concurrent" = 2;
