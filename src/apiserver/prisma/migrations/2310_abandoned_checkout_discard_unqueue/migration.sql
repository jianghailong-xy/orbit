-- 2310 — the abandoned-checkout feature (0474) is removed: the runner page no longer lists a
-- finished session's uncommitted checkout, and the commit relay no longer carries `discard`.
--
-- A Discard still queued when this deploys would otherwise be handed to the runner as a plain
-- commit, because the code that read `commit_action` is gone: the work the owner asked to throw
-- away would land on the session's branch instead. So every queued one is withdrawn here, back to
-- the state before the press (no commit pending; `worktree_dirty` keeps saying the work is there).
--
-- `abandoned_checkout` and `session.commit_action` stay in the database, unread, so a server from
-- before this deploy keeps working during the hand-over; a later migration drops them.

BEGIN;

UPDATE "session"
SET "commit_status" = NULL,
    "commit_action" = NULL,
    "commit_operation_id" = NULL,
    "commit_operation_owner" = NULL,
    "commit_requested_at" = NULL
WHERE "commit_action" = 'discard' AND "commit_status" = 'pending';

COMMIT;
