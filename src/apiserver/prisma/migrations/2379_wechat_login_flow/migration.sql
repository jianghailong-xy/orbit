-- WeChat uses the same pending state and single-use ticket lifecycle as Google and Apple.
ALTER TABLE "oauth_login_flow"
  DROP CONSTRAINT IF EXISTS "oauth_login_flow_provider_chk",
  ADD CONSTRAINT "oauth_login_flow_provider_chk" CHECK ("provider" IN ('google', 'apple', 'wechat'));
