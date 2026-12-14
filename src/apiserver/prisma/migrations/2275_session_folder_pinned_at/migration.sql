-- 2275 — pin session folders to the top of a workspace's list.
--
-- Nullable column with no default: catalog-only on `session_folder`, no row is rewritten, and an
-- older server that never names `pinned_at` simply leaves every folder unpinned.

ALTER TABLE "session_folder" ADD COLUMN "pinned_at" TIMESTAMP(3);
