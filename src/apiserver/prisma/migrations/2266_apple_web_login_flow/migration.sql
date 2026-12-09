-- 2266 — Sign in with Apple on the web: store Apple web OAuth flows in oauth_login_flow.
--
-- `oauth_login_flow_provider_chk` (0391) admitted only 'google'; it now admits 'apple' too, as
-- 1913 widened `user_identity_provider_chk`. The constraint is dropped and added again in one
-- statement, so no moment admits any other provider; the re-check reads the small short-lived
-- oauth_login_flow table under the ALTER's lock.

ALTER TABLE "oauth_login_flow"
  DROP CONSTRAINT IF EXISTS "oauth_login_flow_provider_chk",
  ADD CONSTRAINT "oauth_login_flow_provider_chk" CHECK ("provider" IN ('google', 'apple'));
