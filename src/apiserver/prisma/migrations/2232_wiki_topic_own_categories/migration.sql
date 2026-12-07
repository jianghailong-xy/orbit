-- 2208 — a space's topics carry their own categories, and a topic says whether derivation wrote it
-- (docs/wiki-space-isolation-design.md D2a, D3a; contracts/wiki.contract.json `articles.categories`,
-- `articles.derivation`).
--
-- WHAT CHANGES
-- ------------
--   wiki_topic_category_chk   dropped. It held `category` to the six keys of Orbit's own repository
--                             (0317); a space's categories are now its own, a slug the articles job
--                             derives with the System model.
--   wiki_topic.category_title the category's display name, beside its key. NULL exactly when the key
--                             is (wiki_topic_category_title_chk): a topic nothing filed has neither.
--   wiki_topic.derived        true for a topic the articles job derived from the slugs its space's
--                             entries name. Derivation only ever adds to a space whose every topic it
--                             wrote: a space holding a topic it did not write (the rows seeded before
--                             this migration) keeps exactly the rows it has.
--
-- THE BACKFILL
-- ------------
-- Every existing row was written by the old seeding, filed under one of the six keys the dropped CHECK
-- allowed (or none). Its category title is the one the directory showed for that key, so each row is
-- given it here: a derived column filled from the key, not a change of what any row means. Every
-- existing row keeps derived = false (the column's default), so no space that has topics is derived.
--
-- Every statement can run twice: ADD COLUMN IF NOT EXISTS, the UPDATE touches only rows still
-- without a title, and each CHECK is dropped IF EXISTS before it is added. No table outside the wiki
-- is named.

ALTER TABLE "wiki_topic" DROP CONSTRAINT IF EXISTS "wiki_topic_category_chk";
ALTER TABLE "wiki_topic" ADD COLUMN IF NOT EXISTS "category_title" TEXT;
ALTER TABLE "wiki_topic" ADD COLUMN IF NOT EXISTS "derived" BOOLEAN NOT NULL DEFAULT false;

UPDATE "wiki_topic"
   SET "category_title" = CASE "category"
         WHEN 'platform' THEN 'Platform core'
         WHEN 'runner' THEN 'Runner & engines'
         WHEN 'clients' THEN 'Clients & UI'
         WHEN 'data' THEN 'Data & backend'
         WHEN 'engineering' THEN 'Engineering workflow'
         WHEN 'collaboration' THEN 'Collaboration'
       END
 WHERE "category" IS NOT NULL AND "category_title" IS NULL;

ALTER TABLE "wiki_topic" DROP CONSTRAINT IF EXISTS "wiki_topic_category_title_chk";
ALTER TABLE "wiki_topic" ADD CONSTRAINT "wiki_topic_category_title_chk"
  CHECK (("category" IS NULL) = ("category_title" IS NULL));
