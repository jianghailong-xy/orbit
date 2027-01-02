DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM "sign_in_provider" WHERE "provider" = 'email') THEN
    RAISE EXCEPTION 'cannot roll back 2549_email_signup_and_reset while email row exists in sign_in_provider';
  END IF;
  ALTER TABLE "sign_in_provider"
    DROP CONSTRAINT IF EXISTS "sign_in_provider_provider_chk",
    ADD CONSTRAINT "sign_in_provider_provider_chk" CHECK ("provider" IN ('google'));
END $$;

DROP TABLE IF EXISTS "email_verification_code";
