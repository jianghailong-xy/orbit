-- 2195 — two closed sets grow for undecided evidence that stays the coordinator's
-- (docs/evidence-undecided-to-coordinator-design.md §4 items 3 and 5).
--
--   * `project_open_item_resolution_chk` admits RETIRED (1110's list plus the value): how an
--     EVIDENCE_UNDECIDED item ends once the owner is no longer asked about undecided evidence.
--   * `project_paused_shape` admits the pause reason COORDINATOR_ENDED (0334's CHECK plus the value):
--     an Automatic project whose coordinator conversation is over while evidence waits for it. The
--     rest of 0334's shape is unchanged: the two columns go together, and only a started project is
--     paused.
--
-- Nothing writes either value yet.
--
-- Catalog-only: every stored row already satisfies the widened sets. No row is written. There is no
-- BEGIN: each table is one ALTER, which drops and adds its CHECK at once, so neither table's lock is
-- held while the other's is waited for. Every statement can run twice.

ALTER TABLE "project_open_item"
  DROP CONSTRAINT IF EXISTS "project_open_item_resolution_chk",
  ADD CONSTRAINT "project_open_item_resolution_chk" CHECK ("resolution" IS NULL OR "resolution" IN (
    'LANDED', 'RETRIED', 'TASK_DONE', 'TASK_CLOSED', 'SUCCESSOR_FILED', 'PROMOTION_MOVED_ON',
    'HANDLED', 'APPROVED', 'DECLINED', 'ANSWERED', 'WITHDRAWN', 'RESUMED', 'JOB_MOVED_ON',
    'ACCEPTED', 'CODELESS', 'DECIDED', 'REVISED', 'RETIRED'));

ALTER TABLE "project"
  DROP CONSTRAINT IF EXISTS "project_paused_shape",
  ADD CONSTRAINT "project_paused_shape" CHECK (
    ("paused_at" IS NULL AND "paused_reason" IS NULL)
    OR (
      "paused_at" IS NOT NULL
      AND "paused_reason" IN ('OWNER', 'LEGACY_AUTOMATIC_OFF', 'COORDINATOR_ENDED')
      AND "started_at" IS NOT NULL
    )
  );
