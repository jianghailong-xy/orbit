-- 2254 — runner_presence.subagent_slots: how many runner slots executing SubAgents currently hold.
--
-- Local (non-exempt) and remote SubAgents share the runner's maxConcurrent pool with active session turns
-- (src/runner-go/session_pool.go subagentSlotsLocked). Each beat reports the live count here so session claims,
-- queued-reason explanations, and the runners list count them alongside active turns and background jobs.
--
-- UNLOGGED like the rest of the table; NOT NULL with a constant default: catalog-only, no row is rewritten.

ALTER TABLE "runner_presence" ADD COLUMN IF NOT EXISTS "subagent_slots" INTEGER NOT NULL DEFAULT 0;
