-- The slot an owner's Run now covers (docs/scheduled-tasks-design.md §8.4): a press made at most an hour before the
-- next slot runs that slot early, and the slot is SKIPPED (RAN_EARLY) at its start once the covering run ended well.
-- NULL for every other run, and for every run written before this. Additive: a nullable column, a catalog change with
-- no rewrite, which the running release neither reads nor writes.
ALTER TABLE "schedule_run" ADD COLUMN "covers_slot_at" TIMESTAMPTZ(3);
