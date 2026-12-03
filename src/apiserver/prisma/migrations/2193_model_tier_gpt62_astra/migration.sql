-- 2193: the model tier table (2143, docs/model-tier-table-design.md §4) gets a row for GPT-6.2 Astra, which production
-- offers and no row held (owner, 2026-12-03). Data only. The rule key is modelRuleKey of the id.
--
-- OpenAI calls it its flagship model and "our new frontier model for your hardest projects", so L and XL, unmeasured,
-- with the announcement in source_url. It is no other spelling of a row there: GPT-6.2 Sol, launched beside it, is the
-- everyday model at its own price, and no row is an Astra.
--
-- gpt-6.1-sol and gpt-6-sol stay untiered: both are older Sol versions that gpt-6.2-sol, already a row, succeeds.
--
-- The row goes after the table's last position (19 on a table nobody added to), so no choice routing makes among the
-- rows already there changes. It is not added when some row already holds the model.
--
-- 2193: the next free number above the 2192 on another branch when written.

INSERT INTO "model_tier" ("id", "position", "name", "ids", "rule_keys", "tiers", "measured_on", "added_by", "source_url")
SELECT '01a23a5c-f6ce-7107-a27a-fadee217de80'::uuid,
       (SELECT COALESCE(MAX("position"), 0) FROM "model_tier") + 1,
       'GPT-6.2 Astra', ARRAY['gpt-6.2-astra'], ARRAY['gpt-6-2-astra'], '{"L": "high", "XL": "max"}'::jsonb, NULL,
       'initial', 'https://openai.com/index/introducing-gpt-6-2-astra-sol/'
WHERE NOT EXISTS (
  SELECT 1 FROM "model_tier" AS "other"
  WHERE 'gpt-6.2-astra' = ANY ("other"."ids") OR 'gpt-6-2-astra' = ANY ("other"."rule_keys")
);
