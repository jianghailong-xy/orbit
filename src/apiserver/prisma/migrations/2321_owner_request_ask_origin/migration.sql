-- 2321 — an Ask origin for owner requests (docs/guide-in-ask-design.md §4.3, §8 Q6).
--
-- The guide proposes an action as a card the owner approves. An owner request was always filed by a session
-- (`asked_by_session_id` NOT NULL, migration 0503), and an Ask is not one, so the guide files its own: this adds the
-- origin, and no session is started only to file a card.
--
-- WHAT IT CHANGES
-- ===============
--   1. `owner_request.asked_by_session_id` becomes nullable, and `asked_by_help_ask_id` names the Ask that filed the
--      request instead. Exactly one of the two is set (`owner_request_origin_chk`). The Ask is a foreign key that
--      cascades: an Ask's cards go with it, as its machine checks do (2320).
--   2. A request with an Ask origin is one of the guide's two approved actions: a SETTINGS_CHANGE, as a session
--      proposes one (1273), or GUIDE_RESEND, the re-send of a failed session's last message, which only the guide
--      files (`owner_request_ask_origin_kind_chk`). `owner_request_kind_chk` and `owner_request_payload_chk` (2230)
--      are widened for GUIDE_RESEND, whose payload is `{ sessionId, sessionTitle, text }`, written by the server.
--   3. `owner_request_help_ask_pending_key`: an Ask has at most one PENDING card.
--
-- LOCKS & COMPATIBILITY
-- =====================
-- Catalog changes and checks over a small table, as 2230's were. Every row written before this has a session and no
-- Ask, so each new check holds for it, and an older apiserver, which always names a session and never an Ask, keeps
-- writing rows that pass. Every statement is safe to run twice.

ALTER TABLE "owner_request" ALTER COLUMN "asked_by_session_id" DROP NOT NULL;
ALTER TABLE "owner_request" ADD COLUMN IF NOT EXISTS "asked_by_help_ask_id" UUID;

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_asked_by_help_ask_id_fkey";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_asked_by_help_ask_id_fkey"
  FOREIGN KEY ("asked_by_help_ask_id") REFERENCES "help_ask_conversation" ("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_origin_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_origin_chk"
  CHECK (("asked_by_session_id" IS NULL) <> ("asked_by_help_ask_id" IS NULL));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_kind_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_kind_chk"
  CHECK ("kind" IN (
    'DECISION', 'SECRET', 'MANUAL_STEP', 'CONFIRM', 'WIKI_CREATE',
    'SCHEDULE_FAILED', 'SCHEDULE_HELD', 'SCHEDULE_APPROVAL', 'SCHEDULE_WIDEN',
    'CONDITION_UNKNOWN', 'CONDITION_STILL_WAITING', 'SETTINGS_CHANGE', 'BROWSER_SIGN_IN', 'CHANGE',
    'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE', 'GUIDE_RESEND'
  ));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_payload_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_payload_chk"
  CHECK (("kind" IN ('SETTINGS_CHANGE', 'PROJECT_REOPEN', 'GIT_IDENTITY', 'LANDING_POLICY_CHANGE', 'GUIDE_RESEND')) = ("payload" IS NOT NULL));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_ask_origin_kind_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_ask_origin_kind_chk"
  CHECK (CASE WHEN "asked_by_help_ask_id" IS NULL THEN "kind" <> 'GUIDE_RESEND'
              ELSE "kind" IN ('SETTINGS_CHANGE', 'GUIDE_RESEND') END);

CREATE UNIQUE INDEX IF NOT EXISTS "owner_request_help_ask_pending_key"
  ON "owner_request" ("asked_by_help_ask_id")
  WHERE "asked_by_help_ask_id" IS NOT NULL AND "state" = 'PENDING';
