-- 2443: lets a person writing from DingTalk go first in the claim.
--
-- conversation_turn_person_waiting_idx is 2314's conversation_turn_person_pending_idx with 'dingtalk' among the clients, its
-- predicate again personWaitingSql's (common/session-tree-sql.ts) word for word. 2444 drops the old one: until then an older
-- apiserver has it, and after it that server's query, whose five clients are among these six, is answered by this one.
--
-- Built as 2314 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends the
-- file statement by statement and CONCURRENTLY can run. The build takes SHARE UPDATE EXCLUSIVE: reads and writes go on. The
-- drop takes no lock on a first run; on a re-run it removes the INVALID index an interrupted build left (then: prisma migrate
-- resolve --rolled-back 2443_dingtalk_person_waiting_idx, and deploy again).

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "conversation_turn_person_waiting_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "conversation_turn_person_waiting_idx" ON "conversation_turn" ("session_id")
  WHERE "status" = 'PENDING' AND "sender_client" IN ('web', 'ios', 'macos', 'android', 'feishu', 'dingtalk');

RESET statement_timeout;

RESET lock_timeout;
