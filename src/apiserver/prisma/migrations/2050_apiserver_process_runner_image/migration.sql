-- 2050 — apiserver_process.runner_image: the runner image each apiserver process pins
-- (managed-runners/apiserver-runner-image.ts, runners/runner-presence.ts; docs/managed-runner-image-skew-design.md).
--
-- During a deploy two apiserver processes run side by side, each with the runner image it read from the
-- managed-runner profile when it started. A Pod made by one is judged by the admission guard of whichever the
-- gateway points at, so a process must see every live process's pin before it creates a runner Pod or starts an
-- image roll. Each process writes its pin here with the rest of its report, every ten seconds:
--
--   runner_image   the Kubernetes profile's runner.image; 'none' on the Docker backend (a remote-host
--                  profile's "channel" included); 'off' when managed runners are off or the profile is invalid.
--                  NULL is a process from a release before this column: its pin is unknown. So no default.
--
-- Nothing is backfilled: each process of this release writes its pin within one report of starting. Adding a
-- nullable column with no default only changes the catalogue, and the table holds a row per process, written by
-- a statement that takes a moment; the one statement can run twice.

ALTER TABLE "apiserver_process" ADD COLUMN IF NOT EXISTS "runner_image" TEXT;
