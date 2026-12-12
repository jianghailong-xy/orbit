-- A Cloud Runner's own size: CPU in millicores and memory in MiB, with who set it and when. Null means
-- the profile's default size. Nothing builds a runner from it yet; this only stores it.
ALTER TABLE "managed_runner"
    ADD COLUMN "size_cpu_millis" INTEGER,
    ADD COLUMN "size_memory_mib" INTEGER,
    ADD COLUMN "size_set_by" UUID,
    ADD COLUMN "size_set_at" TIMESTAMPTZ(3);

-- A size is both amounts with who set it and when, or none of them. Each branch is TRUE or FALSE, never NULL: a
-- comparison with a NULL amount is NULL, and a CHECK that comes out NULL passes, so the amounts are tested for NULL
-- before they are compared.
ALTER TABLE "managed_runner"
    ADD CONSTRAINT "managed_runner_size_chk" CHECK (
        ("size_cpu_millis" IS NULL AND "size_memory_mib" IS NULL AND "size_set_by" IS NULL AND "size_set_at" IS NULL)
        OR ("size_cpu_millis" IS NOT NULL AND "size_memory_mib" IS NOT NULL AND "size_set_by" IS NOT NULL AND "size_set_at" IS NOT NULL
            AND "size_cpu_millis" > 0 AND "size_memory_mib" > 0)
    );
