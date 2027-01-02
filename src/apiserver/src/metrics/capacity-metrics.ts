import { Logger } from '@nestjs/common';
import { PLAN_DRIVE_BYTES } from '@orbit/shared';
import { ManagedSandboxState, Prisma, type PrismaClient } from '@prisma/client';

import { billingEnabled } from '../accounts/billing-switch';
import type { FilesConfig } from '../files/file-store';
import { NO_LIMIT_AMOUNT, NO_LIMIT_COUNT } from '../managed-runners/managed-runner-capacity';
import type { ManagedRunnerRuntime } from '../managed-runners/managed-runner-runtime';
import type { ManagedRunnerSandboxGate } from '../managed-runners/managed-runner-sandbox-gate';
import { SANDBOX_KEPT_CAP } from '../managed-runners/managed-sandbox-capacity';

/**
 * The limits Orbit enforces, and how much of each is taken, as gauges (docs/self-hosting.md, "Monitoring").
 *
 * WHAT EACH NUMBER IS
 * - `orbit_managed_runner_pool_limit{resource}` and `orbit_managed_runner_pool_reserved{resource}`: the managed
 *   runners' compute budget and what admission has reserved of it (managed-runners/managed-runner-capacity.ts), from
 *   the `managed_runner_capacity` rows of the pools this process's profile names. `cpu` is in cores, `memory` and
 *   `ephemeral_storage` in bytes, `pods`, `attachments` and `active_users` are counts. With several Docker channel
 *   hosts each host is a pool of its own, and these are their sums; `orbit_managed_runner_pools` says how many rows.
 *   A resource the profile sets no limit on has no limit sample and no ratio below.
 * - `orbit_managed_runner_pool_fullest_ratio{resource}`: reserved over limit in the fullest single pool, for each
 *   compute resource and for `storage` (reserved bytes over usable less headroom). With one pool it is the ratio of
 *   the two gauges above. It is what the alerts read: a sum over hosts would hide the one host that is full.
 * - `orbit_managed_runner_storage_usable_bytes`, `_headroom_bytes`, `_reserved_bytes` and
 *   `orbit_managed_runner_storage_volumes`: the runners' storage pool. Admission stops at usable less headroom;
 *   volumes are the mappings holding a storage share, asleep or not. Where the profile sets no storage limit, usable,
 *   headroom and the `storage` ratio have no sample.
 * - `orbit_sandboxes{state}`: Orbit Cloud sandboxes by state. `orbit_sandbox_reserved{resource}` is what they hold
 *   together (`disk` in bytes beside the compute resources). Orbit keeps no total for them: that is the namespace's
 *   ResourceQuota, which it never reads (managed-runners/managed-sandbox-capacity.ts). The limits it does know are
 *   per account, `orbit_sandbox_account_limit{kind}`, and `orbit_sandbox_accounts_at_limit{kind}` counts the accounts
 *   at each.
 * - `orbit_sandbox_recycled_youngest_age_seconds`: of the stopped sandboxes deleted to make room (purge reason RECYCLED) in the
 *   last 24 hours, how long the one stopped most recently had been stopped. A full quota is normal, since Orbit makes
 *   room by itself; this says what that costs, and is what the alerts read. No sample with none deleted.
 * - The no-room queue (docs/sandbox-design.md §16.7). A sandbox queued for room keeps its reservation so it is never
 *   recycled as stopped, not as compute in the cluster: `orbit_sandbox_reserved` leaves its compute out, so it stays
 *   the figure to set against the quota's. `orbit_sandbox_queue_length{kind, cause}` is the sandboxes QUEUED now,
 *   creates and wakes, by why they wait (§16.11): the quota refused them, the scheduler found no node with room, or
 *   they are behind an earlier request with no refusal of their own; the operator's remedy differs by cause;
 *   `orbit_sandbox_queue_oldest_wait_seconds` how long ago the earliest of them was asked for (0 with none);
 *   `orbit_sandbox_queue_requested{resource}` what they ask for together, the demand beside the reserved figure.
 *   `orbit_sandbox_queue_wait_seconds` is a histogram of the queued-to-running wait, and
 *   `orbit_sandbox_queue_ended_total{outcome}` counts the requests that left the queue by how. Since S35 the queue has
 *   no limit and nothing new is `timed_out`, but lines written before still count there, so the label stays; the
 *   histogram's buckets run to 8 hours, a run's longest TTL. Both count `QUEUE_ENDED` lines of the sandboxes' history, so every apiserver gives the same
 *   value and a restart loses nothing; they fall only when an account is deleted with its sandboxes, which Prometheus
 *   reads as a counter reset.
 * - `orbit_drive_store_quota_bytes` and `orbit_drive_store_used_bytes`: the S3 store's configured capacity
 *   (ORBIT_DRIVE_STORE_QUOTA_BYTES) and the bytes Orbit keeps in it, the figures Drive → Storage warns on at 80%
 *   (FilesService.driveUsage).
 * - `orbit_drive_accounts_at_quota{percent}`: accounts whose Drive is at or above 80% and 100% of the quota that
 *   applies to them (their own, else ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES; an unlimited account has none), from the stored
 *   figure `drive_usage`, which a worker brings up to date within seconds of a write. The 80 count includes the 100
 *   one. `orbit_drive_account_max_usage_ratio` is the highest such ratio, 0 with no account under a quota. Closed
 *   accounts are left out.
 *
 * Labels come from the closed sets below, never from a row: no account, runner, pool or sandbox is named, and a
 * sandbox state this build does not know is counted under `other`.
 *
 * READ ONCE PER {@link CAPACITY_GAUGES_TTL_MS} PER PROCESS, as fleet-metrics.ts reads its gauges: one read is kept and
 * every scrape inside the TTL is answered from it, and scrapes that arrive during a read wait for it. The queue's
 * figures of this moment (`orbit_sandbox_queue_length`, `_oldest_wait_seconds` and `_requested`) are the exception:
 * every scrape reads them, from the QUEUED rows alone, so a queue shorter than the TTL is not hidden by a kept read. Every apiserver
 * reads the same rows, so a dashboard takes their `max`, never their `sum`. A read that fails is not kept: that scrape
 * says `orbit_capacity_gauges_up 0`, and the next one reads again.
 *
 * A family is served only where its limit exists: the pool with managed runners on, the sandboxes with their switch
 * on, the store with a configured quota. The rest are absent, which an alert rule reads as no data.
 */

