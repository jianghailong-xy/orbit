-- 2442: finishes 2441. The constraints are checked against the rows there are, under SHARE UPDATE EXCLUSIVE: reads and
-- writes go on. Every row already satisfies them, since each new set holds the old one. Validating twice does nothing.

ALTER TABLE "session" VALIDATE CONSTRAINT "session_opened_by_check";
ALTER TABLE "approval" VALIDATE CONSTRAINT "approval_decided_via_chk";
ALTER TABLE "activity" VALIDATE CONSTRAINT "activity_credential_chk";
