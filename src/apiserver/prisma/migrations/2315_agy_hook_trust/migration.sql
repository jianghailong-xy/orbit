-- ══════════════════════════════════════════════════════════════════════════════════════════════════
-- agy_hook_trust: the account owner's approval of a checkout's own .agents/hooks.json on one runner.
--
-- WHY
-- ---
-- An Antigravity session refuses to start outside Bypass on a checkout that brings hooks, because agy runs them before
-- every tool call without asking (docs/antigravity-runtime-contract.md §3.5). An owner who installed the hook
-- themselves had to choose between it and Auto. They can now approve the file once, on a card in the session
-- (sessions/agy-hook-trust.ts): the approval is a row here, the server sends the account's rows with each Antigravity
-- claim, and the runner lets exactly those files through. Kept on the server and never on the runner, where a command
-- a session runs unasked could write one.
--
-- WHAT A ROW SAYS
-- ---------------
-- For this account, on this runner, the file at this real path with this SHA-256 is trusted, together with the
-- SHA-256 of each program its hooks run (executables: [{path, sha256}]). One row per file: approving the file again,
-- after it or a program changed, replaces the row. Rows go with their runner (ON DELETE CASCADE).
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2315: 2314 was the highest number on origin/main when this was written (2026-12-18). Additive only: no row is
-- written, an older apiserver never reads the table, and every statement is IF NOT EXISTS.
-- ══════════════════════════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "agy_hook_trust" (
  "id"          UUID         NOT NULL,
  "owner_id"    UUID         NOT NULL,
  "runner_id"   UUID         NOT NULL,
  "path"        TEXT         NOT NULL,
  "sha256"      TEXT         NOT NULL,
  "executables" JSONB        NOT NULL,
  "approval_id" UUID,
  "created_at"  TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "agy_hook_trust_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "agy_hook_trust_runner_id_fkey"
    FOREIGN KEY ("runner_id") REFERENCES "runner"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS "agy_hook_trust_owner_id_runner_id_path_key"
  ON "agy_hook_trust" ("owner_id", "runner_id", "path");
