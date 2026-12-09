-- 2143: model_tier, one server-wide table of models and the sizes each one serves (docs/model-tier-table-design.md
-- §2, §4, §7.1). It replaces model-family tiering (MODEL_FAMILY_TIERS in src/tasks/model-routing.ts); routing does not
-- read it yet.
--
-- One row per model: `ids` are its spellings as written (`kimi-k3`, `kimi-code/k3`), `rule_keys` the modelRuleKey of
-- each (src/runner-api/model-identity.ts), in the same order; the server, not the database, keeps a rule key to one
-- row. `tiers` maps a size (S, M, L, XL) to the effort it asks for. `position` is the one order of the whole table:
-- within a size the lower position is chosen first. `measured_on` is the day it was tested against the size
-- benchmarks, NULL when it never was. `added_by` says who added the row: this migration (`initial`), an admin in
-- Admin → Model tiers (`admin`, `added_by_id` the user) or the daily new-model schedule (`schedule`, `added_by_id`
-- the schedule, `source_url` where it read of the model).
--
-- The 14 rows of design §4 follow, in its order, carried over from the family rules. The ids are fixed so every
-- database names the same row by the same id. src/tasks/model-tier-table.pg.spec.ts recomputes each rule key.
-- 2143: the next free number above the 2137 on another branch when written.

CREATE TABLE "model_tier" (
  "id"          UUID           NOT NULL,
  "position"    INTEGER        NOT NULL,
  "name"        TEXT           NOT NULL,
  "ids"         TEXT[]         NOT NULL,
  "rule_keys"   TEXT[]         NOT NULL,
  "tiers"       JSONB          NOT NULL,
  "measured_on" DATE,
  "added_by"    TEXT           NOT NULL,
  "added_by_id" UUID,
  "source_url"  TEXT,
  "updated_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "model_tier_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "model_tier_added_by_chk" CHECK ("added_by" IN ('initial', 'admin', 'schedule')),
  CONSTRAINT "model_tier_rule_keys_chk" CHECK (cardinality("ids") > 0 AND cardinality("rule_keys") = cardinality("ids")),
  CONSTRAINT "model_tier_tiers_chk" CHECK (jsonb_typeof("tiers") = 'object')
);

CREATE UNIQUE INDEX "model_tier_position_key" ON "model_tier" ("position");

INSERT INTO "model_tier" ("id", "position", "name", "ids", "rule_keys", "tiers", "measured_on", "added_by") VALUES
  ('01a23745-0580-7c93-83fb-d44fd054d13f', 1, 'Claude Sonnet 5.5', ARRAY['claude-sonnet-5-5'], ARRAY['claude-sonnet-5-5'],
   '{"S": "low", "M": "medium"}', NULL, 'initial'),
  ('01a23745-0581-7f00-b777-d67917e2ae1d', 2, 'Claude Fable 5.2', ARRAY['claude-fable-5-2'], ARRAY['claude-fable-5-2'],
   '{"L": "high", "XL": "max"}', '2026-11-21', 'initial'),
  ('01a23745-0582-77f1-844e-a6859a4c64a6', 3, 'Claude Opus 5.5', ARRAY['claude-opus-5-5'], ARRAY['claude-opus-5-5'],
   '{"L": "high", "XL": "max"}', NULL, 'initial'),
  ('01a23745-0583-7408-bed8-91a201ffd410', 4, 'Gemini 3.8 Flash', ARRAY['gemini-3.8-flash'], ARRAY['gemini-3-8-flash'],
   '{"S": "low", "M": "medium"}', NULL, 'initial'),
  ('01a23745-0584-7815-b81d-f7bc3a4d6e2b', 5, 'Gemini 4 Neon', ARRAY['gemini-4-neon'], ARRAY['gemini-4-neon'],
   '{"L": "high", "XL": "max"}', NULL, 'initial'),
  ('01a23745-0585-7e8d-a423-b87ef9547b4e', 6, 'Claude Haiku 5.5', ARRAY['claude-haiku-5-5'], ARRAY['claude-haiku-5-5'],
   '{"S": "low"}', NULL, 'initial'),
  ('01a23745-0586-762c-9bc5-344a376ede82', 7, 'Kimi K3.1 Pro', ARRAY['kimi-k3.1-pro', 'kimi-code/k3.1-pro'],
   ARRAY['kimi-k3-1-pro', 'k3-1-pro'], '{"L": "high", "XL": "max"}', NULL, 'initial'),
  ('01a23745-0587-7851-b910-6bfa344c4e6b', 8, 'Kimi K3', ARRAY['kimi-k3', 'kimi-code/k3'], ARRAY['kimi-k3', 'k3'],
   '{"S": "low", "M": "high", "L": "high", "XL": "max"}', NULL, 'initial'),
  ('01a23745-0588-7ff4-88bd-5244b4a7ee8a', 9, 'Gemini Pro Orchestrator Neon', ARRAY['gemini-pro-orchestrator-neon'],
   ARRAY['gemini-pro-orchestrator-neon'], '{"L": "high", "XL": "max"}', '2026-11-21', 'initial'),
  ('01a23745-0589-7af7-a529-7affb3094b6c', 10, 'DeepSeek Flash', ARRAY['deepseek-flash'], ARRAY['deepseek-flash'],
   '{"S": "low", "M": "medium"}', '2026-11-21', 'initial'),
  ('01a23745-058a-7393-bbd7-73b9721481ea', 11, 'Grok 4.7', ARRAY['grok-4.7'], ARRAY['grok-4-7'],
   '{"S": "low", "M": "medium"}', '2026-11-21', 'initial'),
  ('01a23745-058b-73b4-92d2-2acd9c1f61c9', 12, 'GPT-5.6 Sol', ARRAY['gpt-5.6-sol'], ARRAY['gpt-5-6-sol'],
   '{"S": "low", "M": "medium"}', '2026-11-21', 'initial'),
  ('01a23745-058c-7c21-a1be-8e93eb32a849', 13, 'GPT-5.6 Terra', ARRAY['gpt-5.6-terra'], ARRAY['gpt-5-6-terra'],
   '{"S": "low", "M": "medium"}', '2026-11-21', 'initial'),
  ('01a23745-058d-7b38-8ba2-ed7b3d7c1f86', 14, 'GPT-5.6 Luna', ARRAY['gpt-5.6-luna'], ARRAY['gpt-5-6-luna'],
   '{"S": "low", "M": "medium"}', '2026-11-21', 'initial');