export const CAPACITY_GAUGES_TTL_MS = 30_000;

export const POOL_RESOURCES = ['cpu', 'memory', 'ephemeral_storage', 'pods', 'attachments', 'active_users'] as const;
export const POOL_RATIO_RESOURCES = [...POOL_RESOURCES, 'storage'] as const;
export const SANDBOX_STATES = [...Object.values(ManagedSandboxState).map((state) => state.toLowerCase()), 'other'];
export const SANDBOX_RESOURCES = ['cpu', 'memory', 'ephemeral_storage', 'pods', 'attachments', 'disk'] as const;
export const SANDBOX_LIMIT_KINDS = ['kept'] as const;
export const SANDBOX_QUEUE_KINDS = ['create', 'wake'] as const;
/** Why a queued sandbox waits (`managed_sandbox.queue_cause`, §16.11); a row queued before migration 2223 counts as quota. */
export const SANDBOX_QUEUE_CAUSES = ['quota', 'scheduler', 'behind'] as const;
export const SANDBOX_QUEUE_RESOURCES = ['cpu', 'memory'] as const;
export const SANDBOX_QUEUE_OUTCOMES = ['started', 'timed_out', 'cancelled', 'cannot_fit'] as const;
/**
 * The wait histogram's upper bounds in seconds: 10 s, 30 s, 1, 2, 5, 10, 20 and 30 min, then 1, 2, 4 and 8 h; `+Inf` is
 * the count. With no limit a wait can pass 30 minutes (S35), and 8 hours is a run's longest TTL.
 */
export const SANDBOX_QUEUE_WAIT_BUCKETS = [10, 30, 60, 120, 300, 600, 1200, 1800, 3600, 7200, 14_400, 28_800] as const;
export const DRIVE_QUOTA_PERCENTS = ['80', '100'] as const;

type PoolResource = (typeof POOL_RESOURCES)[number];
type PoolRatioResource = (typeof POOL_RATIO_RESOURCES)[number];

/** What `limit` reads for a resource the profile sets no limit on, in that gauge's units. */
const POOL_NO_LIMIT: Record<PoolResource, number> = {
  cpu: NO_LIMIT_AMOUNT / 1000,
  memory: NO_LIMIT_AMOUNT,
  ephemeral_storage: NO_LIMIT_AMOUNT,
  pods: NO_LIMIT_COUNT,
  attachments: NO_LIMIT_COUNT,
  active_users: NO_LIMIT_COUNT,
};
type SandboxQueueKind = (typeof SANDBOX_QUEUE_KINDS)[number];
type SandboxQueueCause = (typeof SANDBOX_QUEUE_CAUSES)[number];
type SandboxQueueResource = (typeof SANDBOX_QUEUE_RESOURCES)[number];
type SandboxQueueOutcome = (typeof SANDBOX_QUEUE_OUTCOMES)[number];
type SandboxResource = (typeof SANDBOX_RESOURCES)[number];
type SandboxLimitKind = (typeof SANDBOX_LIMIT_KINDS)[number];

/** What this process's configuration says there is to measure. */
export interface CapacitySources {
  /** The pools of the profile managed runners run on (each backend's location); null while they are off or unavailable. */
  pools: ReadonlyArray<{ clusterKey: string; namespace: string }> | null;
  /** The sandbox switch (ORBIT_MANAGED_RUNNER_SANDBOX_ENABLED), as the gate reads it. */
  sandboxes: boolean;
  /** ORBIT_DRIVE_STORE_QUOTA_BYTES, or the name it had before; undefined when unset. */
  storeQuotaBytes?: number;
  /** ORBIT_DRIVE_ACCOUNT_QUOTA_BYTES: the quota of an account with none of its own. */
  accountQuotaBytes?: number;
}

