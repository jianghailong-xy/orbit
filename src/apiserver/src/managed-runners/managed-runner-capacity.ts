import { Prisma, type ManagedRunner } from '@prisma/client';

import type { ManagedRunnerProfile } from './managed-runner-profile';
import type { ManagedRunnerSizeAmounts } from './managed-runner-size';

/**
 * Capacity admission (docs/managed-runner-design.md, "Resource admission model supply and
 * isolation"): the fixed budget of the one environment a profile names, and the share of it each
 * managed runner holds, both persisted in PostgreSQL and changed only together.
 *
 * The budget is `managed_runner_capacity`, one row per cluster key and namespace (migration 0413):
 * what the test owner says the environment may admit — CPU and memory requests, ephemeral storage,
 * Pod and volume-attach slots, managed users active at once, and the storage pool's safe usable
 * bytes less the headroom kept free — and how much of each is reserved now. A mapping's share is its
 * `reservation`: storage (its data volume's bytes, held from before the PVC is created for as long as
 * the volume exists, asleep or not) and compute (everything else, held from before its Pod is
 * created until its instance is proven stopped).
 *
 * A reservation is a conditional UPDATE of the budget row — every dimension's `reserved + need <=
 * total` in its WHERE — in the transaction that records the share on the mapping by compare-and-set:
 * two admissions racing for the last slot are serialized on the budget row, and the second finds it
 * spent. A release subtracts exactly what the mapping recorded, in the transaction that clears it.
 * Nothing here sums observed usage, and a runner's `maxConcurrent` (its session slots) is not
 * capacity of any kind.
 */

/** What one managed runner holds while it has compute: one Pod's requests, one attach slot, one user. */
export interface ComputeAmounts {
  cpuMillis: number;
  memoryBytes: number;
  ephemeralBytes: number;
  pods: number;
  attachments: number;
  kvmSlots?: number;
  activeUsers: number;
}

/** What one managed runner holds while its data volume exists. */
export interface StorageAmounts {
  durableBytes: number;
}

/** A mapping's recorded share (`managed_runner.reservation`). */
export interface ManagedRunnerReservation {
  version: 1;
  /** The budget row the share was taken from. */
  pool: string;
  /** `grownAt`: when a resize last grew it (`growStorageShare`); absent while it is the size it was taken at. */
  storage: (StorageAmounts & { reservedAt: string; grownAt?: string }) | null;
  /** `size`: the Cloud Runner size the share was taken for, and its instance is built at — the mapping's own
   *  (managed-runner-size.ts `ownSize`), or null for the profile's; absent from a share taken before sizes, which was
   *  the profile's. */
  compute: (ComputeAmounts & { reservedAt: string; generation: number; size?: ManagedRunnerSizeAmounts | null; vmShape?: boolean; shapeExtra?: ComputeAmounts }) | null;
}

/** The dimensions a refusal names, in the order a reason lists them. */
export const CAPACITY_DIMENSIONS = ['cpu', 'memory', 'ephemeralStorage', 'pods', 'attachments', 'activeUsers', 'kvmSlots', 'storage'] as const;
export type CapacityDimension = (typeof CAPACITY_DIMENSIONS)[number];

const DECIMAL = /^([0-9]+)(?:\.([0-9]+))?(m|k|M|G|T|P|E|Ki|Mi|Gi|Ti|Pi|Ei)?$/;
const SUFFIX: Record<string, bigint> = {
  '': 1n,
  k: 10n ** 3n,
  M: 10n ** 6n,
  G: 10n ** 9n,
  T: 10n ** 12n,
  P: 10n ** 15n,
  E: 10n ** 18n,
  Ki: 2n ** 10n,
  Mi: 2n ** 20n,
  Gi: 2n ** 30n,
  Ti: 2n ** 40n,
  Pi: 2n ** 50n,
  Ei: 2n ** 60n,
};

/**
 * A Kubernetes quantity in whole base units — or thousandths of one with `milli` (CPU) — rounded up,
 * as the API server rounds a request. Null for anything that is not a plain decimal quantity, or a
 * value too large to count exactly.
 */
