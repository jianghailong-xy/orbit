-- Push as me is the default landing for new workspaces (owner 2026-12-01). An upgrade never turns a feature on, so
-- every workspace that exists now keeps what it had: NULL read PULL_REQUEST, and is stored as PULL_REQUEST here. A
-- workspace made from now on stores PUSH_AS_ME unless it says otherwise. A workspace not cloned from GitHub has no
-- choice and ignores the column; Push as me still needs a live GitHub connection at landing time, and falls back to
-- a pull request without one.
--
-- Every statement can run twice.

UPDATE "workspace" SET "landing_mode" = 'PULL_REQUEST' WHERE "landing_mode" IS NULL;
ALTER TABLE "workspace" ALTER COLUMN "landing_mode" SET DEFAULT 'PUSH_AS_ME';
