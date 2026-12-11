-- Orbit Skills Library control-plane tables (migration 2275):
-- `skill`, `skill_version`, `skill_version_file`, and `skill_attachment`.
-- Composite `(id, owner_id)` foreign keys enforce tenant isolation; `skill_version_file.sha256`
-- references `file_blob(sha256)` with ON DELETE RESTRICT so content-addressed blobs are held
-- against garbage collection.

CREATE TABLE "skill" (
  "id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "description" TEXT,
  "current_version_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "archived_at" TIMESTAMPTZ(3),

  CONSTRAINT "skill_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "skill_id_owner_id_key" UNIQUE ("id", "owner_id"),
  CONSTRAINT "skill_slug_chk" CHECK ("slug" ~ '^[a-z0-9][a-z0-9-]*$' AND char_length("slug") <= 100),
  CONSTRAINT "skill_name_nonempty_chk" CHECK (char_length(btrim("name")) > 0),
  CONSTRAINT "skill_owner_id_fkey"
    FOREIGN KEY ("owner_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "skill_owner_id_slug_active_key"
  ON "skill"("owner_id", "slug")
  WHERE "archived_at" IS NULL;

CREATE INDEX "skill_owner_updated_idx"
  ON "skill"("owner_id", "updated_at");

CREATE TABLE "skill_version" (
  "id" UUID NOT NULL,
  "skill_id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "version_num" INTEGER NOT NULL,
  "manifest_sha256" CHAR(64) NOT NULL,
  "total_bytes" INTEGER NOT NULL,
  "file_count" INTEGER NOT NULL,
  "frontmatter_json" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "compat_warnings_json" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "summary" TEXT,
  "created_by_user_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "skill_version_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "skill_version_id_owner_id_key" UNIQUE ("id", "owner_id"),
  CONSTRAINT "skill_version_id_skill_id_owner_id_key" UNIQUE ("id", "skill_id", "owner_id"),
  CONSTRAINT "skill_version_skill_id_version_num_key" UNIQUE ("skill_id", "version_num"),
  CONSTRAINT "skill_version_num_positive_chk" CHECK ("version_num" >= 1),
  CONSTRAINT "skill_version_total_bytes_chk" CHECK ("total_bytes" >= 0),
  CONSTRAINT "skill_version_file_count_chk" CHECK ("file_count" >= 1),
  CONSTRAINT "skill_version_manifest_sha256_chk" CHECK ("manifest_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "skill_version_skill_fkey"
    FOREIGN KEY ("skill_id", "owner_id") REFERENCES "skill"("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "skill_version_created_by_user_fkey"
    FOREIGN KEY ("created_by_user_id") REFERENCES "user"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE INDEX "skill_version_owner_skill_version_idx"
  ON "skill_version"("owner_id", "skill_id", "version_num");

ALTER TABLE "skill"
  ADD CONSTRAINT "skill_current_version_fkey"
  FOREIGN KEY ("current_version_id", "owner_id") REFERENCES "skill_version"("id", "owner_id")
  ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE "skill_version_file" (
  "version_id" UUID NOT NULL,
  "rel_path" TEXT NOT NULL,
  "owner_id" UUID NOT NULL,
  "sha256" TEXT NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "mime_type" TEXT NOT NULL,
  "executable" BOOLEAN NOT NULL DEFAULT false,

  CONSTRAINT "skill_version_file_pkey" PRIMARY KEY ("version_id", "rel_path"),
  CONSTRAINT "skill_version_file_size_bytes_chk" CHECK ("size_bytes" >= 0),
  CONSTRAINT "skill_version_file_rel_path_nonempty_chk" CHECK (char_length("rel_path") > 0),
  CONSTRAINT "skill_version_file_version_fkey"
    FOREIGN KEY ("version_id", "owner_id") REFERENCES "skill_version"("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "skill_version_file_sha256_fkey"
    FOREIGN KEY ("sha256") REFERENCES "file_blob"("sha256") ON DELETE RESTRICT ON UPDATE CASCADE
);

CREATE INDEX "skill_version_file_sha256_idx"
  ON "skill_version_file"("sha256");

CREATE INDEX "skill_version_file_owner_sha256_idx"
  ON "skill_version_file"("owner_id", "sha256");

CREATE TABLE "skill_attachment" (
  "id" UUID NOT NULL,
  "owner_id" UUID NOT NULL,
  "skill_id" UUID NOT NULL,
  "target_kind" TEXT NOT NULL,
  "target_id" UUID NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "pinned_version_id" UUID,
  "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updated_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "skill_attachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "skill_attachment_owner_skill_target_key" UNIQUE ("owner_id", "skill_id", "target_kind", "target_id"),
  CONSTRAINT "skill_attachment_target_kind_chk" CHECK ("target_kind" IN ('ACCOUNT', 'AGENT', 'WORKSPACE', 'PROJECT')),
  CONSTRAINT "skill_attachment_account_target_chk" CHECK ("target_kind" <> 'ACCOUNT' OR "target_id" = "owner_id"),
  CONSTRAINT "skill_attachment_owner_id_fkey"
    FOREIGN KEY ("owner_id") REFERENCES "user"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "skill_attachment_skill_fkey"
    FOREIGN KEY ("skill_id", "owner_id") REFERENCES "skill"("id", "owner_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "skill_attachment_pinned_version_fkey"
    FOREIGN KEY ("pinned_version_id", "skill_id", "owner_id") REFERENCES "skill_version"("id", "skill_id", "owner_id")
    ON DELETE NO ACTION ON UPDATE CASCADE DEFERRABLE INITIALLY DEFERRED
);

CREATE INDEX "skill_attachment_owner_target_idx"
  ON "skill_attachment"("owner_id", "target_kind", "target_id");

CREATE INDEX "skill_attachment_skill_owner_idx"
  ON "skill_attachment"("skill_id", "owner_id");
