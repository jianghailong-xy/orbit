-- 2483 — A team an owner deleted (docs/team-design.md §4.1). The team is closed at once and erased by the account purge
-- (users/account-purge.ts), which finds it by this column as it finds a person by "user"."closed_at". A person's own
-- account never has it: their close is on their `user` row, which a team has none of.
--
-- Only adds a nullable column with no default, so no row is rewritten; a server from before it ignores the column.
-- The lock is asked for 100 ms at a time, so that no request queues behind a wait for a long transaction on "account".

DO $$
DECLARE attempt INTEGER := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "account" ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ(3);
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      attempt := attempt + 1;
      IF attempt >= 600 THEN RAISE; END IF;
      PERFORM pg_sleep(0.1);
    END;
  END LOOP;
END $$;