export function quantityUnits(quantity: string, scale: 'unit' | 'milli' = 'unit'): number | null {
  const ratio = quantityRatio(quantity, scale);
  if (!ratio) return null;
  const units = (ratio.numerator + ratio.denominator - 1n) / ratio.denominator;
  return units <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(units) : null;
}

/**
 * As quantityUnits, but `fraction` for a quantity that is not a whole number of units: an amount a person entered,
 * which is refused rather than rounded.
 */
export function wholeQuantityUnits(quantity: string, scale: 'unit' | 'milli' = 'unit'): number | 'fraction' | null {
  const ratio = quantityRatio(quantity, scale);
  if (!ratio) return null;
  if (ratio.numerator % ratio.denominator !== 0n) return 'fraction';
  const units = ratio.numerator / ratio.denominator;
  return units <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(units) : null;
}

/** A plain decimal quantity as the exact ratio of units it is; null for anything else. */
function quantityRatio(quantity: string, scale: 'unit' | 'milli'): { numerator: bigint; denominator: bigint } | null {
  const match = DECIMAL.exec(quantity);
  if (!match) return null;
  const [, whole, fraction = '', suffix = ''] = match;
  let numerator = BigInt(whole + fraction) * (scale === 'milli' ? 1000n : 1n);
  let denominator = 10n ** BigInt(fraction.length);
  if (suffix === 'm') denominator *= 1000n;
  else numerator *= SUFFIX[suffix];
  return { numerator, denominator };
}

/** Units a profile field must convert to; the profile validator has already checked the shape. */
function units(quantity: string, scale: 'unit' | 'milli' = 'unit'): number {
  const value = quantityUnits(quantity, scale);
  if (value === null) throw new Error(`not a countable quantity: ${JSON.stringify(quantity)}`);
  return value;
}

/**
 * One managed runner's compute share, from the profile's Pod template: the larger of the runner and
 * the init container's requests (a Pod's init containers run before its containers, so the scheduler
 * reserves the larger of the two), `runner.tmpSizeLimit` as its ephemeral storage (a reservation: its /tmp is a
 * directory of its data volume, counted in its storage share), one Pod, one volume attachment and one active user.
 */
export const VM_SCRATCH_BYTES = 8 * 2 ** 30;

export function vmMemory(profile: Pick<ManagedRunnerProfile, 'runner'>): { guestBytes: number; podBytes: number } {
  const vm = profile.runner.vm;
  if (!vm?.enabled) throw new Error('VM runner profile is disabled');
  const guestBytes = units(profile.runner.resources.runner.limits.memory) + units(vm.guestMemoryExtra);
  return { guestBytes, podBytes: guestBytes + units(vm.podMemoryExtra) };
}

export function computeShare(profile: Pick<ManagedRunnerProfile, 'runner'>, vmShape = false): ComputeAmounts {
  const { runner, init } = profile.runner.resources;
  if (vmShape) return {
    cpuMillis: units(runner.requests.cpu, 'milli'),
    memoryBytes: vmMemory(profile).podBytes,
    ephemeralBytes: VM_SCRATCH_BYTES,
    pods: 1, attachments: 1, activeUsers: 1, kvmSlots: 1,
  };
  return {
    cpuMillis: Math.max(units(runner.requests.cpu, 'milli'), units(init.requests.cpu, 'milli')),
    memoryBytes: Math.max(units(runner.requests.memory), units(init.requests.memory)),
    ephemeralBytes: units(profile.runner.tmpSizeLimit),
    pods: 1,
    attachments: 1,
    activeUsers: 1,
  };
}

const GiB = 2 ** 30;

/**
 * One managed runner's storage share: its data volume's size for a runner of `cpuMillis` (the size it is built at,
 * managed-runner-size.ts `runnerVolumeBytes`; by default the profile's, its runner container's CPU limit):
 * `storage.diskGiBPerCore` GiB for each core, rounded up to a whole GiB, and never less than `storage.capacity`.
 */