/** The sources, from what the server already built: the managed runner runtime, the sandbox gate and the files configuration. */
export function capacitySourcesFrom(
  runtime?: ManagedRunnerRuntime | null,
  sandboxGate?: Pick<ManagedRunnerSandboxGate, 'enabled'> | null,
  files?: Pick<FilesConfig, 'storeQuotaBytes' | 'accountQuotaBytes'>,
): CapacitySources {
  return {
    pools: runtime?.available ? (runtime.hosts ?? [runtime]).map(({ manager }) => manager.backend.location) : null,
    sandboxes: sandboxGate?.enabled ?? false,
    storeQuotaBytes: files?.storeQuotaBytes,
    accountQuotaBytes: files?.accountQuotaBytes,
  };
}

export interface CapacityGauges {
  pool: {
    pools: number;
    limit: Record<PoolResource, number>;
    reserved: Record<PoolResource, number>;
    fullestRatio: Record<PoolRatioResource, number>;
    storage: { usableBytes: number; headroomBytes: number; reservedBytes: number; volumes: number };
  } | null;
  sandboxes: {
    states: Record<string, number>;
    reserved: Record<SandboxResource, number>;
    accountsAtLimit: Record<SandboxLimitKind, number>;
    /** The shortest stop of the sandboxes recycled in the last 24 hours; null with none. */
    recycledYoungestAgeSeconds: number | null;
    queue: {
      length: Record<SandboxQueueKind, Record<SandboxQueueCause, number>>;
      oldestWaitSeconds: number;
      /** cpu in cores, memory in bytes. */
      requested: Record<SandboxQueueResource, number>;
      /** Queued-to-running waits: how many were at or under each of SANDBOX_QUEUE_WAIT_BUCKETS, their sum and count. */
      wait: { buckets: number[]; sumSeconds: number; count: number };
      ended: Record<SandboxQueueOutcome, number>;
    };
  } | null;
  store: { quotaBytes: number; usedBytes: number } | null;
  drive: { accountsAt80: number; accountsAt100: number; maxUsageRatio: number };
}

type GaugeReader = Pick<PrismaClient, '$queryRaw'>;

type SandboxGauges = NonNullable<CapacityGauges['sandboxes']>;
/** The queue's figures of this moment, read at every scrape (readSandboxQueueNow). */
type SandboxQueueNow = Pick<SandboxGauges['queue'], 'length' | 'oldestWaitSeconds' | 'requested'>;
/** The sandbox gauges a read keeps for CAPACITY_GAUGES_TTL_MS: all but the queue's figures of this moment. */
type KeptSandboxGauges = Omit<SandboxGauges, 'queue'> & { queue: Omit<SandboxGauges['queue'], keyof SandboxQueueNow> };
type KeptGauges = Omit<CapacityGauges, 'sandboxes'> & { sandboxes: KeptSandboxGauges | null };

const MIB = 2 ** 20;
const GIB = 2 ** 30;

interface PoolRow {
  pools: number;
  cpu_millis: number;
  memory_bytes: number;
  ephemeral_bytes: number;
  pods: number;
  attachments: number;
  active_users: number;
  storage_usable_bytes: number;
  storage_headroom_bytes: number;
  cpu_millis_reserved: number;
  memory_bytes_reserved: number;
  ephemeral_bytes_reserved: number;
  pods_reserved: number;
  attachments_reserved: number;
  active_users_reserved: number;
  durable_bytes_reserved: number;
  cpu_ratio: number;
  memory_ratio: number;
  ephemeral_ratio: number;
  pods_ratio: number;
  attachments_ratio: number;
  active_users_ratio: number;
  storage_ratio: number;
  volumes: number;
}

