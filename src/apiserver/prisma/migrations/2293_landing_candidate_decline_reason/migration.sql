-- Keep the owner's decline reason on the declined landing candidate itself.
--
-- Before this, `declineCandidate` stored only `state` and `settled_at`: the reason text went to the
-- holding-ref cleanup and the coordinator wake, and its kind only into the wake. A client reloading a
-- DECLINED candidate could not show why it was declined or whether the coordinator was told to stop.
--
-- Adds two nullable columns to `project_landing_candidate`, written by `declineCandidate` in the same
-- transaction as the move to DECLINED (the terminal guard reads OLD.state, so that update passes):
--   * `decline_reason`      — the owner's words, trimmed and capped as the wake carries them; NULL when
--                             none were given, and on every candidate not declined through it.
--   * `decline_reason_kind` — DO_NOT_LAND or NEEDS_CHANGES, normalised as the wake normalises it (no kind,
--                             "Not now" or anything unrecognised is NEEDS_CHANGES).
--
-- Additive only: no row is written, older apiservers never read the columns, and every existing row
-- satisfies the CHECK (both NULL).

ALTER TABLE "project_landing_candidate"
  ADD COLUMN IF NOT EXISTS "decline_reason" TEXT,
  ADD COLUMN IF NOT EXISTS "decline_reason_kind" TEXT;

ALTER TABLE "project_landing_candidate"
  DROP CONSTRAINT IF EXISTS "project_landing_candidate_decline_reason_kind_chk",
  ADD CONSTRAINT "project_landing_candidate_decline_reason_kind_chk" CHECK (
    "decline_reason_kind" IS NULL OR "decline_reason_kind" IN ('DO_NOT_LAND', 'NEEDS_CHANGES'));
