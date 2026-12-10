-- 2267 — SubAgent slot queue visibility: runner_presence.queued_subagent_run_ids and subagent_run.started_at.
--
-- Each runner heartbeat reports the FIFO-ordered SubAgent run IDs currently waiting in sessionPool.subagentQueue
-- (src/runner-go/session_pool.go queuedSubagentRunIDs), and subagent_run.started_at stamps when execution actually
-- began (remote claim or local slot admission) so clients separate queue wait time from execution duration.
--
-- Catalog-only additions (constant default / nullable): no table rewrite.

ALTER TABLE "runner_presence" ADD COLUMN IF NOT EXISTS "queued_subagent_run_ids" UUID[] NOT NULL DEFAULT ARRAY[]::UUID[];
ALTER TABLE "subagent_run" ADD COLUMN IF NOT EXISTS "started_at" TIMESTAMPTZ(3);