/** The pools at `locations`: their budgets and reservations summed, each dimension's fullest ratio, and their volumes. */
async function readPool(db: GaugeReader, locations: NonNullable<CapacitySources['pools']>): Promise<NonNullable<CapacityGauges['pool']>> {
  const total = (column: string) => Prisma.raw(`COALESCE(sum(${column}), 0)::float8 AS ${column}`);
  const ratio = (name: string, reserved: string, limit: string) =>
    Prisma.raw(`COALESCE(max(${reserved}::float8 / NULLIF(GREATEST(${limit}, 0), 0)), 0)::float8 AS ${name}_ratio`);
  const [row] = await db.$queryRaw<PoolRow[]>(Prisma.sql`
    WITH pool AS (
      SELECT c.* FROM managed_runner_capacity c
       WHERE (c.cluster_key, c.namespace) IN (
         SELECT * FROM unnest(${locations.map((l) => l.clusterKey)}::text[], ${locations.map((l) => l.namespace)}::text[]))
    )
    SELECT count(*)::int AS pools,
           ${total('cpu_millis')}, ${total('memory_bytes')}, ${total('ephemeral_bytes')}, ${total('pods')},
           ${total('attachments')}, ${total('active_users')}, ${total('storage_usable_bytes')}, ${total('storage_headroom_bytes')},
           ${total('cpu_millis_reserved')}, ${total('memory_bytes_reserved')}, ${total('ephemeral_bytes_reserved')},
           ${total('pods_reserved')}, ${total('attachments_reserved')}, ${total('active_users_reserved')}, ${total('durable_bytes_reserved')},
           ${ratio('cpu', 'cpu_millis_reserved', 'cpu_millis')}, ${ratio('memory', 'memory_bytes_reserved', 'memory_bytes')},
           ${ratio('ephemeral', 'ephemeral_bytes_reserved', 'ephemeral_bytes')}, ${ratio('pods', 'pods_reserved', 'pods')},
           ${ratio('attachments', 'attachments_reserved', 'attachments')}, ${ratio('active_users', 'active_users_reserved', 'active_users')},
           ${ratio('storage', 'durable_bytes_reserved', 'storage_usable_bytes - storage_headroom_bytes')},
           -- A mapping's share names the pool row it was taken from (managed_runner.reservation, ManagedRunnerReservation).
           (SELECT count(*) FROM managed_runner m
             WHERE jsonb_typeof(m.reservation->'storage') = 'object'
               AND m.reservation->>'pool' IN (SELECT id::text FROM pool))::int AS volumes
      FROM pool`);
  const n = (value: unknown) => Number(value ?? 0);
  return {
    pools: n(row?.pools),
    limit: {
      cpu: n(row?.cpu_millis) / 1000,
      memory: n(row?.memory_bytes),
      ephemeral_storage: n(row?.ephemeral_bytes),
      pods: n(row?.pods),
      attachments: n(row?.attachments),
      active_users: n(row?.active_users),
    },
    reserved: {
      cpu: n(row?.cpu_millis_reserved) / 1000,
      memory: n(row?.memory_bytes_reserved),
      ephemeral_storage: n(row?.ephemeral_bytes_reserved),
      pods: n(row?.pods_reserved),
      attachments: n(row?.attachments_reserved),
      active_users: n(row?.active_users_reserved),
    },
    fullestRatio: {
      cpu: n(row?.cpu_ratio),
      memory: n(row?.memory_ratio),
      ephemeral_storage: n(row?.ephemeral_ratio),
      pods: n(row?.pods_ratio),
      attachments: n(row?.attachments_ratio),
      active_users: n(row?.active_users_ratio),
      storage: n(row?.storage_ratio),
    },
    storage: {
      usableBytes: n(row?.storage_usable_bytes),
      headroomBytes: n(row?.storage_headroom_bytes),
      reservedBytes: n(row?.durable_bytes_reserved),
      volumes: n(row?.volumes),
    },
  };
}

interface SandboxRow {
  states: Record<string, number> | null;
  cpu_millis: number;
  memory_mib: number;
  ephemeral_mib: number;
  pods: number;
  attachments: number;
  disk_gib: number;
  accounts_kept: number;
  recycled_youngest_seconds: number | null;
}

interface SandboxQueueNowRow {
  queued: Record<SandboxQueueKind, Record<SandboxQueueCause, number>> | null;
  oldest_wait_seconds: number;
  queued_cpu_millis: number;
  queued_memory_mib: number;
}

interface SandboxQueueEndedRow {
  buckets: number[] | null;
  wait_sum_ms: number;
  started: number;
  timed_out: number;
  cancelled: number;
  cannot_fit: number;
}

/**
 * Every sandbox row: how many in each state, what they hold together, the accounts at each per-account cap, and the
 * no-room queue (§16.7). A queued sandbox's compute is its place, not room held in the cluster, so it is left out of
 * what is reserved and counted as what is waiting; its disk is counted, as its volume's is whenever it has one.
 */
