-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2376: visibility defaults, handing work to the OWNERs and moving work (docs/team-design.md §7).
--
-- WHAT IT ADDS
-- ------------
-- account_member.new_work_visibility is private by default; account.preferences holds account settings.
-- work_move_request records the requester and decision on moving work out of a team.
-- The four work tables gain the handover flag, initially false for every existing row.
--
-- ROLLBACK
-- --------
-- The previous release can run on this schema: the new columns have defaults and the new table is independent.
--
-- LOCKS
-- -----
-- ACCESS EXCLUSIVE on account, account_member, session, project, task and schedule, for catalog changes only.
-- The defaults are constant, so no existing row is rewritten. The new table is empty when its indexes are built.
-- As in 2360, try for 100 ms at a time, releasing all locks acquired by failed attempts, 1 s apart, up to 100 tries.
-- The whole migration is atomic; nothing commits inside the retry loop.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE account_member ADD COLUMN new_work_visibility work_visibility NOT NULL DEFAULT 'PRIVATE';
      ALTER TABLE account ADD COLUMN preferences jsonb NOT NULL DEFAULT '{}';

      CREATE TABLE work_move_request (
        id uuid PRIMARY KEY,
        account_id uuid NOT NULL REFERENCES account(id) ON DELETE CASCADE,
        work_id uuid NOT NULL,
        kind text NOT NULL,
        requested_by_id uuid NOT NULL,
        decided_by_id uuid,
        state text NOT NULL DEFAULT 'PENDING' CHECK (state IN ('PENDING', 'APPROVED', 'DECLINED')),
        created_at timestamptz(3) NOT NULL DEFAULT now(),
        decided_at timestamptz(3)
      );
      CREATE INDEX work_move_request_account_id_state_idx ON work_move_request(account_id, state);
      CREATE UNIQUE INDEX work_move_request_pending_idx ON work_move_request(account_id, work_id) WHERE state = 'PENDING';

      ALTER TABLE session ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
      ALTER TABLE project ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
      ALTER TABLE task ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
      ALTER TABLE schedule ADD COLUMN handed_over_to_owners boolean NOT NULL DEFAULT false;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2376: a table was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2376_member_work_visibility) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
