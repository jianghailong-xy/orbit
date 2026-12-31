-- 2347: an account owns projects and the records of their decisions. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"project"'::regclass AND conname = 'project_owner_id_account_fkey');
      ALTER TABLE "project" ADD CONSTRAINT "project_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "project_handoff_approval" ADD CONSTRAINT "project_handoff_approval_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "project_completion_contract" ADD CONSTRAINT "project_completion_contract_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      ALTER TABLE "project_ratified_action_commit" ADD CONSTRAINT "project_ratified_action_commit_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      ALTER TABLE "project_ratified_action_intent" ADD CONSTRAINT "project_ratified_action_intent_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      ALTER TABLE "project_criteria_decision" ADD CONSTRAINT "project_criteria_decision_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2347: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2347_owner_account_projects) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "project" VALIDATE CONSTRAINT "project_owner_id_account_fkey";
ALTER TABLE "project_handoff_approval" VALIDATE CONSTRAINT "project_handoff_approval_owner_id_account_fkey";
ALTER TABLE "project_completion_contract" VALIDATE CONSTRAINT "project_completion_contract_owner_id_account_fkey";
ALTER TABLE "project_ratified_action_commit" VALIDATE CONSTRAINT "project_ratified_action_commit_owner_id_account_fkey";
ALTER TABLE "project_ratified_action_intent" VALIDATE CONSTRAINT "project_ratified_action_intent_owner_id_account_fkey";
ALTER TABLE "project_criteria_decision" VALIDATE CONSTRAINT "project_criteria_decision_owner_id_account_fkey";
RESET statement_timeout;
RESET lock_timeout;
COMMIT;

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "project", "project_handoff_approval", "project_completion_contract",
        "project_ratified_action_commit", "project_ratified_action_intent", "project_criteria_decision", "user" IN
        ACCESS EXCLUSIVE MODE;
      ALTER TABLE "project" DROP CONSTRAINT "project_owner_id_fkey";
      ALTER TABLE "project" RENAME CONSTRAINT "project_owner_id_account_fkey" TO "project_owner_id_fkey";
      ALTER TABLE "project_handoff_approval" DROP CONSTRAINT "project_handoff_approval_owner_id_fkey";
      ALTER TABLE "project_handoff_approval" RENAME CONSTRAINT "project_handoff_approval_owner_id_account_fkey" TO "project_handoff_approval_owner_id_fkey";
      ALTER TABLE "project_completion_contract" DROP CONSTRAINT "project_completion_contract_owner_id_fkey";
      ALTER TABLE "project_completion_contract" RENAME CONSTRAINT "project_completion_contract_owner_id_account_fkey" TO "project_completion_contract_owner_id_fkey";
      ALTER TABLE "project_ratified_action_commit" DROP CONSTRAINT "project_ratified_action_commit_owner_id_fkey";
      ALTER TABLE "project_ratified_action_commit" RENAME CONSTRAINT "project_ratified_action_commit_owner_id_account_fkey" TO "project_ratified_action_commit_owner_id_fkey";
      ALTER TABLE "project_ratified_action_intent" DROP CONSTRAINT "project_ratified_action_intent_owner_id_fkey";
      ALTER TABLE "project_ratified_action_intent" RENAME CONSTRAINT "project_ratified_action_intent_owner_id_account_fkey" TO "project_ratified_action_intent_owner_id_fkey";
      ALTER TABLE "project_criteria_decision" DROP CONSTRAINT "project_criteria_decision_owner_id_fkey";
      ALTER TABLE "project_criteria_decision" RENAME CONSTRAINT "project_criteria_decision_owner_id_account_fkey" TO "project_criteria_decision_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2347: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2347_owner_account_projects) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
