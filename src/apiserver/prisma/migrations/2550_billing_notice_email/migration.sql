-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2550: 3-day daily billing forecast emails and depletion stop emails for all billed services
--       (docs/account-balance-design.md §5).
--
-- WHAT IT ADDS
-- ------------
--   billing_notice        one row per account-level email notice: up to three daily warnings (`kind = 'WARN'`,
--                         `step` 1..3, 24 hours apart while projected remaining compute across running Hosted Services
--                         and trailing-24h Sandbox burn is 3 days or less) and one stop notice (`kind = 'STOP'`,
--                         `step = 0`) when enforced limits stop running compute. `billing_notice_account_cycle_step_key`
--                         keeps one row per `(account_id, cycle, step)` across monotonic arming cycles, and
--                         `fanned_out_at` marks when its per-owner `email_outbox` rows have been written.
--   billing_limit_state   `email_cycle` (default 0, monotonic across re-arms) and nullable `email_*` columns tracking
--                         the current enforced email arming (its start, allowance ceiling and period start, last warning
--                         timestamp and step, and stop timestamp).
--   email_outbox          a fifth kind, `BILLING_NOTICE`, with `billing_notice_id` naming the notice. The unique key
--                         gains that column; for the four earlier kinds it is null and nulls compare equal (0618, 2540),
--                         so theirs is unchanged.
--
-- Nothing writes these while ORBIT_BILLING_ENABLED is off or while ORBIT_BILLING_LIMITS is record.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema during a zero-gap handover: every change is additive or widens a CHECK
-- that existing writes already satisfy. Before rolling back to an earlier release whose `EmailOutboxWorker` did not filter
-- claims to known kinds, switch `ORBIT_BILLING_LIMITS=record` on this release first so sweeps stop writing new
-- `billing_notice` rows and the running worker skips any `PENDING` `BILLING_NOTICE` rows (`renderBillingNotice` returns
-- null while limits are not enforced); once `SELECT count(*) FROM email_outbox WHERE kind = 'BILLING_NOTICE' AND status =
-- 'PENDING'` is 0, deploy the earlier image.
--
-- LOCKS
-- -----
-- SHARE ROW EXCLUSIVE on "account" (rank 12, common/lock-order.ts) for `billing_notice_account_id_fkey`, then catalog
-- alterations on `billing_limit_state` and `email_outbox`, asked for 2 s at a time, 1 s apart, up to 45 tries (as 2540).
-- No row is rewritten.
--
-- NUMBERING
-- ---------
-- 2550: on 2027-01-02 the highest migration numbers on main or sibling branches were 2548 and 2549, neither touching
-- `billing_limit_state` or `email_outbox`.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "account" IN SHARE ROW EXCLUSIVE MODE;

      CREATE TABLE "billing_notice" (
        "id"               UUID           NOT NULL,
        "account_id"       UUID           NOT NULL,
        "kind"             TEXT           NOT NULL,
        "cycle"            INTEGER        NOT NULL,
        "armed_at"         TIMESTAMPTZ(3) NOT NULL,
        "step"             INTEGER        NOT NULL,
        "depletion_reason" TEXT           NOT NULL,
        "plan_ended"       BOOLEAN        NOT NULL DEFAULT FALSE,
        "forecast_ms"      BIGINT,
        "snapshot"         JSONB          NOT NULL,
        "fanned_out_at"    TIMESTAMPTZ(3),
        "created_at"       TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CONSTRAINT "billing_notice_pkey" PRIMARY KEY ("id"),
        CONSTRAINT "billing_notice_account_id_fkey" FOREIGN KEY ("account_id") REFERENCES "account" ("id")
          ON DELETE CASCADE ON UPDATE CASCADE,
        CONSTRAINT "billing_notice_kind_step_chk" CHECK (
          "cycle" >= 1
          AND (
            ("kind" = 'WARN' AND "step" BETWEEN 1 AND 3 AND "forecast_ms" IS NOT NULL AND "forecast_ms" > 0)
            OR ("kind" = 'STOP' AND "step" = 0 AND "forecast_ms" IS NULL)
          )
        ),
        CONSTRAINT "billing_notice_reason_chk" CHECK (
          "depletion_reason" IN ('CORE_HOURS', 'BALANCE_EMPTY', 'SPEND_CAP', 'PLAN_NOT_STARTED')
        )
      );
      CREATE UNIQUE INDEX "billing_notice_account_cycle_step_key"
        ON "billing_notice" ("account_id", "cycle", "step");
      CREATE INDEX "billing_notice_account_id_created_at_idx"
        ON "billing_notice" ("account_id", "created_at");
      CREATE INDEX "billing_notice_unfanned_idx"
        ON "billing_notice" ("created_at") WHERE "fanned_out_at" IS NULL;

      ALTER TABLE "billing_limit_state"
        ADD COLUMN "email_cycle"            INTEGER NOT NULL DEFAULT 0,
        ADD COLUMN "email_armed_at"         TIMESTAMPTZ(3),
        ADD COLUMN "email_armed_ceiling"    BIGINT,
        ADD COLUMN "email_period_starts_at" TIMESTAMPTZ(3),
        ADD COLUMN "email_warned_at"        TIMESTAMPTZ(3),
        ADD COLUMN "email_warn_step"        INTEGER,
        ADD COLUMN "email_stopped_at"       TIMESTAMPTZ(3);

      ALTER TABLE "email_outbox"
        ADD COLUMN "billing_notice_id" UUID,
        ADD CONSTRAINT "email_outbox_billing_notice_id_fkey" FOREIGN KEY ("billing_notice_id") REFERENCES "billing_notice" ("id")
          ON DELETE CASCADE ON UPDATE NO ACTION;
      CREATE INDEX "email_outbox_billing_notice_id_idx" ON "email_outbox" ("billing_notice_id");

      CREATE UNIQUE INDEX "email_outbox_kind_user_session_invite_join_billing_key"
        ON "email_outbox" ("kind", "user_id", "session_id", "invite_id", "join_request_id", "billing_notice_id") NULLS NOT DISTINCT;
      DROP INDEX "email_outbox_kind_user_session_invite_join_key";

      ALTER TABLE "email_outbox" DROP CONSTRAINT "email_outbox_kind_chk";
      ALTER TABLE "email_outbox"
        ADD CONSTRAINT "email_outbox_kind_chk"
          CHECK ("kind" IN ('WELCOME', 'SESSION_INVITE', 'ACCOUNT_INVITE', 'JOIN_ANSWER', 'BILLING_NOTICE')),
        ADD CONSTRAINT "email_outbox_billing_notice_id_chk"
          CHECK (("billing_notice_id" IS NOT NULL) = ("kind" = 'BILLING_NOTICE'));

      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END
$$;
