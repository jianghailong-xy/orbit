-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2340 — in an Automatic space, maintenance accepts and confirms plan proposals itself
-- (contracts/wiki.contract.json plan.proposals.automatic; the owner's decision of 2026-12-21:
-- "Let it proceed automatically, and the same goes for new documents.").
--
-- Until now only the owner decided a proposal and confirmed a version, and two CHECKs said so: a
-- decided proposal names the person who decided it, and a confirmed version the person who
-- confirmed it. Maintenance now does both for an Automatic space, and neither row names a person:
-- "who confirmed this" has two honest answers, the owner or the space's Automatic setting, rather
-- than the owner's id borrowed for a decision they never made (as 0301 did for automatic merges).
--
--   * `wiki_plan_confirmed_chk`, widened: a confirmed version with no person is a maintenance
--     version made from a proposal — the only kind maintenance confirms.
--   * `wiki_plan_proposal_decided_chk`, widened: a decided proposal with no person was accepted,
--     never rejected — maintenance accepts or leaves a proposal for the owner, it does not reject.
--
-- Both widened CHECKs admit every row the old ones did. No DML.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "wiki_plan" DROP CONSTRAINT IF EXISTS "wiki_plan_confirmed_chk";
ALTER TABLE "wiki_plan" ADD CONSTRAINT "wiki_plan_confirmed_chk" CHECK (
  ("confirmed_by_user_id" IS NULL OR "confirmed_at" IS NOT NULL)
  AND ("confirmed_at" IS NULL OR "confirmed_by_user_id" IS NOT NULL
       OR ("origin" = 'maintenance' AND "proposal_id" IS NOT NULL))
  AND ("status" <> 'confirmed' OR "confirmed_at" IS NOT NULL)
  AND ("status" <> 'draft' OR "confirmed_at" IS NULL));

ALTER TABLE "wiki_plan_proposal" DROP CONSTRAINT IF EXISTS "wiki_plan_proposal_decided_chk";
ALTER TABLE "wiki_plan_proposal" ADD CONSTRAINT "wiki_plan_proposal_decided_chk" CHECK (
  ("status" = 'pending') = ("decided_at" IS NULL)
  AND ("decided_by_user_id" IS NULL OR "decided_at" IS NOT NULL)
  AND ("decided_at" IS NULL OR "decided_by_user_id" IS NOT NULL OR "status" = 'accepted'));
