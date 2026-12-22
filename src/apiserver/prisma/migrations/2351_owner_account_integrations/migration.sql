-- 2351: an account owns the Feishu and GitHub connections. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"feishu_app"'::regclass AND conname = 'feishu_app_owner_id_account_fkey');
      ALTER TABLE "feishu_app" ADD CONSTRAINT "feishu_app_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_connect_code" ADD CONSTRAINT "feishu_connect_code_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_message" ADD CONSTRAINT "feishu_message_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_thread" ADD CONSTRAINT "feishu_thread_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_chat_route" ADD CONSTRAINT "feishu_chat_route_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "feishu_outbox" ADD CONSTRAINT "feishu_outbox_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "github_connection" ADD CONSTRAINT "github_connection_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "github_oauth_flow" ADD CONSTRAINT "github_oauth_flow_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "github_pull_request" ADD CONSTRAINT "github_pull_request_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2351: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2351_owner_account_integrations) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "feishu_app" VALIDATE CONSTRAINT "feishu_app_owner_id_account_fkey";
ALTER TABLE "feishu_connect_code" VALIDATE CONSTRAINT "feishu_connect_code_owner_id_account_fkey";
ALTER TABLE "feishu_message" VALIDATE CONSTRAINT "feishu_message_owner_id_account_fkey";
ALTER TABLE "feishu_thread" VALIDATE CONSTRAINT "feishu_thread_owner_id_account_fkey";
ALTER TABLE "feishu_chat_route" VALIDATE CONSTRAINT "feishu_chat_route_owner_id_account_fkey";
ALTER TABLE "feishu_outbox" VALIDATE CONSTRAINT "feishu_outbox_owner_id_account_fkey";
ALTER TABLE "github_connection" VALIDATE CONSTRAINT "github_connection_owner_id_account_fkey";
ALTER TABLE "github_oauth_flow" VALIDATE CONSTRAINT "github_oauth_flow_owner_id_account_fkey";
ALTER TABLE "github_pull_request" VALIDATE CONSTRAINT "github_pull_request_owner_id_account_fkey";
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
        "feishu_outbox", "github_connection", "github_oauth_flow", "github_pull_request", "user" IN ACCESS EXCLUSIVE
        MODE;
      ALTER TABLE "feishu_app" DROP CONSTRAINT "feishu_app_owner_id_fkey";
      ALTER TABLE "feishu_app" RENAME CONSTRAINT "feishu_app_owner_id_account_fkey" TO "feishu_app_owner_id_fkey";
      ALTER TABLE "feishu_connect_code" DROP CONSTRAINT "feishu_connect_code_owner_id_fkey";
      ALTER TABLE "feishu_connect_code" RENAME CONSTRAINT "feishu_connect_code_owner_id_account_fkey" TO "feishu_connect_code_owner_id_fkey";
      ALTER TABLE "feishu_message" DROP CONSTRAINT "feishu_message_owner_id_fkey";
      ALTER TABLE "feishu_message" RENAME CONSTRAINT "feishu_message_owner_id_account_fkey" TO "feishu_message_owner_id_fkey";
      ALTER TABLE "feishu_thread" DROP CONSTRAINT "feishu_thread_owner_id_fkey";
      ALTER TABLE "feishu_thread" RENAME CONSTRAINT "feishu_thread_owner_id_account_fkey" TO "feishu_thread_owner_id_fkey";
      ALTER TABLE "feishu_chat_route" DROP CONSTRAINT "feishu_chat_route_owner_id_fkey";
      ALTER TABLE "feishu_chat_route" RENAME CONSTRAINT "feishu_chat_route_owner_id_account_fkey" TO "feishu_chat_route_owner_id_fkey";
      ALTER TABLE "feishu_outbox" DROP CONSTRAINT "feishu_outbox_owner_id_fkey";
      ALTER TABLE "feishu_outbox" RENAME CONSTRAINT "feishu_outbox_owner_id_account_fkey" TO "feishu_outbox_owner_id_fkey";
      ALTER TABLE "github_connection" DROP CONSTRAINT "github_connection_owner_id_fkey";
      ALTER TABLE "github_connection" RENAME CONSTRAINT "github_connection_owner_id_account_fkey" TO "github_connection_owner_id_fkey";
      ALTER TABLE "github_oauth_flow" DROP CONSTRAINT "github_oauth_flow_owner_id_fkey";
      ALTER TABLE "github_oauth_flow" RENAME CONSTRAINT "github_oauth_flow_owner_id_account_fkey" TO "github_oauth_flow_owner_id_fkey";
      ALTER TABLE "github_pull_request" DROP CONSTRAINT "github_pull_request_owner_id_fkey";
      ALTER TABLE "github_pull_request" RENAME CONSTRAINT "github_pull_request_owner_id_account_fkey" TO "github_pull_request_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2351: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2351_owner_account_integrations) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
