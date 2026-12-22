-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2370: whose Feishu identity an open_id is, in a team's app (docs/team-design.md §8.2, §9 phase 3).
--
-- WHAT IT ADDS
-- ------------
--   feishu_member                 one row per member of a team who connected their Feishu account to the team's app: the
--                                 open_id (per app, so the key is both) and the person. An event of a team's app acts
--                                 as that person, and one whose open_id has no row acts as nobody. A personal
--                                 account's app keeps its one owner in feishu_app.owner_open_id and has no row here.
--   feishu_connect_code.user_id   who generated the code. In a team whoever sends the code becomes that member. NULL is
--                                 a code the release before wrote, which lives for 10 minutes.
--
-- No row is written: a team's app has no owner to carry over, since teams are not on sale yet.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it never reads the table and leaves user_id NULL.
--
-- LOCKS
-- -----
-- The foreign keys take SHARE ROW EXCLUSIVE on "user" (rank 10, common/lock-order.ts), "workspace" (15) and feishu_app,
-- asked for in that order, 2 s at a time, 1 s apart, up to 45 tries (as 2343). feishu_connect_code holds only live
-- codes. No row is rewritten. prisma migrate deploy sends the file whole, as one transaction.
--
-- NUMBERING
-- ---------
-- 2370: on 2026-12-22 the highest number on any branch or local worktree was 2362.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "user", "workspace", "feishu_app" IN SHARE ROW EXCLUSIVE MODE;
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

CREATE TABLE "feishu_member" (
  "app_id"               TEXT           NOT NULL,
  "open_id"              TEXT           NOT NULL,
  "user_id"              UUID           NOT NULL,
  "name"                 TEXT,
  "default_workspace_id" UUID,
  "created_at"           TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "feishu_member_pkey" PRIMARY KEY ("app_id", "open_id"),
  CONSTRAINT "feishu_member_open_id_chk" CHECK ("open_id" <> ''),
  CONSTRAINT "feishu_member_app_id_fkey" FOREIGN KEY ("app_id") REFERENCES "feishu_app" ("app_id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "feishu_member_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "feishu_member_default_workspace_id_fkey" FOREIGN KEY ("default_workspace_id") REFERENCES "workspace" ("id")
    ON DELETE SET NULL ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "feishu_member_app_id_user_id_key" ON "feishu_member" ("app_id", "user_id");
CREATE INDEX "feishu_member_user_id_idx" ON "feishu_member" ("user_id");
CREATE INDEX "feishu_member_default_workspace_id_idx" ON "feishu_member" ("default_workspace_id");

ALTER TABLE "feishu_connect_code" ADD COLUMN "user_id" UUID,
  ADD CONSTRAINT "feishu_connect_code_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user" ("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
CREATE INDEX "feishu_connect_code_user_id_idx" ON "feishu_connect_code" ("user_id");
