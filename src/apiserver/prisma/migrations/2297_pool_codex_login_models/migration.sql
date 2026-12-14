-- What the Codex backend says each ChatGPT account of a Codex pool may run.
--
-- The pool's model list was the runner's Codex catalogue alone, so the pickers offered a model no account
-- of the pool could run (incident 2026-12-13: an account whose plan fell to `free` was offered
-- gpt-6.3-astra, and the backend refused the turn). The pool gateway now asks the backend
-- (`GET /codex/models`, which it answers per account and plan) and keeps the answer here, keyed by the plan
-- it was read under:
--   * `models`         — the model slugs the answer listed (a JSON array of strings); NULL until read.
--   * `models_plan`    — the account's `plan` when they were read. A refresh that rewrites `plan` leaves
--                        this behind, and the list then counts as unread until the gateway reads it again.
--   * `models_read_at` — when.
--
-- Additive only: every existing row reads as unread, which keeps the runner catalogue as before.

ALTER TABLE "pool_codex_login"
  ADD COLUMN IF NOT EXISTS "models" JSONB,
  ADD COLUMN IF NOT EXISTS "models_plan" TEXT,
  ADD COLUMN IF NOT EXISTS "models_read_at" TIMESTAMP(3);
