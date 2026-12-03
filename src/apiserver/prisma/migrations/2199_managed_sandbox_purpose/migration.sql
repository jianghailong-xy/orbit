-- 2199 — what a sandbox is for (docs/sandbox-design.md §5, §9, §10; the owner's request of 2026-12-03).
--
--   * `managed_sandbox.purpose`: one short sentence the creator gives with `sandbox_create`, `orbit sandbox create
--     --purpose` or the create route, saying what it will do in the sandbox. The route refuses a create without one
--     (SANDBOX_PURPOSE_REQUIRED) and stores it trimmed, at most 200 characters. The owner's panel shows it as the
--     sandbox's headline. NULL for every sandbox made before this migration: the panel falls back to its image.
--
-- One nullable column; no row is rewritten and no other table, constraint or trigger is touched. The statement can
-- run twice. Written as 2160 and renumbered four times as main passed it: to 2170 at main's 2167, to 2180 at main's
-- 2171 (model_tier_deepseek_v41_flash, which main has since reverted), to 2182 at main's 2181
-- (model_tier_deepseek_v41_flash again), then to 2199 at main's 2198 (model_tier_adjustment_state).

-- AlterTable
ALTER TABLE "managed_sandbox" ADD COLUMN IF NOT EXISTS "purpose" VARCHAR(200);
