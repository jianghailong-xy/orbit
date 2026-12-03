import { ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type ManagedSandbox } from '@prisma/client';
import { PERSONAL_SETTINGS, settingLink } from '@orbit/shared';

import { loggedRetry, withTransactionRetry, type TransactionRunner } from '../common/transaction-retry';
import { recordSandboxEvent } from './sandbox-history';
import { sandboxSizes, SANDBOX_CPU_LIMIT_FACTOR, SANDBOX_EPHEMERAL_MIB, SANDBOX_SIZE_CEILINGS, SANDBOX_SIZE_DEFAULTS, type SandboxSize, type SandboxSizes } from './sandbox-sizes';

/**
 * Orbit Cloud sandbox admission (docs/sandbox-design.md §5): what each sandbox holds, and the per-account caps.
 *
 * Orbit keeps no total for the sandboxes. How much CPU, memory, storage, Pods and volumes all of them may hold
 * together is the namespace's ResourceQuota `sandbox-budget`, which the cluster operator sets and Orbit neither
 * writes nor reads; a Pod or a volume it refuses ends a create, or a wake, as SANDBOX_NO_CAPACITY
 * (sandbox-lifecycle.ts). What one namespace's quota cannot say lives here: the caps per account and the size of
 * each sandbox, under its ceilings.
 *
 * A sandbox records what it holds in its `reserved_*` columns, in two halves:
 *   compute (CPU, memory, ephemeral, one Pod, one attachment): taken on create and on wake, given back in the
 *   transaction that marks it STOPPED or FAILED;
 *   disk (its volume's size): taken on create, given back in the transaction that purges it, or that deletes the
 *   volume of a sandbox that failed before it first ran.
 * So a row holding compute is a running sandbox and a row holding disk is a kept one: the caps count those columns,
 * and a sandbox's Pods are sized from them (managed-sandbox-pods.ts).
 *
 * Every create, wake, stop and delete of one account runs in `inSandboxAccount`, which takes a transaction advisory
 * lock on the account first. That order (account, then the sandbox row) is the only one.
 *
 * The running cap refuses. The kept limit does not (the owner's decision of 2026-12-04): a create at it recycles the
 * account's oldest stopped sandbox, in the create's own transaction (`recycleAtKeptLimit`). A wake takes no new
 * volume, so it is not held to the kept limit and recycles nothing.
 *
 * The account's own switch (Settings → Sandboxes, the preference `sandboxesEnabled`; §3) is read here too, inside
 * that lock: while it is off a create and a wake are refused 403 SANDBOXES_TURNED_OFF and nothing is written. Turning
 * it off lists what to stop under the same lock (sandbox-control.ts), so a create either committed before that list
 * was read, and is stopped, or reads the switch after it was written, and is refused.
 */

/** At most this many sandboxes of one account hold compute at once. */
export const SANDBOX_RUNNING_CAP = 2;
/**
 * At most this many sandboxes of one account hold a volume: running and stopped together. A create at it is not
 * refused: the account's oldest stopped sandbox is recycled to make room.
 */
export const SANDBOX_KEPT_CAP = 1000;

export { SANDBOX_CPU_LIMIT_FACTOR, SANDBOX_EPHEMERAL_MIB, SANDBOX_SIZE_CEILINGS, SANDBOX_SIZE_DEFAULTS, sandboxSizes };
export type { SandboxSize, SandboxSizes };

const logger = new Logger('Sandboxes');

/** pg_advisory_xact_lock namespace for the per-account sandbox serializer. */
export const SANDBOX_LOCK_NAMESPACE = 4002020;

export const SANDBOX_RUNNING_LIMIT = 'SANDBOX_RUNNING_LIMIT';
/** A create at the kept limit with no stopped sandbox to recycle: every kept one holds compute. */
export const SANDBOX_KEPT_LIMIT = 'SANDBOX_KEPT_LIMIT';
export const SANDBOX_SIZE_OVER_CEILING = 'SANDBOX_SIZE_OVER_CEILING';
/** The namespace's ResourceQuota refused a sandbox's Pod or volume (sandbox-lifecycle.ts). */
export const SANDBOX_NO_CAPACITY = 'SANDBOX_NO_CAPACITY';
export const SANDBOX_NOT_WAKEABLE = 'SANDBOX_NOT_WAKEABLE';
/** A create or a wake while the account's owner has sandboxes turned off in Settings (§3). */
export const SANDBOXES_TURNED_OFF = 'SANDBOXES_TURNED_OFF';

