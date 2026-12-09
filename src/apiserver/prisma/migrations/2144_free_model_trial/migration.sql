-- 2144 — the OpenCode free-model trial (project 357kd689yOprR7VGEPNiP, docs/opencode-free-model-trial-plan.md):
-- `user.free_model_trial_consented_at`, when the account accepted the trial, and `session.free_trial`, the session runs
-- on it.
--
-- WHY
-- ===
-- A person with no engine signed in and no model key is offered an OpenCode free model on their first send. Consent is
-- asked once per account: the card's press records it here in the same transaction that creates the session, and a
-- later trial session of the same owner starts without the card (sessions.service.ts `create`, `freeTrial`). It is a
-- column rather than a key in `preferences` because it is a record of an acceptance, not a setting: preferences are
-- shallow-merged from PATCH /users/me/preferences and settings cards, and nothing that writes them may erase it.
--
-- `session.free_trial` is what clients label the session by ("<model> · Free trial") and what the workspace default
-- reads to keep a trial from becoming the start of a new session once the owner has a real model.
--
-- BACKWARD COMPATIBLE
-- ===================
-- A nullable timestamp and a boolean with a constant default: both ALTERs are catalog changes. An older server neither
-- reads nor writes them; every session it writes meanwhile is no trial, which is what it is. No trigger, no index, no
-- row written.
--
-- Each ALTER takes its table's lock in 2 s tries, as 2101 does, and the COMMIT between them ends the first one's
-- transaction (Prisma sends a file with a DO as one query, one implicit transaction): `user` is never held while
-- `session` is waited for.
--
-- Numbered 2144: above every migration on main, project/* and pushed orbit/* (highest 2137) and in every local
-- worktree (2143) on 2026-12-03.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "user" ADD COLUMN IF NOT EXISTS "free_model_trial_consented_at" TIMESTAMP(3);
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

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "free_trial" BOOLEAN NOT NULL DEFAULT false;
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
