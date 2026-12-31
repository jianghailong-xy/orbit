-- 2527: orbit_model_usage_balance_idx (docs/orbit-models-design.md §6.2).
--
-- The requests the balance paid for, with what the ledger adds up of them: every paid request, and the job that charges a
-- day of them, reads the account's sum, which this answers without the table. The larger use on the free credit is left out.
--
-- Built as 2533 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement (a DO block would make the file one transaction, which CONCURRENTLY cannot run in). The drop
-- is asked for 2 s at most and takes no lock on a first run; on a re-run it removes the INVALID index an interrupted
-- build left (then: prisma migrate resolve --rolled-back 2527_orbit_model_usage_balance_idx, and deploy again). The build
-- takes SHARE UPDATE EXCLUSIVE: reads and writes go on. IF NOT EXISTS is not used: it would take an INVALID index for a
-- built one.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "orbit_model_usage_balance_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "orbit_model_usage_balance_idx" ON "orbit_model_usage" ("account_id", "currency", "state")
  INCLUDE ("ended_at", "sent_at", "charged_amount", "held_amount", "hold_expires_at") WHERE "paid_from" = 'BALANCE';

RESET statement_timeout;

RESET lock_timeout;
