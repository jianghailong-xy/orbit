-- 2231 — finishes 2230 (Agent-First Landing Phase 1): validates the four CHECK constraints added NOT VALID on
-- `session` (`session_opened_by_check`, `session_source_kind_chk`, `session_source_kind_selector_chk`,
-- `session_source_snapshot_chk`).
--
-- No DO block, so `prisma migrate deploy` sends each statement outside ACCESS EXCLUSIVE. VALIDATE CONSTRAINT takes
-- SHARE UPDATE EXCLUSIVE: it blocks no reader or writer, only concurrent DDL or VACUUM. Safe to run twice.

SET lock_timeout = 0;

ALTER TABLE "session" VALIDATE CONSTRAINT "session_opened_by_check";

ALTER TABLE "session" VALIDATE CONSTRAINT "session_source_kind_chk";

ALTER TABLE "session" VALIDATE CONSTRAINT "session_source_kind_selector_chk";

ALTER TABLE "session" VALIDATE CONSTRAINT "session_source_snapshot_chk";

RESET lock_timeout;
