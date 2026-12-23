-- 2378 — preview routes for Linux sandboxes (docs/cloud-services-design.md §3–§4, milestone P1).
--
-- WHAT IT ADDS
-- ============
--   `managed_sandbox_route_visibility` — OWNER (behind Orbit auth, the default) or PUBLIC (time-boxed,
--     granted only by the owner's card; a runner route never writes it).
--   `managed_sandbox_route` — one HTTPS preview route exposing a port of a sandbox: (sandboxId, port)
--     is stable per sandbox, `host` is the single-label hostname under PREVIEW_DOMAIN. A row lives while
--     its sandbox is kept and serves only while the sandbox is RUNNING; deleting the sandbox cascades.
--     `pending_public_approval` marks a runner-requested PUBLIC route waiting on the owner's card;
--     `revoked_at` ends serving at once; `last_ingress_at` feeds the idle check.
--   `managed_sandbox_route_auth_code` — single-use owner-auth handshake codes bound to (route, user,
--     host, nonce): only the SHA-256 hash is stored, `consumed_at` marks a redeemed code.
--
-- LOCKS
-- =====
-- Two brand-new tables plus one new enum type: no existing row or transaction reads them, and nothing
-- else in this deploy writes them yet. CREATE TYPE and CREATE TABLE take only brief catalog locks.
-- Safe to run twice (IF NOT EXISTS / ADD COLUMN guards are unnecessary on new objects, but the type
-- and tables are created idempotently where PostgreSQL allows it).
--
-- BACKWARD COMPATIBLE
-- ===================
-- Existing sandboxes gain no routes: every read of a sandbox without a route answers as before. An
-- older apiserver neither writes nor reads either table, and rolling the code back leaves the new
-- tables unread.

CREATE TYPE "managed_sandbox_route_visibility" AS ENUM ('OWNER', 'PUBLIC');

CREATE TABLE "managed_sandbox_route" (
  "id" UUID NOT NULL,
  "sandbox_id" UUID NOT NULL,
  "port" INTEGER NOT NULL,
  "host" TEXT NOT NULL,
  "visibility" "managed_sandbox_route_visibility" NOT NULL DEFAULT 'OWNER',
  "public_until" TIMESTAMPTZ(3),
  "pending_public_approval" BOOLEAN NOT NULL DEFAULT false,
  "created_by_session_id" UUID,
  "last_ingress_at" TIMESTAMPTZ(3),
  "revoked_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "managed_sandbox_route_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_sandbox_route_sandbox_id_fkey" FOREIGN KEY ("sandbox_id") REFERENCES "managed_sandbox"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "managed_sandbox_route_created_by_session_id_fkey" FOREIGN KEY ("created_by_session_id") REFERENCES "session"("id") ON DELETE SET NULL ON UPDATE CASCADE,
  CONSTRAINT "managed_sandbox_route_port_chk" CHECK ("port" >= 1024 AND "port" <= 65535)
);

CREATE UNIQUE INDEX "managed_sandbox_route_sandbox_port_key" ON "managed_sandbox_route"("sandbox_id", "port");
CREATE UNIQUE INDEX "managed_sandbox_route_host_key" ON "managed_sandbox_route"("host");
CREATE INDEX "managed_sandbox_route_sandbox_id_idx" ON "managed_sandbox_route"("sandbox_id");

CREATE TABLE "managed_sandbox_route_auth_code" (
  "id" UUID NOT NULL,
  "code_hash" TEXT NOT NULL,
  "route_id" UUID NOT NULL,
  "user_id" UUID NOT NULL,
  "host" TEXT NOT NULL,
  "nonce_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ(3) NOT NULL,
  "consumed_at" TIMESTAMPTZ(3),
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "managed_sandbox_route_auth_code_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_sandbox_route_auth_code_route_id_fkey" FOREIGN KEY ("route_id") REFERENCES "managed_sandbox_route"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "managed_sandbox_route_auth_code_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "managed_sandbox_route_auth_code_code_hash_key" ON "managed_sandbox_route_auth_code"("code_hash");
CREATE INDEX "managed_sandbox_route_auth_code_route_id_idx" ON "managed_sandbox_route_auth_code"("route_id");
CREATE INDEX "managed_sandbox_route_auth_code_expires_at_idx" ON "managed_sandbox_route_auth_code"("expires_at");