export function storageShare(
  profile: Pick<ManagedRunnerProfile, 'storage' | 'runner'>,
  cpuMillis = units(profile.runner.resources.runner.limits.cpu, 'milli'),
): StorageAmounts {
  const perCore = Math.ceil((cpuMillis * profile.storage.diskGiBPerCore) / 1000) * GiB;
  return { durableBytes: Math.max(units(profile.storage.capacity), perCore) };
}

/** A volume's size as a claim asks for it: whole GiB as `<n>Gi`, any other size in bytes. */
export function storageQuantity(bytes: number): string {
  return bytes % GiB === 0 ? `${bytes / GiB}Gi` : String(bytes);
}

/** "256 GiB": a volume's size as a sentence says it. */
export function storageText(bytes: number): string {
  return bytes % GiB === 0 ? `${bytes / GiB} GiB` : `${(bytes / GiB).toFixed(1)} GiB`;
}

/** The environment's budget, from the profile. */
export interface CapacityBudget {
  cpuMillis: number;
  memoryBytes: number;
  ephemeralBytes: number;
  pods: number;
  attachments: number;
  kvmSlots?: number;
  activeUsers: number;
  storageUsableBytes: number;
  storageHeadroomBytes: number;
}

/**
 * The total of a dimension the profile sets no limit on: more than runners can add up to, so admission never finds it short.
 * The columns hold no null, and the release before reads this as any other total. Counts are int4 columns, hence their own.
 */
export const NO_LIMIT_AMOUNT = Number.MAX_SAFE_INTEGER;
export const NO_LIMIT_COUNT = 2 ** 31 - 1;

export function capacityBudget(profile: Pick<ManagedRunnerProfile, 'capacity'>): CapacityBudget {
  const { compute, storage, maxActiveUsers } = profile.capacity;
  return {
    cpuMillis: compute ? units(compute.cpu, 'milli') : NO_LIMIT_AMOUNT,
    memoryBytes: compute ? units(compute.memory) : NO_LIMIT_AMOUNT,
    ephemeralBytes: compute ? units(compute.ephemeralStorage) : NO_LIMIT_AMOUNT,
    pods: compute?.pods ?? NO_LIMIT_COUNT,
    attachments: compute?.attachments ?? NO_LIMIT_COUNT,
    ...(compute?.kvmSlots === undefined ? {} : { kvmSlots: compute.kvmSlots }),
    activeUsers: maxActiveUsers ?? NO_LIMIT_COUNT,
    storageUsableBytes: storage ? units(storage.usable) : NO_LIMIT_AMOUNT,
    storageHeadroomBytes: storage ? units(storage.headroom) : 0,
  };
}

/** The stored share, or none. Anything unreadable is treated as no share: nothing is subtracted for it. */
export function readReservation(value: unknown): ManagedRunnerReservation | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Partial<ManagedRunnerReservation>;
  if (r.version !== 1 || typeof r.pool !== 'string') return null;
  return { version: 1, pool: r.pool, storage: r.storage ?? null, compute: r.compute ?? null };
}

/** The budget row as stored. */
export interface CapacityPool {
  id: string;
  revision: number;
  budget: CapacityBudget;
  reserved: Omit<CapacityBudget, 'storageUsableBytes' | 'storageHeadroomBytes'> & { durableBytes: number };
}

interface PoolRow {
  id: string;
  revision: number;
  cpu_millis: bigint;
  memory_bytes: bigint;
  ephemeral_bytes: bigint;
  pods: number;
  attachments: number;
  kvm_slots: number;
  kvm_slots_reserved: number;
  active_users: number;
  storage_usable_bytes: bigint;
  storage_headroom_bytes: bigint;
  cpu_millis_reserved: bigint;
  memory_bytes_reserved: bigint;
  ephemeral_bytes_reserved: bigint;
  pods_reserved: number;
  attachments_reserved: number;
  active_users_reserved: number;
  durable_bytes_reserved: bigint;
}

const POOL_COLUMNS = Prisma.sql`id::text AS id, revision, cpu_millis, memory_bytes, ephemeral_bytes, pods, attachments, kvm_slots, active_users,
  storage_usable_bytes, storage_headroom_bytes, cpu_millis_reserved, memory_bytes_reserved, ephemeral_bytes_reserved,
  pods_reserved, attachments_reserved, kvm_slots_reserved, active_users_reserved, durable_bytes_reserved`;

