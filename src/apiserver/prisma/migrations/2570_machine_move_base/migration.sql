-- The commit a session's changes are compared with, carried through a machine switch
-- (docs/session-folders-move-design.md section 5.8).
--
-- session_machine_move.base_sha: what the old machine reported with its push, sent to the new machine with the fetch.
-- NULL when the old machine's runner does not report it. The new machine then works the commit out itself, as before.
-- Nullable, no default: catalog only. No row is written.
-- It can run twice.
-- 2570: main held numbers up to 2541 when this was numbered (2026-12-31), and other branches used up to 2545.
ALTER TABLE "session_machine_move" ADD COLUMN IF NOT EXISTS "base_sha" TEXT;
