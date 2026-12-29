-- 2485 — an account without a password sets one after confirming with Google
-- (docs/google-sign-in-design.md §5.4): `oauth_login_flow` gets a third intent, PASSWORD.
--
-- `oauth_login_flow_intent_chk` (0391) admitted LOGIN and LINK, and only a LINK flow named a user. A
-- PASSWORD flow names one too: the signed-in account it sets the password of. Spelled, as 0391 spelled
-- it, so that no operand can be NULL. The constraint is dropped and added again in one statement, so no
-- moment admits any other intent; the re-check reads the small short-lived oauth_login_flow table under
-- the ALTER's lock. No row is written, and every row an older server writes still passes.

ALTER TABLE "oauth_login_flow"
  DROP CONSTRAINT IF EXISTS "oauth_login_flow_intent_chk",
  ADD CONSTRAINT "oauth_login_flow_intent_chk"
    CHECK ("intent" IN ('LOGIN', 'LINK', 'PASSWORD')
       AND ("intent" IN ('LINK', 'PASSWORD')) = ("link_user_id" IS NOT NULL));
