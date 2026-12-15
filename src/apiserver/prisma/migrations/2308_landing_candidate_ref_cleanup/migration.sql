-- Record that a settled, unlanded landing candidate's holding ref is gone from the upstream.
--
-- A PREPARE_CANDIDATE pushes `refs/heads/orbit/candidate/<candidateId>`. A LANDED candidate's
-- LAND_CANDIDATE deletes it, but a candidate that settles any other way (SUPERSEDED by a policy re-gate
-- or a catch-up, CANCELLED, DECLINED, FAILED, CONFLICT) runs no further job, so its ref stayed. Now every
-- PREPARE_CANDIDATE claim names the codebase's retired refs not yet recorded here, the runner deletes them
-- and answers which are gone, and the result writes one row per candidate here.
--
-- A table of its own because `project_landing_candidate` is immutable once settled (J4,
-- `project_landing_candidate_terminal_guard`): this is a fact about the git ref, not about the candidate.
-- `candidate_id` is the key, so a second report of the same ref writes nothing (ON CONFLICT DO NOTHING).
--
-- Additive only: no row is written, and an older apiserver never reads the table.

CREATE TABLE IF NOT EXISTS "project_landing_candidate_ref_cleanup" (
  "candidate_id"  UUID           NOT NULL,
  "owner_id"      UUID           NOT NULL,
  "candidate_ref" TEXT           NOT NULL,
  "job_id"        UUID,
  "cleaned_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "project_landing_candidate_ref_cleanup_pkey" PRIMARY KEY ("candidate_id"),
  CONSTRAINT "project_landing_candidate_ref_cleanup_candidate_fk"
    FOREIGN KEY ("candidate_id") REFERENCES "project_landing_candidate"("id") ON DELETE CASCADE
);

-- What a PREPARE_CANDIDATE claim reads: the codebase's settled, unlanded candidates.
CREATE INDEX IF NOT EXISTS "project_landing_candidate_retired_codebase_idx"
  ON "project_landing_candidate" ("codebase_id", "settled_at")
  WHERE "state" IN ('CONFLICT', 'FAILED', 'DECLINED', 'CANCELLED', 'SUPERSEDED');
