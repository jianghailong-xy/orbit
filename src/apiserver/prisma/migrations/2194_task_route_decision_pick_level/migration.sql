-- 2194 — `task_route_decision.pick_level`: the tier the routed run runs at (docs/model-routing-design.md §3.3).
--
-- WHY
-- ===
-- `level` is the tier a run ASKED. When nothing in that tier could run, the router picks from another fit (a tier
-- above, or one tier below), and the run runs at the pick's own tier row. Escalation after a failure counted the asked
-- tier: asked M, ran Opus at its L row, failed, and the next run asked L, the same Opus at the same effort; asked L,
-- ran a tier M model, failed, and the next run asked XL without a proper try at L. The owner ruled on 2026-12-03 that
-- escalation starts from the tier the failed run ran at, so the decision has to keep it.
--
-- It is a column rather than a key in `features` because the run history reads it for every work run of a task on
-- every dispatch (task-route-decision.ts readRunHistory), beside `level`, and `features` is the audit snapshot of the
-- router's inputs, not of what it picked.
--
-- BACKWARD COMPATIBLE
-- ===================
-- One nullable column with no default and a CHECK added NOT VALID, then validated: catalog changes, no row rewritten.
-- Existing rows keep NULL, which the router reads as "no pick tier recorded" and escalates from the asked tier as
-- before. An older server neither reads nor writes the column; the rows it writes meanwhile hold NULL.
--
-- The ALTER takes the table's lock in 2 s tries, as 2101 and 2144 do.
--
-- Numbered 2194: above every migration on origin/main and on the 150 most recently committed local and remote
-- branches (highest 2193) on 2026-12-03.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "task_route_decision" ADD COLUMN IF NOT EXISTS "pick_level" TEXT;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'task_route_decision_pick_level_check' AND conrelid = '"task_route_decision"'::regclass
      ) THEN
        ALTER TABLE "task_route_decision" ADD CONSTRAINT "task_route_decision_pick_level_check"
          CHECK ("pick_level" IS NULL OR "pick_level" IN ('S', 'M', 'L', 'XL')) NOT VALID;
      END IF;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      tries := tries + 1;
      IF tries >= 60 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

COMMIT;

-- Every existing row holds NULL, so the scan passes; it holds only a SHARE UPDATE EXCLUSIVE lock.
ALTER TABLE "task_route_decision" VALIDATE CONSTRAINT "task_route_decision_pick_level_check";
