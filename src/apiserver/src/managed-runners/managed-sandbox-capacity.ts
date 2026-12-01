import { ConflictException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type ManagedSandbox } from '@prisma/client';

import { loggedRetry, withTransactionRetry, type TransactionRunner } from '../common/transaction-retry';
import {
  quantityUnits,
  readCapacityPool,
  releaseCapacity,
  reserveCapacity,
  shortDimensions,
  syncCapacityPool,
  type CapacityBudget,
  type CapacityDimension,
  type ComputeAmounts,
  type StorageAmounts,
} from './managed-runner-capacity';
import type { ManagedRunnerProfile } from './managed-runner-profile';

/**
 * Orbit Cloud sandbox capacity (docs/sandbox-design.md §5): the sandboxes' share of the environment, what each
 * sandbox holds of it, and the per-account caps.
 *
 * The share is a row of the same table as the runners' (`managed_runner_capacity`), keyed by the sandbox
 * namespace, with every dimension the pool counts but active users, and the Ceph bytes of all kept sandboxes as
 * its storage. It is taken and given back by the runners' conditional UPDATEs (managed-runner-capacity.ts).
 *
 * A sandbox records its own share in its `reserved_*` columns, in two halves:
 *   compute (CPU, memory, ephemeral, one Pod, one attachment): taken on create and on wake, given back in the
 *   transaction that marks it STOPPED or FAILED;
 *   disk (its volume's Ceph bytes): taken on create, given back in the transaction that purges it, or that deletes
 *   the volume of a sandbox that failed before it first ran.
 * So a row holding compute is a running sandbox and a row holding disk is a kept one: the caps count those columns.
 *
 * Every create, wake, stop and delete of one account runs in `inSandboxAccount`, which takes a transaction advisory
 * lock on the account first. That order (account, then the sandbox row, then the pool row) is the only one.
 */

/** At most this many sandboxes of one account hold compute at once. */
export const SANDBOX_RUNNING_CAP = 2;
/** At most this many sandboxes of one account hold a volume: running and stopped together. */
export const SANDBOX_KEPT_CAP = 5;

/** What one sandbox is made with, in the units its row keeps. */
export interface SandboxSize {
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
}

/** §4.2 gives the disk's default and ceiling; the design names no CPU or memory figure, so these two are chosen here. */
export const SANDBOX_SIZE_DEFAULTS: Readonly<SandboxSize> = Object.freeze({ cpuMillis: 1000, memoryMiB: 4096, diskGiB: 10 });
export const SANDBOX_SIZE_CEILINGS: Readonly<SandboxSize> = Object.freeze({ cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20 });

/** The ephemeral storage a sandbox Pod requests for its base root (§4.3). */
export const SANDBOX_EPHEMERAL_MIB = 1024;

/**
 * A sandbox Pod's CPU limit, as a multiple of the CPU it reserves. The Pod requests exactly its reservation of every
 * dimension, which is all the pool and the namespace's ResourceQuota count; the CPU limit above it only caps a burst,
 * and is what keeps the Pod out of the Guaranteed class (managed-sandbox-pods.ts, `rowResources`).
 */
export const SANDBOX_CPU_LIMIT_FACTOR = 2;

const logger = new Logger('Sandboxes');

const MIB = 2 ** 20;
const GIB = 2 ** 30;

/** pg_advisory_xact_lock namespace for the per-account sandbox serializer. */
export const SANDBOX_LOCK_NAMESPACE = 4002020;

export const SANDBOX_RUNNING_LIMIT = 'SANDBOX_RUNNING_LIMIT';
export const SANDBOX_KEPT_LIMIT = 'SANDBOX_KEPT_LIMIT';
export const SANDBOX_SIZE_OVER_CEILING = 'SANDBOX_SIZE_OVER_CEILING';
export const SANDBOX_NO_CAPACITY = 'SANDBOX_NO_CAPACITY';
export const SANDBOX_NOT_WAKEABLE = 'SANDBOX_NOT_WAKEABLE';

/** One sandbox a cap refusal lists. */
export interface ListedSandbox {
  id: string;
  imageRef: string;
  state: ManagedSandbox['state'];
  /** When its storage is deleted; null while it has not stopped. */
  purgeAt: string | null;
}

