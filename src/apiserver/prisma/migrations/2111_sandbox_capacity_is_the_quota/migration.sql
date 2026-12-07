-- 2111 — Orbit keeps no total for the sandboxes (docs/sandbox-design.md §5; owner decision of 2026-12-02).
--
-- The sandboxes' totals are the namespace's ResourceQuota `sandbox-budget` in orbit-cloud-sandboxes, which the
-- cluster operator sets. Orbit no longer keeps a copy of them:
--
--   * the sandboxes' row of `managed_runner_capacity` (cluster key, namespace `orbit-cloud-sandboxes`), which the
--     apiserver made from the profile's `sandbox.budget` and reserved each sandbox against, is deleted. The runners'
--     rows, keyed by their own namespace, are untouched. A sandbox's own `reserved_*` columns stay: the per-account
--     caps count them, and its Pods are sized from them;
--   * `managed_sandbox_stop_reason` gains NO_CAPACITY: a wake whose run Pod the quota refused is STOPPED again with
--     its volume kept.
--
-- Every statement can run twice. 2111: the next free number above main's and the project line's 2110 when written.

-- DeleteRows
DELETE FROM "managed_runner_capacity" WHERE "namespace" = 'orbit-cloud-sandboxes';

-- AlterEnum
ALTER TYPE "managed_sandbox_stop_reason" ADD VALUE IF NOT EXISTS 'NO_CAPACITY';
