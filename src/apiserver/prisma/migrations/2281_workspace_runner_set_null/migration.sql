-- Gate G1: all apiservers must explicitly delete MACHINE workspaces before deleting a runner.
ALTER TABLE "workspace"
  DROP CONSTRAINT "workspace_runner_id_fkey",
  ADD CONSTRAINT "workspace_runner_id_fkey" FOREIGN KEY ("runner_id")
    REFERENCES "runner"("id") ON DELETE SET NULL ON UPDATE CASCADE;
