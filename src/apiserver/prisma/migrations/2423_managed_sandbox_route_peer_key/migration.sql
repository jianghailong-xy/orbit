-- 2380 — the run Pod's key on a preview route (docs/cloud-services-design.md §2.3, §3.3, milestone P4).
--
-- WHAT IT ADDS
-- ============
--   `peer_public_key` — the Ed25519 public key (64 hex) the sandbox's supervisor answered `ctl expose` with. The
--     preview edge pins it as the TLS certificate of the run Pod it proxies to.
--   `peer_run_started_at` — the `managed_sandbox.run_started_at` of the run that key belongs to. A supervisor makes a
--     new key for every run, so a route whose two times differ is not open until the port is exposed on the new run.
--
-- LOCKS
-- =====
-- Two nullable columns without a default: a brief catalog lock on a table no release writes yet, no rewrite.
-- Safe to run twice (IF NOT EXISTS).
--
-- BACKWARD COMPATIBLE
-- ===================
-- An older apiserver neither reads nor writes the columns, and a row without them is a route that is not open.

ALTER TABLE "managed_sandbox_route"
  ADD COLUMN IF NOT EXISTS "peer_public_key" TEXT,
  ADD COLUMN IF NOT EXISTS "peer_run_started_at" TIMESTAMPTZ(3);