/** The budget the sandbox profile states, as pool totals. Sandboxes count no active users and keep no headroom. */
export function sandboxCapacityBudget(profile: Pick<ManagedRunnerProfile, 'sandbox'>): CapacityBudget {
  const { budget } = profile.sandbox!;
  const units = (quantity: string, scale: 'unit' | 'milli' = 'unit') => {
    const value = quantityUnits(quantity, scale);
    if (value === null) throw new Error(`not a countable quantity: ${JSON.stringify(quantity)}`);
    return value;
  };
  return {
    cpuMillis: units(budget.cpu, 'milli'),
    memoryBytes: units(budget.memory),
    ephemeralBytes: units(budget.ephemeralStorage),
    pods: budget.pods,
    attachments: budget.attachments,
    activeUsers: 0,
    storageUsableBytes: units(budget.storage),
    storageHeadroomBytes: 0,
  };
}

/** The sandbox pool row of this profile, created on first use and brought to its totals: its id. */
export async function sandboxPool(db: Prisma.TransactionClient, profile: Pick<ManagedRunnerProfile, 'clusterKey' | 'sandbox'>): Promise<string> {
  const location = { clusterKey: profile.clusterKey, namespace: profile.sandbox!.context.namespace };
  return (await syncCapacityPool(db, location, sandboxCapacityBudget(profile))).id;
}

/** Run `work` as the only create, wake, stop or delete of this account's sandboxes. */
export async function inSandboxAccount<T>(
  prisma: TransactionRunner<Prisma.TransactionClient>,
  accountId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return withTransactionRetry(
    prisma,
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SANDBOX_LOCK_NAMESPACE}::int, hashtext(${accountId}))`;
      return work(tx);
    },
    loggedRetry(logger, 'sandboxes.account'),
  );
}

/** What a sandbox of this size holds while it has compute. */
function computeOfSize(size: Pick<SandboxSize, 'cpuMillis' | 'memoryMiB'>) {
  return {
    reservedCpu: size.cpuMillis,
    reservedMemoryMiB: size.memoryMiB,
    reservedEphemeralMiB: SANDBOX_EPHEMERAL_MIB,
    reservedPods: 1,
    reservedAttachments: 1,
  };
}

const NO_COMPUTE = { reservedCpu: 0, reservedMemoryMiB: 0, reservedEphemeralMiB: 0, reservedPods: 0, reservedAttachments: 0 };

function poolCompute(held: ReturnType<typeof computeOfSize>): ComputeAmounts {
  return {
    cpuMillis: held.reservedCpu,
    memoryBytes: held.reservedMemoryMiB * MIB,
    ephemeralBytes: held.reservedEphemeralMiB * MIB,
    pods: held.reservedPods,
    attachments: held.reservedAttachments,
    activeUsers: 0,
  };
}

function poolDisk(diskGiB: number): StorageAmounts {
  return { durableBytes: diskGiB * GIB };
}

/** Refused, with §5's reason and, for a cap, the sandboxes holding it. Nothing was reserved or written. */
function refuse(code: string, message: string, more: Record<string, unknown> = {}): never {
  throw new ConflictException({ code, message, ...more });
}

async function listHolding(tx: Prisma.TransactionClient, where: Prisma.ManagedSandboxWhereInput): Promise<ListedSandbox[]> {
  const rows = await tx.managedSandbox.findMany({
    where,
    orderBy: [{ purgeAt: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, imageRef: true, state: true, purgeAt: true },
  });
  return rows.map((r) => ({ id: r.id, imageRef: r.imageRef, state: r.state, purgeAt: r.purgeAt?.toISOString() ?? null }));
}

async function refuseAtRunningCap(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  const running = await listHolding(tx, { accountId, reservedPods: { gt: 0 } });
  if (running.length < SANDBOX_RUNNING_CAP) return;
  refuse(
    SANDBOX_RUNNING_LIMIT,
    `An account runs at most ${SANDBOX_RUNNING_CAP} sandboxes at once, and ${running.length} are running. Stop one first.`,
    { sandboxes: running },
  );
}

const SHORT_NAMES: Record<CapacityDimension, string> = {
  cpu: 'CPU',
  memory: 'memory',
  ephemeralStorage: 'temporary storage',
  pods: 'Pods',
  attachments: 'volume attachments',
  activeUsers: 'active users',
  storage: 'storage space',
};

/** Take both halves from the pool, or refuse naming what is short: a sandbox that does not fit is not queued. */
async function takeFromPool(tx: Prisma.TransactionClient, poolId: string, compute: ComputeAmounts, disk: StorageAmounts | null): Promise<void> {
  if (await reserveCapacity(tx, poolId, compute, disk)) return;
  const pool = await readCapacityPool(tx, poolId);
  const short = pool ? shortDimensions(pool, compute, disk) : [];
  const what = short.length ? ` (${short.map((d) => SHORT_NAMES[d]).join(', ')})` : '';
  refuse(SANDBOX_NO_CAPACITY, `Orbit Cloud has no room for this sandbox right now${what}. Nothing was stopped to make room.`, { short });
}

function checkCeilings(size: SandboxSize): void {
  const dimensions = [
    ['cpuMillis', 'CPU', 'millicores'],
    ['memoryMiB', 'memory', 'MiB'],
    ['diskGiB', 'disk', 'GiB'],
  ] as const;
  for (const [key, name, unit] of dimensions) {
    const asked = size[key];
    if (Number.isInteger(asked) && asked >= 1 && asked <= SANDBOX_SIZE_CEILINGS[key]) continue;
    refuse(
      SANDBOX_SIZE_OVER_CEILING,
      `A sandbox's ${name} is a whole number of ${unit} from 1 to ${SANDBOX_SIZE_CEILINGS[key]}; ${asked} was asked for.`,
      { dimension: key, ceiling: SANDBOX_SIZE_CEILINGS[key] },
    );
  }
}

