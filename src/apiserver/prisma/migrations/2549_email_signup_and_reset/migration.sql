-- 2549: email sign-up and password reset verification codes.
--
-- WHAT IT ADDS
-- ------------
--   email_verification_code  short-lived 6-digit verification codes (only sha256(id:code) stored)
--                            for self-service email sign-up (`SIGNUP`) and password reset (`PASSWORD_RESET`).
--   sign_in_provider         widens `sign_in_provider_provider_chk` so `provider` may also say `email`,
--                            storing the Admin → Sign-in email sign-up toggle alongside `google`.
--
-- ROLLBACK
-- --------
-- The code of the release before runs on this schema: `email_verification_code` is a standalone table
-- with no foreign keys or triggers, and `sign_in_provider_provider_chk` only widens.
--
-- LOCKS
-- -----
-- No row is written. Creating `email_verification_code` touches no existing relation. ACCESS EXCLUSIVE on
-- "sign_in_provider" while its CHECK is replaced NOT VALID; asked for 100 ms at a time and given back when
-- not free, up to 100 tries 1 s apart (as 2548). Validated under SHARE UPDATE EXCLUSIVE.

CREATE TABLE IF NOT EXISTS "email_verification_code" (
  "id"          UUID NOT NULL,
  "purpose"     TEXT NOT NULL,
  "email_lower" TEXT NOT NULL,
  "email"       TEXT NOT NULL,
  "code_hash"   TEXT NOT NULL,
  "attempts"    INTEGER NOT NULL DEFAULT 0,
  "consumed_at" TIMESTAMPTZ(3),
  "expires_at"  TIMESTAMPTZ(3) NOT NULL,
  "created_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "email_verification_code_pkey" PRIMARY KEY ("id")
);

DO $$ BEGIN
  ALTER TABLE "email_verification_code"
    ADD CONSTRAINT "email_verification_code_purpose_chk"
    CHECK ("purpose" IN ('SIGNUP', 'PASSWORD_RESET'));
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
  ALTER TABLE "email_verification_code"
    ADD CONSTRAINT "email_verification_code_attempts_chk"
    CHECK ("attempts" >= 0);
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE INDEX IF NOT EXISTS "email_verification_code_purpose_email_lower_idx"
  ON "email_verification_code" ("purpose", "email_lower");

CREATE INDEX IF NOT EXISTS "email_verification_code_expires_at_idx"
  ON "email_verification_code" ("expires_at");

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '100ms', true);
  LOOP
    BEGIN
      ALTER TABLE "sign_in_provider"
        DROP CONSTRAINT IF EXISTS "sign_in_provider_provider_chk",
        ADD CONSTRAINT "sign_in_provider_provider_chk"
          CHECK ("provider" IN ('google', 'email')) NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 100 THEN
        RAISE EXCEPTION '2549: "sign_in_provider" was not free in 100 tries. Nothing was changed. Once what holds it has ended, mark the migration rolled back (prisma migrate resolve --rolled-back 2549_email_signup_and_reset) and deploy again.'
          USING ERRCODE = 'lock_not_available';
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;

ALTER TABLE "sign_in_provider" VALIDATE CONSTRAINT "sign_in_provider_provider_chk";