function poolOf(row: PoolRow): CapacityPool {
  return {
    id: row.id,
    revision: row.revision,
    budget: {
      cpuMillis: Number(row.cpu_millis),
      memoryBytes: Number(row.memory_bytes),
      ephemeralBytes: Number(row.ephemeral_bytes),
      pods: row.pods,
      attachments: row.attachments,
      ...(row.kvm_slots ? { kvmSlots: row.kvm_slots } : {}),
      activeUsers: row.active_users,
      storageUsableBytes: Number(row.storage_usable_bytes),
      storageHeadroomBytes: Number(row.storage_headroom_bytes),
    },
    reserved: {
      cpuMillis: Number(row.cpu_millis_reserved),
      memoryBytes: Number(row.memory_bytes_reserved),
      ephemeralBytes: Number(row.ephemeral_bytes_reserved),
      pods: row.pods_reserved,
      attachments: row.attachments_reserved,
      ...(row.kvm_slots || row.kvm_slots_reserved ? { kvmSlots: row.kvm_slots_reserved } : {}),
      activeUsers: row.active_users_reserved,
      durableBytes: Number(row.durable_bytes_reserved),
    },
  };
}

/** The dimensions `pool` cannot give `compute` and `storage` now. Empty: it can. */
export function shortDimensions(pool: CapacityPool, compute: ComputeAmounts | null, storage: StorageAmounts | null): CapacityDimension[] {
  const short: CapacityDimension[] = [];
  const { budget, reserved } = pool;
  if (compute) {
    if (reserved.cpuMillis + compute.cpuMillis > budget.cpuMillis) short.push('cpu');
    if (reserved.memoryBytes + compute.memoryBytes > budget.memoryBytes) short.push('memory');
    if (reserved.ephemeralBytes + compute.ephemeralBytes > budget.ephemeralBytes) short.push('ephemeralStorage');
    if (reserved.pods + compute.pods > budget.pods) short.push('pods');
    if (reserved.attachments + compute.attachments > budget.attachments) short.push('attachments');
    if ((reserved.kvmSlots ?? 0) + (compute.kvmSlots ?? 0) > (budget.kvmSlots ?? 0) && compute.kvmSlots) short.push('kvmSlots');
    if (reserved.activeUsers + compute.activeUsers > budget.activeUsers) short.push('activeUsers');
  }
  if (storage && reserved.durableBytes + storage.durableBytes > budget.storageUsableBytes - budget.storageHeadroomBytes) {
    short.push('storage');
  }
  return short;
}

/** A client to run on: a transaction's, or the service itself for a statement of its own. */
type Db = Prisma.TransactionClient;

/**
 * The budget row of a backend's environment (its `location`), created on first use and brought to
 * the backend's totals when they differ (a restart with an edited profile). A change of totals moves
 * the revision, which is what tells intents waiting for capacity to look again. What is reserved is
 * never touched here, and totals below it simply admit nothing more until releases bring it under.
 */
