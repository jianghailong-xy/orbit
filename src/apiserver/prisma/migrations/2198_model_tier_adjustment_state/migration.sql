-- 2198 — the adaptive tiers' adjustment state (docs/model-tier-adaptive-design.md §7.2, §7.1, §8): eight columns on
-- `model_tier`, the history table `model_tier_event`, and the one-row table `model_tier_adaptive_state` with the three
-- switches.
--
-- WHY
-- ===
-- A row of the model tier table can be moved by how its model performs. The row itself records what Undo needs and what
-- routing reads: the lock (`auto_locked`), the tiers a person last set while an automatic change is in effect
-- (`base_tiers`), the newest applied change not undone (`adjustment_event_id`), the bench (`benched_at`), the start of
-- the evidence that counts (`evidence_since`), the open tier trial (`trial_tier`, `trial_started_at`) and what the
-- daily job last found per tier (`standing`). `model_tier_event` is the history: one row per decision, the job's and a
-- person's, never updated except to mark an undo. `model_tier_adaptive_state` holds the three switches, all ON from
-- this migration on (the owner ruled out an observe-only period, §2 e), the last evaluation, the rule version and each
-- tier's eligible first runs a day.
--
-- Admin → Model tiers writes the lock, undo, put back and the switches with this change; routing reads `benched_at`
-- and `base_tiers`. Nothing writes a bench, a change or a standing yet: the daily job is a later change.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Additive only. `auto_locked` has a constant default, so no row is rewritten; the other seven columns are nullable
-- with no default. `model_tier` holds one row per model (19 as seeded), so its three new CHECKs are added valid: the
-- scan they need reads those few rows, all of which hold NULL. Two new tables, one seeded with its one row. An older
-- server neither reads nor writes any of it.
--
-- No foreign key anywhere: an event outlives a deleted row, `adjustment_event_id` names an event that is never
-- deleted, and the user columns (`actor_id`, `undone_by_id`, `updated_by_id`) are cleared by the account purge
-- (users/account-purge.ts), as `email_settings.updated_by_id` is.
--
-- The ALTER takes the table's lock in 2 s tries, as 2196 does: routing reads `model_tier` on every decision.
--
-- Numbered 2198: above every migration on origin/main (highest 2197) on 2026-12-03.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "model_tier"
        ADD COLUMN IF NOT EXISTS "auto_locked"         BOOLEAN NOT NULL DEFAULT false,
        ADD COLUMN IF NOT EXISTS "base_tiers"          JSONB,
        ADD COLUMN IF NOT EXISTS "adjustment_event_id" UUID,
        ADD COLUMN IF NOT EXISTS "benched_at"          TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "evidence_since"      TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "trial_tier"          TEXT,
        ADD COLUMN IF NOT EXISTS "trial_started_at"    TIMESTAMPTZ(3),
        ADD COLUMN IF NOT EXISTS "standing"            JSONB;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'model_tier_base_tiers_chk' AND conrelid = '"model_tier"'::regclass
      ) THEN
        ALTER TABLE "model_tier" ADD CONSTRAINT "model_tier_base_tiers_chk"
          CHECK ("base_tiers" IS NULL OR jsonb_typeof("base_tiers") = 'object');
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'model_tier_standing_chk' AND conrelid = '"model_tier"'::regclass
      ) THEN
        ALTER TABLE "model_tier" ADD CONSTRAINT "model_tier_standing_chk"
          CHECK ("standing" IS NULL OR jsonb_typeof("standing") = 'object');
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conname = 'model_tier_trial_chk' AND conrelid = '"model_tier"'::regclass
      ) THEN
        -- An open episode has both its tier and its start, and the tier is a size.
        ALTER TABLE "model_tier" ADD CONSTRAINT "model_tier_trial_chk"
          CHECK (("trial_tier" IS NULL) = ("trial_started_at" IS NULL)
                 AND ("trial_tier" IS NULL OR "trial_tier" IN ('S', 'M', 'L', 'XL')));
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

-- The history (§7.2). `row_name` is the row's name when written. `tier` is the tier added, removed, tried or shown
-- worse; NULL for a lock or an unlock. `actor_id` is NULL for the job. `evidence` holds counts, never a task or an owner.
CREATE TABLE IF NOT EXISTS "model_tier_event" (
  "id"           UUID           NOT NULL,
  "row_id"       UUID           NOT NULL,
  "row_name"     TEXT           NOT NULL,
  "kind"         TEXT           NOT NULL,
  "tier"         TEXT,
  "tiers_before" JSONB          NOT NULL,
  "tiers_after"  JSONB          NOT NULL,
  "evidence"     JSONB,
  "actor_id"     UUID,
  "undone_at"    TIMESTAMPTZ(3),
  "undone_by_id" UUID,
  "created_at"   TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "model_tier_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "model_tier_event_kind_chk" CHECK ("kind" IN (
    'PROMOTE', 'DEMOTE', 'BENCH', 'TRIAL_OPENED', 'TRIAL_FAILED', 'TRIAL_NOT_PROVEN', 'SKIPPED_ENGINES_DISAGREE',
    'SHOWN_WORSE', 'UNDO', 'LOCK', 'UNLOCK', 'PUT_BACK')),
  CONSTRAINT "model_tier_event_tier_chk" CHECK ("tier" IS NULL OR "tier" IN ('S', 'M', 'L', 'XL')),
  CONSTRAINT "model_tier_event_tiers_chk"
    CHECK (jsonb_typeof("tiers_before") = 'object' AND jsonb_typeof("tiers_after") = 'object')
);

CREATE INDEX IF NOT EXISTS "model_tier_event_row_id_created_at_idx" ON "model_tier_event" ("row_id", "created_at");

-- The switches and what the job last counted (§7.1), one row, as `email_settings` is (0516).
CREATE TABLE IF NOT EXISTS "model_tier_adaptive_state" (
  "id"                  SMALLINT       NOT NULL DEFAULT 1,
  "enabled"             BOOLEAN        NOT NULL DEFAULT true,
  "tier_trials"         BOOLEAN        NOT NULL DEFAULT true,
  "exploration"         BOOLEAN        NOT NULL DEFAULT true,
  "last_evaluated_at"   TIMESTAMPTZ(3),
  "rule_version"        INTEGER,
  "eligible_first_runs" JSONB,
  "updated_by_id"       UUID,
  "updated_at"          TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "model_tier_adaptive_state_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "model_tier_adaptive_state_one_row_chk" CHECK ("id" = 1)
);

INSERT INTO "model_tier_adaptive_state" ("id") VALUES (1) ON CONFLICT ("id") DO NOTHING;
