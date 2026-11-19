-- 1255 — a WHEN schedule's diagnostic commands (docs/condition-triggers-design.md §7; condition guards G2).
--
-- WHAT IT ADDS
-- ============
--   * `schedule.envelope_diagnostic_commands`: the exact read-only commands the owner approved, on the create card
--     beside the probe command, for the runs a WHEN rule's condition starts. The approval door answers such a run's
--     request for one of them ALLOWED with no card, and every other request DENIED with no card. Written only by the
--     owner's press, like the rest of the envelope.
--   * `schedule_run.refused_commands`: what a CONDITION run asked to run that was not in that list, in the order it
--     asked, so the run record says what was refused.
--
-- BACKWARD COMPATIBLE
-- ===================
-- Two text[] columns with a constant default of '{}'. No stored row is rewritten, and an empty list is what every
-- schedule had before: no diagnostic commands.
--
-- 1255: production's highest applied migration was 1240 on 2026-11-20 (read from _prisma_migrations), and 1250, 1260,
-- 1261, 1262 and 1267 are taken on other branches.

-- AlterTable
ALTER TABLE "schedule" ADD COLUMN "envelope_diagnostic_commands" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- AlterTable
ALTER TABLE "schedule_run" ADD COLUMN "refused_commands" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