export async function syncCapacityPool(
  client: Db,
  location: { clusterKey: string; namespace: string },
  b: CapacityBudget,
): Promise<CapacityPool> {
  const [row] = await client.$queryRaw<PoolRow[]>`
    INSERT INTO managed_runner_capacity AS c (
      id, cluster_key, namespace, cpu_millis, memory_bytes, ephemeral_bytes, pods, attachments, kvm_slots, active_users,
      storage_usable_bytes, storage_headroom_bytes, updated_at)
    VALUES (gen_random_uuid(), ${location.clusterKey}, ${location.namespace}, ${b.cpuMillis}, ${b.memoryBytes},
      ${b.ephemeralBytes}, ${b.pods}, ${b.attachments}, ${b.kvmSlots ?? 0}, ${b.activeUsers}, ${b.storageUsableBytes}, ${b.storageHeadroomBytes}, now())
    ON CONFLICT (cluster_key, namespace) DO UPDATE SET
      cpu_millis = EXCLUDED.cpu_millis, memory_bytes = EXCLUDED.memory_bytes, ephemeral_bytes = EXCLUDED.ephemeral_bytes,
      pods = EXCLUDED.pods, attachments = EXCLUDED.attachments, kvm_slots = EXCLUDED.kvm_slots, active_users = EXCLUDED.active_users,
      storage_usable_bytes = EXCLUDED.storage_usable_bytes, storage_headroom_bytes = EXCLUDED.storage_headroom_bytes,
      revision = c.revision + 1, updated_at = now()
    WHERE (c.cpu_millis, c.memory_bytes, c.ephemeral_bytes, c.pods, c.attachments, c.kvm_slots, c.active_users,
           c.storage_usable_bytes, c.storage_headroom_bytes)
      IS DISTINCT FROM (EXCLUDED.cpu_millis, EXCLUDED.memory_bytes, EXCLUDED.ephemeral_bytes, EXCLUDED.pods,
           EXCLUDED.attachments, EXCLUDED.kvm_slots, EXCLUDED.active_users, EXCLUDED.storage_usable_bytes, EXCLUDED.storage_headroom_bytes)
    RETURNING ${POOL_COLUMNS}`;
  if (row) return poolOf(row);
  // Unchanged totals: the conflict updated nothing and returned nothing.
  const [current] = await client.$queryRaw<PoolRow[]>`
    SELECT ${POOL_COLUMNS} FROM managed_runner_capacity
     WHERE cluster_key = ${location.clusterKey} AND namespace = ${location.namespace}`;
  return poolOf(current);
}

export async function readCapacityPool(client: Db, poolId: string): Promise<CapacityPool | null> {
  const [row] = await client.$queryRaw<PoolRow[]>`SELECT ${POOL_COLUMNS} FROM managed_runner_capacity WHERE id = ${poolId}::uuid`;
  return row ? poolOf(row) : null;
}

/**
 * Take `compute` and `storage` from the pool in one statement, only if every dimension still fits.
 * True when taken; false, with nothing changed, when any does not. Run inside the transaction that
 * records the share on the mapping.
 */
export async function reserveCapacity(db: Db, poolId: string, compute: ComputeAmounts | null, storage: StorageAmounts | null): Promise<boolean> {
  const c = compute ?? { cpuMillis: 0, memoryBytes: 0, ephemeralBytes: 0, pods: 0, attachments: 0, activeUsers: 0 };
  const s = storage?.durableBytes ?? 0;
  const taken = await db.$executeRaw`
    UPDATE managed_runner_capacity SET
      cpu_millis_reserved = cpu_millis_reserved + ${c.cpuMillis},
      memory_bytes_reserved = memory_bytes_reserved + ${c.memoryBytes},
      ephemeral_bytes_reserved = ephemeral_bytes_reserved + ${c.ephemeralBytes},
      pods_reserved = pods_reserved + ${c.pods},
      attachments_reserved = attachments_reserved + ${c.attachments},
      kvm_slots_reserved = kvm_slots_reserved + ${c.kvmSlots ?? 0},
      active_users_reserved = active_users_reserved + ${c.activeUsers},
      durable_bytes_reserved = durable_bytes_reserved + ${s},
      revision = revision + 1,
      updated_at = now()
    WHERE id = ${poolId}::uuid
      AND cpu_millis_reserved + ${c.cpuMillis} <= cpu_millis
      AND memory_bytes_reserved + ${c.memoryBytes} <= memory_bytes
      AND ephemeral_bytes_reserved + ${c.ephemeralBytes} <= ephemeral_bytes
      AND pods_reserved + ${c.pods} <= pods
      AND attachments_reserved + ${c.attachments} <= attachments
      AND (${c.kvmSlots ?? 0} = 0 OR kvm_slots_reserved + ${c.kvmSlots ?? 0} <= kvm_slots)
      AND active_users_reserved + ${c.activeUsers} <= active_users
      AND durable_bytes_reserved + ${s} <= storage_usable_bytes - storage_headroom_bytes`;
  return taken === 1;
}

/**
 * Give back exactly what a mapping recorded. The CHECKs on the reserved columns refuse a release
 * that would take any of them below zero, so a share can never be returned twice.
 */
