-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- DingTalk bot integration, step S5 (docs/design/dingtalk-bot.md section 5): work sent from group chats.
--
-- WHAT IS ADDED
-- -------------
--   dingtalk_chat_route  one group of an app, as the account's owner connected it: the workspace its sessions open in, the
--                        permission mode they run with, who may send work (allowed_senders, a JSON array of {staffId, name};
--                        NULL is everyone in the group), and two limits. The owner's `@bot connect` makes the row, which then
--                        holds only a one-time ticket (its SHA-256, who asked, until when). Confirming in Orbit writes the
--                        choices, sets confirmed_at and enabled, and clears the ticket.
--
-- WHAT CHANGES
-- ------------
--   dingtalk_thread         is_group: the session's chat is a group. It stays true after the group's route is gone, so a reply
--                           on its way is never drawn as one to the owner.
--   dingtalk_inbound_event  turn_id: the turn a message wrote, so that the turn's answer goes to the chat that asked, when one
--                           session was spoken to both in a group and by its owner directly. CONNECT is a decision too.
--   conversation_turn, session   the external sender's source may also be DINGTALK; external_sender_id is then the senderStaffId.
--
-- WHO WRITES THEM. src/apiserver/src/dingtalk; src/apiserver/src/common/db-write-inventory.ts names each writer.
--
-- TENANCY
-- -------
-- dingtalk_chat_route references dingtalk_app ON DELETE CASCADE, which has one owner; every route reads and writes it through
-- that app. workspace_id references workspace ON DELETE CASCADE, as feishu_chat_route's does.
--
-- LOCKS
-- -----
-- The foreign keys take dingtalk_app's and workspace's SHARE ROW EXCLUSIVE lock for the moment they are made. is_group has a
-- constant default and turn_id none: catalog only. The two CHECKs on "conversation_turn" and "session" are swapped NOT VALID
-- inside a 2 s lock_timeout retry loop, as 2441 does; each new set holds the old one, and 2455 validates them. No row is
-- written; no function, trigger or type is touched.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2454: branches held numbers up to 2453 when this was numbered (2026-12-28). Every statement can run twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "dingtalk_chat_route" (
  "id"                      UUID NOT NULL,
  "app_id"                  UUID NOT NULL,
  -- The group, as its messages name it.
  "conversation_id"         TEXT NOT NULL,
  "chat_name"               TEXT,
  "workspace_id"            UUID,
  "permission_mode"         TEXT,
  "allowed_senders"         JSONB,
  "max_concurrent_sessions" INTEGER NOT NULL DEFAULT 2,
  "sessions_per_day"        INTEGER NOT NULL DEFAULT 20,
  "enabled"                 BOOLEAN NOT NULL DEFAULT false,
  "confirmed_at"            TIMESTAMPTZ(3),
  "disabled_reason"         TEXT,
  "ticket_hash"             TEXT,
  "ticket_staff_id"         TEXT,
  "ticket_expires_at"       TIMESTAMPTZ(3),
  "created_at"              TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"              TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_chat_route_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_chat_route_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dingtalk_chat_route_workspace_id_fkey"
    FOREIGN KEY ("workspace_id") REFERENCES "workspace" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  -- A confirmed group has what its sessions need, and only a confirmed one runs anything.
  CONSTRAINT "dingtalk_chat_route_confirmed_chk"
    CHECK ("confirmed_at" IS NULL OR ("workspace_id" IS NOT NULL AND "permission_mode" IS NOT NULL)),
  CONSTRAINT "dingtalk_chat_route_enabled_chk" CHECK (NOT "enabled" OR "confirmed_at" IS NOT NULL),
  CONSTRAINT "dingtalk_chat_route_allowed_senders_chk"
    CHECK ("allowed_senders" IS NULL OR jsonb_typeof("allowed_senders") = 'array'),
  CONSTRAINT "dingtalk_chat_route_disabled_reason_chk"
    CHECK ("disabled_reason" IS NULL OR "disabled_reason" IN ('BOT_REMOVED', 'OWNER')),
  CONSTRAINT "dingtalk_chat_route_limits_chk"
    CHECK ("max_concurrent_sessions" BETWEEN 1 AND 100 AND "sessions_per_day" BETWEEN 1 AND 10000),
  CONSTRAINT "dingtalk_chat_route_ticket_chk" CHECK (
    ("ticket_hash" IS NULL AND "ticket_staff_id" IS NULL AND "ticket_expires_at" IS NULL)
    OR ("ticket_hash" ~ '^[0-9a-f]{64}$' AND "ticket_staff_id" IS NOT NULL AND "ticket_expires_at" IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_chat_route_app_id_conversation_id_key" ON "dingtalk_chat_route" ("app_id", "conversation_id");
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_chat_route_ticket_hash_key" ON "dingtalk_chat_route" ("ticket_hash");
CREATE INDEX IF NOT EXISTS "dingtalk_chat_route_workspace_id_idx" ON "dingtalk_chat_route" ("workspace_id");

ALTER TABLE "dingtalk_thread" ADD COLUMN IF NOT EXISTS "is_group" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "turn_id" UUID;
CREATE INDEX IF NOT EXISTS "dingtalk_inbound_event_turn_id_idx" ON "dingtalk_inbound_event" ("turn_id") WHERE "turn_id" IS NOT NULL;
ALTER TABLE "dingtalk_inbound_event" DROP CONSTRAINT IF EXISTS "dingtalk_inbound_event_decision_chk";
ALTER TABLE "dingtalk_inbound_event" ADD CONSTRAINT "dingtalk_inbound_event_decision_chk" CHECK (
  ("decision" IS NULL OR "decision" IN ('START', 'CURRENT', 'QUOTED', 'CONNECT', 'ANSWER', 'NONE'))
  AND ("decision" IS NULL OR ("decision" IN ('START', 'CURRENT', 'QUOTED')) = ("session_id" IS NOT NULL)));

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "session", "conversation_turn" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "conversation_turn" DROP CONSTRAINT IF EXISTS "conversation_turn_external_sender_chk";
      ALTER TABLE "conversation_turn" ADD CONSTRAINT "conversation_turn_external_sender_chk" CHECK (
        ("external_sender_source" IS NULL AND "external_sender_id" IS NULL AND "external_sender_name" IS NULL)
        OR ("external_sender_source" IN ('FEISHU', 'DINGTALK', 'ORBIT_GUEST') AND "external_sender_id" IS NOT NULL)
      ) NOT VALID;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_last_user_from_external_chk";
      ALTER TABLE "session" ADD CONSTRAINT "session_last_user_from_external_chk" CHECK (
        ("last_user_from_external_source" IS NULL AND "last_user_from_external_name" IS NULL)
        OR "last_user_from_external_source" IN ('FEISHU', 'DINGTALK', 'ORBIT_GUEST')
      ) NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
