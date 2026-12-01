-- ══════════════════════════════════════════════════════════════════════════════════════════════
-- Main checkout set_identity (docs/main-checkout-git-contract.md): a sixth action kind, 'set_identity', the answer to a
-- GIT_IDENTITY_MISSING refusal. It writes the git name and email the person gave to the checkout's own .git/config.
-- main_checkout_request_action_chk (0770) allowed move, commit, push, rescue and discard only, so queuing set_identity
-- failed the CHECK and was answered 500.
--
-- WHAT CHANGES
-- ------------
-- main_checkout_request_action_chk also allows 'set_identity'. Its other clause (an action has a request_id) is
-- unchanged.
--
-- LOCKS
-- -----
-- Dropped and added NOT VALID, then validated: the scan of existing rows (every one of them passes the narrower check
-- already) runs under SHARE UPDATE EXCLUSIVE. No column, function, trigger or type changes; no row is written.
--
-- NUMBERING, RE-RUNNABILITY
-- -------------------------
-- 1907: after 1900, free on main, every project/* head and every worktree on this host (1910 is taken by a sibling
-- branch). Can run twice: DROP CONSTRAINT IF EXISTS.
-- ══════════════════════════════════════════════════════════════════════════════════════════════

ALTER TABLE "main_checkout_request" DROP CONSTRAINT IF EXISTS "main_checkout_request_action_chk";
ALTER TABLE "main_checkout_request"
  ADD CONSTRAINT "main_checkout_request_action_chk" CHECK (
    "op" <> 'action' OR ("request_id" IS NOT NULL AND "kind" IN ('move', 'commit', 'push', 'rescue', 'discard', 'set_identity'))
  ) NOT VALID;
ALTER TABLE "main_checkout_request" VALIDATE CONSTRAINT "main_checkout_request_action_chk";
