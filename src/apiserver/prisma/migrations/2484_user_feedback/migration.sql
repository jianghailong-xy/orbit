-- 2484 — Admin → User feedback (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 09): a report sent from the
-- assistant is kept for every admin to read and answer, instead of becoming a task of one admin's.
--
-- WHAT IT ADDS
-- ============
--   On `help_ask_feedback` (2483): `status` (new, planned, resolved or declined), the admin's `note` to the sender, who
--   answered last and when (`answered_by_id`, `answered_at`), the `page` and `client` it was sent from, and the
--   screenshots sent with it (`attachment_ids`, the sender's own attachments), and the sessions admins started from it
--   (`started_session_ids`, of any that still exist).
--
--   `admin_id` is no longer written. It may be NULL, and an admin deleted no longer takes the reports along.
--   `task_id` is now the task an admin made from the report, if one did.
--
--   Rows from before get the page and the client out of the first lines of their description, which the server wrote,
--   and a time sent when they had none: a report is sent once it is kept.
--
-- LOCKS
-- =====
-- ACCESS EXCLUSIVE on `help_ask_feedback`, which holds a handful of rows, and SHARE ROW EXCLUSIVE on `user` for the
-- foreign keys, taken in short tries as 2483 takes its own: 2 s each, 1 s apart, at most 45. It can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- An older server goes on writing its rows, which read as new. It cannot read a row written after this one: it expects
-- an `admin_id`.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "help_ask_feedback"
        ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'new',
        ADD COLUMN IF NOT EXISTS "note" TEXT,
        ADD COLUMN IF NOT EXISTS "page" TEXT,
        ADD COLUMN IF NOT EXISTS "client" TEXT,
        ADD COLUMN IF NOT EXISTS "attachment_ids" UUID[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS "started_session_ids" UUID[] NOT NULL DEFAULT '{}',
        ADD COLUMN IF NOT EXISTS "answered_by_id" UUID,
        ADD COLUMN IF NOT EXISTS "answered_at" TIMESTAMP(3),
        ALTER COLUMN "admin_id" DROP NOT NULL,
        DROP CONSTRAINT IF EXISTS "help_ask_feedback_status_chk",
        DROP CONSTRAINT IF EXISTS "help_ask_feedback_admin_id_fkey",
        DROP CONSTRAINT IF EXISTS "help_ask_feedback_answered_by_id_fkey";
      ALTER TABLE "help_ask_feedback"
        ADD CONSTRAINT "help_ask_feedback_status_chk" CHECK ("status" IN ('new', 'planned', 'resolved', 'declined')),
        ADD CONSTRAINT "help_ask_feedback_admin_id_fkey" FOREIGN KEY ("admin_id")
          REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE,
        ADD CONSTRAINT "help_ask_feedback_answered_by_id_fkey" FOREIGN KEY ("answered_by_id")
          REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE;
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_status_created_at_idx" ON "help_ask_feedback"("status", "created_at");
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_answered_by_id_idx" ON "help_ask_feedback"("answered_by_id");
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2484: "help_ask_feedback" or "user" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2484_user_feedback) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

-- The lines above the report's own block (help-ask-feedback.ts feedbackTaskDescription).
UPDATE "help_ask_feedback"
   SET "page" = COALESCE("page", substring(split_part("description", '```', 1) from E'\nPage: `([^`\n]*)`')),
       "client" = COALESCE("client", substring(split_part("description", '```', 1) from E'\nOrbit: `([^`\n]*)`')),
       "sent_at" = COALESCE("sent_at", "created_at");
