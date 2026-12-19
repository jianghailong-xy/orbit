-- ══════════════════════════════════════════════════════════════════════════════════════════════════
-- Orbit Wiki: an Automatic space's maintenance settles its spot checks itself. contracts/wiki.contract.json
-- `reviewModes.spotChecks.settled` is the authority.
--
-- WHY
-- ---
-- A spot check was answered by the owner alone. In an Automatic space maintenance now researches each one
-- and settles it as its own decision, and the spot checks' reject rate must count the owner's answers only,
-- so the card has to say who answered it. answered_by (0488) says exactly that for a challenge, and was held
-- to challenges by wiki_changeset_op_answered_by_op_chk. It may now also be `research` on a spot check.
--
-- WHAT CHANGES
-- ------------
-- wiki_changeset_op_answered_by_op_chk is widened: answered_by is NULL, or the op is a challenge (as before),
-- or the op is a spot check answered by research. The closed set of values (wiki_changeset_op_answered_by_chk)
-- is unchanged. No row is written, and every existing row satisfies the wider CHECK as it stands; it is added
-- NOT VALID and validated after, so the validation takes no lock that blocks writes. No column, function,
-- trigger or type is created, replaced or dropped, and nothing outside wiki_changeset_op is named.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2311: 2310 was the highest number on origin/main when this was written (2026-12-17). Every statement can run
-- twice: the CHECK is dropped IF EXISTS before it is added.
-- ══════════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "wiki_changeset_op" DROP CONSTRAINT IF EXISTS "wiki_changeset_op_answered_by_op_chk";
ALTER TABLE "wiki_changeset_op" ADD CONSTRAINT "wiki_changeset_op_answered_by_op_chk"
  CHECK ("answered_by" IS NULL OR "op" = 'challenge' OR ("spot_check" AND "answered_by" = 'research')) NOT VALID;
ALTER TABLE "wiki_changeset_op" VALIDATE CONSTRAINT "wiki_changeset_op_answered_by_op_chk";
