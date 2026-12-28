-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- DingTalk bot integration, step S2 (docs/design/dingtalk-bot.md sections 3.3, 4, 5 and 6): the owner's identity, and
-- starting and continuing sessions by direct message.
--
-- WHAT IS ADDED
-- -------------
--   dingtalk_connect_code  the one live code of an app (app_id is the key): its SHA-256 and when it stops working. The
--                          row goes when the code is used, when it is posted in a group, and when another is made.
--   dingtalk_thread        one row per session that belongs to a direct chat: the chat, the person in it, and when the
--                          owner last spoke to the session there (null until its opening is applied). The chat's current
--                          session is the one spoken to last.
--   dingtalk_message       one row per message of a session that may be in a chat: written before the send, so a post is
--                          known while it is under way (posted_at null), and kept when DingTalk gave no answer. message_key
--                          is what a quoted reply names: a send's processQueryKey (a card's carrierId, later).
--   dingtalk_outbox        one row per finished turn of a session with a dingtalk_thread: the turn's last assistant
--                          text on its way to the chat. turn_id is unique, so a completion posted again writes nothing.
--
-- WHAT CHANGES
-- ------------
--   dingtalk_app            owner_corp_id, the organization the owner was bound in, and default_workspace_id, where a new
--                           direct message starts a session.
--   dingtalk_inbound_event  what the router decided for the message (decision, session_id), and its answer in the chat
--                           with how far that got. A message routed again carries out the same decision.
--
-- WHO WRITES THEM. src/apiserver/src/dingtalk; src/apiserver/src/common/db-write-inventory.ts names each writer.
--
-- TENANCY
-- -------
-- Every new table references dingtalk_app ON DELETE CASCADE, so an account's deletion, or its app's removal or replacement,
-- takes them all. session_id and turn_id carry no foreign key, as feishu_thread's and feishu_outbox's carry none: a write
-- here never waits on a session's or a turn's row, and every reader scopes the session by the app's owner.
--
-- LOCKS
-- -----
-- The foreign keys take dingtalk_app's and workspace's SHARE ROW EXCLUSIVE lock for the moment they are made. The added
-- columns are nullable with no default: catalog only. No row is written; no function, trigger or type is touched.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2440: branches held numbers up to 2433 when this was written (2026-12-24). Every statement can run twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "owner_corp_id" TEXT;
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "default_workspace_id" UUID;
ALTER TABLE "dingtalk_app" DROP CONSTRAINT IF EXISTS "dingtalk_app_default_workspace_id_fkey";
ALTER TABLE "dingtalk_app" ADD CONSTRAINT "dingtalk_app_default_workspace_id_fkey"
  FOREIGN KEY ("default_workspace_id") REFERENCES "workspace" ("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "decision" TEXT;
ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "session_id" UUID;
ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "answer" TEXT;
ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "answer_state" TEXT;
ALTER TABLE "dingtalk_inbound_event" DROP CONSTRAINT IF EXISTS "dingtalk_inbound_event_decision_chk";
ALTER TABLE "dingtalk_inbound_event" ADD CONSTRAINT "dingtalk_inbound_event_decision_chk" CHECK (
  ("decision" IS NULL OR "decision" IN ('START', 'CURRENT', 'QUOTED', 'ANSWER', 'NONE'))
  AND ("decision" IS NULL OR ("decision" IN ('START', 'CURRENT', 'QUOTED')) = ("session_id" IS NOT NULL)));
ALTER TABLE "dingtalk_inbound_event" DROP CONSTRAINT IF EXISTS "dingtalk_inbound_event_answer_state_chk";
ALTER TABLE "dingtalk_inbound_event" ADD CONSTRAINT "dingtalk_inbound_event_answer_state_chk" CHECK (
  "answer_state" IS NULL OR ("answer" IS NOT NULL AND "answer_state" IN ('SENDING', 'SENT', 'UNKNOWN', 'FAILED')));

CREATE TABLE IF NOT EXISTS "dingtalk_connect_code" (
  "app_id"     UUID NOT NULL,
  "code_hash"  TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_connect_code_pkey" PRIMARY KEY ("app_id"),
  CONSTRAINT "dingtalk_connect_code_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dingtalk_connect_code_code_hash_chk" CHECK ("code_hash" ~ '^[0-9a-f]{64}$')
);

CREATE TABLE IF NOT EXISTS "dingtalk_thread" (
  "app_id"          UUID NOT NULL,
  -- The direct chat, as its messages name it (conversationId), and the person in it (senderStaffId).
  "conversation_id" TEXT NOT NULL,
  "session_id"      UUID NOT NULL,
  "staff_id"        TEXT NOT NULL,
  -- When the owner last spoke to the session here, by the message's own createAt; null until its opening is applied.
  "last_spoken_at"  TIMESTAMPTZ(3),
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_thread_pkey" PRIMARY KEY ("app_id", "conversation_id", "session_id"),
  CONSTRAINT "dingtalk_thread_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX IF NOT EXISTS "dingtalk_thread_session_id_idx" ON "dingtalk_thread" ("session_id");

CREATE TABLE IF NOT EXISTS "dingtalk_message" (
  "id"              UUID NOT NULL,
  "app_id"          UUID NOT NULL,
  "conversation_id" TEXT NOT NULL,
  "session_id"      UUID NOT NULL,
  "message_key"     TEXT,
  -- When DingTalk answered the send, or when it was given up on without an answer; null while it is under way.
  "posted_at"       TIMESTAMPTZ(3),
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_message_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_message_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_message_app_id_message_key_key" ON "dingtalk_message" ("app_id", "message_key");
CREATE INDEX IF NOT EXISTS "dingtalk_message_app_id_conversation_id_posted_at_idx"
  ON "dingtalk_message" ("app_id", "conversation_id", "posted_at");

CREATE TABLE IF NOT EXISTS "dingtalk_outbox" (
  "id"              UUID NOT NULL,
  "app_id"          UUID NOT NULL,
  "session_id"      UUID NOT NULL,
  "turn_id"         UUID NOT NULL,
  -- Where it goes: dingtalk_thread's chat and person, as they were when the turn ended.
  "conversation_id" TEXT NOT NULL,
  "staff_id"        TEXT NOT NULL,
  -- The turn's last assistant text, as the engine wrote it.
  "text"            TEXT NOT NULL,
  -- PENDING | FAILED (refused, tried again at due_at) | SENDING (the request may be out) | SENT
  -- | UNKNOWN (no answer came: it may have arrived, and is not sent again) | GAVE_UP.
  "status"          TEXT NOT NULL DEFAULT 'PENDING',
  "attempts"        INTEGER NOT NULL DEFAULT 0,
  -- When it is next due: now for a new row, a claim's lease, or the backoff after a refusal.
  "due_at"          TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- Why the last attempt did not deliver it, in words that carry no credential and no text.
  "last_error"      TEXT,
  "created_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"      TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_outbox_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_outbox_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dingtalk_outbox_status_chk" CHECK ("status" IN ('PENDING', 'FAILED', 'SENDING', 'SENT', 'UNKNOWN', 'GAVE_UP')),
  CONSTRAINT "dingtalk_outbox_attempts_chk" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_outbox_turn_id_key" ON "dingtalk_outbox" ("turn_id");
-- The worker's claim: what is not settled, the most overdue first.
CREATE INDEX IF NOT EXISTS "dingtalk_outbox_due_idx" ON "dingtalk_outbox" ("due_at") WHERE "status" IN ('PENDING', 'FAILED', 'SENDING');
-- A session's rows in order: a later reply waits for an earlier one still to go.
CREATE INDEX IF NOT EXISTS "dingtalk_outbox_session_id_created_at_idx" ON "dingtalk_outbox" ("session_id", "created_at");
-- The settings page: an app's latest replies that did not arrive.
CREATE INDEX IF NOT EXISTS "dingtalk_outbox_app_id_updated_at_idx" ON "dingtalk_outbox" ("app_id", "updated_at");
