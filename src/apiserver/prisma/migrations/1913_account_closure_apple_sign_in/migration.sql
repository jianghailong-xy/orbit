-- 1913 — a person can delete their own account, and sign in with Apple.
--
-- `user.closed_at` is when the account's owner deleted it (DELETE /api/users/me,
-- users/account-closure.ts), NULL while it is open. Closing disables the account (disabled_at, the
-- same doors refuse it), deletes every credential and linked identity, and replaces its email, name
-- and photo; what the account owns is left for the purge that erases it within 30 days, which finds
-- the account by this column. Unlike disabled_at, nothing ever sets it back to NULL.
--
-- `user_identity.refresh_token_enc` is the refresh token Apple issued for a Sign in with Apple
-- identity, encrypted with PROVIDER_SECRET_KEY (auth/apple-sign-in.ts). It is kept only so that
-- deleting the account can revoke the app's access at Apple, as Apple requires; NULL for Google
-- identities and whenever the server has no Sign in with Apple key.
--
-- `user_identity_provider_chk` (0391) admitted only 'google'; it now admits 'apple' too. The constraint is
-- dropped and added again in one statement, so no moment admits any other provider; the re-check reads
-- every row of the small user_identity table under the ALTER's lock.
--
-- 1913: free on main and on every project/* and orbit/* branch of origin (2026-12-01; the highest
-- in use was 1907). Two nullable columns with no default: catalog-only, no row is rewritten.

ALTER TABLE "user" ADD COLUMN "closed_at" TIMESTAMP(3);
ALTER TABLE "user_identity" ADD COLUMN "refresh_token_enc" TEXT;
ALTER TABLE "user_identity"
  DROP CONSTRAINT IF EXISTS "user_identity_provider_chk",
  ADD CONSTRAINT "user_identity_provider_chk" CHECK ("provider" IN ('google', 'apple'));
