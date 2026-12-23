-- Keep unique real addresses. PostgreSQL allows multiple NULLs in a unique index.
ALTER TABLE "user" ALTER COLUMN "email" DROP NOT NULL;

-- The existing unique (provider, subject) identifies an AppID-scoped OpenID.
ALTER TABLE "user_identity"
  ALTER COLUMN "email" DROP NOT NULL,
  ADD COLUMN IF NOT EXISTS "wechat_union_id" TEXT,
  DROP CONSTRAINT IF EXISTS "user_identity_provider_chk",
  ADD CONSTRAINT "user_identity_provider_chk" CHECK ("provider" IN ('google', 'apple', 'wechat')),
  DROP CONSTRAINT IF EXISTS "user_identity_email_chk",
  ADD CONSTRAINT "user_identity_email_chk" CHECK (
    "provider" = 'wechat' OR ("email" IS NOT NULL AND "wechat_union_id" IS NULL)
  );

CREATE UNIQUE INDEX IF NOT EXISTS "user_identity_wechat_union_id_key" ON "user_identity" ("wechat_union_id");
