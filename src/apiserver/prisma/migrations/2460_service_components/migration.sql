-- 2460 — Hosted services: several components in one App (docs/cloud-services-design.md §9.9).
-- A release without a list is an App with one component, `web`: every service from before this, with its secrets and
-- its kept folders where they are. Nothing is rewritten.

-- [{ name, preset, source, command, user, port, …, environment, rootDir }]. Secrets are never in it.
ALTER TABLE "managed_service_release"
  ADD COLUMN "components" JSONB;

ALTER TABLE "managed_service"
  -- What the supervisor last said of each component.
  ADD COLUMN "component_health" JSONB,
  -- What the running Pod was started with: the variables, and when each secret was last set. Never a secret's value.
  ADD COLUMN "applied_config" JSONB;

ALTER TABLE "managed_service_secret"
  ADD COLUMN "component" TEXT NOT NULL DEFAULT 'web',
  -- Made by Orbit for a preset: no list shows it, and nobody sets it.
  ADD COLUMN "managed" BOOLEAN NOT NULL DEFAULT false;

-- Two components may each have a secret of one name.
DROP INDEX "managed_service_secret_name_key";
CREATE UNIQUE INDEX "managed_service_secret_name_key" ON "managed_service_secret" ("service_id", "component", "name");

-- Every root filesystem in the copy. Empty in a copy from before this, which has the one in root_dir.
ALTER TABLE "managed_service_backup"
  ADD COLUMN "root_dirs" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
