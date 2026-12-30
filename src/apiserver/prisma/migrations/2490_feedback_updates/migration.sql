-- 2490 — updates on a feedback report (docs/guide-in-ask-design.md §4.9, board docs/mocks/guide-in-ask 11): what the
-- admins, and the agents they give a report to, tell the person who sent it. It takes the place of the one note.
--
-- WHAT IT ADDS
-- ============
--   `help_ask_feedback_update` — one update: the `note`, the `status` it moved the report to, or both; who wrote it
--   (`author_id`), from which session when an agent did (`session_id`, not a foreign key: the update outlives it), and
--   when its sender read it (`read_at`). The report deleted takes its updates along; the author deleted does not.
--
--   An answer given before this becomes the report's first update, already read. `help_ask_feedback.note`,
--   `answered_by_id` and `answered_at` are not written any more.
--
-- LOCKS
-- =====
-- SHARE ROW EXCLUSIVE on `help_ask_feedback` and `user` for the foreign keys, taken in short tries as 2487 takes its
-- own: 2 s each, 1 s apart, at most 45. The table is new. It can run twice.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A new table nothing older reads or writes. An answer an older server saves after this moves the status and is not
-- listed as an update.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      CREATE TABLE IF NOT EXISTS "help_ask_feedback_update" (
        "id"          UUID NOT NULL,
        "feedback_id" UUID NOT NULL,
        "author_id"   UUID,
        "session_id"  UUID,
        "status"      TEXT,
        "note"        TEXT,
        "read_at"     TIMESTAMP(3),
        "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "help_ask_feedback_update_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "help_ask_feedback_update_status_chk" CHECK ("status" IN ('new', 'planned', 'resolved', 'declined')),
        CONSTRAINT "help_ask_feedback_update_says_chk" CHECK ("status" IS NOT NULL OR "note" IS NOT NULL),
        CONSTRAINT "help_ask_feedback_update_feedback_id_fkey" FOREIGN KEY ("feedback_id")
          REFERENCES "help_ask_feedback"("id") ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "help_ask_feedback_update_author_id_fkey" FOREIGN KEY ("author_id")
          REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE
      );
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_update_feedback_id_created_at_idx" ON "help_ask_feedback_update"("feedback_id", "created_at");
      CREATE INDEX IF NOT EXISTS "help_ask_feedback_update_author_id_idx" ON "help_ask_feedback_update"("author_id");
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2490: "help_ask_feedback" or "user" was not free in 45 tries of 2 s each. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2490_feedback_updates) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

INSERT INTO "help_ask_feedback_update" ("id", "feedback_id", "author_id", "status", "note", "read_at", "created_at")
SELECT gen_random_uuid(), f."id", f."answered_by_id", NULLIF(f."status", 'new'), f."note", f."answered_at", f."answered_at"
  FROM "help_ask_feedback" f
 WHERE f."answered_at" IS NOT NULL AND (f."status" <> 'new' OR f."note" IS NOT NULL)
   AND NOT EXISTS (SELECT 1 FROM "help_ask_feedback_update" u WHERE u."feedback_id" = f."id");
