-- 2181: the model tier table's seeded DeepSeek row (2143, position 10) becomes DeepSeek V4.1 Flash with that model's
-- three spellings, which model_identity (1433) holds as one model: `deepseek-v41-flash-1017`,
-- `deepseek-v4-1-flash-free` and `deepseek-flash` (owner, 2026-12-03). Position, tiers and measured date stay. Each
-- rule key is modelRuleKey of its id, which for these three is the id itself.
--
-- The row is changed only while it still holds the seeded ids, so an admin's own edit of them stands, and only while
-- no other row holds one of the new rule keys: the server keeps a rule key to one row.
-- 2181: the next free number above the 2180 on another branch when written.

UPDATE "model_tier"
SET "name"       = 'DeepSeek V4.1 Flash',
    "ids"        = ARRAY['deepseek-v41-flash-1017', 'deepseek-v4-1-flash-free', 'deepseek-flash'],
    "rule_keys"  = ARRAY['deepseek-v41-flash-1017', 'deepseek-v4-1-flash-free', 'deepseek-flash'],
    "updated_at" = CURRENT_TIMESTAMP
WHERE "id" = '01a23745-0589-7af7-a529-7affb3094b6c'
  AND "ids" = ARRAY['deepseek-flash']
  AND NOT EXISTS (
    SELECT 1 FROM "model_tier" AS "other"
    WHERE "other"."id" <> '01a23745-0589-7af7-a529-7affb3094b6c'
      AND "other"."rule_keys" && ARRAY['deepseek-v41-flash-1017', 'deepseek-v4-1-flash-free', 'deepseek-flash']
  );