/** The row's columns a create is given; its size, reservation and state are decided here. */
export type NewSandbox = Pick<
  Prisma.ManagedSandboxUncheckedCreateInput,
  | 'id' | 'accountId' | 'createdBySessionId' | 'runsForSessionId' | 'createdByRunnerId' | 'deploymentId' | 'imageRef' | 'pvcName' | 'stateDeadlineAt'
  | 'seedRequested' | 'ttlMinutes'
> & Partial<SandboxSize>;

/**
 * Admit a new sandbox: refuse one over a ceiling, a third running or a sixth kept, or one the pool has no room for;
 * otherwise write its row, RESOLVING, holding compute and disk. `poolId` is `sandboxPool`'s.
 */
export async function createSandbox(prisma: TransactionRunner<Prisma.TransactionClient>, poolId: string, input: NewSandbox): Promise<ManagedSandbox> {
  const { cpuMillis, memoryMiB, diskGiB, ...row } = input;
  const size: SandboxSize = {
    cpuMillis: cpuMillis ?? SANDBOX_SIZE_DEFAULTS.cpuMillis,
    memoryMiB: memoryMiB ?? SANDBOX_SIZE_DEFAULTS.memoryMiB,
    diskGiB: diskGiB ?? SANDBOX_SIZE_DEFAULTS.diskGiB,
  };
  return inSandboxAccount(prisma, row.accountId, async (tx) => {
    checkCeilings(size);
    await refuseAtRunningCap(tx, row.accountId);
    // One that failed before it first ran is never kept (§6), even while its volume is still being deleted.
    const kept = await listHolding(tx, { accountId: row.accountId, reservedDiskGiB: { gt: 0 }, NOT: { state: 'FAILED', hasRun: false } });
    if (kept.length >= SANDBOX_KEPT_CAP) {
      // Only a stopped one (STOPPED, or failed after it had run) is the account's to give up at once.
      const stopped = kept.filter((s) => s.state === 'STOPPED' || s.state === 'FAILED');
      refuse(
        SANDBOX_KEPT_LIMIT,
        `An account keeps at most ${SANDBOX_KEPT_CAP} sandboxes, running and stopped, and ${kept.length} are kept. Delete a stopped one first.`,
        { sandboxes: stopped },
      );
    }
    const compute = computeOfSize(size);
    await takeFromPool(tx, poolId, poolCompute(compute), poolDisk(size.diskGiB));
    return tx.managedSandbox.create({
      data: { ...row, cpu: size.cpuMillis, memoryMiB: size.memoryMiB, diskGiB: size.diskGiB, ...compute, reservedDiskGiB: size.diskGiB },
    });
  });
}

/** A wake: whose sandbox, for which session (null: the owner's, S17), until when, and what the new run may hold. */
export interface SandboxWake {
  accountId: string;
  sandboxId: string;
  runsForSessionId: string | null;
  stateDeadlineAt: Date;
  /** A new size for the run, within the ceilings, as `sandbox_wake`'s `cpu` and `memoryGiB` ask; absent: as it was. */
  cpuMillis?: number;
  memoryMiB?: number;
  /** The new run's TTL (§6); absent: the column's default. */
  ttlMinutes?: number;
}

