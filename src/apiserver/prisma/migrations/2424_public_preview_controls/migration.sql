-- 2381 — public preview owner approval and the deployment switch (docs/cloud-services-design.md §3.2).
--
-- `sandbox_deployment_setting.public_previews` is off by default, including when the table has no row. The
-- owner-request kind and payload checks are widened for PUBLIC_PREVIEW, and the partial unique index gives one
-- route at most one PENDING card; its route id is server-written in owner_request.payload. Older releases never
-- write that kind and are unaffected by the setting and index.

ALTER TABLE "sandbox_deployment_setting"
  ADD COLUMN IF NOT EXISTS "public_previews" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_kind_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_kind_chk"
  CHECK ("kind" IN (
    'DECISION', 'SECRET', 'MANUAL_STEP', 'CONFIRM', 'WIKI_CREATE',
    'SCHEDULE_FAILED', 'SCHEDULE_HELD', 'SCHEDULE_APPROVAL', 'SCHEDULE_WIDEN',
    'CONDITION_UNKNOWN', 'CONDITION_STILL_WAITING', 'SETTINGS_CHANGE', 'BROWSER_SIGN_IN', 'CHANGE',
    'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE', 'GUIDE_RESEND', 'PUBLIC_PREVIEW'
  ));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_payload_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_payload_chk"
  CHECK (("kind" IN (
    'SETTINGS_CHANGE', 'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE', 'GUIDE_RESEND', 'PUBLIC_PREVIEW'
  )) = ("payload" IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS "owner_request_public_preview_pending_key"
  ON "owner_request" (("payload" ->> 'routeId'))
  WHERE "kind" = 'PUBLIC_PREVIEW' AND "state" = 'PENDING';
