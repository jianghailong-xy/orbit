-- The "Show Orbit in DingTalk" switch (docs/design/dingtalk-bot.md section 4), as feishu_app has had since 1150.
--
-- dingtalk_app.show_orbit: on (the default, what every app did before), what the bot sends carries links to Orbit; off, it
-- carries none but the one that connects a group. Written by dingtalk/dingtalk-app.service.ts.
-- A constant default: catalog only. No row is written.
-- It can run twice.
-- 2493: main held numbers up to 2492 when this was numbered (2026-12-31).
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "show_orbit" BOOLEAN NOT NULL DEFAULT true;
