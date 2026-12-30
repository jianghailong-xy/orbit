-- The model a DingTalk bot starts sessions on (docs/design/dingtalk-images-model-streaming.md section 3).
--
-- dingtalk_app.default_engine, default_provider, default_model: the engine, the API key or account pool, and its model that
-- the sessions this app starts are created with. The first two are written and cleared together by
-- dingtalk/dingtalk-app.service.ts; both NULL leaves it to the workspace, as before, and a NULL model is the provider's own
-- default. The provider is a slug, as sessions store it, so a key that is removed is refused when a session would start.
-- Nullable, no default: catalog only. No row is written.
-- It can run twice.
-- 2489: main held numbers up to 2488 when this was numbered (2026-12-30).
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "default_engine" TEXT;
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "default_provider" TEXT;
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "default_model" TEXT;
