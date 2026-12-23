-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2413: the acquisition guards of Cursor, DeepSeek Harness, Grok and Pi ask the assigned runner for the engine, and not
-- for the account it belongs to (docs/team-design.md §6.1).
--
-- WHAT IT CHANGES
-- ---------------
-- Four functions, each replaced with its live body without one line:
--
--   guard_cursor_runner_acquisition  (1711; trigger session_cursor_runner_acquisition_guard)
--   guard_dsh_runner_acquisition     (1711; trigger session_dsh_runner_acquisition_guard)
--   guard_grok_runner_acquisition    (2227; trigger session_grok_runner_acquisition_guard)
--   guard_pi_runner_acquisition      (2309; trigger session_pi_runner_acquisition_guard)
--     was  WHERE r."id" = NEW."assigned_runner_id" AND r."owner_id" = NEW."owner_id" AND ...
--     now  WHERE r."id" = NEW."assigned_runner_id" AND ...
--
-- WHY
-- ---
-- A team's session may be assigned to a runner one of its members added to the team (2410), and that runner belongs to the
-- member. The line dropped its claim and its inbox lease without an error, so on these four engines the session waited
-- there for ever. Which runner takes which work is asked by the claim and by the inbox (runners/added-runner.ts). The
-- guards keep what they are for: the assigned runner says that it has the engine.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: it assigns a session only to a runner of the session's own account,
-- and for those the line was true.
--
-- LOCKS
-- -----
-- CREATE OR REPLACE FUNCTION only: no table lock, no row written. prisma migrate deploy sends the file statement by
-- statement, as it did 1424. Each stands alone, and the file can run twice.
--
-- NUMBERING
-- ---------
-- 2413: on 2026-12-23 the highest number on any branch or local worktree was 2412.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE OR REPLACE FUNCTION public.guard_cursor_runner_acquisition()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF (
           (session_held_turn_state(OLD) = 'QUEUED' AND session_held_turn_state(NEW) = 'IN_FLIGHT')
           OR (NEW."inbox_lease_owner" IS NOT NULL
               AND NEW."inbox_lease_owner" IS DISTINCT FROM OLD."inbox_lease_owner"
               -- A revive: OLD released (`finished_at` set, session_release_fact_chk 1401/1402), NEW queued again.
               AND NOT (OLD."finished_at" IS NOT NULL
                        AND session_held_turn_state(NEW) = 'QUEUED'
                        AND substring(NEW."inbox_lease_owner"::text, 15, 1) = '5'))
           OR (NEW."inbox_lease_generation" IS NOT NULL
               AND NEW."inbox_lease_generation" IS DISTINCT FROM OLD."inbox_lease_generation")
       )
       AND COALESCE(NEW."engine", NEW."provider") = 'cursor' THEN
        IF COALESCE(current_setting('orbit.runner_supports_cursor', true), '0') <> '1' THEN
            RETURN NULL;
        END IF;
        -- Keep the heartbeat declaration true through acquisition commit. The Session row is already
        -- locked, so never wait in the reverse runner -> session deletion order: a heartbeat or delete
        -- holding the runner makes this attempt skip and the poll retry.
        BEGIN
            PERFORM 1 FROM "runner" r
            WHERE r."id" = NEW."assigned_runner_id"
              AND r."capabilities_reported_at" IS NOT NULL
              AND 'provider:cursor' = ANY(r."capabilities")
            FOR SHARE NOWAIT;
            IF NOT FOUND THEN RETURN NULL; END IF;
        EXCEPTION WHEN lock_not_available THEN
            RETURN NULL;
        END;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_dsh_runner_acquisition()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF (
           (session_held_turn_state(OLD) = 'QUEUED' AND session_held_turn_state(NEW) = 'IN_FLIGHT')
           OR (NEW."inbox_lease_owner" IS NOT NULL
               AND NEW."inbox_lease_owner" IS DISTINCT FROM OLD."inbox_lease_owner"
               -- A server terminal revive reserves a v5 handoff marker while queuing; it is
               -- not a runner process acquiring the runtime. The actual claim/takeover still
               -- passes every gate when it replaces this marker with the runner's v4 owner.
               -- A revive: OLD released (`finished_at` set, session_release_fact_chk 1401/1402), NEW queued again.
               AND NOT (OLD."finished_at" IS NOT NULL
                        AND session_held_turn_state(NEW) = 'QUEUED'
                        AND substring(NEW."inbox_lease_owner"::text, 15, 1) = '5'))
           OR (NEW."inbox_lease_generation" IS NOT NULL
               AND NEW."inbox_lease_generation" IS DISTINCT FROM OLD."inbox_lease_generation")
       )
       AND (
           NEW."engine" = 'dsh'
           OR (NEW."engine" IS NULL AND (
               (NEW."provider" = 'dsh' AND NEW."provider_builtin")
               OR (NOT NEW."provider_builtin" AND EXISTS (
                   SELECT 1 FROM "model_provider" mp
                   WHERE mp."slug" = NEW."provider"
                     AND mp."runtime" = 'dsh'
                     AND (mp."owner_id" IS NULL OR mp."owner_id" = NEW."owner_id")
               ))
           ))
       ) THEN
        IF COALESCE(current_setting('orbit.runner_supports_dsh', true), '0') <> '1' THEN
            RETURN NULL;
        END IF;
        IF NEW."engine" IS NULL THEN
            IF NOT NEW."provider_builtin" AND NOT EXISTS (
                SELECT 1 FROM "model_provider" mp
                WHERE mp."slug" = NEW."provider" AND mp."runtime" = 'dsh' AND mp."enabled"
                  AND (mp."owner_id" IS NULL OR mp."owner_id" = NEW."owner_id")
            ) THEN
                RETURN NULL;
            END IF;
        ELSIF NOT (NEW."provider" = 'dsh' AND NEW."provider_builtin") AND NOT EXISTS (
            SELECT 1 FROM "model_provider" mp
            WHERE mp."slug" = NEW."provider" AND mp."enabled"
              AND (mp."owner_id" IS NULL OR mp."owner_id" = NEW."owner_id")
        ) AND NOT EXISTS (
            SELECT 1 FROM "provider_slug_alias" a
            JOIN "model_provider" mp ON mp."id" = a."provider_id"
            WHERE a."slug" = NEW."provider" AND mp."enabled"
              AND (mp."owner_id" IS NULL OR mp."owner_id" = NEW."owner_id")
        ) THEN
            RETURN NULL;
        END IF;
        -- Keep the heartbeat declaration true through acquisition commit. The Session row is
        -- already locked, so never wait in the reverse runner -> session deletion order: a
        -- heartbeat/delete holding the runner makes this attempt skip and the poll retry.
        BEGIN
            PERFORM 1 FROM "runner" r
            WHERE r."id" = NEW."assigned_runner_id"
              AND r."capabilities_reported_at" IS NOT NULL
              AND 'provider:dsh' = ANY(r."capabilities")
            FOR SHARE NOWAIT;
            IF NOT FOUND THEN RETURN NULL; END IF;
        EXCEPTION WHEN lock_not_available THEN
            RETURN NULL;
        END;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_grok_runner_acquisition()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF (
           (session_held_turn_state(OLD) = 'QUEUED' AND session_held_turn_state(NEW) = 'IN_FLIGHT')
           OR (NEW."inbox_lease_owner" IS NOT NULL
               AND NEW."inbox_lease_owner" IS DISTINCT FROM OLD."inbox_lease_owner"
               -- A revive: OLD released (`finished_at` set, session_release_fact_chk 1401/1402), NEW queued again.
               AND NOT (OLD."finished_at" IS NOT NULL
                        AND session_held_turn_state(NEW) = 'QUEUED'
                        AND substring(NEW."inbox_lease_owner"::text, 15, 1) = '5'))
           OR (NEW."inbox_lease_generation" IS NOT NULL
               AND NEW."inbox_lease_generation" IS DISTINCT FROM OLD."inbox_lease_generation")
       )
       AND COALESCE(NEW."engine", NEW."provider") = 'grok' THEN
        IF COALESCE(current_setting('orbit.runner_supports_grok', true), '0') <> '1' THEN
            RETURN NULL;
        END IF;
        -- Keep the heartbeat declaration true through acquisition commit. The Session row is already
        -- locked, so never wait in the reverse runner -> session deletion order: a heartbeat or delete
        -- holding the runner makes this attempt skip and the poll retry.
        BEGIN
            PERFORM 1 FROM "runner" r
            WHERE r."id" = NEW."assigned_runner_id"
              AND r."capabilities_reported_at" IS NOT NULL
              AND 'provider:grok' = ANY(r."capabilities")
            FOR SHARE NOWAIT;
            IF NOT FOUND THEN RETURN NULL; END IF;
        EXCEPTION WHEN lock_not_available THEN
            RETURN NULL;
        END;
    END IF;
    RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION public.guard_pi_runner_acquisition()
 RETURNS trigger
 LANGUAGE plpgsql
