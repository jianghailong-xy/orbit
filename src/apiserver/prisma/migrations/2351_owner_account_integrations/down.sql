-- Reverses 2351: the same three steps, back to "user", as 2344's down.sql. Not read by Prisma; re-runnable.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  IF EXISTS (SELECT 1 FROM "account" WHERE "kind" = 'TEAM') THEN
    RAISE EXCEPTION '2351 down: a TEAM account exists, and no user has its id: nothing was changed';
  END IF;
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"feishu_app"'::regclass AND conname = 'feishu_app_owner_id_user_fkey');
      ALTER TABLE "feishu_app" ADD CONSTRAINT "feishu_app_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_connect_code" ADD CONSTRAINT "feishu_connect_code_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_message" ADD CONSTRAINT "feishu_message_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_thread" ADD CONSTRAINT "feishu_thread_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_chat_route" ADD CONSTRAINT "feishu_chat_route_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_outbox" ADD CONSTRAINT "feishu_outbox_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "github_connection" ADD CONSTRAINT "github_connection_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "github_oauth_flow" ADD CONSTRAINT "github_oauth_flow_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "github_pull_request" ADD CONSTRAINT "github_pull_request_owner_id_user_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2351 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "feishu_app" VALIDATE CONSTRAINT "feishu_app_owner_id_user_fkey";
ALTER TABLE "feishu_connect_code" VALIDATE CONSTRAINT "feishu_connect_code_owner_id_user_fkey";
ALTER TABLE "feishu_message" VALIDATE CONSTRAINT "feishu_message_owner_id_user_fkey";
ALTER TABLE "feishu_thread" VALIDATE CONSTRAINT "feishu_thread_owner_id_user_fkey";
ALTER TABLE "feishu_chat_route" VALIDATE CONSTRAINT "feishu_chat_route_owner_id_user_fkey";
ALTER TABLE "feishu_outbox" VALIDATE CONSTRAINT "feishu_outbox_owner_id_user_fkey";
ALTER TABLE "github_connection" VALIDATE CONSTRAINT "github_connection_owner_id_user_fkey";
ALTER TABLE "github_oauth_flow" VALIDATE CONSTRAINT "github_oauth_flow_owner_id_user_fkey";
ALTER TABLE "github_pull_request" VALIDATE CONSTRAINT "github_pull_request_owner_id_user_fkey";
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
      LOCK TABLE "feishu_app", "feishu_connect_code", "feishu_message", "feishu_thread", "feishu_chat_route",
        "feishu_outbox", "github_connection", "github_oauth_flow", "github_pull_request", "account" IN ACCESS
        EXCLUSIVE MODE;
      ALTER TABLE "feishu_app" DROP CONSTRAINT "feishu_app_owner_id_fkey";
      ALTER TABLE "feishu_app" RENAME CONSTRAINT "feishu_app_owner_id_user_fkey" TO "feishu_app_owner_id_fkey";
      ALTER TABLE "feishu_connect_code" DROP CONSTRAINT "feishu_connect_code_owner_id_fkey";
      ALTER TABLE "feishu_connect_code" RENAME CONSTRAINT "feishu_connect_code_owner_id_user_fkey" TO "feishu_connect_code_owner_id_fkey";
      ALTER TABLE "feishu_message" DROP CONSTRAINT "feishu_message_owner_id_fkey";
      ALTER TABLE "feishu_message" RENAME CONSTRAINT "feishu_message_owner_id_user_fkey" TO "feishu_message_owner_id_fkey";
      ALTER TABLE "feishu_thread" DROP CONSTRAINT "feishu_thread_owner_id_fkey";
      ALTER TABLE "feishu_thread" RENAME CONSTRAINT "feishu_thread_owner_id_user_fkey" TO "feishu_thread_owner_id_fkey";
      ALTER TABLE "feishu_chat_route" DROP CONSTRAINT "feishu_chat_route_owner_id_fkey";
      ALTER TABLE "feishu_chat_route" RENAME CONSTRAINT "feishu_chat_route_owner_id_user_fkey" TO "feishu_chat_route_owner_id_fkey";
      ALTER TABLE "feishu_outbox" DROP CONSTRAINT "feishu_outbox_owner_id_fkey";
      ALTER TABLE "feishu_outbox" RENAME CONSTRAINT "feishu_outbox_owner_id_user_fkey" TO "feishu_outbox_owner_id_fkey";
      ALTER TABLE "github_connection" DROP CONSTRAINT "github_connection_owner_id_fkey";
      ALTER TABLE "github_connection" RENAME CONSTRAINT "github_connection_owner_id_user_fkey" TO "github_connection_owner_id_fkey";
      ALTER TABLE "github_oauth_flow" DROP CONSTRAINT "github_oauth_flow_owner_id_fkey";
      ALTER TABLE "github_oauth_flow" RENAME CONSTRAINT "github_oauth_flow_owner_id_user_fkey" TO "github_oauth_flow_owner_id_fkey";
      ALTER TABLE "github_pull_request" DROP CONSTRAINT "github_pull_request_owner_id_fkey";
      ALTER TABLE "github_pull_request" RENAME CONSTRAINT "github_pull_request_owner_id_user_fkey" TO "github_pull_request_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2351 down: a table was not free in 100 tries. Run it again once what holds it has ended.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
