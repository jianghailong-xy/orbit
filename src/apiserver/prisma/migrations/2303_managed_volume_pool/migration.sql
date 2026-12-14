-- Tier 5A of the cold-start work (docs/managed-runner-volume-pool.md): blank data volumes made ahead of any signup.
-- Each row is one volume, created under its own claim mr-pool-<id>, formatted and initialized by an init Pod with no
-- user data, its claim deleted so the Retained PV is Released, then claimed once, by one mapping, for good: its PV is
-- reserved for that mapping's fixed-name claim mr-data-<runner uuid>, which binds to it through spec.volumeName.
-- Nothing is written here: the table starts empty, and stays so until a profile turns the pool on.
CREATE TYPE "managed_volume_pool_state" AS ENUM ('PREPARING', 'READY', 'CLAIMED', 'BOUND', 'FAILED');

CREATE TABLE "managed_volume_pool" (
    "id" UUID NOT NULL,
    "cluster_key" TEXT NOT NULL,
    "namespace" TEXT NOT NULL,
    "storage_class" TEXT NOT NULL,
    "capacity" TEXT NOT NULL,
    "state" "managed_volume_pool_state" NOT NULL DEFAULT 'PREPARING',
    "claim_uid" TEXT,
    "pv_name" TEXT,
    "pv_uid" TEXT,
    "volume_handle" TEXT,
    "init_pod_uid" TEXT,
    "initialized_at" TIMESTAMPTZ(3),
    "ready_at" TIMESTAMPTZ(3),
    "mapping_id" UUID,
    "runner_id" UUID,
    "claimed_at" TIMESTAMPTZ(3),
    "bound_at" TIMESTAMPTZ(3),
    "last_error" TEXT,
    "lease_holder" TEXT,
    "lease_expires_at" TIMESTAMPTZ(3),
    "state_entered_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "managed_volume_pool_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "managed_volume_pool_claim_uid_key" ON "managed_volume_pool"("claim_uid");
CREATE UNIQUE INDEX "managed_volume_pool_pv_name_key" ON "managed_volume_pool"("pv_name");
CREATE UNIQUE INDEX "managed_volume_pool_pv_uid_key" ON "managed_volume_pool"("pv_uid");
CREATE UNIQUE INDEX "managed_volume_pool_volume_handle_key" ON "managed_volume_pool"("volume_handle");
CREATE UNIQUE INDEX "managed_volume_pool_mapping_id_key" ON "managed_volume_pool"("mapping_id");
CREATE INDEX "managed_volume_pool_location_state_idx" ON "managed_volume_pool"("cluster_key", "namespace", "state", "ready_at");

-- One fill at a time per environment: two replicas that both count the pool short insert one PREPARING row between
-- them, never two, and the loser's P2002 is its answer.
CREATE UNIQUE INDEX "managed_volume_pool_one_preparing_key" ON "managed_volume_pool"("cluster_key", "namespace")
    WHERE "state" = 'PREPARING';

-- What each state has recorded. Every branch is TRUE or FALSE, never NULL (a CHECK that comes out NULL passes), so
-- every column is tested only with IS NULL / IS NOT NULL.
ALTER TABLE "managed_volume_pool"
    ADD CONSTRAINT "managed_volume_pool_state_chk" CHECK (
        ("state" = 'PREPARING'
            AND "mapping_id" IS NULL AND "runner_id" IS NULL AND "claimed_at" IS NULL AND "bound_at" IS NULL
            AND "ready_at" IS NULL)
        OR ("state" = 'READY'
            AND "claim_uid" IS NOT NULL AND "pv_name" IS NOT NULL AND "pv_uid" IS NOT NULL AND "volume_handle" IS NOT NULL
            AND "initialized_at" IS NOT NULL AND "ready_at" IS NOT NULL
            AND "mapping_id" IS NULL AND "runner_id" IS NULL AND "claimed_at" IS NULL AND "bound_at" IS NULL)
        OR ("state" = 'CLAIMED'
            AND "claim_uid" IS NOT NULL AND "pv_name" IS NOT NULL AND "pv_uid" IS NOT NULL AND "volume_handle" IS NOT NULL
            AND "initialized_at" IS NOT NULL AND "ready_at" IS NOT NULL
            AND "mapping_id" IS NOT NULL AND "runner_id" IS NOT NULL AND "claimed_at" IS NOT NULL AND "bound_at" IS NULL)
        OR ("state" = 'BOUND'
            AND "claim_uid" IS NOT NULL AND "pv_name" IS NOT NULL AND "pv_uid" IS NOT NULL AND "volume_handle" IS NOT NULL
            AND "initialized_at" IS NOT NULL AND "ready_at" IS NOT NULL
            AND "mapping_id" IS NOT NULL AND "runner_id" IS NOT NULL AND "claimed_at" IS NOT NULL AND "bound_at" IS NOT NULL)
        OR ("state" = 'FAILED' AND "last_error" IS NOT NULL)
    );

-- Zero reuse across tenants, held by the database and not only by the manager: a volume's identity and the mapping it
-- went to never change once recorded, and the state only goes forward — PREPARING to READY, READY to CLAIMED,
-- CLAIMED to BOUND, and any of those but BOUND to FAILED. Nothing leaves BOUND or FAILED, so a volume a mapping was
-- given (or that failed on its way to one) never becomes READY again, and no second mapping can claim it.
CREATE FUNCTION "managed_volume_pool_forward_only"() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
    IF NEW."cluster_key" IS DISTINCT FROM OLD."cluster_key" OR NEW."namespace" IS DISTINCT FROM OLD."namespace"
        OR NEW."storage_class" IS DISTINCT FROM OLD."storage_class" OR NEW."capacity" IS DISTINCT FROM OLD."capacity"
        OR (OLD."claim_uid" IS NOT NULL AND NEW."claim_uid" IS DISTINCT FROM OLD."claim_uid")
        OR (OLD."pv_name" IS NOT NULL AND NEW."pv_name" IS DISTINCT FROM OLD."pv_name")
        OR (OLD."pv_uid" IS NOT NULL AND NEW."pv_uid" IS DISTINCT FROM OLD."pv_uid")
        OR (OLD."volume_handle" IS NOT NULL AND NEW."volume_handle" IS DISTINCT FROM OLD."volume_handle")
        OR (OLD."mapping_id" IS NOT NULL AND NEW."mapping_id" IS DISTINCT FROM OLD."mapping_id")
        OR (OLD."runner_id" IS NOT NULL AND NEW."runner_id" IS DISTINCT FROM OLD."runner_id") THEN
        RAISE EXCEPTION 'managed_volume_pool %: a pool volume''s identity and the mapping it went to never change', OLD."id"
            USING ERRCODE = 'check_violation';
    END IF;
    IF NEW."state" IS DISTINCT FROM OLD."state" AND NOT (
        (OLD."state" = 'PREPARING' AND NEW."state" IN ('READY', 'FAILED'))
        OR (OLD."state" = 'READY' AND NEW."state" IN ('CLAIMED', 'FAILED'))
        OR (OLD."state" = 'CLAIMED' AND NEW."state" IN ('BOUND', 'FAILED'))
    ) THEN
        RAISE EXCEPTION 'managed_volume_pool %: a % volume never becomes %', OLD."id", OLD."state", NEW."state"
            USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
END;
$$;

CREATE TRIGGER "managed_volume_pool_forward_only"
    BEFORE UPDATE ON "managed_volume_pool"
    FOR EACH ROW EXECUTE FUNCTION "managed_volume_pool_forward_only"();
