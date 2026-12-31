-- 2488: a WIKI_CREATE for a workspace with no repository. A wiki may describe a plain folder (a parent folder of several
-- repositories, say), so the card names the workspace and leaves repo_url_norm NULL.
--
--   owner_request_wiki_create_chk  a WIKI_CREATE always names its workspace; its repository is optional. No other kind
--                                  carries both, as before.
--   owner_request_wiki_create_workspace_pending_key  at most one PENDING WIKI_CREATE per (owner, workspace) when it names
--                                  no repository, as owner_request_wiki_create_pending_key holds it per repository.
--
-- The new check admits every row the old one did. No row is written. Every statement can run twice.
ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_wiki_create_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_wiki_create_chk"
  CHECK (CASE WHEN "kind" = 'WIKI_CREATE' THEN "workspace_id" IS NOT NULL
              ELSE "repo_url_norm" IS NULL OR "workspace_id" IS NULL END);

CREATE UNIQUE INDEX IF NOT EXISTS "owner_request_wiki_create_workspace_pending_key"
  ON "owner_request" ("owner_id", "workspace_id")
  WHERE "kind" = 'WIKI_CREATE' AND "state" = 'PENDING' AND "repo_url_norm" IS NULL;
