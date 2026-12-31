-- The "Show replies as they are written" switch (docs/design/dingtalk-images-model-streaming.md section 4).
--
-- dingtalk_app.live_replies: on, a reply in the owner's direct chat is shown on a card while the agent writes it; off (the
-- default), only the finished reply is sent, as before. Written by dingtalk/dingtalk-app.service.ts.
-- A constant default: catalog only. No row is written.
-- It can run twice.
-- 2541: main held numbers up to 2540 when this was numbered (2026-12-31).
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "live_replies" BOOLEAN NOT NULL DEFAULT false;
