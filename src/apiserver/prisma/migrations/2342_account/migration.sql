-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2342: account and account_member, with one PERSONAL account per user (docs/team-design.md §3, §8.1).
--
-- WHAT IT ADDS
-- ------------
--   account          who owns things: a person's own account (PERSONAL, its id the user's id) or a team's (TEAM). The
--                    plan and, for a team, its paid seats are here, and the Drive quota an administrator sets.
--   account_member   the people of an account and their role. A PERSONAL account has one: its user, as OWNER.
--   user_personal_account_insert, _update, _delete, _truncate
--                    triggers on "user" that keep "every user has exactly one PERSONAL account, with the user's id"
--                    true in the user's own statement, whoever writes it: every sign-up path of this release, an
--                    apiserver of the release before still serving during the hand-over, and a script. A path that
--                    forgot the account cannot exist. The account's name follows the user's, so closing an account
--                    (users/account-closure.ts) takes the person's name off both. Deleting the user deletes it, and so does a TRUNCATE of
--                    "user", which only specs run and which fires no row trigger.
-- No foreign key of any other table is touched: each ownerId still references "user"(id). A later migration moves them.
--
-- THE DRIVE QUOTA
-- ---------------
-- account.drive_quota_bytes and drive_quota_unlimited replace the two user columns of 1970, with the same meaning and
-- the same CHECK, their values copied here. This release reads and writes only the account's. The user columns stay,
-- unread, because Prisma selects every column of a model it declares, so an apiserver of the release before would fail
-- without them; a later migration drops them, and the last branch of user_personal_account_update() with them. That
-- branch copies a quota such an apiserver still writes to the user row while both serve.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema. It reads the quota from the user columns, so a quota changed on
-- the account since this file is not seen by it.
--
-- LOCKS
-- -----
-- "user" first (rank 10, common/lock-order.ts), SHARE ROW EXCLUSIVE: what CREATE TRIGGER and account_member's foreign
-- keys take anyway. It stops writes to "user" until the commit, so no user is created between the triggers and the
-- backfill, and lets every read and every foreign key check (FOR KEY SHARE) through. Asked for 2 s at a time, 1 s
-- apart, up to 45 tries (as 2317), so a long writer makes it wait and try again rather than queue the others behind it.
-- Then only the two new tables. No existing row of any table is written.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2342: on 2026-12-22 the highest number on any branch or local worktree was 2341.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "user" IN SHARE ROW EXCLUSIVE MODE;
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

CREATE TYPE "account_kind" AS ENUM ('PERSONAL', 'TEAM');
CREATE TYPE "account_plan" AS ENUM ('FREE', 'PRO', 'TEAM');
CREATE TYPE "account_role" AS ENUM ('OWNER', 'ADMIN', 'MEMBER', 'VIEWER');

CREATE TABLE "account" (
  "id"                    UUID           NOT NULL,
  "kind"                  "account_kind" NOT NULL,
  "name"                  TEXT           NOT NULL,
  "slug"                  TEXT           NOT NULL,
  "plan"                  "account_plan" NOT NULL DEFAULT 'FREE',
  "seats"                 INTEGER,
  "drive_quota_bytes"     BIGINT,
  "drive_quota_unlimited" BOOLEAN        NOT NULL DEFAULT false,
  "created_at"            TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "account_pkey" PRIMARY KEY ("id"),
  -- A PERSONAL account is FREE or PRO and has no seats; a TEAM account is TEAM (docs/team-design.md §8.1).
  CONSTRAINT "account_plan_chk"
    CHECK (("kind" = 'TEAM') = ("plan" = 'TEAM') AND ("seats" IS NULL OR ("kind" = 'TEAM' AND "seats" > 0))),
  CONSTRAINT "account_drive_quota_chk"
    CHECK (("drive_quota_bytes" IS NULL OR "drive_quota_bytes" > 0) AND NOT ("drive_quota_unlimited" AND "drive_quota_bytes" IS NOT NULL))
);
CREATE UNIQUE INDEX "account_slug_key" ON "account" ("slug");

