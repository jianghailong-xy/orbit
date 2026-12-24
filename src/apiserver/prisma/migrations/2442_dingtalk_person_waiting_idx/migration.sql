-- 2442: finishes 2441, and lets a person writing from DingTalk go first in the claim.
--
-- VALIDATE takes SHARE UPDATE EXCLUSIVE: reads and writes go on.
--
-- conversation_turn_person_waiting_idx replaces 2314's conversation_turn_person_pending_idx: the same partial index with
-- 'dingtalk' among the clients, its predicate again personWaitingSql's (common/session-tree-sql.ts) word for word. The new one
-- is built before the old one goes, and an older apiserver's query, whose five clients are among these six, is answered by it.
--
-- As in 2314: no DO block, so prisma migrate deploy sends the file statement by statement and CONCURRENTLY can run. The
-- first drop removes the INVALID index an interrupted build left (then: prisma migrate resolve --rolled-back
-- 2442_dingtalk_person_waiting_idx, and deploy again).

SET lock_timeout = 0;

SET statement_timeout = 0;

ALTER TABLE "session" VALIDATE CONSTRAINT "session_opened_by_check";

ALTER TABLE "approval" VALIDATE CONSTRAINT "approval_decided_via_chk";

ALTER TABLE "activity" VALIDATE CONSTRAINT "activity_credential_chk";

DROP INDEX CONCURRENTLY IF EXISTS "conversation_turn_person_waiting_idx";

CREATE INDEX CONCURRENTLY "conversation_turn_person_waiting_idx" ON "conversation_turn" ("session_id")
  WHERE "status" = 'PENDING' AND "sender_client" IN ('web', 'ios', 'macos', 'android', 'feishu', 'dingtalk');

DROP INDEX CONCURRENTLY IF EXISTS "conversation_turn_person_pending_idx";

RESET statement_timeout;

RESET lock_timeout;
