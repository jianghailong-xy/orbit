# Design note: one deploy of a commit at a time, and who is doing it

Problem (2026-11-29): two sessions of one owner each delegated a deploy of main's tip, 366d40d465. Their SubAgents used
the same unit names and worktree path (named after the commit), so one read a half-written worktree and each reported
the other as "someone else". Only `/tmp/orbit-upgrade.lock` and the dirty-checkout guard stopped a double deploy.

Chosen: a per-commit claim, `.claude/skills/upgrade/release-claim.sh`, taken as step 1 of the orbit-ws04 brief, before
the worktree, the unit or the lock. It records the session, the SubAgent run, the commit and the phase, and a second
claim of the same commit exits 3 with "session S (run R) is already deploying C: phase P". SKILL.md tells the
coordinating session to report that and wait, not to build again.

Not chosen:
- Recording the holder in `upgrade.sh`'s lock. It only runs after the worktree exists and the unit is started, which
  is where the race already did damage, and it leaves the lock's meaning (one upgrade per host, any commit) as it is.
- An Orbit-level per-owner marker. It needs server state, a tool and a client for a case one file on the build host
  settles; the claim is where the shared resources (worktree, units) are.
- Renaming the worktree and units per session. It would let two builds of one commit run side by side, and the second
  would then be stopped by the lock anyway, with nobody told why.

A different commit is untouched by the claim and is still refused by the upgrade lock. A claim is dropped on release,
or taken over when no `orbit-build-<c9>`/`orbit-deploy-<c9>` unit runs and its phase has not changed for an hour.
Tests: `node --test test/release-claim.test.mjs`.
