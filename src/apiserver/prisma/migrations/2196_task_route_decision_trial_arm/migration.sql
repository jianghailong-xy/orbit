-- 2196 — `task_route_decision.trial_arm` and `trial_row_id`: what a tier trial or an exploration run is recorded
-- with (docs/model-tier-adaptive-design.md §6.6, §6.12, §8).
--
-- WHY
-- ===
-- The adaptive tiers attribute a task's first run by the tier it ran at (`pick_level`, 2194) and by how it was picked:
-- the router's own pick, a tier trial (`trial`, beside its `control` runs) or an own-tier exploration run (`explore`),
-- each with the model tier table row tried or explored. They are columns, not keys of `features`, because the daily
-- job reads both arms of an episode by row across all owners, and the daily cap counts a row's runs at dispatch.
-- Nothing writes them yet: the draw is a later change.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Two nullable columns with no default, a CHECK added NOT VALID, then validated, and a partial index over the rows that
-- name a row (none exists yet): catalog changes, no row rewritten. An older server neither reads nor writes them. No
-- foreign key on `trial_row_id`: a decision outlives a deleted row.
--
-- The ALTER takes the table's lock in 2 s tries, as 2194 does. The index is built in the same try: its predicate holds
-- for no existing row, and the table holds one row per dispatch.
--
-- Numbered 2196: above every migration on origin/main (highest 2194) and on the 200 most recently committed local and
-- remote branches (highest 2195) on 2026-12-03.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "task_route_decision" ADD COLUMN IF NOT EXISTS "trial_arm" TEXT;
      ALTER TABLE "task_route_decision" ADD COLUMN IF NOT EXISTS "trial_row_id" UUID;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'task_route_decision_trial_arm_check' AND conrelid = '"task_route_decision"'::regclass
      ) THEN
        ALTER TABLE "task_route_decision" ADD CONSTRAINT "task_route_decision_trial_arm_check"
          CHECK ("trial_arm" IS NULL OR "trial_arm" IN ('trial', 'control', 'explore')) NOT VALID;
      END IF;
      CREATE INDEX IF NOT EXISTS "task_route_decision_trial_row_id_created_at_idx"
        ON "task_route_decision" ("trial_row_id", "created_at") WHERE "trial_row_id" IS NOT NULL;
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
ALTER TABLE "task_route_decision" VALIDATE CONSTRAINT "task_route_decision_trial_arm_check";
