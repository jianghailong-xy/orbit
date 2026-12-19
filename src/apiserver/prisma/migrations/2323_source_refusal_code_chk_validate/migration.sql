-- 2323 — the rest of 2318 (source remote missing and machine remotes): the `session_source_refusal_code_chk` CHECK it
-- re-added NOT VALID to admit `SOURCE_REMOTE_MISSING`, validated.
--
-- A file of its own for the reason 0616 gives: VALIDATE scans `session`, and inside 2318's single transaction it would
-- scan under the ACCESS EXCLUSIVE lock that file's ADD CONSTRAINT holds to its end, blocking every session read and
-- write for the scan. Here, with no DO block, Prisma sends the statements one at a time, outside any transaction, and
-- VALIDATE CONSTRAINT takes SHARE UPDATE EXCLUSIVE, which conflicts with DDL and VACUUM alone: neither holding it nor
-- waiting for it holds up a reader or a writer, so lock_timeout is lifted for it. statement_timeout still bounds it.
-- Safe to run twice.
--
-- IF IT FAILS: `prisma migrate resolve --rolled-back 2323_source_refusal_code_chk_validate`, then deploy again.

SET lock_timeout = 0;

ALTER TABLE "session" VALIDATE CONSTRAINT "session_source_refusal_code_chk";

RESET lock_timeout;
