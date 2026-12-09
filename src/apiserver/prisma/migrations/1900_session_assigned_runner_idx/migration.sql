-- 1900: session_assigned_runner_idx, every session of one runner, finished or not.
--
-- Until 1691 dropped session.status (D4), @@index([assignedRunnerId, status]) served any read by runner. The partial
-- indexes that replaced it hold only held sessions (session_runner_held_idx: finished_at IS NULL) or sessions with a
-- turn (session_runner_turn_state_idx). The heartbeat's drains (RealtimeService.drainCancellations,
-- drainMergeRequests, drainCommitRequests, drainArtifactRequests) also look at a runner's recently finished sessions,
-- so neither applies, and PostgreSQL walked all of session_open_list_runner_idx (owner_id, assigned_runner_id) on
-- assigned_runner_id alone: a cost that grew with every session in the database, paid on each full reconcile. On the
-- connection load test of 2026-11-30 (15,000 runners, 40,000 open sessions) it doubled the database's cost of a cell
-- against C2b's; at 20,000 runners and 90,000 sessions those reads ran 137,231 times each in 20 minutes at 528 shared
-- blocks a call and the database saturated. Pinned by src/realtime/heartbeat-drains-plan.pg.spec.ts.
--
-- Built as 1628 is: only SET, DROP INDEX IF EXISTS, CREATE INDEX CONCURRENTLY and RESET, so prisma migrate deploy sends
-- it statement by statement (a DO block would make the file one transaction, which CONCURRENTLY cannot run in). The drop
-- is asked for 2 s at most and takes no lock on a first run; on a re-run it removes the INVALID index an interrupted
-- build left (then: prisma migrate resolve --rolled-back 1900_session_assigned_runner_idx, and deploy again). The build
-- takes SHARE UPDATE EXCLUSIVE: reads and writes go on. IF NOT EXISTS is not used: it would take an INVALID index for a
-- built one.

SET lock_timeout = '2s';

DROP INDEX IF EXISTS "session_assigned_runner_idx";

SET lock_timeout = 0;

SET statement_timeout = 0;

CREATE INDEX CONCURRENTLY "session_assigned_runner_idx" ON "session" ("assigned_runner_id");

RESET statement_timeout;

RESET lock_timeout;
