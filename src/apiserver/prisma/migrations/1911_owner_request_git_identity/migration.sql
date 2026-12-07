-- 1911: an owner request kind GIT_IDENTITY — an unattended git write (a session commit or checkpoint, a merge, a landing)
-- that a runner refused with GIT_IDENTITY_MISSING is paused, and the account owner is asked once per repository and
-- runner for the git name and email to commit with (project 356pFGD8nv5q5Y3KvudDP). Filed only by the server, from the
-- runner's result; answered by `POST /owner-requests/:id/git-identity`, which sends the main-checkout `set_identity`
-- action to that runner and then runs the paused writes again.
--
--   owner_request.payload    GIT_IDENTITY: `{ runnerId, runnerName, root, workspaceId, paused }`, written by the server.
--   owner_request_git_identity_pending_key  at most one PENDING GIT_IDENTITY per owner, runner and repository: a second
--                            paused write on the same repository joins the waiting card instead of raising another.
--   The `set_identity` main-checkout action kind itself is 1907's (main_checkout_request_action_chk).
--
-- The kind check restates 1573's with GIT_IDENTITY added, and 1573's payload CHECK is restated admitting GIT_IDENTITY
-- beside SETTINGS_CHANGE and PROJECT_REOPEN. Constraint swaps and one partial unique index over no rows: every stored row
-- passes (none is a GIT_IDENTITY), no row is written, no trigger or function is named. Every
-- statement can run twice.
-- Written as 1910, renumbered to 1911 after main took 1910 (1910_session_codex_sandbox_unavailable_drop).
ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_kind_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_kind_chk"
  CHECK ("kind" IN ('DECISION', 'SECRET', 'MANUAL_STEP', 'CONFIRM', 'WIKI_CREATE',
                    'SCHEDULE_FAILED', 'SCHEDULE_HELD', 'SCHEDULE_APPROVAL', 'SCHEDULE_WIDEN',
                    'CONDITION_UNKNOWN', 'CONDITION_STILL_WAITING', 'SETTINGS_CHANGE', 'BROWSER_SIGN_IN', 'CHANGE',
                    'PROJECT_REOPEN', 'GIT_IDENTITY'));

ALTER TABLE "owner_request" DROP CONSTRAINT IF EXISTS "owner_request_payload_chk";
ALTER TABLE "owner_request" ADD CONSTRAINT "owner_request_payload_chk"
  CHECK (("kind" IN ('SETTINGS_CHANGE', 'PROJECT_REOPEN', 'GIT_IDENTITY')) = ("payload" IS NOT NULL));

CREATE UNIQUE INDEX IF NOT EXISTS "owner_request_git_identity_pending_key"
  ON "owner_request" ("owner_id", ("payload" ->> 'runnerId'), ("payload" ->> 'root'))
  WHERE "kind" = 'GIT_IDENTITY' AND "state" = 'PENDING';