async function readSandboxes(db: GaugeReader): Promise<KeptSandboxGauges> {
  // Kept is counted as admission counts it (managed-sandbox-capacity.ts: recycleAtKeptLimit).
  const [row] = await db.$queryRaw<SandboxRow[]>(Prisma.sql`
    SELECT (SELECT jsonb_object_agg(g."state", g.n)
              FROM (SELECT "state"::text AS "state", count(*)::int AS n FROM managed_sandbox GROUP BY "state") g) AS states,
           COALESCE(sum(reserved_cpu) FILTER (WHERE "state" <> 'QUEUED'), 0)::float8 AS cpu_millis,
           COALESCE(sum(reserved_memory_mib) FILTER (WHERE "state" <> 'QUEUED'), 0)::float8 AS memory_mib,
           COALESCE(sum(reserved_ephemeral_mib) FILTER (WHERE "state" <> 'QUEUED'), 0)::float8 AS ephemeral_mib,
           COALESCE(sum(reserved_pods) FILTER (WHERE "state" <> 'QUEUED'), 0)::int AS pods,
           COALESCE(sum(reserved_attachments) FILTER (WHERE "state" <> 'QUEUED'), 0)::int AS attachments,
           COALESCE(sum(reserved_disk_gib), 0)::float8 AS disk_gib,
           (SELECT count(*) FROM (
              SELECT 1 FROM managed_sandbox WHERE reserved_disk_gib > 0 AND NOT ("state" = 'FAILED' AND NOT has_run) AND "state" NOT IN ('PURGED', 'CANCELLED')
               GROUP BY account_id HAVING count(*) >= ${SANDBOX_KEPT_CAP}) a)::int AS accounts_kept,
           (SELECT extract(epoch FROM min(purged_at - stopped_at)) FROM managed_sandbox
             WHERE "state" = 'PURGED' AND purge_reason = 'RECYCLED' AND purged_at > now() - interval '24 hours')::float8 AS recycled_youngest_seconds
      FROM managed_sandbox`);
  // The requests that left the queue, from their QUEUE_ENDED lines: how each ended, and for those that ran, how long
  // they had waited, counted into the histogram's cumulative buckets.
  const [ended] = await db.$queryRaw<SandboxQueueEndedRow[]>(Prisma.sql`
    SELECT ARRAY[${Prisma.join(SANDBOX_QUEUE_WAIT_BUCKETS.map((le) => Prisma.sql`(count(*) FILTER (WHERE queue_outcome = 'STARTED' AND waited_ms <= ${le * 1000}))::int`))}] AS buckets,
           COALESCE(sum(waited_ms) FILTER (WHERE queue_outcome = 'STARTED'), 0)::float8 AS wait_sum_ms,
           (count(*) FILTER (WHERE queue_outcome = 'STARTED'))::int AS started,
           (count(*) FILTER (WHERE queue_outcome = 'TIMED_OUT'))::int AS timed_out,
           (count(*) FILTER (WHERE queue_outcome = 'CANCELLED'))::int AS cancelled,
           (count(*) FILTER (WHERE queue_outcome = 'CANNOT_FIT'))::int AS cannot_fit
      FROM managed_sandbox_event WHERE kind = 'QUEUE_ENDED'`);
  const n = (value: unknown) => Number(value ?? 0);
  const states = Object.fromEntries(SANDBOX_STATES.map((state) => [state, 0]));
  for (const [state, count] of Object.entries(row?.states ?? {})) {
    const known = state.toLowerCase();
    states[known in states ? known : 'other'] += n(count);
  }
  return {
    states,
    reserved: {
      cpu: n(row?.cpu_millis) / 1000,
      memory: n(row?.memory_mib) * MIB,
      ephemeral_storage: n(row?.ephemeral_mib) * MIB,
      pods: n(row?.pods),
      attachments: n(row?.attachments),
      disk: n(row?.disk_gib) * GIB,
    },
    accountsAtLimit: { kept: n(row?.accounts_kept) },
    recycledYoungestAgeSeconds: row?.recycled_youngest_seconds ?? null,
    queue: {
      wait: {
        buckets: SANDBOX_QUEUE_WAIT_BUCKETS.map((_le, index) => n(ended?.buckets?.[index])),
        sumSeconds: n(ended?.wait_sum_ms) / 1000,
        count: n(ended?.started),
      },
      ended: { started: n(ended?.started), timed_out: n(ended?.timed_out), cancelled: n(ended?.cancelled), cannot_fit: n(ended?.cannot_fit) },
    },
  };
}

/** The bytes Orbit keeps in the S3 store, as FilesService counts them for Drive → Storage. */
async function readStoreUsedBytes(db: GaugeReader): Promise<number> {
  const [row] = await db.$queryRaw<Array<{ bytes: number }>>(Prisma.sql`
    SELECT COALESCE(sum(size_bytes), 0)::float8 AS bytes FROM file_blob WHERE "storage" = 's3' AND bytes_deleted_at IS NULL`);
  return Number(row?.bytes ?? 0);
}

/**
 * The queue as it is now (§16.7): its length by kind and cause, its oldest wait and what it asks for. Read at every
 * scrape, never kept, so a queue that lasts less than CAPACITY_GAUGES_TTL_MS still shows in `orbit_sandbox_queue_length`.
 * It reads only the QUEUED rows, through the index on ("state", state_deadline_at).
 */
async function readSandboxQueueNow(db: GaugeReader): Promise<SandboxQueueNow> {
  const [row] = await db.$queryRaw<SandboxQueueNowRow[]>(Prisma.sql`
    SELECT jsonb_build_object(
             'create', jsonb_build_object(${Prisma.join(SANDBOX_QUEUE_CAUSES.map((cause) => Prisma.sql`${cause}::text, (count(*) FILTER (WHERE queued_from IS DISTINCT FROM 'WAKING' AND lower(COALESCE(queue_cause::text, 'QUOTA')) = ${cause}))::int`))}),
             'wake', jsonb_build_object(${Prisma.join(SANDBOX_QUEUE_CAUSES.map((cause) => Prisma.sql`${cause}::text, (count(*) FILTER (WHERE queued_from = 'WAKING' AND lower(COALESCE(queue_cause::text, 'QUOTA')) = ${cause}))::int`))})
           ) AS queued,
           GREATEST(COALESCE(extract(epoch FROM now() - min(requested_at)), 0), 0)::float8 AS oldest_wait_seconds,
           COALESCE(sum(reserved_cpu), 0)::float8 AS queued_cpu_millis,
           COALESCE(sum(reserved_memory_mib), 0)::float8 AS queued_memory_mib
      FROM managed_sandbox WHERE "state" = 'QUEUED'`);
  const n = (value: unknown) => Number(value ?? 0);
  return {
    length: Object.fromEntries(SANDBOX_QUEUE_KINDS.map((kind) => [
      kind,
      Object.fromEntries(SANDBOX_QUEUE_CAUSES.map((cause) => [cause, n(row?.queued?.[kind]?.[cause])])),
    ])) as Record<SandboxQueueKind, Record<SandboxQueueCause, number>>,
    oldestWaitSeconds: n(row?.oldest_wait_seconds),
    requested: { cpu: n(row?.queued_cpu_millis) / 1000, memory: n(row?.queued_memory_mib) * MIB },
  };
}