AS $function$
BEGIN
    IF (
           (session_held_turn_state(OLD) = 'QUEUED' AND session_held_turn_state(NEW) = 'IN_FLIGHT')
           OR (NEW."inbox_lease_owner" IS NOT NULL
               AND NEW."inbox_lease_owner" IS DISTINCT FROM OLD."inbox_lease_owner"
               -- A revive: OLD released (`finished_at` set, session_release_fact_chk 1401/1402), NEW queued again.
               AND NOT (OLD."finished_at" IS NOT NULL
                        AND session_held_turn_state(NEW) = 'QUEUED'
                        AND substring(NEW."inbox_lease_owner"::text, 15, 1) = '5'))
           OR (NEW."inbox_lease_generation" IS NOT NULL
               AND NEW."inbox_lease_generation" IS DISTINCT FROM OLD."inbox_lease_generation")
       )
       AND COALESCE(NEW."engine", NEW."provider") = 'pi' THEN
        IF COALESCE(current_setting('orbit.runner_supports_pi', true), '0') <> '1' THEN
            RETURN NULL;
        END IF;
        -- Keep the heartbeat declaration true through acquisition commit. The Session row is already
        -- locked, so never wait in the reverse runner -> session deletion order: a heartbeat or delete
        -- holding the runner makes this attempt skip and the poll retry.
        BEGIN
            PERFORM 1 FROM "runner" r
            WHERE r."id" = NEW."assigned_runner_id"
              AND r."capabilities_reported_at" IS NOT NULL
              AND 'provider:pi' = ANY(r."capabilities")
            FOR SHARE NOWAIT;
            IF NOT FOUND THEN RETURN NULL; END IF;
        EXCEPTION WHEN lock_not_available THEN
            RETURN NULL;
        END;
    END IF;
    RETURN NEW;
END;
$function$;
