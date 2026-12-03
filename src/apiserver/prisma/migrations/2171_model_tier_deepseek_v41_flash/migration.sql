-- 2171: the model tier table's DeepSeek row is named for the model it is. `deepseek-flash` is DeepSeek V4.1 Flash
-- (model_identity, migration 1433), the one DeepSeek model Orbit recommends (owner, 2026-12-03), and "DeepSeek Flash"
-- left the version unsaid. Only the seeded row is renamed, and only while it still has its seeded name: an admin's
-- own name for it stands.
UPDATE "model_tier"
SET "name" = 'DeepSeek V4.1 Flash', "updated_at" = CURRENT_TIMESTAMP
WHERE "id" = '01a23745-0589-7af7-a529-7affb3094b6c' AND "name" = 'DeepSeek Flash';
