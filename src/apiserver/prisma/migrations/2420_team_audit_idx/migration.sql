-- 2420: activity_team_audit_idx (docs/team-design.md §8).
--
-- A team's audit log is its `team.*` rows of `activity`, which name the team in payload.accountId. An owner or an admin
-- reads them newest first, a page at a time (accounts/team-audit.ts); every other row of the table stays out of the index.
--
-- Built as 2411 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement (a DO block would make the file one transaction, which CONCURRENTLY cannot run in). The drop
-- is asked for 2 s at most and takes no lock on a first run; on a re-run it removes the INVALID index an interrupted
-- build left (then: prisma migrate resolve --rolled-back 2420_team_audit_idx, and deploy again). The build takes SHARE
-- UPDATE EXCLUSIVE: reads and writes go on.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "activity_team_audit_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "activity_team_audit_idx" ON "activity" (("payload" ->> 'accountId'), "id" DESC)
  WHERE "type" LIKE 'team.%';

RESET statement_timeout;

RESET lock_timeout;
