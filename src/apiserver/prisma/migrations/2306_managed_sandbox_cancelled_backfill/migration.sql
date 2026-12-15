-- 2306 — backfill deliberate pre-run stops from FAILED to CANCELLED (docs/sandbox-design.md §6, §16.4; owner decision 2026-12-14).
--
-- Reclassifies pre-run FAILED rows whose failure reads "<STATE>: stopped (<REASON>) before it first ran." for
-- deliberate stop reasons (AGENT, OWNER, ADMIN, SESSION_ENDED, ACCOUNT_DISABLED, SWITCHED_OFF, TURNED_OFF_IN_SETTINGS),
-- setting stop_reason and stopped_at and clearing failure, and updates matching FAILED history events to STOPPED with
-- that stop_reason. Fault reasons stay FAILED. Idempotent.

SET statement_timeout = 0;

WITH "cancelled" AS (
  UPDATE "managed_sandbox" AS "s"
     SET "state" = 'CANCELLED'::"managed_sandbox_state",
         "stop_reason" = COALESCE(
           "s"."stop_reason",
           substring("s"."failure" FROM ': stopped \(([A-Z_]+)\) before it first ran\.$')::"managed_sandbox_stop_reason"
         ),
         "stopped_at" = COALESCE(
           "s"."stopped_at",
           (SELECT max("e"."at") FROM "managed_sandbox_event" AS "e" WHERE "e"."sandbox_id" = "s"."id" AND "e"."kind" = 'FAILED'::"managed_sandbox_event_kind"),
           "s"."created_at"
         ),
         "failure" = NULL
   WHERE "s"."state" = 'FAILED'::"managed_sandbox_state"
     AND "s"."has_run" = false
     AND "s"."failure" ~ '^[A-Z_]+: stopped \((AGENT|OWNER|ADMIN|SESSION_ENDED|ACCOUNT_DISABLED|SWITCHED_OFF|TURNED_OFF_IN_SETTINGS)\) before it first ran\.$'
  RETURNING "s"."id", "s"."stop_reason"
)
UPDATE "managed_sandbox_event" AS "e"
   SET "kind" = 'STOPPED'::"managed_sandbox_event_kind",
       "stop_reason" = COALESCE(
         "e"."stop_reason",
         substring("e"."detail" FROM ': stopped \(([A-Z_]+)\) before it first ran\.$')::"managed_sandbox_stop_reason",
         "c"."stop_reason"
       ),
       "detail" = NULL
  FROM "cancelled" AS "c"
 WHERE "e"."sandbox_id" = "c"."id"
   AND "e"."kind" = 'FAILED'::"managed_sandbox_event_kind"
   AND "e"."detail" ~ '^[A-Z_]+: stopped \((AGENT|OWNER|ADMIN|SESSION_ENDED|ACCOUNT_DISABLED|SWITCHED_OFF|TURNED_OFF_IN_SETTINGS)\) before it first ran\.$';

RESET statement_timeout;
