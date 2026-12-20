ALTER TABLE "runner"
  ADD COLUMN "worktree_reclaim_id" UUID,
  ADD COLUMN "worktree_reclaim_status" TEXT,
  ADD COLUMN "worktree_reclaim_include_idle" BOOLEAN,
  ADD COLUMN "worktree_reclaim_at" TIMESTAMP(3),
  ADD COLUMN "worktree_reclaim_result" JSONB;
