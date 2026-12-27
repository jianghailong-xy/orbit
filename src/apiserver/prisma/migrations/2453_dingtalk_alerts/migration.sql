-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- DingTalk bot integration, step S4 (docs/design/dingtalk-bot.md sections 3.1, 4 and 6): alerts to the owner in DingTalk,
-- and approvals answered there.
--
-- WHAT CHANGES
-- ------------
--   dingtalk_app     alerts_in_dingtalk and approvals_in_dingtalk, the account's two switches, both off until it turns
--                    them on; and owner_conversation_id, the owner's direct chat with the bot, which an alert is recorded
--                    under so that quoting it reaches its session. Filled here from dingtalk_thread where it is known.
--   dingtalk_outbox  carries alerts and approval cards beside replies. A reply is one finished turn, as before: turn_id,
--                    session_id and conversation_id. An alert has a title and the address it opens instead, and may be about
--                    no session, so those three become nullable. A card has approval_id; its row's id is the card's
--                    outTrackId, which a click on any copy of the card carries, and what it shows is read from the approval
--                    when it is drawn, and is not kept.
--   alert_key        what an alert is about: two apiservers that announce one thing at once write one row. approval_id is a
--                    card's.
--   closed_at        when a card was drawn as settled, or that was given up on. status stays the send's.
--
-- WHO WRITES THEM. src/apiserver/src/dingtalk; src/apiserver/src/common/db-write-inventory.ts names each writer.
--
-- TENANCY
-- -------
-- approval_id carries no foreign key, for the reason given in 2440: every reader scopes it by the app's owner. No table is
-- added; dingtalk_outbox goes with its app, as before.
--
-- LOCKS
-- -----
-- dingtalk_app and dingtalk_outbox are locked ACCESS EXCLUSIVE for the moment their columns change (a constant default and a
-- dropped NOT NULL are catalog only; the CHECK and the indexes read dingtalk_outbox, which holds 7 days of replies).
-- The one UPDATE writes dingtalk_app rows with a bound owner. No function, trigger or type is touched.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2453: branches held numbers up to 2452 when this was numbered (2026-12-28). Every statement can run twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "alerts_in_dingtalk" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "approvals_in_dingtalk" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "dingtalk_app" ADD COLUMN IF NOT EXISTS "owner_conversation_id" TEXT;
UPDATE "dingtalk_app" AS a SET "owner_conversation_id" = (
  SELECT t."conversation_id" FROM "dingtalk_thread" AS t
  WHERE t."app_id" = a."id" AND t."staff_id" = a."owner_staff_id"
  ORDER BY t."created_at" DESC LIMIT 1
) WHERE a."owner_staff_id" IS NOT NULL AND a."owner_conversation_id" IS NULL;

ALTER TABLE "dingtalk_outbox" ALTER COLUMN "session_id" DROP NOT NULL;
ALTER TABLE "dingtalk_outbox" ALTER COLUMN "turn_id" DROP NOT NULL;
ALTER TABLE "dingtalk_outbox" ALTER COLUMN "conversation_id" DROP NOT NULL;
ALTER TABLE "dingtalk_outbox" ADD COLUMN IF NOT EXISTS "alert_key" TEXT;
ALTER TABLE "dingtalk_outbox" ADD COLUMN IF NOT EXISTS "title" TEXT;
ALTER TABLE "dingtalk_outbox" ADD COLUMN IF NOT EXISTS "url" TEXT;
ALTER TABLE "dingtalk_outbox" ADD COLUMN IF NOT EXISTS "approval_id" UUID;
ALTER TABLE "dingtalk_outbox" ADD COLUMN IF NOT EXISTS "closed_at" TIMESTAMPTZ(3);
ALTER TABLE "dingtalk_outbox" DROP CONSTRAINT IF EXISTS "dingtalk_outbox_kind_chk";
ALTER TABLE "dingtalk_outbox" ADD CONSTRAINT "dingtalk_outbox_kind_chk" CHECK (
  -- A reply.
  ("turn_id" IS NOT NULL AND "session_id" IS NOT NULL AND "conversation_id" IS NOT NULL
    AND "approval_id" IS NULL AND "alert_key" IS NULL AND "title" IS NULL AND "url" IS NULL AND "closed_at" IS NULL)
  -- An alert.
  OR ("turn_id" IS NULL AND "approval_id" IS NULL AND "title" IS NOT NULL AND "url" IS NOT NULL AND "closed_at" IS NULL)
  -- An approval's card.
  OR ("turn_id" IS NULL AND "approval_id" IS NOT NULL AND "session_id" IS NOT NULL
    AND "alert_key" IS NULL AND "title" IS NULL AND "url" IS NULL));
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_outbox_app_id_alert_key_key" ON "dingtalk_outbox" ("app_id", "alert_key");
CREATE UNIQUE INDEX IF NOT EXISTS "dingtalk_outbox_app_id_approval_id_key" ON "dingtalk_outbox" ("app_id", "approval_id");
-- The worker's look at the cards in the chat whose approval may have been settled.
CREATE INDEX IF NOT EXISTS "dingtalk_outbox_open_card_idx" ON "dingtalk_outbox" ("due_at")
  WHERE "approval_id" IS NOT NULL AND "closed_at" IS NULL AND "status" IN ('SENT', 'UNKNOWN');
