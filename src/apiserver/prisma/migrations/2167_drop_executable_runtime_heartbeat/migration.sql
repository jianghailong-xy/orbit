-- 2167 — drop executable_runtime_heartbeat, and what exists only to read it.
--
-- WHY
-- ===
-- The watchdog liveness channel 0227 kept "to come out with 0202" never got its removal. Nothing has
-- written a heartbeat since 2026-09-03 (production, 2026-12-03: 137,051 rows, 186 MB with its
-- indexes, no insert, update or delete since the statistics began), and no apiserver code, function,
-- trigger or view outside this list reads one. 0202's `outcome_projection.read_surface`, which 0227
-- named as the overlay's caller, is gone with its schema.
--
-- WHAT IT DROPS
-- =============
--   * `executable_runtime_liveness` and `executable_runtime_expected_liveness`, which it is built on:
--     views over the table.
--   * `executable_runtime_overlay_read_surface(jsonb, text)`: reads the table; nothing calls it.
--   * `executable_runtime_heartbeat`, with its two triggers and its foreign keys to `runner` and
--     `executable_runtime_expectation`.
--   * `executable_runtime_heartbeat_expectation_guard()`: that table's insert trigger function.
-- The owner asked for the drop on 2026-12-03. The rows go with the table, unarchived.
--
-- Kept: `executable_dead_man_event`, `executable_runtime_expectation` and the shared
-- `outcome_append_only_guard`, which other tables still fire.
--
-- BACKWARD COMPATIBLE
-- ===================
-- The release before this one neither reads nor writes any of it, so it runs on the database this
-- leaves during a handover.
--
-- TAKING THE LOCKS IN SHORT TRIES
-- ===============================
-- Dropping the table removes its foreign key's triggers on `runner`, which takes ACCESS EXCLUSIVE on
-- `runner` for an instant, and `runner` is read on every runner call. As 0478 does, the locks are
-- asked for 2 s at a time with 1 s between tries, up to 60 tries, in one DO statement. IF EXISTS
-- keeps a retried apply harmless.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      DROP VIEW IF EXISTS executable_runtime_liveness;
      DROP VIEW IF EXISTS executable_runtime_expected_liveness;
      DROP FUNCTION IF EXISTS executable_runtime_overlay_read_surface(jsonb, text);
      DROP TABLE IF EXISTS executable_runtime_heartbeat;
      DROP FUNCTION IF EXISTS executable_runtime_heartbeat_expectation_guard();
      EXIT;
    EXCEPTION WHEN lock_not_available THEN
      tries := tries + 1;
      IF tries >= 60 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
