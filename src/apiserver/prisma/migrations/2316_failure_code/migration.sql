-- 2316 — the code a failure was recorded with (the session failure reasons plan, option B, follow-up T4).
--
-- conversation_turn.failure_code  what the place that decided the turn's failure recorded: one of Orbit's codes
--                                 (SESSION_FAILURE_CODE_CLASSES in @orbit/shared, e.g. RUNNER_LOST, CHECK_MISMATCH),
--                                 a source refusal code, or UNCLASSIFIED when it decided the failure and no code names
--                                 it. NULL on a turn that did not fail and on every turn written before 2316.
-- session.failure_code            the carrying turn's, copied in the write that copies its outcome to
--                                 last_turn_outcome, beside failure_kind; cleared with `error` when a failed session
--                                 is revived. The turn keeps its own.
--
-- The class a client draws is derived from this code, failure_kind and source_refusal_code by sessionFailureReason
-- (@orbit/shared) and never stored, so regrouping the classes needs no migration. No CHECK on the code, as for
-- failure_kind: a newer server's code must be storable beside an older replica, which reads one it does not know as
-- unclassified.
--
-- Additive only: two nullable columns, no default, no backfill (history reads through the exact legacy sentences in
-- sessionFailureReason). Every statement can run twice.

ALTER TABLE "conversation_turn" ADD COLUMN IF NOT EXISTS "failure_code" TEXT;
ALTER TABLE "session" ADD COLUMN IF NOT EXISTS "failure_code" TEXT;
