-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2361: the work already there gets its person, then 2360's keys are validated (docs/team-design.md §5).
--
-- Everything a personal account holds was asked for by that account's person and is theirs to answer for, so both
-- columns get owner_id, which is that person's id (2342). A team's rows are left alone: no team could be made before this
-- release. conversation_turn.sent_by_id is not filled: NULL on an old turn already reads as the account's own person.
--
-- HOW PRISMA RUNS IT, LOCKS
-- -------------------------
-- No DO block and no CREATE FUNCTION, so prisma migrate deploy sends it statement by statement and each commits on its
-- own (1202's header has the test). Each UPDATE holds ROW EXCLUSIVE on its table, which blocks no reader, and a row lock
-- on each row it writes until it commits, taken in id order, the order every transaction of ours that locks several
-- rows takes them in (common/lock-order.ts). None of these columns is in a trigger's column list. Production holds
-- about 12,000 sessions; 1262 wrote as many in under a second. statement_timeout is lifted for the file. Each VALIDATE
-- takes SHARE UPDATE EXCLUSIVE on its table and ROW SHARE on "user": it blocks no read or write.
--
-- Can run twice: an UPDATE writes only rows still without a requester, and VALIDATE on a valid key does nothing.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

SET statement_timeout = 0;

UPDATE "project" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT p."id", p."owner_id" FROM "project" p JOIN "user" u ON u."id" = p."owner_id"
         WHERE p."requested_by_id" IS NULL ORDER BY p."id" FOR NO KEY UPDATE OF p) f
 WHERE w."id" = f."id";

UPDATE "task" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT t."id", t."owner_id" FROM "task" t JOIN "user" u ON u."id" = t."owner_id"
         WHERE t."requested_by_id" IS NULL ORDER BY t."id" FOR NO KEY UPDATE OF t) f
 WHERE w."id" = f."id";

UPDATE "session" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT s."id", s."owner_id" FROM "session" s JOIN "user" u ON u."id" = s."owner_id"
         WHERE s."requested_by_id" IS NULL ORDER BY s."id" FOR NO KEY UPDATE OF s) f
 WHERE w."id" = f."id";

UPDATE "schedule" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT c."id", c."owner_id" FROM "schedule" c JOIN "user" u ON u."id" = c."owner_id"
         WHERE c."requested_by_id" IS NULL ORDER BY c."id" FOR NO KEY UPDATE OF c) f
 WHERE w."id" = f."id";

SET lock_timeout = 0;

ALTER TABLE "project" VALIDATE CONSTRAINT "project_requested_by_id_fkey";
ALTER TABLE "project" VALIDATE CONSTRAINT "project_responsible_id_fkey";
ALTER TABLE "task" VALIDATE CONSTRAINT "task_requested_by_id_fkey";
ALTER TABLE "task" VALIDATE CONSTRAINT "task_responsible_id_fkey";
ALTER TABLE "session" VALIDATE CONSTRAINT "session_requested_by_id_fkey";
ALTER TABLE "session" VALIDATE CONSTRAINT "session_responsible_id_fkey";
ALTER TABLE "schedule" VALIDATE CONSTRAINT "schedule_requested_by_id_fkey";
ALTER TABLE "schedule" VALIDATE CONSTRAINT "schedule_responsible_id_fkey";
ALTER TABLE "conversation_turn" VALIDATE CONSTRAINT "conversation_turn_sent_by_id_fkey";

RESET lock_timeout;

RESET statement_timeout;