export async function releaseCapacity(db: Db, poolId: string, compute: ComputeAmounts | null, storage: StorageAmounts | null): Promise<void> {
  if (!compute && !storage) return;
  const c = compute ?? { cpuMillis: 0, memoryBytes: 0, ephemeralBytes: 0, pods: 0, attachments: 0, activeUsers: 0 };
  const s = storage?.durableBytes ?? 0;
  const released = await db.$executeRaw`
    UPDATE managed_runner_capacity SET
      cpu_millis_reserved = cpu_millis_reserved - ${c.cpuMillis},
      memory_bytes_reserved = memory_bytes_reserved - ${c.memoryBytes},
      ephemeral_bytes_reserved = ephemeral_bytes_reserved - ${c.ephemeralBytes},
      pods_reserved = pods_reserved - ${c.pods},
      attachments_reserved = attachments_reserved - ${c.attachments},
      kvm_slots_reserved = kvm_slots_reserved - ${c.kvmSlots ?? 0},
      active_users_reserved = active_users_reserved - ${c.activeUsers},
      durable_bytes_reserved = durable_bytes_reserved - ${s},
      revision = revision + 1,
      updated_at = now()
    WHERE id = ${poolId}::uuid`;
  if (released !== 1) throw new Error(`capacity pool ${poolId} is gone; a reservation cannot be released into it`);
}

/**
 * A resize's growth of the volume (managed-runner-size-admin.controller.ts), in the transaction that records the new size:
 * a mapping holding a storage share smaller than `bytes`, the volume of its new size, takes the difference from the pool
 * the share came from, and its share is raised to `bytes`. The manager raises the volume itself before its next instance
 * mounts it (ManagedRunnerManager `volumeGrown`). Null, with nothing taken, when it holds no storage (its volume is made
 * at its size when it is first admitted) or holds as much or more: a volume never shrinks, so a smaller size keeps the
 * share and the volume it has. `refused`, with nothing taken, when the pool has no room for the difference.
 */
export async function growStorageShare(
  db: Db,
  reservation: ManagedRunnerReservation | null,
  bytes: number,
  at: Date,
): Promise<{ grown: ManagedRunnerReservation; from: number } | { refused: { from: number } } | null> {
  const held = reservation?.storage;
  if (!reservation || !held || held.durableBytes >= bytes) return null;
  const extra = { durableBytes: bytes - held.durableBytes };
  if (!(await reserveCapacity(db, reservation.pool, null, extra))) return { refused: { from: held.durableBytes } };
  return { grown: { ...reservation, storage: { ...held, durableBytes: bytes, grownAt: at.toISOString() } }, from: held.durableBytes };
}

/** The compute part of a stored share, as the amounts a release subtracts. */
export function computeOf(reservation: ManagedRunnerReservation | null): ComputeAmounts | null {
  const c = reservation?.compute;
  if (!c) return null;
  return { cpuMillis: c.cpuMillis, memoryBytes: c.memoryBytes, ephemeralBytes: c.ephemeralBytes, pods: c.pods, attachments: c.attachments, activeUsers: c.activeUsers, ...(c.kvmSlots ? { kvmSlots: c.kvmSlots } : {}) };
}

/**
 * While a selected shape waits for an idle restart, hold enough for either shape. The recorded shape
 * still describes the live generation. The ordinary stop releases this share before the next admission.
 */