/** The seats of team `ac` as allowances.ts#teamTerms reads them: set on it, while billing is off. */
const SET_SEATS = Prisma.sql`GREATEST(COALESCE(ac.seats, (
  SELECT count(*)::int FROM account_member am
   WHERE am.account_id = ac.id AND am.removed_at IS NULL AND am.role <> 'VIEWER'
)), 1)`;

/** The same with billing on: its paid period's, the next one's once that is due, and 0 without one. */
const PAID_SEATS = Prisma.sql`COALESCE((
  SELECT CASE WHEN p.ends_at <= now() THEN COALESCE(p.next_seats, p.seats) ELSE p.seats END
    FROM billing_account b JOIN billing_period p ON p.billing_account_id = b.id
   WHERE b.account_id = ac.id AND (p.renews OR p.ends_at > now())
   ORDER BY p.starts_at DESC LIMIT 1
), 0)`;

const PERSONAL_BILLING_QUOTA = Prisma.sql`CASE WHEN EXISTS (
  SELECT 1 FROM billing_account b JOIN billing_period p ON p.billing_account_id = b.id
   WHERE b.account_id = ac.id AND p.plan = 'PRO' AND (p.renews OR p.ends_at > now())
) THEN ${PLAN_DRIVE_BYTES.PRO}::bigint ELSE ${PLAN_DRIVE_BYTES.FREE}::bigint END`;

/** Open accounts against the quota that applies to each (DriveQuotaService.quotaOf), from the stored Drive figure. */
async function readDriveAccounts(db: GaugeReader, defaultQuotaBytes: number | undefined): Promise<CapacityGauges['drive']> {
  const [row] = await db.$queryRaw<Array<{ at_80: number; at_100: number; max_ratio: number }>>(Prisma.sql`
    SELECT count(*) FILTER (WHERE a.ratio >= 0.8)::int AS at_80,
           count(*) FILTER (WHERE a.ratio >= 1)::int AS at_100,
           COALESCE(max(a.ratio), 0)::float8 AS max_ratio
      FROM (
        SELECT d.drive_bytes::float8 / q.quota AS ratio
          FROM account ac
          JOIN drive_usage d ON d.owner_id = ac.id
          LEFT JOIN "user" u ON u.id = ac.id
         CROSS JOIN LATERAL (
           SELECT CASE WHEN ac.drive_quota_unlimited THEN NULL
                       WHEN ac.drive_quota_bytes IS NOT NULL THEN ac.drive_quota_bytes
                       WHEN ac.kind = 'TEAM' THEN ${billingEnabled() ? PAID_SEATS : SET_SEATS}::bigint * (1024::bigint * 1024 * 1024 * 1024)
                       ELSE ${billingEnabled() ? PERSONAL_BILLING_QUOTA : Prisma.sql`${defaultQuotaBytes ?? null}::bigint`} END AS quota) q
         WHERE u.closed_at IS NULL AND ac.closed_at IS NULL AND q.quota > 0
      ) a`);
  return { accountsAt80: Number(row?.at_80 ?? 0), accountsAt100: Number(row?.at_100 ?? 0), maxUsageRatio: Number(row?.max_ratio ?? 0) };
}

/** Every gauge `sources` has a limit for, each in one read-only statement. */
export async function readCapacityGauges(db: GaugeReader, sources: CapacitySources): Promise<CapacityGauges> {
  const [kept, queueNow] = await Promise.all([readKeptGauges(db, sources), sources.sandboxes ? readSandboxQueueNow(db) : null]);
  return withQueueNow(kept, queueNow);
}

function withQueueNow(kept: KeptGauges, queueNow: SandboxQueueNow | null): CapacityGauges {
  const { sandboxes } = kept;
  if (!sandboxes || !queueNow) return { ...kept, sandboxes: null };
  return { ...kept, sandboxes: { ...sandboxes, queue: { ...sandboxes.queue, ...queueNow } } };
}

/** All but the queue's figures of this moment: what one read keeps for CAPACITY_GAUGES_TTL_MS. */
async function readKeptGauges(db: GaugeReader, sources: CapacitySources): Promise<KeptGauges> {
  const { storeQuotaBytes } = sources;
  const [pool, sandboxes, store, drive] = await Promise.all([
    sources.pools ? readPool(db, sources.pools) : null,
    sources.sandboxes ? readSandboxes(db) : null,
    storeQuotaBytes === undefined ? null : readStoreUsedBytes(db).then((usedBytes) => ({ quotaBytes: storeQuotaBytes, usedBytes })),
    readDriveAccounts(db, sources.accountQuotaBytes),
  ]);
  return { pool, sandboxes, store, drive };
}

