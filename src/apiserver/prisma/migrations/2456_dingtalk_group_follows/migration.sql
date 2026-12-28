-- A DingTalk group that follows one session (docs/design/dingtalk-bot.md section 5.2).
--
-- dingtalk_chat_route.session_id: the session every message to the bot in the group goes to; NULL is a group whose messages
-- start sessions, as every group before this. No foreign key, as dingtalk_thread.session_id has none: it is read through the
-- app's owner, and a group whose session is gone is refused rather than turned into one that starts sessions.
--
-- Nullable, no default: catalog only, on a table with a row per connected group. No row is written; it can run twice.
-- 2456: main held numbers up to 2455 when this was numbered (2026-12-28).
ALTER TABLE "dingtalk_chat_route" ADD COLUMN IF NOT EXISTS "session_id" UUID;
