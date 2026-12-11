-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- Orbit Wiki: reversible lifecycle CHECK widening (Phase 2A of Autonomous Agent-First Wiki
-- Maintenance). contracts/wiki.contract.json `storage.reversibleLifecycleMigration`,
-- `reviewModes.challenge`, and `reviewModes.revert` are the authority, and
-- src/apiserver/src/wiki/wiki-schema.pg.spec.ts holds these CHECKs to it.
--
-- WHAT CHANGES
-- ------------
-- Widens three CHECK constraints on `wiki_changeset_op` to admit `retire` and `supersede`
-- alongside `add` and `amend`:
--   * `wiki_changeset_op_applied_by_mode_op_chk` (0311):
--       `"applied_by_mode" IS NULL OR "op" IN ('add', 'amend', 'retire', 'supersede')`
--   * `wiki_changeset_op_verification_op_chk` (0312):
--       `("decision" <> 'verifying' AND "verification_verdict" IS NULL) OR "op" IN ('add', 'amend', 'retire', 'supersede')`
--   * `wiki_changeset_op_answers_challenge_op_chk` (0488):
--       `"answers_challenge" IS NULL OR "op" IN ('amend', 'retire', 'supersede')`
--
-- WHAT DOES NOT
-- -------------
-- Catalog-only: no row is written, read for rewrite, or backfilled, and every existing row
-- satisfies all three strictly-widened CHECKs as it stands. No function, trigger, type or index
-- is created, replaced or dropped, and nothing outside `wiki_changeset_op` is named.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2275: 2274 was claimed on origin/main by `2274_landing_candidate_single_active`, so this branch's
-- migration (written as 2274) takes the next free number. 2273 was the highest number on origin/main
-- and this branch before that. Every statement can run twice: each CHECK is dropped IF EXISTS
-- before it is added again.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "wiki_changeset_op" DROP CONSTRAINT IF EXISTS "wiki_changeset_op_applied_by_mode_op_chk";
ALTER TABLE "wiki_changeset_op" ADD CONSTRAINT "wiki_changeset_op_applied_by_mode_op_chk"
  CHECK ("applied_by_mode" IS NULL OR "op" IN ('add', 'amend', 'retire', 'supersede'));

ALTER TABLE "wiki_changeset_op" DROP CONSTRAINT IF EXISTS "wiki_changeset_op_verification_op_chk";
ALTER TABLE "wiki_changeset_op" ADD CONSTRAINT "wiki_changeset_op_verification_op_chk"
  CHECK (("decision" <> 'verifying' AND "verification_verdict" IS NULL) OR "op" IN ('add', 'amend', 'retire', 'supersede'));

ALTER TABLE "wiki_changeset_op" DROP CONSTRAINT IF EXISTS "wiki_changeset_op_answers_challenge_op_chk";
ALTER TABLE "wiki_changeset_op" ADD CONSTRAINT "wiki_changeset_op_answers_challenge_op_chk"
  CHECK ("answers_challenge" IS NULL OR "op" IN ('amend', 'retire', 'supersede'));
