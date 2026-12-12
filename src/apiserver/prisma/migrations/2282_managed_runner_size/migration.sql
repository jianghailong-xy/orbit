-- A Cloud Runner's own size: CPU in millicores and memory in MiB, with who set it and when. Null means
-- the profile's default size. Nothing builds a runner from it yet; this only stores it.
ALTER TABLE "managed_runner"
    ADD COLUMN "size_cpu_millis" INTEGER,
    ADD COLUMN "size_memory_mib" INTEGER,
    ADD COLUMN "size_set_by" UUID,
    ADD COLUMN "size_set_at" TIMESTAMPTZ(3);

-- A size is both amounts with who set it and when, or none of them.
ALTER TABLE "managed_runner"
    ADD CONSTRAINT "managed_runner_size_chk" CHECK (
        ("size_cpu_millis" IS NULL AND "size_memory_mib" IS NULL AND "size_set_by" IS NULL AND "size_set_at" IS NULL)
        OR ("size_cpu_millis" > 0 AND "size_memory_mib" > 0 AND "size_set_by" IS NOT NULL AND "size_set_at" IS NOT NULL)
    );
