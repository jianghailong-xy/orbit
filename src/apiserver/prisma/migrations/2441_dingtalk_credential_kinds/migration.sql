-- 2441: DINGTALK as a way in (docs/design/dingtalk-bot.md section 3.3).
--
--   session.opened_by        DINGTALK: a session the owner's direct message to their DingTalk bot opened.
--   activity.credential_kind DINGTALK: the record of that, and of a turn sent from there. It carries no credential_id.
--   approval.decided_credential_kind DINGTALK: for the cards of step S4; nothing writes it yet.
--
-- LOCKS. Each CHECK is swapped NOT VALID, which is catalog only, with the three tables locked together for that moment inside
-- a 2 s lock_timeout retry loop, as 2230 does for "session". 2442 validates them outside ACCESS EXCLUSIVE. Each new set holds
-- the old one, so an older apiserver keeps running. No row is written. Safe to run twice.

DO $$
DECLARE
  tries integer := 0;
BEGIN
  PERFORM set_config('lock_timeout', '2s', true);
  LOOP
    BEGIN
      LOCK TABLE "session", "approval", "activity" IN ACCESS EXCLUSIVE MODE;

      ALTER TABLE "session" DROP CONSTRAINT IF EXISTS "session_opened_by_check";
      ALTER TABLE "session" ADD CONSTRAINT "session_opened_by_check"
        CHECK ("opened_by" IN (
          'PERSON',
          'COORDINATOR',
          'COORDINATOR_JUDGMENT',
          'TASK_LIST_CONSOLE',
          'WIKI_CHAT',
          'DRIVE_CHAT',
          'FEISHU',
          'DINGTALK',
          'SERVICE_TOKEN',
          'MENTION_REPLY',
          'ORBIT',
          'SCHEDULE',
          'POLICY_GATE',
          'LANDING_VERIFIER'
        )) NOT VALID;

      ALTER TABLE "approval" DROP CONSTRAINT IF EXISTS "approval_decided_via_chk";
      ALTER TABLE "approval" ADD CONSTRAINT "approval_decided_via_chk" CHECK (
        ("decided_credential_kind" IS NULL OR "decided_credential_kind" IN
          ('LOGIN', 'PAT', 'IMPERSONATION', 'FEISHU', 'DINGTALK', 'COORDINATOR', 'TERMINAL'))
        AND ("decided_credential_kind" IS DISTINCT FROM 'FEISHU' OR "decided_feishu_open_id" IS NOT NULL)
        AND ("decided_credential_kind" = 'FEISHU' OR ("decided_feishu_open_id" IS NULL AND "decided_feishu_message_id" IS NULL))
        AND (("decided_credential_kind" IS NOT DISTINCT FROM 'TERMINAL') = ("decided_terminal_machine_name" IS NOT NULL))
      ) NOT VALID;

      ALTER TABLE "activity" DROP CONSTRAINT IF EXISTS "activity_credential_chk";
      ALTER TABLE "activity" ADD CONSTRAINT "activity_credential_chk"
        CHECK (("credential_kind" IS NULL OR "credential_kind" IN ('LOGIN', 'PAT', 'FEISHU', 'DINGTALK', 'GUEST', 'TERMINAL'))
           AND (("credential_kind" IS NOT DISTINCT FROM 'PAT') = ("credential_id" IS NOT NULL)))
        NOT VALID;
      EXIT;
    EXCEPTION WHEN lock_not_available OR deadlock_detected THEN
      tries := tries + 1;
      IF tries >= 45 THEN
        RAISE;
      END IF;
      PERFORM pg_sleep(1);
    END;
  END LOOP;
END $$;
