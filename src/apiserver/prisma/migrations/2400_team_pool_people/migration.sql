-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2400: a team pool's people are the team's members (docs/team-design.md §6.2).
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
-- In the database, so that no path that changes a membership can forget a pool, as 2357.
--
-- WHAT IT WRITES
-- --------------
-- A Codex pool already in a team becomes a shared pool with the team's members as its people. One made there before this
-- file had nobody in it, and no session could use it.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema. It reads a team's pool as any shared pool, by its people.
--
-- LOCKS
-- -----
-- "account_member", then "provider_pool": SHARE ROW EXCLUSIVE, what CREATE TRIGGER takes, asked for 2 s at a time, 1 s
-- apart, up to 45 tries (as 2357). Reads go through. The UPDATE writes the pools of teams alone.
-- prisma migrate deploy sends the file whole, as one transaction. Nothing in it COMMITs.
--
-- NUMBERING
-- ---------
-- 2400: on 2026-12-23 the highest number on any branch or local worktree was 2392.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "account_member", "provider_pool" IN SHARE ROW EXCLUSIVE MODE;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE EXCEPTION '2400: account_member and provider_pool were not free in 45 tries. Nothing was changed. Once what holds them has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2400_team_pool_people) and deploy again.'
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

-- The owner named again is what makes the trigger above put the members in.
UPDATE "provider_pool" pool SET "shared" = TRUE, "owner_id" = pool."owner_id"
  FROM "account" team
 WHERE team."id" = pool."owner_id" AND team."kind" = 'TEAM' AND pool."engine" = 'codex';
