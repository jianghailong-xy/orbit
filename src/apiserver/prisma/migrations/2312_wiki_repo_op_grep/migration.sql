-- ══════════════════════════════════════════════════════════════════════════════════════════════════
-- Orbit Wiki: a sixth repository operation, `grep` — which lines of the files at the snapshot hold a text, for wiki
-- research's content search. contracts/wiki.contract.json `repoOps.kinds` and `repoOps.kindRuns.grep` are the authority.
--
-- WHY
-- ---
-- Research's search read paths and declared names alone, and production (method 7, 2026-12-17) retired entries whose rule
-- a spec still asserted because no search could see inside a file. The runner answers the search, as it answers every
-- question about the repository; the row is a job's, like a read's.
--
-- WHAT CHANGES
-- ------------
-- wiki_repo_op_kind_chk (0530) admits 'grep'. wiki_repo_op_job_chk is unchanged: a grep is some job's. No row is written,
-- and every existing row satisfies the wider CHECK as it stands; it is added NOT VALID and validated after, so the
-- validation takes no lock that blocks writes. No column, function, trigger or type is created, replaced or dropped, and
-- nothing outside wiki_repo_op is named.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2312: 2311 was the highest number on origin/main when this was written (2026-12-17). Every statement can run twice:
-- the CHECK is dropped IF EXISTS before it is added.
-- ══════════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "wiki_repo_op" DROP CONSTRAINT IF EXISTS "wiki_repo_op_kind_chk";
ALTER TABLE "wiki_repo_op" ADD CONSTRAINT "wiki_repo_op_kind_chk"
  CHECK ("kind" IN ('snapshot', 'read', 'diff', 'anchors', 'probe', 'grep')) NOT VALID;
ALTER TABLE "wiki_repo_op" VALIDATE CONSTRAINT "wiki_repo_op_kind_chk";