const log = new Logger('CapacityMetrics');

let kept: { gauges: KeptGauges; readAt: number } | null = null;
let reading: Promise<KeptGauges> | null = null;

/**
 * The gauges: the queue's figures of this moment read now, the rest as of at most CAPACITY_GAUGES_TTL_MS ago, read
 * again when they are older; one such read at a time.
 */
export async function cachedCapacityGauges(db: GaugeReader, sources: CapacitySources, now: () => number = Date.now): Promise<CapacityGauges> {
  const [gauges, queueNow] = await Promise.all([keptGauges(db, sources, now), sources.sandboxes ? readSandboxQueueNow(db) : null]);
  return withQueueNow(gauges, queueNow);
}

async function keptGauges(db: GaugeReader, sources: CapacitySources, now: () => number): Promise<KeptGauges> {
  if (kept && now() - kept.readAt < CAPACITY_GAUGES_TTL_MS) return kept.gauges;
  if (!reading) {
    reading = readKeptGauges(db, sources).then(
      (gauges) => {
        kept = { gauges, readAt: now() };
        reading = null;
        return gauges;
      },
      (error: unknown) => {
        reading = null;
        throw error;
      },
    );
  }
  return reading;
}

/** Forget the kept read. For tests; nothing in the server calls it. */
export function resetCapacityGauges(): void {
  kept = null;
  reading = null;
}

function gauge(lines: string[], name: string, help: string, samples: Array<[string, number]>): void {
  lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} gauge`);
  for (const [labels, value] of samples) lines.push(`${name}${labels} ${value}`);
}

/** A counter read from the database: its value is a count of rows, which only an account's deletion lowers. */
function counter(lines: string[], name: string, help: string, samples: Array<[string, number]>): void {
  lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} counter`);
  for (const [labels, value] of samples) lines.push(`${name}${labels} ${value}`);
}

/** A histogram from cumulative bucket counts: one `_bucket` for each upper bound and `+Inf`, then `_sum` and `_count`. */
function histogram(lines: string[], name: string, help: string, bounds: readonly number[], buckets: number[], sum: number, count: number): void {
  lines.push(`# HELP ${name} ${help}`, `# TYPE ${name} histogram`);
  bounds.forEach((le, index) => lines.push(`${name}_bucket{le="${le}"} ${buckets[index]}`));
  lines.push(`${name}_bucket{le="+Inf"} ${count}`, `${name}_sum ${sum}`, `${name}_count ${count}`);
}

/**
 * The gauges in Prometheus text exposition format, or only `orbit_capacity_gauges_up 0` when they could not be read.
 * Nothing at all without a database (a module booted without one).
 */
