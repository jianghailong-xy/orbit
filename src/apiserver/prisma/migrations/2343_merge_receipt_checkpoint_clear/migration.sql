-- 2343: a merge receipt lets its own foreign key clear `checkpoint_id`, as it already lets one clear `task_id`.
--
-- WHAT WAS WRONG
-- --------------
-- 0128's session_merge_receipt_immutable() allows one UPDATE: `task_id` going to NULL because the task was deleted.
-- 0152 then added `checkpoint_id` (ON DELETE SET NULL) and did not restate the function. Checkpoints go with their
-- task, so deleting a task whose checkpoint a receipt names made the foreign key write `checkpoint_id = NULL`, the
-- function refused it with MERGE_RECEIPT_IMMUTABLE, and the delete rolled back: the referential deadlock 0128's own
-- comment says the guard must not become. The function also never compared `checkpoint_id`, so an UPDATE clearing
-- `task_id` could re-point the receipt at another checkpoint.
--
-- WHAT CHANGES
-- ------------
-- `task_id` and `checkpoint_id` may each go to NULL, alone or together, with every other column unchanged. Every other
-- UPDATE is refused as before, one that changes nothing included. The row is compared whole rather than column by
-- column, so a column added later is frozen from the start.
--
-- The function only: the trigger, the foreign keys and the rows are untouched. CREATE OR REPLACE FUNCTION takes no
-- table lock and is safe to run again.

CREATE OR REPLACE FUNCTION session_merge_receipt_immutable() RETURNS TRIGGER AS $$
DECLARE
  -- OLD with the references NEW has cleared: the only row, other than OLD itself, an UPDATE may leave.
  allowed "session_merge_receipt"%ROWTYPE := OLD;
BEGIN
  -- The one UPDATE let through is the row's OWN foreign keys acting (ON DELETE SET NULL): the task was deleted, its
  -- checkpoint was, or both. Refusing it would not make the receipt more immutable, it would make deleting a task
  -- impossible.
  IF NEW."task_id" IS NULL THEN allowed."task_id" := NULL; END IF;
  IF NEW."checkpoint_id" IS NULL THEN allowed."checkpoint_id" := NULL; END IF;
  IF NEW IS DISTINCT FROM OLD AND NEW IS NOT DISTINCT FROM allowed THEN
    RETURN NEW;
  END IF;

  RAISE EXCEPTION 'MERGE_RECEIPT_IMMUTABLE: receipt % records a merge that already happened; record a new receipt instead',
    OLD."id" USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
