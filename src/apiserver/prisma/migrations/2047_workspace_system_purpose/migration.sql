-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2047: a workspace Orbit makes for itself, `workspace.system_purpose` (docs/drive-chat-runs-on-cloud.md S1).
--
-- WHAT IT CHANGES
-- ---------------
--   ALTER TABLE workspace ADD COLUMN system_purpose TEXT                     (nullable, no default: catalog only)
--   CHECK  workspace_system_purpose_chk   system_purpose IS NULL OR (system_purpose = 'DRIVE_CHAT' AND runner_id IS NOT NULL)
--   UNIQUE workspace_owner_system_purpose_key ON (owner_id, system_purpose)
--          WHERE system_purpose IS NOT NULL AND deleted_at IS NULL
--
-- NULL is every workspace a person made. DRIVE_CHAT is the one workspace per owner the server makes on the first Drive
-- chat (drive/drive-chat.ts `cloudWorkspace`): on the owner's Orbit Cloud runner, its workDir /home/orbit/Drive. It is
-- hidden from every owner-facing workspace read (workspaces/visible-workspace.ts) and takes no session but a Drive chat.
-- The partial unique index is what makes two chats started at once find one workspace: the second create meets it
-- (P2002) and reads the first one's row. schema.prisma cannot express a partial index, so it lives here, with a comment
-- on the field, as 0129's agent_owner_id_name_active_key does.
--
-- No new foreign key: the row cascades from its runner (workspace_runner_id_fkey, ON DELETE CASCADE), and the account
-- purge deletes an owner's workspaces by owner (account-purge.ts).
--
-- LOCKS
-- -----
-- workspace is read by every heartbeat and claim. ACCESS EXCLUSIVE for a catalog change and a CHECK over rows that all
-- hold NULL, and SHARE for the index build over a small table: asked for in one DO statement, 2 s at a time, 1 s apart,
-- up to 45 tries, as 1910 does, so a long reader makes it wait and try again rather than queue every writer behind it.
-- prisma migrate deploy sends the DO block whole, as one transaction.
--
-- ROLLBACK
-- --------
-- DROP INDEX workspace_owner_system_purpose_key; ALTER TABLE workspace DROP CONSTRAINT workspace_system_purpose_chk,
-- DROP COLUMN system_purpose. The DRIVE_CHAT rows then read as ordinary workspaces on the Cloud runner: delete them
-- first if they should not show.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2047: main is at 2010, and 2020 and 2030 are taken on project branches (scanned 2026-12-01 over main, project/* and
-- 896 pushed orbit/* heads). Can run twice: IF NOT EXISTS throughout, and the constraint is added only when missing.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      ALTER TABLE "workspace" ADD COLUMN IF NOT EXISTS "system_purpose" TEXT;
      IF NOT EXISTS (
        SELECT 1 FROM pg_constraint
         WHERE conrelid = '"workspace"'::regclass AND conname = 'workspace_system_purpose_chk'
      ) THEN
        ALTER TABLE "workspace" ADD CONSTRAINT "workspace_system_purpose_chk"
          CHECK ("system_purpose" IS NULL OR ("system_purpose" = 'DRIVE_CHAT' AND "runner_id" IS NOT NULL));
      END IF;
      CREATE UNIQUE INDEX IF NOT EXISTS "workspace_owner_system_purpose_key"
        ON "workspace" ("owner_id", "system_purpose")
        WHERE "system_purpose" IS NOT NULL AND "deleted_at" IS NULL;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