export async function renderCapacityMetrics(db?: GaugeReader, sources: CapacitySources = capacitySourcesFrom(), now: () => number = Date.now): Promise<string> {
  if (!db) return '';
  const lines: string[] = [];
  const up = 'Whether the capacity gauges could be read from the database, as of the read this scrape was answered from.';
  let gauges: CapacityGauges;
  try {
    gauges = await cachedCapacityGauges(db, sources, now);
  } catch (error) {
    log.warn(`capacity gauges could not be read: ${error instanceof Error ? error.message : error}`);
    gauge(lines, 'orbit_capacity_gauges_up', up, [['', 0]]);
    return `${lines.join('\n')}\n`;
  }
  gauge(lines, 'orbit_capacity_gauges_up', up, [['', 1]]);
  const { pool, sandboxes, store, drive } = gauges;
  if (pool) {
    const hasLimit = (resource: PoolResource) => pool.limit[resource] < POOL_NO_LIMIT[resource];
    gauge(lines, 'orbit_managed_runner_pools', 'Managed runner capacity pools read: one, or one for each Docker channel host.', [['', pool.pools]]);
    gauge(
      lines,
      'orbit_managed_runner_pool_limit',
      'The managed runner compute budget, summed over the pools: cpu in cores, memory and ephemeral_storage in bytes, the rest counts.',
      POOL_RESOURCES.filter(hasLimit).map((resource) => [`{resource="${resource}"}`, pool.limit[resource]]),
    );
    gauge(
      lines,
      'orbit_managed_runner_pool_reserved',
      'What managed runners have reserved of the compute budget, in the units of orbit_managed_runner_pool_limit.',
      POOL_RESOURCES.map((resource) => [`{resource="${resource}"}`, pool.reserved[resource]]),
    );
    const storageLimited = pool.storage.usableBytes < NO_LIMIT_AMOUNT;
    gauge(
      lines,
      'orbit_managed_runner_pool_fullest_ratio',
      'Reserved over limit in the fullest single pool; storage is reserved bytes over usable less headroom.',
      POOL_RATIO_RESOURCES.filter((resource) => (resource === 'storage' ? storageLimited : hasLimit(resource))).map((resource) => [`{resource="${resource}"}`, pool.fullestRatio[resource]]),
    );
    gauge(lines, 'orbit_managed_runner_storage_usable_bytes', "The runner storage pool's safe usable bytes, summed over the pools.", storageLimited ? [['', pool.storage.usableBytes]] : []);
    gauge(lines, 'orbit_managed_runner_storage_headroom_bytes', 'Bytes of the runner storage pool kept free: admission stops at usable less headroom.', storageLimited ? [['', pool.storage.headroomBytes]] : []);
    gauge(lines, 'orbit_managed_runner_storage_reserved_bytes', "Bytes reserved for managed runners' data volumes, asleep or not.", [['', pool.storage.reservedBytes]]);
    gauge(lines, 'orbit_managed_runner_storage_volumes', 'Managed runner data volumes holding a share of the storage pool.', [['', pool.storage.volumes]]);
  }
  if (sandboxes) {
    gauge(
      lines,
      'orbit_sandboxes',
      'Orbit Cloud sandboxes by state; other is a state this build does not know.',
      SANDBOX_STATES.map((state) => [`{state="${state}"}`, sandboxes.states[state]]),
    );
    gauge(
      lines,
      'orbit_sandbox_reserved',
      'What all sandboxes hold together: cpu in cores, memory, ephemeral_storage and disk in bytes, pods and attachments counts. The compute of a sandbox queued for room is left out.',
      SANDBOX_RESOURCES.map((resource) => [`{resource="${resource}"}`, sandboxes.reserved[resource]]),
    );
    gauge(
      lines,
      'orbit_sandbox_account_limit',
      'The most sandboxes one account may keep (running and stopped together).',
      [['{kind="kept"}', SANDBOX_KEPT_CAP]],
    );
    gauge(
      lines,
      'orbit_sandbox_accounts_at_limit',
      'Accounts at their limit of kept sandboxes.',
      SANDBOX_LIMIT_KINDS.map((kind) => [`{kind="${kind}"}`, sandboxes.accountsAtLimit[kind]]),
    );
    gauge(
      lines,
      'orbit_sandbox_recycled_youngest_age_seconds',
      'Of the stopped sandboxes deleted to make room in the last 24 hours, how long the most recently stopped one had been stopped; no sample with none.',
      sandboxes.recycledYoungestAgeSeconds === null ? [] : [['', sandboxes.recycledYoungestAgeSeconds]],
    );
    const { queue } = sandboxes;
    gauge(
      lines,
      'orbit_sandbox_queue_length',
      'Sandboxes queued for room on Orbit Cloud now: creates and wakes, by why they wait: quota, scheduler, or behind an earlier request.',
      SANDBOX_QUEUE_KINDS.flatMap((kind) => SANDBOX_QUEUE_CAUSES.map((cause): [string, number] => [`{kind="${kind}",cause="${cause}"}`, queue.length[kind][cause]])),
    );
    gauge(lines, 'orbit_sandbox_queue_oldest_wait_seconds', 'How long ago the earliest queued request was asked for; 0 with none queued.', [['', queue.oldestWaitSeconds]]);
    gauge(
      lines,
      'orbit_sandbox_queue_requested',
      'What the queued sandboxes ask for together: cpu in cores, memory in bytes.',
      SANDBOX_QUEUE_RESOURCES.map((resource) => [`{resource="${resource}"}`, queue.requested[resource]]),
    );
    histogram(
      lines,
      'orbit_sandbox_queue_wait_seconds',
      'How long a queued request waited before its sandbox ran, over the requests that left the queue started.',
      SANDBOX_QUEUE_WAIT_BUCKETS,
      queue.wait.buckets,
      queue.wait.sumSeconds,
      queue.wait.count,
    );
    counter(
      lines,
      'orbit_sandbox_queue_ended_total',
      'Requests that left the queue, by how: started, cancelled by a stop or a delete, or cannot_fit; timed_out only before the queue lost its limit.',
      SANDBOX_QUEUE_OUTCOMES.map((outcome) => [`{outcome="${outcome}"}`, queue.ended[outcome]]),
    );
  }
  if (store) {
    gauge(lines, 'orbit_drive_store_quota_bytes', 'The configured capacity of the S3 store that keeps files and Drive (ORBIT_DRIVE_STORE_QUOTA_BYTES).', [['', store.quotaBytes]]);
    gauge(lines, 'orbit_drive_store_used_bytes', 'Bytes Orbit keeps in the S3 store.', [['', store.usedBytes]]);
  }
  gauge(
    lines,
    'orbit_drive_accounts_at_quota',
    'Accounts whose Drive is at or above this percent of the quota that applies to them; the 80 count includes the 100 one.',
    [['{percent="80"}', drive.accountsAt80], ['{percent="100"}', drive.accountsAt100]],
  );
  gauge(
    lines,
    'orbit_drive_account_max_usage_ratio',
    'The highest Drive usage over quota of any account; 0 with no account under a quota.',
    [['', drive.maxUsageRatio]],
  );
  return `${lines.join('\n')}\n`;
}
