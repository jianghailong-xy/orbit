-- 2097 — `session.owner_last_sent_at`: when the account owner last sent this session a message of their own.
--
-- WHY
-- ===
-- The share sheet (docs/mocks/share-to-orbit-new-session-first/01-board.html, panels A and D) lists a workspace's
-- sessions by when the person last wrote in them. Every clock the list payload carries moves on agent activity too:
-- `updated_at` and `last_turn_at` with every event, `listed_at` whenever a turn ends on the owner. A busy task run or
-- coordinator then sits above the conversations the person actually works in.
--
-- WHAT MOVES IT (sessions/session-owner-last-sent.ts)
-- ===================================================
--   * a person's message at the owner's own doors (`conversation_turn.by_person`, written with no outside sender and no
--     sender session): the application, at enqueue, to that turn's `created_at`;
--   * the opening prompt of a conversation the owner opened at POST /sessions with no task: the application, to the
--     session's `created_at`.
-- Another session's message (session_send, project_send, a coordinator's), a SubAgent's or a background job's wake, a
-- watch's, a schedule's or a task's dispatch, Orbit's own notifications, a guest's and a Feishu sender's do not.
--
-- BACKFILL
-- ========
-- From the turns already written: the newest owner turn per session. `by_person` exists only since 1490, so an older
-- turn counts when it names an owner's app (`sender_client`, 0662: web, ios, macos, android, terminal) — the reading
-- session-turns.ts gives a turn's sender — with no sender session and no outside sender. A conversation the owner
-- opened (opened_by PERSON, a MANUAL run, no task, no context task, no parent session, a prompt that is not Orbit's,
-- not an import) counts from its creation when no later turn of theirs does. A session without either stays NULL.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A nullable column with no default: the ALTER is a catalog change. An older server neither reads nor writes it; a row
-- it writes meanwhile is only a send this column misses until the next one. No trigger, no index: nothing reads it but
-- the payloads, which already read the row.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "owner_last_sent_at" TIMESTAMP(3);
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

UPDATE "session" s
   SET "owner_last_sent_at" = sent."at"
  FROM (
    SELECT ct."session_id", max(ct."created_at") AS "at"
      FROM "conversation_turn" ct
     WHERE ct."kind" IN ('message', 'steer')
       AND ct."sender_session_id" IS NULL
       AND ct."external_sender_source" IS NULL
       AND (ct."by_person" OR ct."sender_client" IN ('web', 'ios', 'macos', 'android', 'terminal'))
     GROUP BY ct."session_id"
  ) sent
 WHERE s."id" = sent."session_id"
   AND s."owner_last_sent_at" IS NULL;

UPDATE "session" s
   SET "owner_last_sent_at" = s."created_at"
 WHERE s."owner_last_sent_at" IS NULL
   AND s."opened_by" = 'PERSON'
   AND s."run_source" = 'MANUAL'
   AND s."task_id" IS NULL
   AND s."context_task_id" IS NULL
   AND s."parent_session_id" IS NULL
   AND NOT s."prompt_by_orbit"
   AND s."imported_at" IS NULL
   AND s."prompt" <> '';
