-- 2191: the model tier table (2143, docs/model-tier-table-design.md §4) takes the models production offers now
-- (owner, 2026-12-03). Data only. Each rule key is modelRuleKey of its id.
--
-- GPT: the seeded GPT-5.6 Sol, Terra and Luna rows (positions 12-14) become GPT-6.2 Sol, GPT-6.1 Terra and
-- GPT-6 Luna in place. Position and tiers stay; the measured date is cleared, for none of the three was tested. The 5.6
-- ids leave the table. A row is changed only while it still holds its seeded id, so an admin's own edit of it stands,
-- and only while no other row holds the new rule key: the server keeps a rule key to one row.
--
-- Gemini: four new rows, unmeasured, each with the Google page its tiers were read from in source_url.
--   Gemini 4 Carbon: Google's strongest model, so L and XL.
--   Gemini 4 Hydrogen: Google's fast "daily driver", so S and M.
--   Gemini Pro Orchestrator: Antigravity's Orchestrator with Gemini 4 Carbon planning, so L and XL.
--   Gemini Pro Orchestrator Argon: the same with Gemini 4 Argon, a frontier model, planning, so L and XL.
-- Neither orchestrator is another spelling or a later version of the seeded Gemini Pro Orchestrator Neon: they differ
-- from it in the planning model, and Neon's is the newest of the three. So each has its own row.
--
-- The new rows go after the table's last position (15-18 on a table nobody added to): GPT keeps 12-14, no choice
-- routing makes among the rows already there changes, and an unmeasured newcomer is tried after them in its sizes. Among
-- themselves Carbon comes first and the Argon orchestrator, the older planner, last. A model some row already holds is
-- not added again.
--
-- 2191: the next free number above the 2190 on another branch when written.

UPDATE "model_tier" AS "row"
SET "name"        = "next"."name",
    "ids"         = ARRAY["next"."model"],
    "rule_keys"   = ARRAY["next"."rule_key"],
    "measured_on" = NULL,
    "updated_at"  = CURRENT_TIMESTAMP
FROM (VALUES
  ('01a23745-058b-73b4-92d2-2acd9c1f61c9'::uuid, 'gpt-5.6-sol',   'GPT-6.2 Sol',   'gpt-6.2-sol',   'gpt-6-2-sol'),
  ('01a23745-058c-7c21-a1be-8e93eb32a849'::uuid, 'gpt-5.6-terra', 'GPT-6.1 Terra', 'gpt-6.1-terra', 'gpt-6-1-terra'),
  ('01a23745-058d-7b38-8ba2-ed7b3d7c1f86'::uuid, 'gpt-5.6-luna',  'GPT-6 Luna',    'gpt-6-luna',    'gpt-6-luna')
) AS "next" ("id", "seeded", "name", "model", "rule_key")
WHERE "row"."id" = "next"."id"
  AND "row"."ids" = ARRAY["next"."seeded"]
  AND NOT EXISTS (
    SELECT 1 FROM "model_tier" AS "other"
    WHERE "other"."id" <> "next"."id" AND "next"."rule_key" = ANY ("other"."rule_keys")
  );

INSERT INTO "model_tier" ("id", "position", "name", "ids", "rule_keys", "tiers", "measured_on", "added_by", "source_url")
SELECT "next"."id",
       (SELECT COALESCE(MAX("position"), 0) FROM "model_tier") + ROW_NUMBER() OVER (ORDER BY "next"."ord"),
       "next"."name", ARRAY["next"."model"], ARRAY["next"."model"], "next"."tiers"::jsonb, NULL, 'initial',
       "next"."source_url"
FROM (VALUES
  (1, '01a23a1a-72ae-70e2-96a8-a86e857fa2aa'::uuid, 'Gemini 4 Carbon', 'gemini-4-carbon',
   '{"L": "high", "XL": "max"}',
   'https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-carbon/'),
  (2, '01a23a1a-72af-71ac-9898-981a6580ad89'::uuid, 'Gemini 4 Hydrogen', 'gemini-4-hydrogen',
   '{"S": "low", "M": "medium"}',
   'https://blog.google/innovation-and-ai/models-and-research/gemini-models/introducing-gemini-4-hydrogen/'),
  (3, '01a23a1a-72b0-788f-9f86-867707b589b4'::uuid, 'Gemini Pro Orchestrator', 'gemini-pro-orchestrator',
   '{"L": "high", "XL": "max"}',
   'https://antigravity.google/docs/models/'),
  (4, '01a23a1a-72b1-7269-89b5-b504280f5c46'::uuid, 'Gemini Pro Orchestrator Argon', 'gemini-pro-orchestrator-argon',
   '{"L": "high", "XL": "max"}',
   'https://github.com/google-antigravity/antigravity-cli/blob/main/CHANGELOG.md')
) AS "next" ("ord", "id", "name", "model", "tiers", "source_url")
WHERE NOT EXISTS (
  SELECT 1 FROM "model_tier" AS "other"
  WHERE "next"."model" = ANY ("other"."rule_keys")
);
