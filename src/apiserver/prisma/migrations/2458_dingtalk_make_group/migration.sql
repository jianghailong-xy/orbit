-- /group: the bot makes a DingTalk group for one session (docs/design/dingtalk-bot.md section 5.3).
--
-- dingtalk_app.group_template_id: the DingTalk group template such a group is made from; NULL makes it without one.
-- Nullable, no default: catalog only. No row is written.
--
-- The two CHECKs only widen, so every row there is and every row the running release writes passes them: a message's decision
-- may be GROUP, which names the session as START, CURRENT and QUOTED do; and a group may be off because the bot is still to be
-- added to it (BOT_PENDING). Both tables are small: a row per connected group, and the inbox, which is kept for days.
-- It can run twice.
-- 2458: main held numbers up to 2457 when this was numbered (2026-12-28).
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "group_template_id" TEXT;

ALTER TABLE "dingtalk_inbound_event" DROP CONSTRAINT IF EXISTS "dingtalk_inbound_event_decision_chk";
ALTER TABLE "dingtalk_inbound_event" ADD CONSTRAINT "dingtalk_inbound_event_decision_chk" CHECK (
  ("decision" IS NULL OR "decision" IN ('START', 'CURRENT', 'QUOTED', 'GROUP', 'CONNECT', 'ANSWER', 'NONE'))
  AND ("decision" IS NULL OR ("decision" IN ('START', 'CURRENT', 'QUOTED', 'GROUP')) = ("session_id" IS NOT NULL)));

ALTER TABLE "dingtalk_chat_route" DROP CONSTRAINT IF EXISTS "dingtalk_chat_route_disabled_reason_chk";
ALTER TABLE "dingtalk_chat_route" ADD CONSTRAINT "dingtalk_chat_route_disabled_reason_chk"
  CHECK ("disabled_reason" IS NULL OR "disabled_reason" IN ('BOT_REMOVED', 'BOT_PENDING', 'OWNER'));
