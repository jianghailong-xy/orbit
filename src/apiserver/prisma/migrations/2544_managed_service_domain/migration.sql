-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- 2544: custom domains on hosted apps (docs/app-domains-design.md §6.4).
--
-- WHAT IT ADDS
-- ------------
--   managed_service_domain_via    enum ('cloudflare', 'entry')
--   managed_service_domain_state  enum ('WAITING_DNS', 'PROVISIONING_CERT', 'LIVE',
--                                       'DNS_CHANGED', 'PAUSED', 'REMOVED')
--   managed_service_domain        one row per hosted app (service_id UNIQUE FK -> managed_service);
--                                 host is globally unique where verified = true AND host IS NOT NULL
--                                 (partial unique index managed_service_domain_host_verified_key),
--                                 so multiple apps may wait for the same host without reserving it,
--                                 while at most one verified row holds a host at any time.
--
-- ROLLBACK
-- --------
--   Additive table and enums only; earlier releases ignore the table completely.
--
-- NUMBERING
-- ---------
--   2544: a free number below main's highest (2551), so it cannot collide with main's next migrations; `prisma migrate
--   deploy` applies every unrecorded migration regardless of number, and this table needs nothing later.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

DO $$
BEGIN
  CREATE TYPE "managed_service_domain_via" AS ENUM ('cloudflare', 'entry');
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

DO $$
BEGIN
  CREATE TYPE "managed_service_domain_state" AS ENUM (
    'WAITING_DNS',
    'PROVISIONING_CERT',
    'LIVE',
    'DNS_CHANGED',
    'PAUSED',
    'REMOVED'
  );
EXCEPTION WHEN duplicate_object THEN
  NULL;
END $$;

CREATE TABLE IF NOT EXISTS "managed_service_domain" (
  "id"                      UUID NOT NULL,
  "service_id"              UUID NOT NULL,
  "host"                    TEXT,
  "via"                     "managed_service_domain_via",
  "pending_via"             "managed_service_domain_via",
  "state"                   "managed_service_domain_state" NOT NULL DEFAULT 'WAITING_DNS',
  "verified"                BOOLEAN NOT NULL DEFAULT false,
  "cloudflare_id"           TEXT,
  "retiring_cloudflare_ids" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "found"                   JSONB,
  "checked_at"              TIMESTAMPTZ(3),
  "next_check_at"           TIMESTAMPTZ(3),
  "waiting_since"           TIMESTAMPTZ(3),
  "live_at"                 TIMESTAMPTZ(3),
  "changed_at"              TIMESTAMPTZ(3),
  "mismatch_since"          TIMESTAMPTZ(3),
  "notified_live_at"        TIMESTAMPTZ(3),
  "notified_changed_at"     TIMESTAMPTZ(3),
  "previous_host"           TEXT,
  "previous_variables"      JSONB,
  "created_by_session_id"   UUID,
  "created_at"              TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at"              TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "managed_service_domain_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "managed_service_domain_service_id_key" UNIQUE ("service_id"),
  CONSTRAINT "managed_service_domain_service_id_fkey"
    FOREIGN KEY ("service_id") REFERENCES "managed_service"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "managed_service_domain_removed_host_chk" CHECK (
    ("state" = 'REMOVED' AND "host" IS NULL AND "verified" = false)
    OR ("state" <> 'REMOVED' AND "host" IS NOT NULL)
  ),
  CONSTRAINT "managed_service_domain_verified_state_chk" CHECK (
    NOT "verified" OR "state" IN ('PROVISIONING_CERT', 'LIVE', 'DNS_CHANGED')
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS "managed_service_domain_host_verified_key"
  ON "managed_service_domain" ("host")
  WHERE "verified" = true AND "host" IS NOT NULL;

CREATE INDEX IF NOT EXISTS "managed_service_domain_host_idx"
  ON "managed_service_domain" ("host");

CREATE INDEX IF NOT EXISTS "managed_service_domain_next_check_at_idx"
  ON "managed_service_domain" ("next_check_at");

CREATE INDEX IF NOT EXISTS "managed_service_domain_entry_allowed_idx"
  ON "managed_service_domain" ("host")
  WHERE "verified" = true AND "host" IS NOT NULL AND ("via" = 'entry' OR "pending_via" = 'entry');
