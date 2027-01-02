-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- DingTalk live status and in-place card replies, on by default (Option A).
--
-- WHAT CHANGES
-- ------------
--   dingtalk_app            live_replies becomes true by default, and existing apps are switched on so connected bots show
--                           thinking reactions and live progress/reply cards without manual reconfiguration.
--   dingtalk_inbound_event  nullable emotion_state ('SET' | 'CLEARED'), card_state ('CREATING' | 'LIVE' | 'UNSURE' | 'NONE'
--                           | 'FINISHED') and card_updated_at columns coordinate the in-memory progress watcher with the
--                           durable outbox worker that finishes the card in place with the turn's reply.
--
-- WHO WRITES THEM. src/apiserver/src/dingtalk; src/apiserver/src/common/db-write-inventory.ts names each writer.
--
-- LOCKS
-- -----
-- Additive DDL only (column default change and nullable column additions, no constraints or triggers) so zero-gap handover
-- runs cleanly while the previous apiserver finishes draining. One UPDATE flips existing dingtalk_app rows to live_replies = true.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 2552: main held numbers up to 2551 when this was numbered (2027-01-02). Every statement can run twice.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "dingtalk_app" ALTER COLUMN "live_replies" SET DEFAULT true;
UPDATE "dingtalk_app" SET "live_replies" = true WHERE NOT "live_replies";

ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "emotion_state" TEXT;
ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "card_state" TEXT;
ALTER TABLE "dingtalk_inbound_event" ADD COLUMN IF NOT EXISTS "card_updated_at" TIMESTAMPTZ(3);
