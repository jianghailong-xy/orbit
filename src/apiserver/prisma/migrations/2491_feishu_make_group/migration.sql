-- /group: the bot makes a Feishu group that follows one session (docs/feishu-bot-design.md section 8.5).
--
-- feishu_chat_route.session_id: the session every message to the bot in the group goes to; NULL is a group whose messages start
-- sessions, as every group before this. No foreign key, as feishu_thread.session_id has none: a group whose session is gone is
-- refused rather than turned into one that starts sessions.
--
-- feishu_thread.is_group: a chain in such a group. The other groups' chains are known by the session their message derived; this
-- one's session was there before, so without the flag its chain would read as the owner's direct chat once the route is removed.
--
-- A nullable column, and one with a constant default: catalog only. No row is written; it can run twice.
-- 2491: main held numbers up to 2490 when this was numbered (2026-12-31).
ALTER TABLE "feishu_chat_route" ADD COLUMN IF NOT EXISTS "session_id" UUID;
ALTER TABLE "feishu_thread" ADD COLUMN IF NOT EXISTS "is_group" BOOLEAN NOT NULL DEFAULT false;
