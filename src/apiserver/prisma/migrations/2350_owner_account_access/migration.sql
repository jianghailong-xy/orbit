-- 2350: an account owns wikis, share links, access tokens, terminal logins and Help asks. One of the ten that move every "owner_id" key
-- from "user" to "account": 2344's header says how, what it locks and how it is rolled back.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      EXIT WHEN EXISTS (SELECT 1 FROM pg_constraint
                         WHERE conrelid = '"wiki_space"'::regclass AND conname = 'wiki_space_owner_id_account_fkey');
      ALTER TABLE "wiki_space" ADD CONSTRAINT "wiki_space_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "share_link" ADD CONSTRAINT "share_link_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE NO ACTION NOT VALID;
      ALTER TABLE "personal_access_token" ADD CONSTRAINT "personal_access_token_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "terminal_login" ADD CONSTRAINT "terminal_login_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "terminal_credential" ADD CONSTRAINT "terminal_credential_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "help_ask_admin_request" ADD CONSTRAINT "help_ask_admin_request_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      ALTER TABLE "help_ask_conversation" ADD CONSTRAINT "help_ask_conversation_owner_id_account_fkey" FOREIGN KEY ("owner_id")
        REFERENCES "account" ("id") ON DELETE CASCADE ON UPDATE CASCADE NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2350: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2350_owner_account_access) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
COMMIT;

SET lock_timeout = 0;
SET statement_timeout = 0;
ALTER TABLE "wiki_space" VALIDATE CONSTRAINT "wiki_space_owner_id_account_fkey";
ALTER TABLE "share_link" VALIDATE CONSTRAINT "share_link_owner_id_account_fkey";
ALTER TABLE "personal_access_token" VALIDATE CONSTRAINT "personal_access_token_owner_id_account_fkey";
ALTER TABLE "terminal_login" VALIDATE CONSTRAINT "terminal_login_owner_id_account_fkey";
ALTER TABLE "terminal_credential" VALIDATE CONSTRAINT "terminal_credential_owner_id_account_fkey";
ALTER TABLE "help_ask_admin_request" VALIDATE CONSTRAINT "help_ask_admin_request_owner_id_account_fkey";
ALTER TABLE "help_ask_conversation" VALIDATE CONSTRAINT "help_ask_conversation_owner_id_account_fkey";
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
      LOCK TABLE "wiki_space", "share_link", "personal_access_token", "terminal_login", "terminal_credential",
        "help_ask_admin_request", "help_ask_conversation", "user" IN ACCESS EXCLUSIVE MODE;
      ALTER TABLE "wiki_space" DROP CONSTRAINT "wiki_space_owner_id_fkey";
      ALTER TABLE "wiki_space" RENAME CONSTRAINT "wiki_space_owner_id_account_fkey" TO "wiki_space_owner_id_fkey";
      ALTER TABLE "share_link" DROP CONSTRAINT "share_link_owner_id_fkey";
      ALTER TABLE "share_link" RENAME CONSTRAINT "share_link_owner_id_account_fkey" TO "share_link_owner_id_fkey";
      ALTER TABLE "personal_access_token" DROP CONSTRAINT "personal_access_token_owner_id_fkey";
      ALTER TABLE "personal_access_token" RENAME CONSTRAINT "personal_access_token_owner_id_account_fkey" TO "personal_access_token_owner_id_fkey";
      ALTER TABLE "terminal_login" DROP CONSTRAINT "terminal_login_owner_id_fkey";
      ALTER TABLE "terminal_login" RENAME CONSTRAINT "terminal_login_owner_id_account_fkey" TO "terminal_login_owner_id_fkey";
      ALTER TABLE "terminal_credential" DROP CONSTRAINT "terminal_credential_owner_id_fkey";
      ALTER TABLE "terminal_credential" RENAME CONSTRAINT "terminal_credential_owner_id_account_fkey" TO "terminal_credential_owner_id_fkey";
      ALTER TABLE "help_ask_admin_request" DROP CONSTRAINT "help_ask_admin_request_owner_id_fkey";
      ALTER TABLE "help_ask_admin_request" RENAME CONSTRAINT "help_ask_admin_request_owner_id_account_fkey" TO "help_ask_admin_request_owner_id_fkey";
      ALTER TABLE "help_ask_conversation" DROP CONSTRAINT "help_ask_conversation_owner_id_fkey";
      ALTER TABLE "help_ask_conversation" RENAME CONSTRAINT "help_ask_conversation_owner_id_account_fkey" TO "help_ask_conversation_owner_id_fkey";
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2350: a table was not free in 100 tries. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2350_owner_account_access) and deploy again: it is safe to run twice.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
