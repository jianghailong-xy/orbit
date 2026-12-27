-- 2455: finishes 2454. The constraints are checked against the rows there are, under SHARE UPDATE EXCLUSIVE: reads and
-- writes go on. Every row already satisfies them, since each new set holds the old one. Validating twice does nothing.

ALTER TABLE "conversation_turn" VALIDATE CONSTRAINT "conversation_turn_external_sender_chk";
ALTER TABLE "session" VALIDATE CONSTRAINT "session_last_user_from_external_chk";
