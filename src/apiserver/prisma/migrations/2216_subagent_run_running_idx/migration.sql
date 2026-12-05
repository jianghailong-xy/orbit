-- The SubAgent runs still running, by owner: the count that ranks a runner's Claude accounts by the children on them
-- (runningSubagentsByAccount). A partial index, so it holds the handful of live rows and not every run an owner ever made.
CREATE INDEX "subagent_run_running_owner_idx" ON "subagent_run"("owner_id") WHERE "status" = 'RUNNING';
