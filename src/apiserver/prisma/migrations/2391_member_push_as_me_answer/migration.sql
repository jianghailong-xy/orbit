-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2391: a member answers, once per team, whether Push as me may use their GitHub connection (docs/team-design.md §8.2).
--
-- WHAT IT ADDS
-- ------------
--   account_member.push_as_me_answer, push_as_me_answered_at
--                    the member's own answer for this team, and when they gave it. Both NULL until they answer, and again
--                    once they leave, so somebody who joins again is asked again. A personal account's row is never read.
-- Every existing membership starts unanswered, so a team's landings go through pull requests until its members allow it.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes the two columns.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on account_member. The columns are nullable with no default, so no row is rewritten; the CHECK reads
-- the table once, one small row per membership. As in 2377, try for 100 ms at a time, 1 s apart, up to 100 tries.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2391: on 2026-12-23 the highest number on any branch or local worktree was 2390.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE TYPE "push_as_me_answer" AS ENUM ('ALLOWED', 'REFUSED');

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "account_member"
        ADD COLUMN "push_as_me_answer" "push_as_me_answer",
        ADD COLUMN "push_as_me_answered_at" TIMESTAMPTZ(3),
        ADD CONSTRAINT "account_member_push_as_me_answer_chk"
          CHECK (("push_as_me_answer" IS NULL) = ("push_as_me_answered_at" IS NULL));
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2391: account_member was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2391_member_push_as_me_answer) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
