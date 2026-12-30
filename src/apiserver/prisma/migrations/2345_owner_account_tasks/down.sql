-- Reverses 2345: the same three steps, back to "user", as 2344's down.sql. Not read by Prisma; re-runnable.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "kind" = 'TEAM') THEN
    RAISE EXCEPTION '2345 down: a TEAM account exists, and no user has its id: nothing was changed';
  END IF;
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"task_list"'::regclass AND conname = 'task_list_owner_id_user_fkey');
      ALTER TABLE "task_list" ADD CONSTRAINT "task_list_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "task" ADD CONSTRAINT "task_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE RESTRICT ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "task_comment_mention_delivery" ADD CONSTRAINT "task_comment_mention_delivery_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      ALTER TABLE "task_run_request" ADD CONSTRAINT "task_run_request_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "task_route_decision" ADD CONSTRAINT "task_route_decision_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "create_request_receipt" ADD CONSTRAINT "create_request_receipt_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2345 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "task_list" VALIDATE CONSTRAINT "task_list_owner_id_user_fkey";
ALTER TABLE "task" VALIDATE CONSTRAINT "task_owner_id_user_fkey";
ALTER TABLE "task_comment_mention_delivery" VALIDATE CONSTRAINT "task_comment_mention_delivery_owner_id_user_fkey";
ALTER TABLE "task_run_request" VALIDATE CONSTRAINT "task_run_request_owner_id_user_fkey";
ALTER TABLE "task_route_decision" VALIDATE CONSTRAINT "task_route_decision_owner_id_user_fkey";
ALTER TABLE "create_request_receipt" VALIDATE CONSTRAINT "create_request_receipt_owner_id_user_fkey";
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
      LOCK TABLE "task_list", "task", "task_comment_mention_delivery", "task_run_request", "task_route_decision",
        "create_request_receipt", "account" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "task_list" DROP CONSTRAINT "task_list_owner_id_fkey";
      ALTER TABLE "task_list" RENAME CONSTRAINT "task_list_owner_id_user_fkey" TO "task_list_owner_id_fkey";
      ALTER TABLE "task" DROP CONSTRAINT "task_owner_id_fkey";
      ALTER TABLE "task" RENAME CONSTRAINT "task_owner_id_user_fkey" TO "task_owner_id_fkey";
      ALTER TABLE "task_comment_mention_delivery" DROP CONSTRAINT "task_comment_mention_delivery_owner_id_fkey";
      ALTER TABLE "task_comment_mention_delivery" RENAME CONSTRAINT "task_comment_mention_delivery_owner_id_user_fkey" TO "task_comment_mention_delivery_owner_id_fkey";
      ALTER TABLE "task_run_request" DROP CONSTRAINT "task_run_request_owner_id_fkey";
      ALTER TABLE "task_run_request" RENAME CONSTRAINT "task_run_request_owner_id_user_fkey" TO "task_run_request_owner_id_fkey";
      ALTER TABLE "task_route_decision" DROP CONSTRAINT "task_route_decision_owner_id_fkey";
      ALTER TABLE "task_route_decision" RENAME CONSTRAINT "task_route_decision_owner_id_user_fkey" TO "task_route_decision_owner_id_fkey";
      ALTER TABLE "create_request_receipt" DROP CONSTRAINT "create_request_receipt_owner_id_fkey";
      ALTER TABLE "create_request_receipt" RENAME CONSTRAINT "create_request_receipt_owner_id_user_fkey" TO "create_request_receipt_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2345 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
