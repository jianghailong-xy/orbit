-- 2314: conversation_turn_person_pending_idx.
--
-- The claim's person-first order (common/session-tree-sql.ts personWaitingSql) asks, for each queued session on the
-- runner, whether it holds a PENDING turn a person sent from the app or Feishu. conversation_turn (session_id, status)
-- answers the first half and leaves a heap read per pending turn for sender_client; this partial index holds only those
-- turns, a handful at any time. Its predicate is the query's, word for word, so the planner can use it.
--
-- Built as 1632 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement (a DO block would make the file one transaction, which CONCURRENTLY cannot run in). The drop
-- is asked for 2 s at most and takes no lock on a first run; on a re-run it removes the INVALID index an interrupted
-- build left (then: prisma migrate resolve --rolled-back 2314_conversation_turn_person_pending_idx, and deploy again).
-- The build takes SHARE UPDATE EXCLUSIVE: reads and writes go on. IF NOT EXISTS is not used: it would take an INVALID
-- index for a built one.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "conversation_turn_person_pending_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "conversation_turn_person_pending_idx" ON "conversation_turn" ("session_id")
  WHERE "status" = 'PENDING' AND "sender_client" IN ('web', 'ios', 'macos', 'android', 'feishu');

RESET statement_timeout;

RESET lock_timeout;
