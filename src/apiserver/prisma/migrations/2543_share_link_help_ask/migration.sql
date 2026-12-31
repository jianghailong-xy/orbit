-- 2543 — share_link roots at one conversation with the Orbit Assistant (docs/share-links-design.md §11).
--
--   help_ask_id  The conversation shared: the sixth root column. A composite foreign key on (id, owner_id), as the wiki's and
--                the drive's are, ON DELETE CASCADE: a link can only name a conversation of its own owner's, and goes with it.
--
-- help_ask_conversation gets the unique (id, owner_id) that key references. share_link_one_root_chk (1340) is replaced by the
-- same check over all six roots in one ALTER. One partial unique index keeps at most one open link per conversation.
--
-- No row is written or deleted: every existing link keeps its one root. Every statement can run twice.
-- NUMBERING: the highest number on every origin branch was 2540 when this was written (2026-12-31); re-check before landing.

CREATE UNIQUE INDEX IF NOT EXISTS "help_ask_conversation_id_owner_id_key" ON "help_ask_conversation" ("id", "owner_id");

ALTER TABLE "share_link" ADD COLUMN IF NOT EXISTS "help_ask_id" UUID;

ALTER TABLE "share_link"
  DROP CONSTRAINT IF EXISTS "share_link_one_root_chk",
  ADD CONSTRAINT "share_link_one_root_chk"
    CHECK (num_nonnulls("session_id", "task_id", "project_id", "wiki_space_id", "drive_entry_id", "help_ask_id") = 1);

DO $$ BEGIN
  ALTER TABLE "share_link"
    ADD CONSTRAINT "share_link_help_ask_fkey"
    FOREIGN KEY ("help_ask_id", "owner_id") REFERENCES "help_ask_conversation" ("id", "owner_id") ON DELETE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "share_link_help_ask_active_key"
  ON "share_link" ("help_ask_id") WHERE "revoked_at" IS NULL;
