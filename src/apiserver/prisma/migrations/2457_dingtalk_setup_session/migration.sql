-- Agent-first DingTalk setup (docs/design/dingtalk-bot.md §10): what an agent stages for the account owner to approve, as
-- 2265 did for Feishu. It never holds a Client Secret.
CREATE TABLE "dingtalk_setup_session" (
  "id" UUID NOT NULL,
  "user_code" TEXT NOT NULL,
  "poll_token_hash" TEXT NOT NULL,
  "client_id" TEXT NOT NULL,
  "requester_ip" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "decided_by_id" UUID,
  "decided_at" TIMESTAMPTZ(3),
  "approval_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "poll_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "dingtalk_setup_session_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "dingtalk_setup_session_status_chk" CHECK ("status" IN ('PENDING', 'APPROVED', 'DENIED')),
  CONSTRAINT "dingtalk_setup_session_decided_by_id_fkey"
    FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "dingtalk_setup_session_user_code_key" ON "dingtalk_setup_session"("user_code");
CREATE UNIQUE INDEX "dingtalk_setup_session_poll_token_hash_key" ON "dingtalk_setup_session"("poll_token_hash");
CREATE INDEX "dingtalk_setup_session_ip_pending_idx" ON "dingtalk_setup_session"("requester_ip", "status", "approval_expires_at");
CREATE INDEX "dingtalk_setup_session_poll_expires_at_idx" ON "dingtalk_setup_session"("poll_expires_at");
CREATE INDEX "dingtalk_setup_session_decided_by_id_idx" ON "dingtalk_setup_session"("decided_by_id");
