-- 2474 — Hosted services: public until the owner turns it off, and an administrator's revoke that holds
-- (docs/cloud-services-design.md §9.12). Only adds: a server from before it ignores both columns, and reads an App that is
-- public until turned off as not public, because its public_until is null.

ALTER TABLE "managed_sandbox_route"
  -- Public with no end. A null public_until alone keeps meaning not public.
  ADD COLUMN "public_until_turned_off" BOOLEAN NOT NULL DEFAULT false,
  -- An administrator revoked public access: nothing makes the route public until one allows it again.
  ADD COLUMN "public_blocked_at" TIMESTAMPTZ(3),
  -- A sandbox preview always ends.
  ADD CONSTRAINT "managed_sandbox_route_until_turned_off_chk" CHECK (NOT "public_until_turned_off" OR "service_id" IS NOT NULL);

-- Admin → Apps reads the abuse reports of the routes it lists.
CREATE INDEX "activity_abuse_report_route_idx" ON "activity" (("payload" ->> 'routeId'), "created_at" DESC)
  WHERE "type" = 'preview.abuse_report';
