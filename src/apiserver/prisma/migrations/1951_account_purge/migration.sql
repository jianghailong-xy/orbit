-- 1951 — the purge of a closed account (users/account-purge.ts) can erase everything it owned.
--
-- The purge deletes, in one transaction per account, every row a closed account owns and then its
-- `user` row, a week after the account was closed (1913) and always within the 30 days the apps promise.
-- Two things in the schema stood in its way:
--
--  * `task_verification_finding_immutable_guard` (0141) refuses every UPDATE and DELETE of a finding,
--    so no task with a finding could ever be deleted (the finding goes with its task through
--    ON DELETE CASCADE, and its `effect_task_id` is SET NULL when that task goes). It now lets a row
--    go, or lose its effect task, only inside the purge of the account that owns it: the purge sets
--    the transaction-local `orbit.account_purge` to that account's id, which nothing else sets. Every
--    other write is refused exactly as before.
--
--  * `runner_link_revocation.owner_id` (0443) was NOT NULL. Deleting a runner writes a revocation, which
--    the link gateway must keep refusing for a token's lifetime so a runner still connected is cut off;
--    the purge then clears the account's id from it. Nothing reads the column.
--
-- 1951: free on main and on every project/* and orbit/* branch of origin (2026-12-01; the highest in use
-- was 1943). A function body replaced and a NOT NULL dropped: catalog only, no row is rewritten.

CREATE OR REPLACE FUNCTION "task_verification_finding_immutable_guard"() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF current_setting('orbit.account_purge', true) = OLD."owner_id"::text THEN
    IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION USING
    ERRCODE = '23514',
    MESSAGE = format('FINDING_IMMUTABLE: finding %s cannot be updated or deleted', OLD."id");
END;
$$;

ALTER TABLE "runner_link_revocation" ALTER COLUMN "owner_id" DROP NOT NULL;
