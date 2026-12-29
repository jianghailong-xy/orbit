-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2390: each decision names the person who made it (docs/team-design.md §5).
--
-- WHY
-- ---
-- In a personal account the account's id was the person's, so a decision either stored that id or stored nobody. A
-- team's work is owned by the team, which is nobody, and one of its members decides.
--
-- WHAT CHANGES
-- ------------
--   task_owner_decision                0267's CHECK held decided_by_id to owner_id, so in a team every Confirm done and
--                                      Send back failed on it. It now says a person decided, not an agent; which person
--                                      may is the door's to say (auth/work-decisions.ts)
--   project.done_by_id                 who recorded the project done. NULL when Orbit derived it
--   project_criterion_confirmation     decided_by_id, who confirmed the criterion, and withdrawn_by_id, who took that
--                                      back. NULL when its coordinator or an Agent check did
--   project_promotion.decided_by_id    who declined the merge or called it back (confirmed_by_user_id: who confirmed it)
--   project_landing_candidate
--     .decided_by_id                   who approved, declined or called back the landing. NULL when nobody was asked
--   session.merge_requested_by_id      who pressed Merge, where merge_requested_by is USER
--   owner_request_secret.entered_by_id who entered the key. Its request is answered later, when the runner has it
--   wiki_chat_draft.decided_by_id      who applied, edited or discarded a wiki chat's card
--   drive_chat_change_group
--     .decided_by_id                   who applied the changes a Drive chat was held at
--   drive_chat_question.decided_by_id  who answered a Drive chat's question
--   device_enrollment.account_id,
--   feishu_setup_session.account_id    the account a runner's sign-in or a Feishu setup code was approved or denied in.
--                                      The person who did was read as that account until now
-- The columns are history, with no foreign key, as approval.decided_by_id has none. They are NULL on every row there is:
-- a decision made before this file was the account's own person's, in their own account.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes the columns, and what it writes to
-- task_owner_decision passed the narrower CHECK.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on the twelve tables, for catalog changes only: the columns are nullable, and the CHECK is added NOT
-- VALID and then validated, which reads task_owner_decision without blocking its writers. Asked for 100 ms at a time,
-- all given back when one is not free, 1 s apart, up to 100 tries (as 2360), so no request queues behind it. No row is
-- written.
--
-- NUMBERING
-- ---------
-- 2390: on 2026-12-22 the highest number on any branch or local worktree was 2380.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "merge_requested_by_id" UUID;
      ALTER TABLE "project" ADD COLUMN IF NOT EXISTS "done_by_id" UUID;
      ALTER TABLE "project_criterion_confirmation"
        ADD COLUMN IF NOT EXISTS "decided_by_id" UUID,
        ADD COLUMN IF NOT EXISTS "withdrawn_by_id" UUID;
      ALTER TABLE "project_promotion" ADD COLUMN IF NOT EXISTS "decided_by_id" UUID;
      ALTER TABLE "project_landing_candidate" ADD COLUMN IF NOT EXISTS "decided_by_id" UUID;
      ALTER TABLE "owner_request_secret" ADD COLUMN IF NOT EXISTS "entered_by_id" UUID;
      ALTER TABLE "wiki_chat_draft" ADD COLUMN IF NOT EXISTS "decided_by_id" UUID;
      ALTER TABLE "drive_chat_change_group" ADD COLUMN IF NOT EXISTS "decided_by_id" UUID;
      ALTER TABLE "drive_chat_question" ADD COLUMN IF NOT EXISTS "decided_by_id" UUID;
      ALTER TABLE "device_enrollment" ADD COLUMN IF NOT EXISTS "account_id" UUID;
      ALTER TABLE "feishu_setup_session" ADD COLUMN IF NOT EXISTS "account_id" UUID;
      ALTER TABLE "task_owner_decision"
        DROP CONSTRAINT IF EXISTS "task_owner_decision_by_owner",
        DROP CONSTRAINT IF EXISTS "task_owner_decision_by_a_person",
        ADD CONSTRAINT "task_owner_decision_by_a_person" CHECK ("decided_by_type" = 'USER') NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2390: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2390_decided_by_a_person) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "task_owner_decision" VALIDATE CONSTRAINT "task_owner_decision_by_a_person";
