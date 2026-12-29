-- 2483 — the guide's Send feedback card (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 08): a bug
-- report or a feature request a person sent an admin from the assistant (help/help-ask-feedback.ts).
--
-- WHAT IT ADDS
-- ============
--   `help_ask_feedback` — one sent card, by the id it was offered under: the Ask it came from (`ask_id`), who sent it
--   (`owner_id`), who received it (`admin_id`), `kind` (bug or request), the `title` and `report` as sent, and the
--   `description` of the admin's task. The row is written before that task is made from it, so a retry makes the same
--   task; `task_id` and `sent_at` are set once it exists. The admin deleting the task clears `task_id` and leaves the
--   card sent.
--
--   The sender, the Ask or the admin deleted takes the row along.
--
-- LOCKS
-- =====
-- The foreign keys take SHARE ROW EXCLUSIVE on `user`, `help_ask_conversation` and `task` for a moment, taken in short
-- tries as 2329 takes its own: 2 s each, 1 s apart, at most 45. The table is new and empty. Every statement can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table nothing older reads or writes.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "help_ask_feedback" (
        "id"          UUID NOT NULL,
        "ask_id"      UUID NOT NULL,
        "owner_id"    UUID NOT NULL,
        "admin_id"    UUID NOT NULL,
        "kind"        TEXT NOT NULL,
        "title"       TEXT NOT NULL,
        "report"      TEXT NOT NULL,
        "description" TEXT NOT NULL,
        "task_id"     UUID,
        "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        "sent_at"     TIMESTAMP(3),
        CONSTRAINT "help_ask_feedback_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "help_ask_feedback_kind_chk" CHECK ("kind" IN ('bug', 'request')),
        CONSTRAINT "help_ask_feedback_ask_id_fkey" FOREIGN KEY ("ask_id")
          REFERENCES "help_ask_conversation"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "help_ask_feedback_owner_id_fkey" FOREIGN KEY ("owner_id")
          REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "help_ask_feedback_admin_id_fkey" FOREIGN KEY ("admin_id")
          REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "help_ask_feedback_task_id_fkey" FOREIGN KEY ("task_id")
          REFERENCES "task"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_ask_id_idx" ON "help_ask_feedback"("ask_id");
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_owner_id_created_at_idx" ON "help_ask_feedback"("owner_id", "created_at");
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_admin_id_created_at_idx" ON "help_ask_feedback"("admin_id", "created_at");
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_task_id_idx" ON "help_ask_feedback"("task_id");
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2483: "user", "help_ask_conversation" or "task" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2483_help_ask_feedback) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
