-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2361: the work already there gets its person, then 2360's keys are validated (docs/team-design.md §5).
--
-- Everything a personal account holds was asked for by that account's person and is theirs to answer for, so both
-- columns get owner_id, which is that person's id (2342). A team's rows are left alone: no team could be made before this
-- release. conversation_turn.sent_by_id is not filled: NULL on an old turn already reads as the account's own person.
--
-- HOW PRISMA RUNS IT, LOCKS
-- -------------------------
-- prisma migrate deploy sent this file whole, as one transaction, when it was one UPDATE per table: the row locks of the
-- first were held to the end of the last. So every step ends in a COMMIT of its own, as 2344's do. It commits what came
-- before it when the file is sent whole, and is a warning and nothing more when it is sent statement by statement.
--
-- In batches, 2,000 tasks or 200 sessions at a time, because a row written here is entered again in each index of its
-- table. A write to a row waits for its batch alone. There are batches for 160,000 tasks and 32,000 sessions. Production
-- holds 119,000 and 24,000. One past the last row finds nothing to write, and the UPDATE after them takes what a larger
-- installation has left.
--
-- session_search_trgm is most of a session's cost. gin_pending_list_limit, raised for this connection, puts its new
-- entries on the index's pending list, and gin_clean_pending_list moves them into the index every eighth batch, before
-- the list is long enough to slow a search or a writer who has to move it.
--
-- Measured with 119,000 tasks and 25,000 sessions under 40 writes a second, on a build host at load 80: this file took
-- 33 s and no write waited longer than 0.5 s. One UPDATE per table took 218 s, and writes waited as long.
--
-- Each UPDATE holds ROW EXCLUSIVE on its table, which blocks no reader, and a row lock on each row it writes until it
-- commits, taken in id order, the order every transaction of ours that locks several rows takes them in
-- (common/lock-order.ts). None of these columns is in a trigger's column list. statement_timeout is lifted for the file.
-- Each VALIDATE takes SHARE UPDATE EXCLUSIVE on its table and ROW SHARE on "user": it blocks no read or write.
--
-- Can run twice: an UPDATE writes only rows still without a requester, and VALIDATE on a valid key does nothing.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

SET statement_timeout = 0;
SET gin_pending_list_limit = '256MB';

UPDATE "project" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT p."id", p."owner_id" FROM "project" p JOIN "user" u ON u."id" = p."owner_id"
         WHERE p."requested_by_id" IS NULL ORDER BY p."id" FOR NO KEY UPDATE OF p) f
 WHERE w."id" = f."id";
COMMIT;

PREPARE "backfill_task" AS
UPDATE "task" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT t."id", t."owner_id" FROM "task" t JOIN "user" u ON u."id" = t."owner_id"
         WHERE t."requested_by_id" IS NULL ORDER BY t."id" LIMIT 2000 FOR NO KEY UPDATE OF t) f
 WHERE w."id" = f."id";
COMMIT;

EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;
EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT; EXECUTE "backfill_task"; COMMIT;

DEALLOCATE "backfill_task";

UPDATE "task" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT t."id", t."owner_id" FROM "task" t JOIN "user" u ON u."id" = t."owner_id"
         WHERE t."requested_by_id" IS NULL ORDER BY t."id" FOR NO KEY UPDATE OF t) f
 WHERE w."id" = f."id";
COMMIT;

PREPARE "backfill_session" AS
UPDATE "session" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT s."id", s."owner_id" FROM "session" s JOIN "user" u ON u."id" = s."owner_id"
         WHERE s."requested_by_id" IS NULL ORDER BY s."id" LIMIT 200 FOR NO KEY UPDATE OF s) f
 WHERE w."id" = f."id";
COMMIT;

EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT; EXECUTE "backfill_session"; COMMIT;
SELECT gin_clean_pending_list('session_search_trgm'); COMMIT;

DEALLOCATE "backfill_session";

UPDATE "session" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT s."id", s."owner_id" FROM "session" s JOIN "user" u ON u."id" = s."owner_id"
         WHERE s."requested_by_id" IS NULL ORDER BY s."id" FOR NO KEY UPDATE OF s) f
 WHERE w."id" = f."id";
COMMIT;

UPDATE "schedule" w SET "requested_by_id" = f."owner_id", "responsible_id" = f."owner_id"
  FROM (SELECT c."id", c."owner_id" FROM "schedule" c JOIN "user" u ON u."id" = c."owner_id"
         WHERE c."requested_by_id" IS NULL ORDER BY c."id" FOR NO KEY UPDATE OF c) f
 WHERE w."id" = f."id";
COMMIT;

RESET gin_pending_list_limit;

SET lock_timeout = 0;

ALTER TABLE "project" VALIDATE CONSTRAINT "project_requested_by_id_fkey";
COMMIT;
ALTER TABLE "project" VALIDATE CONSTRAINT "project_responsible_id_fkey";
COMMIT;
ALTER TABLE "task" VALIDATE CONSTRAINT "task_requested_by_id_fkey";
COMMIT;
ALTER TABLE "task" VALIDATE CONSTRAINT "task_responsible_id_fkey";
COMMIT;
ALTER TABLE "session" VALIDATE CONSTRAINT "session_requested_by_id_fkey";
COMMIT;
ALTER TABLE "session" VALIDATE CONSTRAINT "session_responsible_id_fkey";
COMMIT;
ALTER TABLE "schedule" VALIDATE CONSTRAINT "schedule_requested_by_id_fkey";
COMMIT;
ALTER TABLE "schedule" VALIDATE CONSTRAINT "schedule_responsible_id_fkey";
COMMIT;
ALTER TABLE "conversation_turn" VALIDATE CONSTRAINT "conversation_turn_sent_by_id_fkey";
COMMIT;

RESET lock_timeout;

RESET statement_timeout;