/** The account's own switch: on unless its owner turned it off (`sandboxesEnabled: false`), as the other switches read. */
export function accountSandboxesEnabled(account: { preferences: unknown } | null): boolean {
  const prefs = (account?.preferences ?? {}) as { sandboxesEnabled?: unknown };
  return prefs.sandboxesEnabled !== false;
}

/** Refuses a create or a wake while the account's switch is off, with the Settings row its owner turns it on at. */
async function refuseWhileTurnedOff(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  const account = await tx.user.findUnique({ where: { id: accountId }, select: { preferences: true } });
  if (accountSandboxesEnabled(account)) return;
  const row = PERSONAL_SETTINGS.sandboxesEnabled;
  throw new ForbiddenException({
    code: SANDBOXES_TURNED_OFF,
    message: `Sandboxes are turned off for this account in Settings (${row.title}). No sandbox is created or woken until the account's owner turns them on there; an agent cannot turn them on.`,
    settings: [{ key: 'sandboxesEnabled', title: row.title, path: row.path, link: settingLink('sandboxesEnabled') }],
  });
}

/** One sandbox a cap refusal lists. */
export interface ListedSandbox {
  id: string;
  /** What it is for, so the caller can tell which to stop or delete; null on one made before create asked. */
  purpose: string | null;
  imageRef: string;
  state: ManagedSandbox['state'];
  /** When its storage is deleted; null while it has not stopped. */
  purgeAt: string | null;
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
function computeOfSize(size: Pick<SandboxSize, 'cpuMillis' | 'memoryMiB'>, ephemeralMiB: number) {
  return {
    reservedCpu: size.cpuMillis,
    reservedMemoryMiB: size.memoryMiB,
    reservedEphemeralMiB: ephemeralMiB,
    reservedPods: 1,
    reservedAttachments: 1,
  };
}

const NO_COMPUTE = { reservedCpu: 0, reservedMemoryMiB: 0, reservedEphemeralMiB: 0, reservedPods: 0, reservedAttachments: 0 };

/** Refused, with §5's reason and, for the running cap, the sandboxes holding it. Nothing was reserved or written. */
function refuse(code: string, message: string, more: Record<string, unknown> = {}): never {
  throw new ConflictException({ code, message, ...more });
}

async function listHolding(tx: Prisma.TransactionClient, where: Prisma.ManagedSandboxWhereInput): Promise<ListedSandbox[]> {
  const rows = await tx.managedSandbox.findMany({
    where,
    orderBy: [{ purgeAt: 'asc' }, { createdAt: 'asc' }],
    select: { id: true, purpose: true, imageRef: true, state: true, purgeAt: true },
  });
  return rows.map((r) => ({ id: r.id, purpose: r.purpose, imageRef: r.imageRef, state: r.state, purgeAt: r.purgeAt?.toISOString() ?? null }));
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

function checkCeilings(size: SandboxSize, ceilings: SandboxSize): void {
  const dimensions = [
    ['cpuMillis', 'CPU', 'millicores'],
    ['memoryMiB', 'memory', 'MiB'],
    ['diskGiB', 'disk', 'GiB'],
  ] as const;
  for (const [key, name, unit] of dimensions) {
    const asked = size[key];
    if (Number.isInteger(asked) && asked >= 1 && asked <= ceilings[key]) continue;
    refuse(
      SANDBOX_SIZE_OVER_CEILING,
      `A sandbox's ${name} is a whole number of ${unit} from 1 to ${ceilings[key]}; ${asked} was asked for.`,
      { dimension: key, ceiling: ceilings[key] },
    );
  }
}

/** The row's columns a create is given; its size, reservation and state are decided here. */
export type NewSandbox = Pick<
  Prisma.ManagedSandboxUncheckedCreateInput,
  | 'id' | 'accountId' | 'createdBySessionId' | 'runsForSessionId' | 'createdByRunnerId' | 'deploymentId' | 'purpose' | 'imageRef' | 'pvcName'
  | 'stateDeadlineAt' | 'seedRequested' | 'ttlMinutes'
> & Partial<SandboxSize> & {
  /** When it was created, on the lifecycle's clock: the row's `createdAt` and its history's first line. Absent, now. */
  at?: Date;
};

/**
 * At the kept limit a create is not refused (§5): the account's oldest stopped sandbox, by its last stop, is PURGED
 * here with the reason RECYCLED and its line of history, in the create's transaction and so under the account's
 * lock. The caller deletes its volume once that has committed, as a delete does (sandbox-lifecycle.ts): the row
 * holds its disk until then. Null under the limit.
 *
 * Only a stopped one (STOPPED, or FAILED after it had run) of the creating deployment is taken, whose volume that
 * deployment can delete. One holding compute never is: with none stopped the create is refused SANDBOX_KEPT_LIMIT,
 * which the running cap keeps from happening while the limit is above it.
 */
async function recycleAtKeptLimit(
  tx: Prisma.TransactionClient,
  account: { accountId: string; deploymentId: string },
  keptLimit: number,
  now: Date,
): Promise<ManagedSandbox | null> {
  // One that failed before it first ran is never kept (§6), even while its volume is still being deleted; nor is a
  // purged one whose volume is.
  const kept = await tx.managedSandbox.count({
    where: { accountId: account.accountId, reservedDiskGiB: { gt: 0 }, NOT: [{ state: 'FAILED', hasRun: false }, { state: 'PURGED' }] },
  });
  if (kept < keptLimit) return null;
  const oldest = await tx.managedSandbox.findFirst({
    where: {
      accountId: account.accountId,
      deploymentId: account.deploymentId,
      reservedDiskGiB: { gt: 0 },
      reservedPods: 0,
      OR: [{ state: 'STOPPED' }, { state: 'FAILED', hasRun: true }],
    },
    orderBy: [{ stoppedAt: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
  });
  if (!oldest) {
    refuse(
      SANDBOX_KEPT_LIMIT,
      `An account keeps at most ${keptLimit} sandboxes, running and stopped, and ${kept} are kept. None of them is a stopped one that can be recycled to make room. Stop or delete one first.`,
    );
  }
  // Read under the account's lock in this transaction, so it is still as it was read.
  const recycled = await tx.managedSandbox.update({
    where: { id: oldest.id },
    data: { state: 'PURGED', purgeReason: 'RECYCLED', purgedAt: now, stateDeadlineAt: null },
  });
  await recordSandboxEvent(tx, { sandboxId: recycled.id, kind: 'PURGED', purgeReason: 'RECYCLED', at: now });
  return recycled;
}

/** A create's outcome: the new sandbox, and the one it recycled at the kept limit, whose volume is still to delete. */
export interface CreatedSandbox {
  created: ManagedSandbox;
  recycled: ManagedSandbox | null;
}

/**
 * Admit a new sandbox: refuse one over a ceiling or a third running; at the kept limit, recycle the account's oldest
 * stopped one; then write its row, RESOLVING, holding compute and disk. Whether the cluster has room is Kubernetes'
 * to say, when the volume and the Pods are made. `keptLimit` is the limit a spec sets in place of 1000.
 */
export async function createSandbox(
  prisma: TransactionRunner<Prisma.TransactionClient>,
  input: NewSandbox,
  sizes: SandboxSizes = sandboxSizes(undefined),
  keptLimit: number = SANDBOX_KEPT_CAP,
): Promise<CreatedSandbox> {
  const { cpuMillis, memoryMiB, diskGiB, at, ...row } = input;
  const size: SandboxSize = {
    cpuMillis: cpuMillis ?? sizes.defaults.cpuMillis,
    memoryMiB: memoryMiB ?? sizes.defaults.memoryMiB,
    diskGiB: diskGiB ?? sizes.defaults.diskGiB,
  };
  return inSandboxAccount(prisma, row.accountId, async (tx) => {
    await refuseWhileTurnedOff(tx, row.accountId);
    checkCeilings(size, sizes.ceilings);
    await refuseAtRunningCap(tx, row.accountId);
    const recycled = await recycleAtKeptLimit(tx, row, keptLimit, at ?? new Date());
    const compute = computeOfSize(size, sizes.ephemeralMiB);
    const created = await tx.managedSandbox.create({
      data: { ...row, ...(at ? { createdAt: at } : {}), cpu: size.cpuMillis, memoryMiB: size.memoryMiB, diskGiB: size.diskGiB, ...compute, reservedDiskGiB: size.diskGiB },
    });
    await recordSandboxEvent(tx, { sandboxId: created.id, kind: 'CREATED', at: at ?? created.createdAt, sessionId: created.createdBySessionId });
    return { created, recycled };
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
  /** When the wake is asked for, as its line of history says it; absent: now. */
  at?: Date;
}

/**
 * Admit a wake: a kept sandbox that holds no compute (STOPPED, or FAILED after it had run) takes compute again and
 * is WAKING, running for the waking session or for none (S17). Its disk it already holds. It may come back with
 * more or less CPU and memory than it had, within the ceilings: a sandbox that ran out of memory comes back larger
 * with its 30-day state, and the compute reserved is the new size's, before any Pod is made for it.
 */
export async function wakeSandbox(
  prisma: TransactionRunner<Prisma.TransactionClient>,
  wake: SandboxWake,
  sizes: SandboxSizes = sandboxSizes(undefined),
): Promise<ManagedSandbox> {
  return inSandboxAccount(prisma, wake.accountId, async (tx) => {
    const found = await tx.managedSandbox.findFirst({ where: { id: wake.sandboxId, accountId: wake.accountId } });
    if (!found) throw new NotFoundException('sandbox not found');
    await refuseWhileTurnedOff(tx, wake.accountId);
    if (found.state === 'PURGED' && found.purgedAt) {
      refuse(SANDBOX_NOT_WAKEABLE, `This sandbox was deleted on ${found.purgedAt.toISOString().slice(0, 10)}.`, { state: found.state });
    }
    const wakeable = found.reservedDiskGiB > 0 && found.hasRun && (found.state === 'STOPPED' || found.state === 'FAILED');
    if (!wakeable) refuse(SANDBOX_NOT_WAKEABLE, 'This sandbox cannot be woken: only a stopped one can.', { state: found.state });
    const size = { cpuMillis: wake.cpuMillis ?? found.cpu, memoryMiB: wake.memoryMiB ?? found.memoryMiB, diskGiB: found.diskGiB };
    checkCeilings(size, sizes.ceilings);
    await refuseAtRunningCap(tx, wake.accountId);
    const compute = computeOfSize(size, sizes.ephemeralMiB);
    await recordSandboxEvent(tx, { sandboxId: found.id, kind: 'WOKEN', at: wake.at ?? new Date(), sessionId: wake.runsForSessionId });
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
export async function releaseSandboxCompute(tx: Prisma.TransactionClient, sandboxId: string): Promise<boolean> {
  const held = await tx.managedSandbox.findFirst({
    where: { id: sandboxId, reservedPods: { gt: 0 }, state: { in: ['STOPPED', 'FAILED', 'PURGED'] } },
  });
  if (!held) return false;
  // Compare-and-set on what was read: of two releases at once, one matches the row.
  const { count } = await tx.managedSandbox.updateMany({ where: { id: sandboxId, reservedPods: held.reservedPods }, data: NO_COMPUTE });
  return count === 1;
}

/**
 * Give back a sandbox's disk, in the transaction (`inSandboxAccount`'s) that purges it, or that deletes the
 * volume of one that FAILED before it first ran. A sandbox that has run and stopped or failed keeps them. True when
 * given back now; false, with nothing changed, otherwise.
 */
export async function releaseSandboxDisk(tx: Prisma.TransactionClient, sandboxId: string): Promise<boolean> {
  const held = await tx.managedSandbox.findFirst({
    where: { id: sandboxId, reservedDiskGiB: { gt: 0 }, OR: [{ state: 'PURGED' }, { state: 'FAILED', hasRun: false }] },
  });
  if (!held) return false;
  const { count } = await tx.managedSandbox.updateMany({ where: { id: sandboxId, reservedDiskGiB: held.reservedDiskGiB }, data: { reservedDiskGiB: 0 } });
  return count === 1;
}
