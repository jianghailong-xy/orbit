-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2357: a membership change is announced, and a token names the person it was issued to (docs/team-design.md §3.1).
--
-- WHAT IT ADDS
-- ------------
--   account_member_changed_insert, _update, _delete
--                    triggers that announce, on the channel orbit_account_member, whose memberships changed. Every
--                    apiserver drops what it held of that person (auth/account-memberships.ts) and rechecks their open
--                    streams. In the database, so no path that changes a membership can forget it, a cascade from a
--                    deleted account included. pg_notify is transactional: nothing is announced before the commit. A
--                    person's own PERSONAL account announces nothing: they are always in it, and nobody looks it up.
--   personal_access_token.created_by_id
--                    the person a token was issued to. The token is its account's (owner_id); it acts as this person,
--                    and works only while they are in the account. NULL for a token issued before this file, whose
--                    account is that person's own.
--   pat_device_login.account_id
--                    the account an `orbit login` was approved in, whose token it becomes. NULL for one approved before
--                    this file: the approver's own.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it neither reads nor writes the two columns.
--
-- LOCKS
-- -----
-- "user" first (rank 10, common/lock-order.ts), then "account" and "account_member" (12): SHARE ROW EXCLUSIVE, what the
-- foreign keys and CREATE TRIGGER take anyway, asked for 2 s at a time, 1 s apart, up to 45 tries (as 2342). Reads and
-- foreign key checks go through. Then the two token tables, each for a catalog change: both columns are nullable with no
-- default, so no row is rewritten.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2357: written as 2343_account_membership. Main took 2343 (2343_merge_receipt_checkpoint_clear), and this file was not on
-- main yet, so this one moved, on 2026-12-23, to a number no branch or local worktree had. Nothing in 2344 to 2356 uses what
-- it makes, so it runs after them.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "user", "account", "account_member" IN SHARE ROW EXCLUSIVE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END
$$;

CREATE FUNCTION "account_member_changed"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM pg_notify('orbit_account_member', OLD."user_id"::text);
  END IF;
  IF TG_OP <> 'DELETE' THEN
    PERFORM pg_notify('orbit_account_member', NEW."user_id"::text);
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "account_member_changed_insert" AFTER INSERT ON "account_member"
  FOR EACH ROW WHEN (NEW."account_id" <> NEW."user_id") EXECUTE FUNCTION "account_member_changed"();
CREATE TRIGGER "account_member_changed_update" AFTER UPDATE ON "account_member"
  FOR EACH ROW EXECUTE FUNCTION "account_member_changed"();
CREATE TRIGGER "account_member_changed_delete" AFTER DELETE ON "account_member"
  FOR EACH ROW WHEN (OLD."account_id" <> OLD."user_id") EXECUTE FUNCTION "account_member_changed"();

ALTER TABLE "personal_access_token" ADD COLUMN "created_by_id" UUID,
  ADD CONSTRAINT "personal_access_token_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "personal_access_token_created_by_id_idx" ON "personal_access_token" ("created_by_id");

ALTER TABLE "pat_device_login" ADD COLUMN "account_id" UUID,
  ADD CONSTRAINT "pat_device_login_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "pat_device_login_account_id_idx" ON "pat_device_login" ("account_id");
