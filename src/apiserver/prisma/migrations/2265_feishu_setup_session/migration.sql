-- Agent-First Feishu setup handoff (docs/design/feishu-agent-setup.md): secret-free device-code staging.
CREATE TABLE "feishu_setup_session" (
  "id" UUID NOT NULL,
  "user_code" TEXT NOT NULL,
  "poll_token_hash" TEXT NOT NULL,
  "platform" TEXT NOT NULL,
  "app_id" TEXT NOT NULL,
  "requester_ip" TEXT,
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "decided_by_id" UUID,
  "decided_at" TIMESTAMPTZ(3),
  "approval_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "poll_expires_at" TIMESTAMPTZ(3) NOT NULL,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "feishu_setup_session_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "feishu_setup_session_platform_chk" CHECK ("platform" IN ('FEISHU', 'LARK')),
  CONSTRAINT "feishu_setup_session_status_chk" CHECK ("status" IN ('PENDING', 'APPROVED', 'DENIED', 'EXPIRED')),
  CONSTRAINT "feishu_setup_session_decided_by_id_fkey"
    FOREIGN KEY ("decided_by_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "feishu_setup_session_user_code_key" ON "feishu_setup_session"("user_code");
CREATE UNIQUE INDEX "feishu_setup_session_poll_token_hash_key" ON "feishu_setup_session"("poll_token_hash");
CREATE INDEX "feishu_setup_session_ip_pending_idx" ON "feishu_setup_session"("requester_ip", "status", "approval_expires_at");
CREATE INDEX "feishu_setup_session_poll_expires_at_idx" ON "feishu_setup_session"("poll_expires_at");
CREATE INDEX "feishu_setup_session_decided_by_id_idx" ON "feishu_setup_session"("decided_by_id");
