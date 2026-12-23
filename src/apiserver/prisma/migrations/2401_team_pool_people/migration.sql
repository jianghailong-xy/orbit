-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2401: a team pool's people are the team's members (docs/team-design.md §6.2).
--
-- WHAT IT ADDS
-- ------------
--   account_member_team_pool_insert, _update, _delete
--                    a member who joins a team is in each of its Codex pools, an ADMIN or OWNER as the pool's ADMIN and
--                    anyone else as a MEMBER. A role change moves the pool role with it, and one who leaves is out of
--                    them: their keys, ChatGPT logins and session tokens go by the cascades of 0321 and 0371. A person's
--                    own PERSONAL account is skipped, so no personal pool's people are ever touched.
--   provider_pool_team_people_insert, _update
--                    a Codex pool made in a team, or moved into one, has the team's members as its people from that
--                    statement on. It takes the team's account row FOR SHARE, which waits for a member change that holds
--                    it (accounts.service.ts lockTeam), so neither can miss the other.
--   user_pool_usage_delete
--                    in place of pool_usage_user_id_fkey, whose cascade took what an erased person had spent, on keys that
--                    are not theirs, out of the record of the pool and out of the key's share cap. A personal account's
--                    pool still loses it; a team's keeps the row. Its user_id then names nobody, as approval.decided_by_id.
-- In the database, so that no path that changes a membership or deletes a person can forget a pool, as 2357.
--
-- WHAT IT WRITES
-- --------------
-- A Codex pool already in a team becomes a shared pool with the team's members as its people. One made there before this
-- file had nobody in it, and no session could use it.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema. It reads a team's pool as any shared pool, by its people, and
-- writes pool_usage for people it has just read from "user", as before.
--
-- LOCKS
-- -----
-- "user" (rank 10, common/lock-order.ts), then "pool_usage", ACCESS EXCLUSIVE, what dropping a foreign key takes on both
-- its tables; "account_member" and "provider_pool", SHARE ROW EXCLUSIVE, what CREATE TRIGGER takes. Asked for 100 ms at
-- a time, all given back when one is not free, 1 s apart, up to 100 tries (as 2360), so no request queues behind them.
-- After that come catalog changes and an UPDATE of the pools of teams alone.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2401: 2400 is 2400_purge_leaves_team_work, and 2410, 2411 and 2412 were taken on 2026-12-23.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      LOCK TABLE "user" IN ACCESS EXCLUSIVE MODE;
      LOCK TABLE "account_member", "provider_pool" IN SHARE ROW EXCLUSIVE MODE;
      LOCK TABLE "pool_usage" IN ACCESS EXCLUSIVE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2401: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2401_team_pool_people) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

CREATE FUNCTION "account_member_team_pools"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    DELETE FROM "provider_pool_person" person USING "provider_pool" pool
     WHERE pool."id" = person."pool_id" AND pool."owner_id" = OLD."account_id" AND pool."engine" = 'codex'
       AND person."user_id" = OLD."user_id";
  ELSIF NEW."removed_at" IS NOT NULL THEN
    DELETE FROM "provider_pool_person" person USING "provider_pool" pool
     WHERE pool."id" = person."pool_id" AND pool."owner_id" = NEW."account_id" AND pool."engine" = 'codex'
       AND person."user_id" = NEW."user_id";
  ELSE
    INSERT INTO "provider_pool_person" ("pool_id", "user_id", "role")
    SELECT pool."id", NEW."user_id", CASE WHEN NEW."role" IN ('OWNER', 'ADMIN') THEN 'ADMIN' ELSE 'MEMBER' END
      FROM "provider_pool" pool
     WHERE pool."owner_id" = NEW."account_id" AND pool."engine" = 'codex'
     ORDER BY pool."id"
    ON CONFLICT ("pool_id", "user_id") DO UPDATE SET "role" = EXCLUDED."role"
      WHERE "provider_pool_person"."role" <> EXCLUDED."role";
  END IF;
  RETURN NULL;
END
$$;

CREATE TRIGGER "account_member_team_pool_insert" AFTER INSERT ON "account_member"
  FOR EACH ROW WHEN (NEW."account_id" <> NEW."user_id") EXECUTE FUNCTION "account_member_team_pools"();
CREATE TRIGGER "account_member_team_pool_update" AFTER UPDATE OF "role", "removed_at" ON "account_member"
  FOR EACH ROW WHEN (NEW."account_id" <> NEW."user_id") EXECUTE FUNCTION "account_member_team_pools"();
CREATE TRIGGER "account_member_team_pool_delete" AFTER DELETE ON "account_member"
  FOR EACH ROW WHEN (OLD."account_id" <> OLD."user_id") EXECUTE FUNCTION "account_member_team_pools"();

CREATE FUNCTION "provider_pool_team_people"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  PERFORM 1 FROM "account" WHERE "id" = NEW."owner_id" AND "kind" = 'TEAM' FOR SHARE;
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  DELETE FROM "provider_pool_person" person
   WHERE person."pool_id" = NEW."id" AND NOT EXISTS (
     SELECT 1 FROM "account_member" member
      WHERE member."account_id" = NEW."owner_id" AND member."user_id" = person."user_id" AND member."removed_at" IS NULL);
  INSERT INTO "provider_pool_person" ("pool_id", "user_id", "role")
  SELECT NEW."id", member."user_id", CASE WHEN member."role" IN ('OWNER', 'ADMIN') THEN 'ADMIN' ELSE 'MEMBER' END
    FROM "account_member" member
   WHERE member."account_id" = NEW."owner_id" AND member."removed_at" IS NULL
   ORDER BY member."user_id"
  ON CONFLICT ("pool_id", "user_id") DO UPDATE SET "role" = EXCLUDED."role"
    WHERE "provider_pool_person"."role" <> EXCLUDED."role";
  RETURN NULL;
END
$$;

CREATE TRIGGER "provider_pool_team_people_insert" AFTER INSERT ON "provider_pool"
  FOR EACH ROW WHEN (NEW."engine" = 'codex') EXECUTE FUNCTION "provider_pool_team_people"();
CREATE TRIGGER "provider_pool_team_people_update" AFTER UPDATE OF "owner_id" ON "provider_pool"
  FOR EACH ROW WHEN (NEW."engine" = 'codex') EXECUTE FUNCTION "provider_pool_team_people"();

ALTER TABLE "pool_usage" DROP CONSTRAINT "pool_usage_user_id_fkey";

CREATE FUNCTION "user_pool_usage"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  DELETE FROM "pool_usage" spent USING "provider_pool" pool, "account" pool_owner
   WHERE spent."user_id" = OLD."id" AND pool."id" = spent."pool_id"
     AND pool_owner."id" = pool."owner_id" AND pool_owner."kind" <> 'TEAM';
  RETURN NULL;
END
$$;

CREATE TRIGGER "user_pool_usage_delete" AFTER DELETE ON "user"
  FOR EACH ROW EXECUTE FUNCTION "user_pool_usage"();

-- The owner named again is what makes the trigger above put the members in.
UPDATE "provider_pool" pool SET "shared" = TRUE, "owner_id" = pool."owner_id"
  FROM "account" team
 WHERE team."id" = pool."owner_id" AND team."kind" = 'TEAM' AND pool."engine" = 'codex';
