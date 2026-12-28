-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- DingTalk bot integration, step S1 (docs/design/dingtalk-bot.md sections 3 and 6): each account's own
-- DingTalk internal app, its one Stream connection, the inbound inbox, the administrators' switch, and the
-- deployment's limiter and breaker for calls to DingTalk.
--
-- WHAT IS ADDED
-- -------------
--   dingtalk_app                 at most one row per account (owner_id unique): the Client ID, unique across the
--                                deployment because DingTalk serves one Stream service per Client ID; the Client
--                                Secret encrypted as a model provider's key is (providers/provider-crypto.ts); the
--                                bot's robot_code as inbound messages carry it; the owner once bound; and the
--                                app's state: last connected, last message, last error, over quota since when.
--   dingtalk_link                the app's one connection, held by the process that is the control-plane leader
--                                (holder_id): its state, failures in a row, next attempt, and a heartbeat.
--   dingtalk_inbound_event       every message a connection delivered, inserted before it is acknowledged.
--                                (app_id, msg_id) is unique: a redelivery carries a new frame id and the same
--                                data.msgId, so it finds the row and is not processed again.
--   dingtalk_deployment_setting  at most one row (id = 1): whether accounts may connect DingTalk bots. No row is
--                                the same as a row that does not allow it: the switch is off by default.
--   dingtalk_call_limit          one row per scope, '*' for the deployment and one per Client ID: calls counted in
--                                the current second, and on '*' until when DingTalk refuses this server's calls.
--
-- WHO WRITES THEM. src/apiserver/src/dingtalk; src/apiserver/src/common/db-write-inventory.ts names each writer.
--
-- TENANCY
-- -------
-- dingtalk_app.owner_id references "user" ON DELETE CASCADE, and dingtalk_link and dingtalk_inbound_event reference
-- dingtalk_app ON DELETE CASCADE, so an account's deletion, or its app's removal or replacement, takes them all.
-- dingtalk_call_limit names a Client ID without a foreign key, since credentials are checked before an app is saved;
-- its rows are deleted an hour after their last call.
--
-- LOCKS
-- -----
-- The foreign key takes "user"'s SHARE ROW EXCLUSIVE lock for the moment the table is made; no row of an existing
-- table is written, read or locked, and no existing table gains a column. No function, trigger or type is created,
-- replaced or dropped.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2412: main stood at 2375 and other branches held numbers up to 2411 when this was written (2026-12-23). Every
-- statement can run twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

CREATE TABLE IF NOT EXISTS "dingtalk_app" (
  "id"                UUID NOT NULL,
  "owner_id"          UUID NOT NULL,
  "client_id"         TEXT NOT NULL,
  -- AES-256-GCM ciphertext of the Client Secret, "iv:tag:ct" with each part base64.
  "client_secret_enc" TEXT NOT NULL,
  -- The bot's robotCode, learned from the messages it receives; null until the first one.
  "robot_code"        TEXT,
  "enabled"           BOOLEAN NOT NULL DEFAULT true,
  "owner_staff_id"    TEXT,
  "owner_name"        TEXT,
  "last_connected_at" TIMESTAMPTZ(3),
  "last_message_at"   TIMESTAMPTZ(3),
  "last_error"        TEXT,
  "quota_exceeded_at" TIMESTAMPTZ(3),
  "created_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"        TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_app_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_app_owner_id_fkey"
    FOREIGN KEY ("owner_id") REFERENCES "user" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dingtalk_app_client_id_chk" CHECK (btrim("client_id") <> '' AND char_length("client_id") <= 128),
  CONSTRAINT "dingtalk_app_client_secret_enc_chk" CHECK ("client_secret_enc" <> '')
);
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_app_owner_id_key" ON "dingtalk_app" ("owner_id");
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_app_client_id_key" ON "dingtalk_app" ("client_id");

CREATE TABLE IF NOT EXISTS "dingtalk_link" (
  "app_id"          UUID NOT NULL,
  -- The apiserver process holding the connection (ControlPlaneLeader.processId).
  "holder_id"       TEXT NOT NULL,
  "state"           TEXT NOT NULL,
  "failures"        INTEGER NOT NULL DEFAULT 0,
  "next_attempt_at" TIMESTAMPTZ(3),
  "heartbeat_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "dingtalk_link_pkey" PRIMARY KEY ("app_id"),
  CONSTRAINT "dingtalk_link_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dingtalk_link_state_chk" CHECK ("state" IN ('CONNECTING', 'CONNECTED', 'RETRYING'))
);

CREATE TABLE IF NOT EXISTS "dingtalk_inbound_event" (
  "id"           UUID NOT NULL,
  "app_id"       UUID NOT NULL,
  -- data.msgId, never the frame's headers.messageId, which changes on a redelivery.
  "msg_id"       TEXT NOT NULL,
  -- The frame's data, parsed, as DingTalk sent it.
  "payload"      JSONB NOT NULL,
  "received_at"  TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "received_by"  TEXT NOT NULL,
  "processed_at" TIMESTAMPTZ(3),
  "processed_by" TEXT,
  "attempts"     INTEGER NOT NULL DEFAULT 0,
  "lease_until"  TIMESTAMPTZ(3),
  "error"        TEXT,
  CONSTRAINT "dingtalk_inbound_event_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_inbound_event_app_id_fkey"
    FOREIGN KEY ("app_id") REFERENCES "dingtalk_app" ("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "dingtalk_inbound_event_msg_id_chk" CHECK (btrim("msg_id") <> '' AND char_length("msg_id") <= 256),
  CONSTRAINT "dingtalk_inbound_event_attempts_chk" CHECK ("attempts" >= 0)
);
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_inbound_event_app_id_msg_id_key" ON "dingtalk_inbound_event" ("app_id", "msg_id");
-- The worker's claim reads only what is still to be done, oldest first.
CREATE INDEX IF NOT EXISTS "dingtalk_inbound_event_pending_idx" ON "dingtalk_inbound_event" ("received_at") WHERE "processed_at" IS NULL;

CREATE TABLE IF NOT EXISTS "dingtalk_deployment_setting" (
  "id"            SMALLINT NOT NULL DEFAULT 1,
  "allowed"       BOOLEAN NOT NULL,
  "updated_at"    TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  -- The administrator who switched it. An id rather than a foreign key, so deleting that account writes nothing here.
  "updated_by_id" UUID,
  CONSTRAINT "dingtalk_deployment_setting_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_deployment_setting_one_row_chk" CHECK ("id" = 1)
);

CREATE TABLE IF NOT EXISTS "dingtalk_call_limit" (
  "scope"         TEXT NOT NULL,
  "window_start"  TIMESTAMPTZ(3) NOT NULL,
  "calls"         INTEGER NOT NULL,
  "blocked_until" TIMESTAMPTZ(3),
  CONSTRAINT "dingtalk_call_limit_pkey" PRIMARY KEY ("scope")
);
