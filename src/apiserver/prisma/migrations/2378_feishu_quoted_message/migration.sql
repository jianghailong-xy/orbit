-- 2378 — a Feishu reply tells the agent which message it answers (docs/feishu-bot-design.md §7.3).
-- feishu_thread.message_text: the start of a session's answer, on the row of the bot's own message; null on every other
-- row. conversation_turn.quoted_message: the start of the message a Feishu reply was made to; delivery appends it as
-- `<orbit-replied-to>`, so `content` stays the person's words. Null for every other turn. Both are catalog-only.
ALTER TABLE "feishu_thread" ADD COLUMN IF NOT EXISTS "message_text" TEXT;
ALTER TABLE "conversation_turn" ADD COLUMN IF NOT EXISTS "quoted_message" TEXT;
