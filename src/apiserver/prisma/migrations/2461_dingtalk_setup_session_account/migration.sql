-- 2461: the account a DingTalk setup was decided in, beside the person who decided it, as 2390 did for Feishu's.
--
-- 2457 keeps who decided in decided_by_id, a key to "user", and reads the account from it too. A team has no row in
-- "user", so what one of its admins approves for the team needs the account in a column of its own. NULL is a row decided
-- before this one, when the account was its decider's own. No row is written.
ALTER TABLE "dingtalk_setup_session" ADD COLUMN IF NOT EXISTS "account_id" UUID;
