-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2375 — a build of a plan's documents that an Automatic space's maintenance asked for says so
-- (contracts/wiki.contract.json plan.jobs.triggers.maintenance; follows 2340).
--
-- 2340 let maintenance confirm a plan version naming no person, but the build that confirmation asks
-- for was still recorded as the owner's: trigger `owner`, with the owner in requested_by_user_id.
--
--   * `wiki_plan_job_trigger_chk`, restated with a fourth value, `maintenance`. Every stored row
--     satisfies it, and so does every row the running release writes.
--   * The builds recorded as the owner's before this are corrected: those asked for between the moment
--     maintenance confirmed a version and the end of the run that confirmed it. A build the owner asked
--     for at any other time, of such a version too, keeps the owner.
--
-- Rows written: `wiki_plan_job` only, two columns, a handful of rows. Both statements can run twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "wiki_plan_job" DROP CONSTRAINT IF EXISTS "wiki_plan_job_trigger_chk";
ALTER TABLE "wiki_plan_job" ADD CONSTRAINT "wiki_plan_job_trigger_chk"
  CHECK ("trigger" IN ('space_created', 'owner', 'support', 'maintenance'));

UPDATE "wiki_plan_job" b
   SET "trigger" = 'maintenance', "requested_by_user_id" = NULL
  FROM "wiki_plan" p
  JOIN "wiki_job" run ON run."id" = p."author_job_id"
 WHERE b."kind" = 'build' AND b."trigger" = 'owner'
   AND b."space_id" = p."space_id" AND b."owner_id" = p."owner_id"
   AND p."origin" = 'maintenance' AND p."proposal_id" IS NOT NULL
   AND p."confirmed_at" IS NOT NULL AND p."confirmed_by_user_id" IS NULL
   AND b."created_at" >= p."confirmed_at" AND b."created_at" <= run."ended_at";
