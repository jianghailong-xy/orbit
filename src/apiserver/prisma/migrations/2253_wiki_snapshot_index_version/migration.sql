-- What built a snapshot's index (contract wiki repoOps.indexVersion). Every snapshot already kept reads 0, unknown, which
-- is older than any runner's current version: the next job that asks for one rebuilds it, unchanged commit or not.
ALTER TABLE "wiki_repo_snapshot" ADD COLUMN "index_version" INTEGER NOT NULL DEFAULT 0;