/**
 * Admit a wake: a kept sandbox that holds no compute (STOPPED, or FAILED after it had run) takes compute again and
 * is WAKING, running for the waking session or for none (S17). Its disk it already holds. It may come back with
 * more or less CPU and memory than it had, within the ceilings: a sandbox that ran out of memory comes back larger
 * with its 30-day state, and the compute reserved is the new size's, before any Pod is made for it.
 */
export async function wakeSandbox(
  prisma: TransactionRunner<Prisma.TransactionClient>,
  poolId: string,
  wake: SandboxWake,
): Promise<ManagedSandbox> {
  return inSandboxAccount(prisma, wake.accountId, async (tx) => {
    const found = await tx.managedSandbox.findFirst({ where: { id: wake.sandboxId, accountId: wake.accountId } });
    if (!found) throw new NotFoundException('sandbox not found');
    if (found.state === 'PURGED' && found.purgedAt) {
      refuse(SANDBOX_NOT_WAKEABLE, `This sandbox was deleted on ${found.purgedAt.toISOString().slice(0, 10)}.`, { state: found.state });
    }
    const wakeable = found.reservedDiskGiB > 0 && found.hasRun && (found.state === 'STOPPED' || found.state === 'FAILED');
    if (!wakeable) refuse(SANDBOX_NOT_WAKEABLE, 'This sandbox cannot be woken: only a stopped one can.', { state: found.state });
    const size = { cpuMillis: wake.cpuMillis ?? found.cpu, memoryMiB: wake.memoryMiB ?? found.memoryMiB, diskGiB: found.diskGiB };
    checkCeilings(size);
    await refuseAtRunningCap(tx, wake.accountId);
    const compute = computeOfSize(size);
    await takeFromPool(tx, poolId, poolCompute(compute), null);
    return tx.managedSandbox.update({
      where: { id: found.id },
      data: {
        ...compute,
        cpu: size.cpuMillis,
        memoryMiB: size.memoryMiB,
        state: 'WAKING',
        stateDeadlineAt: wake.stateDeadlineAt,
        runsForSessionId: wake.runsForSessionId,
        ...(wake.ttlMinutes === undefined ? {} : { ttlMinutes: wake.ttlMinutes }),
        // A wake runs what the volume holds: it never seeds (§7.1), so no earlier seed's outcome stands for it.
        seedRequested: false,
        seedFailure: null,
        stopReason: null,
        failure: null,
        stoppedAt: null,
        purgeAt: null,
      },
    });
  });
}

/**
 * Give back a sandbox's compute, in the transaction (`inSandboxAccount`'s) that marked it STOPPED, FAILED or PURGED.
 * True when it was given back now; false, with nothing changed, when it holds none or is in another state, so a
 * second release of the same compute does nothing.
 */
export async function releaseSandboxCompute(tx: Prisma.TransactionClient, poolId: string, sandboxId: string): Promise<boolean> {
  const held = await tx.managedSandbox.findFirst({
    where: { id: sandboxId, reservedPods: { gt: 0 }, state: { in: ['STOPPED', 'FAILED', 'PURGED'] } },
  });
  if (!held) return false;
  // Compare-and-set on what was read: of two releases at once, one matches the row.
  const { count } = await tx.managedSandbox.updateMany({ where: { id: sandboxId, reservedPods: held.reservedPods }, data: NO_COMPUTE });
  if (count === 0) return false;
  await releaseCapacity(tx, poolId, poolCompute(held), null);
  return true;
}

/**
 * Give back a sandbox's Ceph bytes, in the transaction (`inSandboxAccount`'s) that purges it, or that deletes the
 * volume of one that FAILED before it first ran. A sandbox that has run and stopped or failed keeps them. True when
 * given back now; false, with nothing changed, otherwise.
 */
export async function releaseSandboxDisk(tx: Prisma.TransactionClient, poolId: string, sandboxId: string): Promise<boolean> {
  const held = await tx.managedSandbox.findFirst({
    where: { id: sandboxId, reservedDiskGiB: { gt: 0 }, OR: [{ state: 'PURGED' }, { state: 'FAILED', hasRun: false }] },
  });
  if (!held) return false;
  const { count } = await tx.managedSandbox.updateMany({ where: { id: sandboxId, reservedDiskGiB: held.reservedDiskGiB }, data: { reservedDiskGiB: 0 } });
  if (count === 0) return false;
  await releaseCapacity(tx, poolId, null, poolDisk(held.reservedDiskGiB));
  return true;
}