export async function reserveShapeChange(
  db: Db, poolId: string, reservation: ManagedRunnerReservation | null, wanted: ComputeAmounts,
): Promise<{ reservation: ManagedRunnerReservation | null } | null> {
  const held = reservation?.compute;
  if (!held) {
    if (!(await reserveCapacity(db, poolId, wanted, null))) return null;
    await releaseCapacity(db, poolId, wanted, null);
    return { reservation };
  }
  const currentVm = held.vmShape ?? !!held.kvmSlots;
  // A change cancelled before the old instance drains gives its pending overhead back immediately.
  if (currentVm === !!wanted.kvmSlots && held.shapeExtra) {
    const { shapeExtra, vmShape, ...current } = held;
    await releaseCapacity(db, poolId, shapeExtra, null);
    return { reservation: {
      ...reservation!,
      compute: {
        ...current,
        cpuMillis: current.cpuMillis - shapeExtra.cpuMillis,
        memoryBytes: current.memoryBytes - shapeExtra.memoryBytes,
        ephemeralBytes: current.ephemeralBytes - shapeExtra.ephemeralBytes,
        kvmSlots: (current.kvmSlots ?? 0) - (shapeExtra.kvmSlots ?? 0),
      },
    } };
  }
  if (currentVm === !!wanted.kvmSlots) return { reservation };
  const extra: ComputeAmounts = {
    cpuMillis: Math.max(0, wanted.cpuMillis - held.cpuMillis),
    memoryBytes: Math.max(0, wanted.memoryBytes - held.memoryBytes),
    ephemeralBytes: Math.max(0, wanted.ephemeralBytes - held.ephemeralBytes),
    pods: 0, attachments: 0, activeUsers: 0,
    kvmSlots: Math.max(0, (wanted.kvmSlots ?? 0) - (held.kvmSlots ?? 0)),
  };
  if (Object.values(extra).some(v => v > 0) && !(await reserveCapacity(db, poolId, extra, null))) return null;
  return { reservation: {
    ...reservation!,
    compute: {
      ...held,
      vmShape: currentVm,
      shapeExtra: extra,
      cpuMillis: held.cpuMillis + extra.cpuMillis,
      memoryBytes: held.memoryBytes + extra.memoryBytes,
      ephemeralBytes: held.ephemeralBytes + extra.ephemeralBytes,
      kvmSlots: (held.kvmSlots ?? 0) + (extra.kvmSlots ?? 0),
    },
  } };
}

/** Whether a mapping holds a compute share. */
export function holdsCompute(mapping: Pick<ManagedRunner, 'reservation'>): boolean {
  return !!readReservation(mapping.reservation)?.compute;
}

/**
 * A client-safe sentence for what was short (nothing named: another admission took the room first). `size`, the
 * runner's own size as said ("4 cores / 8 GiB"), is named when it has one; `tooLarge`, that size is more than the
 * environment holds with nothing else running, so only a smaller size or more room lets it start.
 */
export function capacityShortMessage(short: readonly CapacityDimension[], size?: string, tooLarge = false): string {
  if (size && tooLarge) {
    return `This runner's size (${size}) is more than the managed environment can hold even with nothing else running, so it is queued and cannot start at this size. `
      + 'It starts once an administrator gives it a smaller size or an operator adds room; nothing was removed or resized to make room.';
  }
  if (size) {
    const what = short.length ? ` (short of ${shortNames(short)})` : '';
    return `The managed environment has no room for this runner's size (${size}) right now${what}, so it is queued. It starts by itself when room frees up; nothing was removed or resized to make room.`;
  }
  if (short.length === 0) {
    return 'The managed environment had no room for this runner when it was admitted. It starts by itself when room frees up; nothing was removed or resized to make room.';
  }
  return `The managed environment has no room for this runner right now (${shortNames(short)}). It starts by itself when room frees up; nothing was removed or resized to make room.`;
}

const DIMENSION_NAMES: Record<CapacityDimension, string> = {
  cpu: 'CPU',
  memory: 'memory',
  ephemeralStorage: 'temporary storage',
  pods: 'runner slots',
  attachments: 'volume attachments',
  activeUsers: 'active managed users',
  kvmSlots: 'KVM slots',
  storage: 'storage pool space',
};

function shortNames(short: readonly CapacityDimension[]): string {
  return short.map((d) => DIMENSION_NAMES[d]).join(', ');
}

/** Whether `compute` alone is more CPU or memory than the pool's whole budget: it cannot be admitted until that changes. */
export function exceedsBudget(pool: CapacityPool, compute: ComputeAmounts | null): boolean {
  return !!compute && (compute.cpuMillis > pool.budget.cpuMillis || compute.memoryBytes > pool.budget.memoryBytes || (compute.kvmSlots ?? 0) > (pool.budget.kvmSlots ?? 0));
}
