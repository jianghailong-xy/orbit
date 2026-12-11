-- Project spin-off provenance (`project_create` with `newCoordinator: true`).
-- Records the human-decided `orbit_project_create` approval card (unique) and the calling origin
-- session on `project`. Deliberately no foreign keys: provenance survives session/approval cleanup,
-- and the new coordinator session keeps `parent_session_id` NULL.

ALTER TABLE "project"
  ADD COLUMN "created_by_approval_id" UUID,
  ADD COLUMN "origin_session_id" UUID;

CREATE UNIQUE INDEX "project_created_by_approval_id_key" ON "project"("created_by_approval_id");
