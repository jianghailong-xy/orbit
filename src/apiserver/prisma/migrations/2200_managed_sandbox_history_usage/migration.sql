-- 2200 — the account's sandbox switch, each sandbox's history, and core-hours (docs/sandbox-design.md §3, §6, §9, §10;
-- the owner's decisions of 2026-12-03).
--
--   * `managed_sandbox_stop_reason` gains TURNED_OFF_IN_SETTINGS: the account's owner turned sandboxes off in Settings
--     (the preference `sandboxesEnabled`, absent = on, so the switch itself needs no column), and every sandbox of the
--     account still running or on its way stopped, its volume kept for the usual 30 days.
--   * `managed_sandbox_event` is a sandbox's history, append-only: created, each stop with its reason, each wake, a
--     failure, and its storage deleted with the purge reason. The row's own columns hold only the last stop.
--   * `managed_sandbox_run` is one run, from RUNNING (or SEEDING) to the moment its stop is recorded, with the
--     millicores it asked for. Core-hours are summed from these intervals, never sampled; a run with no end counts up
--     to now.
--
-- Both tables go with their sandbox (CASCADE); an event's session is SET NULL, as the sandbox's own session columns
-- are. Sandboxes made before this migration get what their columns still say: their creation, their last stop, a
-- failure, their purge, and their last run (none for one that is WAKING, whose last run's end the wake cleared).
--
-- Every statement can run twice. No existing column or constraint is altered. Written as 2190, renumbered to 2192
-- as main reached 2191, then to 2200 as main reached 2198; the project line's purpose migration is 2199.

-- AlterEnum
ALTER TYPE "managed_sandbox_stop_reason" ADD VALUE IF NOT EXISTS 'TURNED_OFF_IN_SETTINGS';

DO $$ BEGIN
  CREATE TYPE "managed_sandbox_event_kind" AS ENUM ('CREATED', 'STOPPED', 'WOKEN', 'FAILED', 'PURGED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "managed_sandbox_event" (
  "id" UUID NOT NULL,
  "sandbox_id" UUID NOT NULL,
  "kind" "managed_sandbox_event_kind" NOT NULL,
  "stop_reason" "managed_sandbox_stop_reason",
  "purge_reason" "managed_sandbox_purge_reason",
  "session_id" UUID,
  "detail" TEXT,
  "at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "managed_sandbox_event_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "managed_sandbox_run" (
  "id" UUID NOT NULL,
  "sandbox_id" UUID NOT NULL,
  "cpu" INTEGER NOT NULL,
  "started_at" TIMESTAMPTZ(3) NOT NULL,
  "ended_at" TIMESTAMPTZ(3),
  CONSTRAINT "managed_sandbox_run_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "managed_sandbox_event_sandbox_id_at_idx" ON "managed_sandbox_event"("sandbox_id", "at");
CREATE INDEX IF NOT EXISTS "managed_sandbox_event_session_id_idx" ON "managed_sandbox_event"("session_id");
CREATE INDEX IF NOT EXISTS "managed_sandbox_run_sandbox_id_started_at_idx" ON "managed_sandbox_run"("sandbox_id", "started_at");

DO $$ BEGIN
  ALTER TABLE "managed_sandbox_event" ADD CONSTRAINT "managed_sandbox_event_sandbox_id_fkey"
    FOREIGN KEY ("sandbox_id") REFERENCES "managed_sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox_event" ADD CONSTRAINT "managed_sandbox_event_session_id_fkey"
    FOREIGN KEY ("session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
  ALTER TABLE "managed_sandbox_run" ADD CONSTRAINT "managed_sandbox_run_sandbox_id_fkey"
    FOREIGN KEY ("sandbox_id") REFERENCES "managed_sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- Backfill: what the columns of a sandbox made before this migration still say.
INSERT INTO "managed_sandbox_event" ("id", "sandbox_id", "kind", "session_id", "at")
SELECT gen_random_uuid(), s."id", 'CREATED', s."created_by_session_id", s."created_at"
  FROM "managed_sandbox" s
 WHERE NOT EXISTS (SELECT 1 FROM "managed_sandbox_event" e WHERE e."sandbox_id" = s."id" AND e."kind" = 'CREATED');

-- Its last stop. A sandbox deleted while it ran has the delete as its one line, as the lifecycle writes it.
INSERT INTO "managed_sandbox_event" ("id", "sandbox_id", "kind", "stop_reason", "at")
SELECT gen_random_uuid(), s."id", 'STOPPED', s."stop_reason", s."stopped_at"
  FROM "managed_sandbox" s
 WHERE s."stop_reason" IS NOT NULL AND s."stopped_at" IS NOT NULL
   AND (s."purged_at" IS NULL OR s."stopped_at" < s."purged_at")
   AND NOT EXISTS (SELECT 1 FROM "managed_sandbox_event" e WHERE e."sandbox_id" = s."id" AND e."kind" = 'STOPPED');

INSERT INTO "managed_sandbox_event" ("id", "sandbox_id", "kind", "detail", "at")
SELECT gen_random_uuid(), s."id", 'FAILED', s."failure", COALESCE(s."stopped_at", s."created_at")
  FROM "managed_sandbox" s
 WHERE s."state" = 'FAILED'
   AND NOT EXISTS (SELECT 1 FROM "managed_sandbox_event" e WHERE e."sandbox_id" = s."id" AND e."kind" = 'FAILED');

INSERT INTO "managed_sandbox_event" ("id", "sandbox_id", "kind", "purge_reason", "at")
SELECT gen_random_uuid(), s."id", 'PURGED', s."purge_reason", s."purged_at"
  FROM "managed_sandbox" s
 WHERE s."purged_at" IS NOT NULL
   AND NOT EXISTS (SELECT 1 FROM "managed_sandbox_event" e WHERE e."sandbox_id" = s."id" AND e."kind" = 'PURGED');

-- Its last run: still open for one that runs now, ended at its stop (or its purge, or now for one that is stopping).
INSERT INTO "managed_sandbox_run" ("id", "sandbox_id", "cpu", "started_at", "ended_at")
SELECT gen_random_uuid(), s."id", s."cpu", s."run_started_at",
       CASE WHEN s."state" IN ('RUNNING', 'SEEDING') THEN NULL
            ELSE GREATEST(s."run_started_at", COALESCE(s."stopped_at", s."purged_at", CURRENT_TIMESTAMP)) END
  FROM "managed_sandbox" s
 WHERE s."run_started_at" IS NOT NULL AND s."state" <> 'WAKING'
   AND NOT EXISTS (SELECT 1 FROM "managed_sandbox_run" r WHERE r."sandbox_id" = s."id");
