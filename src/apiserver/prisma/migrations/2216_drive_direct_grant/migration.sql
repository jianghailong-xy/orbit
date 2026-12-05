-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- Drive direct chunk transfer: the grants that let a writer PUT a chunk to its own name in the bucket
-- (docs/drive-direct-s3-transfer-design.md §3.1 and §4.3).
--
-- WHAT CHANGES
-- ------------
--   drive_direct_grant, new: one row per grant to PUT a chunk straight to `files/<xx>/<sha256>`, from the grant until
--   a confirm keeps the chunk, or until the retention sweep has settled what an unconfirmed PUT left there. It is the
--   only pointer to bytes written at a content's name that no file_blob row names yet, and while expires_at is ahead its
--   size_bytes counts in the account's quota check. No foreign key to "user": a row outlives its account, because the
--   bytes it points at do, and owner_id is nullable so that the purge of a closed account can clear it
--   (users/account-purge.ts, PERSON_COLUMNS). Nothing else changes; a grant to an `incoming/` key writes no row.
--
-- WHO WRITES IT. drive/drive-direct.service.ts#grant inserts, #confirmOne deletes by the primary key, and
-- files/file-retention-sweep.ts#settleDirectGrants deletes the ones whose URL closed more than an hour ago;
-- src/apiserver/src/common/db-write-inventory.ts names each.
--
-- LOCKS
-- -----
-- CREATE TABLE and two CREATE INDEX on the new, empty table: nothing waits on it. No constraint on another table, no
-- function, trigger or type; no row is written.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2216: first numbered 2214, when the highest on main was 2209 and on any local worktree 2210; moved above
-- 2215_managed_sandbox_queue when main took that number and deployed it (2026-12-05).
-- IF NOT EXISTS throughout, so it runs twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "drive_direct_grant" (
    "grant" TEXT NOT NULL,
    "owner_id" UUID,
    "sha256" TEXT NOT NULL,
    "size_bytes" INTEGER NOT NULL,
    "expires_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "drive_direct_grant_pkey" PRIMARY KEY ("grant")
);

CREATE INDEX IF NOT EXISTS "drive_direct_grant_owner_expires_idx" ON "drive_direct_grant"("owner_id", "expires_at");

CREATE INDEX IF NOT EXISTS "drive_direct_grant_expires_idx" ON "drive_direct_grant"("expires_at");
