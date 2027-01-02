DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "billing_limit_record" WHERE "asked" = 'REGISTERED_RUNNER') THEN
    RAISE EXCEPTION 'cannot roll back 2548_billing_registered_runner_limit while REGISTERED_RUNNER rows exist in billing_limit_record';
  END IF;
  ALTER TABLE "billing_limit_record"
    DROP CONSTRAINT IF EXISTS "billing_limit_record_said_chk",
    ADD CONSTRAINT "billing_limit_record_said_chk" CHECK (
      "asked" IN ('SANDBOX', 'MORE_TIME', 'SERVICE', 'CLOUD_MACHINE')
      AND "outcome" IN ('HELD', 'REFUSED', 'WARNED', 'WARNED_3D', 'STOPPED')
      AND "reason" IN ('RUNNING', 'CORE_HOURS', 'BALANCE_EMPTY', 'SPEND_CAP', 'MEMBER_CAP', 'OVER_PLAN', 'PLAN_NOT_STARTED'));
END $$;