CREATE TABLE "account_member" (
  "account_id"  UUID           NOT NULL,
  "user_id"     UUID           NOT NULL,
  "role"        "account_role" NOT NULL,
  "added_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "added_by_id" UUID,
  "removed_at"  TIMESTAMPTZ(3),
  CONSTRAINT "account_member_pkey" PRIMARY KEY ("account_id", "user_id"),
  CONSTRAINT "account_member_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "account_member_added_by_id_fkey" FOREIGN KEY ("added_by_id") REFERENCES "user" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE INDEX "account_member_user_id_idx" ON "account_member" ("user_id");
CREATE INDEX "account_member_added_by_id_idx" ON "account_member" ("added_by_id");

-- A PERSONAL account's slug is its id: unique without asking, and it says nothing about the person.
CREATE FUNCTION "user_personal_account_insert"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  INSERT INTO "account" ("id", "kind", "name", "slug", "drive_quota_bytes", "drive_quota_unlimited", "created_at")
  VALUES (NEW."id", 'PERSONAL', NEW."name", NEW."id"::text, NEW."drive_quota_bytes", NEW."drive_quota_unlimited",
          NEW."created_at" AT TIME ZONE 'UTC');
  INSERT INTO "account_member" ("account_id", "user_id", "role", "added_at")
  VALUES (NEW."id", NEW."id", 'OWNER', NEW."created_at" AT TIME ZONE 'UTC');
  RETURN NULL;
END
$$;

CREATE FUNCTION "user_personal_account_update"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."name" IS DISTINCT FROM OLD."name" THEN
    UPDATE "account" SET "name" = NEW."name" WHERE "id" = NEW."id";
  END IF;
  -- Only an apiserver of the release before writes these two (see THE DRIVE QUOTA above).
  IF (NEW."drive_quota_bytes", NEW."drive_quota_unlimited") IS DISTINCT FROM (OLD."drive_quota_bytes", OLD."drive_quota_unlimited") THEN
    UPDATE "account" SET "drive_quota_bytes" = NEW."drive_quota_bytes", "drive_quota_unlimited" = NEW."drive_quota_unlimited"
     WHERE "id" = NEW."id";
  END IF;
  RETURN NULL;
END
$$;

CREATE FUNCTION "user_personal_account_delete"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "account" WHERE "id" = OLD."id";
  RETURN NULL;
END
$$;

CREATE FUNCTION "user_personal_account_truncate"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "account" WHERE "kind" = 'PERSONAL';
  RETURN NULL;
END
$$;

CREATE TRIGGER "user_personal_account_insert" AFTER INSERT ON "user"
  FOR EACH ROW EXECUTE FUNCTION "user_personal_account_insert"();
CREATE TRIGGER "user_personal_account_update" AFTER UPDATE OF "name", "drive_quota_bytes", "drive_quota_unlimited" ON "user"
  FOR EACH ROW EXECUTE FUNCTION "user_personal_account_update"();
CREATE TRIGGER "user_personal_account_delete" AFTER DELETE ON "user"
  FOR EACH ROW EXECUTE FUNCTION "user_personal_account_delete"();
CREATE TRIGGER "user_personal_account_truncate" AFTER TRUNCATE ON "user"
  FOR EACH STATEMENT EXECUTE FUNCTION "user_personal_account_truncate"();

INSERT INTO "account" ("id", "kind", "name", "slug", "drive_quota_bytes", "drive_quota_unlimited", "created_at")
SELECT "id", 'PERSONAL', "name", "id"::text, "drive_quota_bytes", "drive_quota_unlimited", "created_at" AT TIME ZONE 'UTC'
  FROM "user";

INSERT INTO "account_member" ("account_id", "user_id", "role", "added_at")
SELECT "id", "id", 'OWNER', "created_at" AT TIME ZONE 'UTC' FROM "user";
