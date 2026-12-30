import { androidSandboxSize } from './android-sandbox-profile';
import { windowsCoresOf, windowsSizes } from './windows-sandbox-profile';
import { BadRequestException, ConflictException, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
import { Prisma, type ManagedSandbox, type ManagedSandboxKind, type ManagedSandboxState } from '@prisma/client';
import { PERSONAL_SETTINGS, SANDBOX_LARGEST_CPU_DEFAULT, settingLink } from '@orbit/shared';

import {
  MILLICORE_MS_PER_CORE_HOUR,
  type SandboxAllowanceHold,
  SEATED_MEMBER_WHERE,
  TEAM_RUNNING_SANDBOXES_PER_SEAT,
  teamTerms,
} from '../accounts/allowances';
import { BILLED } from '../accounts/billing';
import { limitOf, limitRefusal } from '../accounts/billing-limits';
import { billingEnabled } from '../accounts/billing-switch';
import { askerInSession } from '../auth/work-people';
import { loggedRetry, withTransactionRetry, type TransactionRunner } from '../common/transaction-retry';
import { keptMountWait } from './kept-mount';
import { recordSandboxEvent } from './sandbox-history';
import { queuedAheadNoLarger, sandboxQueueJoined, sandboxQueuePassDue, sandboxQueueWakeAfterPodRelease } from './sandbox-queue';
import { LIVE_ROUTE, SESSION_END_SELECT, sessionStopsSandbox } from './sandbox-session-end';
import { coresText, diskGiBOfCpu, isSandboxCpu, memoryMiBOfCpu, sandboxSizes, SANDBOX_CPU_LIMIT_FACTOR, SANDBOX_CPU_REQUEST_FACTOR, SANDBOX_EPHEMERAL_MIB, SANDBOX_MEMORY_REQUEST_FACTOR, type SandboxSize, type SandboxSizes } from './sandbox-sizes';

/**
 * Orbit Cloud sandbox admission (docs/sandbox-design.md §5): what each sandbox holds, and the per-account caps.
 *
 * Orbit keeps no total for the sandboxes. How much CPU, memory, storage, Pods and volumes all of them may hold
 * together is the namespace's ResourceQuota `sandbox-budget`, which the cluster operator sets and Orbit neither
 * writes nor reads; a Pod or a volume it refuses puts a create, or a wake, in the no-room queue, where it waits until
 * room frees or it is cancelled, and ends as SANDBOX_NO_CAPACITY only when it cannot fit (sandbox-lifecycle.ts,
 * sandbox-queue.ts; §16). What one namespace's quota
 * cannot say lives here: the caps per account and the size of each sandbox.
 *
 * CPU is the one size a create or a wake chooses, in half cores; memory follows it at the profile's
 * `memoryGiBPerCore`, and the volume at its `diskGiBPerCore` (sandbox-sizes.ts). No CPU, memory or disk
 * ceiling is held here or in the profile: the largest sandbox is the administrators' setting (Admin → Sandboxes,
 * sandbox-admin-setting.ts), read in the transaction of every create and wake, and with it cleared the namespace's
 * quota is the only bound. A wake with more CPU than the sandbox had grows its volume to what that CPU gives, when that
 * is larger; a volume never shrinks (XFS cannot), so a wake with less CPU keeps the volume it has (S26).
 *
 * A sandbox records what it holds in its `reserved_*` columns, in two halves:
 *   compute (CPU, memory, ephemeral, one Pod, one attachment): taken on create and on wake, given back in the
 *   transaction that marks it STOPPED, CANCELLED, FAILED or PURGED;
 *   disk (its volume's size): taken on create, raised by a wake that grows the volume (in the wake's transaction), given
 *   back in the transaction that purges it, or that deletes the volume of a sandbox that was cancelled or failed
 *   before it first ran.
 * So a row holding compute is a running or queued sandbox and a row holding disk is a kept one: the kept limit counts
 * those columns, and a sandbox's Pods are sized from them (managed-sandbox-pods.ts). A sandbox queued for room keeps
 * its columns (§16.1): they are the size its Pods will be made at, and mark it active so it is never the one recycled.
 * Every release makes a queue pass due, in its own transaction (§16.3).
 *
 * Every create, wake, stop and delete of one account runs in `inSandboxAccount`, which takes a transaction advisory
 * lock on the account first. That order (account, then the sandbox row) is the only one.
 *
 * No sandbox kind has a per-account running cap, and none added later gets one (the owner's decisions of 2026-12-06 and
 * 2026-12-22): a create or a wake is admitted however many the account runs, and queues when there is no room for it: the
 * namespace's ResourceQuota is full, or, for Android and Windows, no KVM slot is free, or, for macOS, no Mac has a free slot. The kept limit does not refuse while any stopped sandbox can be recycled (the owner's decision
 * of 2026-12-04): a create at it recycles the account's oldest stopped sandbox, in the create's own transaction
 * (`recycleAtKeptLimit`), and refuses `SANDBOX_KEPT_LIMIT` only when every kept sandbox holds compute. A wake takes no
 * new volume, so it is not held to the kept limit and recycles nothing. Since 2026-12-15 a volume the quota refuses
 * also recycles, across the deployment (`inSandboxRoom`; sandbox-lifecycle.ts `makeRoom`, §16.13).
 *
 * The account's own switch (Settings → Sandboxes, the preference `sandboxesEnabled`; §3) is read here too, inside
 * that lock: while it is off a create and a wake are refused 403 SANDBOXES_TURNED_OFF and nothing is written. Turning
 * it off lists what to stop under the same lock (sandbox-control.ts), so a create either committed before that list
 * was read, and is stopped, or reads the switch after it was written, and is refused.
 */

/**
 * At most this many sandboxes of one account hold a volume: running and stopped together. A create at it is not
 * refused while any stopped sandbox can be recycled: the account's oldest stopped sandbox is recycled to make room.
 */
export const SANDBOX_KEPT_CAP = 1000;

/**
 * Sandboxes whose storage is never kept (purged, cancelled before first run, or failed before first run): not counted
 * toward the kept limit and their volume/disk reservation is released immediately on settle (§5, §6).
 */
export const SANDBOX_UNKEPT_WHERE: Prisma.ManagedSandboxWhereInput = {
  OR: [{ state: 'PURGED' }, { state: 'CANCELLED' }, { state: 'FAILED', hasRun: false }],
};

/** True when a sandbox keeps no volume (PURGED, CANCELLED, or FAILED before its first run). */
export function isSandboxUnkept(row: Pick<ManagedSandbox, 'state' | 'hasRun'>): boolean {
  return row.state === 'PURGED' || row.state === 'CANCELLED' || (row.state === 'FAILED' && !row.hasRun);
}

/** Terminal or stopped states that hold no compute reservation. */
export const SANDBOX_NO_COMPUTE_STATES: readonly ManagedSandboxState[] = ['STOPPED', 'CANCELLED', 'FAILED', 'PURGED'];

export { SANDBOX_CPU_LIMIT_FACTOR, SANDBOX_CPU_REQUEST_FACTOR, SANDBOX_EPHEMERAL_MIB, SANDBOX_MEMORY_REQUEST_FACTOR, sandboxSizes };
export type { SandboxSize, SandboxSizes };

const logger = new Logger('Sandboxes');

/** pg_advisory_xact_lock namespace for the per-account sandbox serializer. */
export const SANDBOX_LOCK_NAMESPACE = 4002020;

/**
 * Android, Windows and macOS machines have no volume (docs/windows-sandbox-design.md §3): they are discarded on stop, and are
 * never kept, recycled, woken or swept for a PVC.
 */
export function isEphemeralSandbox(kind: ManagedSandboxKind | undefined): boolean {
  return kind === 'ANDROID' || kind === 'WINDOWS' || kind === 'MACOS';
}

/** A create at the kept limit with no stopped sandbox to recycle: every kept one holds compute. */
export const SANDBOX_KEPT_LIMIT = 'SANDBOX_KEPT_LIMIT';
/** An older runner's `diskGiB` that is not what the CPU gives. */
export const SANDBOX_DISK_FOLLOWS_CPU = 'SANDBOX_DISK_FOLLOWS_CPU';
/** A CPU that is no positive number of half cores. */
export const SANDBOX_CPU_INVALID = 'SANDBOX_CPU_INVALID';
/** A CPU above the administrators' "Largest sandbox (CPU cores)". */
export const SANDBOX_OVER_LARGEST = 'SANDBOX_OVER_LARGEST';
/** An older runner's `memoryGiB` that is not what the CPU gives. */
export const SANDBOX_MEMORY_FOLLOWS_CPU = 'SANDBOX_MEMORY_FOLLOWS_CPU';
/** The namespace's ResourceQuota refused a sandbox's Pod or volume (sandbox-lifecycle.ts). */
export const SANDBOX_NO_CAPACITY = 'SANDBOX_NO_CAPACITY';
export const SANDBOX_NOT_WAKEABLE = 'SANDBOX_NOT_WAKEABLE';
/** An owner's wake of a previewed sandbox whose session was deliberately ended: the next sweep would stop it again. */
export const SANDBOX_SESSION_ENDED = 'SANDBOX_SESSION_ENDED';
/** A create or a wake while the account's owner has sandboxes turned off in Settings (§3). */
export const SANDBOXES_TURNED_OFF = 'SANDBOXES_TURNED_OFF';

/** Where the account's own switch is: a person keeps it in their settings, a team in its own (owner-requests/settings-apply.ts). */
export const SANDBOX_SWITCH = { preferences: true, user: { select: { preferences: true } } } as const satisfies Prisma.AccountSelect;

/** The account's own switch: on unless its owner turned it off (`sandboxesEnabled: false`), as the other switches read. */
export function accountSandboxesEnabled(account: Prisma.AccountGetPayload<{ select: typeof SANDBOX_SWITCH }> | null): boolean {
  const prefs = ((account?.user ?? account)?.preferences ?? {}) as { sandboxesEnabled?: unknown };
  return prefs.sandboxesEnabled !== false;
}

/** Refuses a create or a wake while the account's switch is off, with the Settings row its owner turns it on at. */
async function refuseWhileTurnedOff(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  const account = await tx.account.findUnique({ where: { id: accountId }, select: SANDBOX_SWITCH });
  if (accountSandboxesEnabled(account)) return;
  const row = PERSONAL_SETTINGS.sandboxesEnabled;
  throw new ForbiddenException({
    code: SANDBOXES_TURNED_OFF,
    message: `Sandboxes are turned off for this account in Settings (${row.title}). No sandbox is created or woken until the account's owner turns them on there; an agent cannot turn them on.`,
    settings: [{ key: 'sandboxesEnabled', title: row.title, path: row.path, link: settingLink('sandboxesEnabled') }],
  });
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

/** pg_advisory_xact_lock namespace for the per-deployment room maker (docs/sandbox-design.md §16.13). */
export const SANDBOX_ROOM_LOCK_NAMESPACE = 4002021;

/**
 * Run `work` as the only choice of sandboxes to delete for room in this deployment (§16.13). It takes the deployment's
 * lock first; `work` takes each account's lock (`lockSandboxAccount`) before it writes that account's rows. Nothing
 * that holds an account's lock waits for the deployment's, so that order closes no cycle.
 */
export async function inSandboxRoom<T>(
  prisma: TransactionRunner<Prisma.TransactionClient>,
  deploymentId: string,
  work: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return withTransactionRetry(
    prisma,
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SANDBOX_ROOM_LOCK_NAMESPACE}::int, hashtext(${deploymentId}))`;
      return work(tx);
    },
    loggedRetry(logger, 'sandboxes.room'),
  );
}

/** The account's sandbox lock, in a transaction `inSandboxRoom` opened: what `inSandboxAccount` takes first. */
export async function lockSandboxAccount(tx: Prisma.TransactionClient, accountId: string): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(${SANDBOX_LOCK_NAMESPACE}::int, hashtext(${accountId}))`;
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

/** Refused, with §5's reason. Nothing was reserved or written. */
function refuse(code: string, message: string, more: Record<string, unknown> = {}): never {
  throw new ConflictException({ code, message, ...more });
}

/** The largest CPU a sandbox may ask for now, in millicores; null when an administrator cleared the limit. */
export async function largestSandboxCpuMillis(db: Pick<Prisma.TransactionClient, 'sandboxDeploymentSetting'>): Promise<number | null> {
  const row = await db.sandboxDeploymentSetting.findUnique({ where: { id: 1 }, select: { largestCpuMillis: true } });
  return row ? row.largestCpuMillis : SANDBOX_LARGEST_CPU_DEFAULT * 1000;
}

/** The most a row's whole-number columns hold. */
const ROW_INT_MAX = 2 ** 31 - 1;

/**
 * The compute a create or a wake asks for: its CPU, a positive number of half cores, and the memory that follows it.
 * `memoryMiB` is what a runner from before memory followed CPU may still send: accepted when it is that memory,
 * refused otherwise. Both refusals are 400, and nothing was written.
 */
function computeOfCpu(cpuMillis: number, memoryMiB: number | undefined, sizes: SandboxSizes): Pick<SandboxSize, 'cpuMillis' | 'memoryMiB'> {
  const derived = isSandboxCpu(cpuMillis) ? memoryMiBOfCpu(cpuMillis, sizes.memoryGiBPerCore) : NaN;
  if (!(cpuMillis <= ROW_INT_MAX && derived <= ROW_INT_MAX)) {
    throw new BadRequestException({
      code: SANDBOX_CPU_INVALID,
      message: isSandboxCpu(cpuMillis)
        ? `A sandbox of ${coresText(cpuMillis)} is more than Orbit can record.`
        : `A sandbox's cpu is a positive number of cores in steps of 0.5; ${cpuMillis / 1000} was asked for.`,
    });
  }
  if (memoryMiB !== undefined && memoryMiB !== derived) {
    throw new BadRequestException({
      code: SANDBOX_MEMORY_FOLLOWS_CPU,
      message: `Memory follows CPU at ${sizes.memoryGiBPerCore} GiB per core; set cpu instead.`,
      memoryGiBPerCore: sizes.memoryGiBPerCore,
    });
  }
  return { cpuMillis, memoryMiB: derived };
}

/** Refuses, 400, a CPU above the administrators' "Largest sandbox (CPU cores)", read now; cleared, nothing is refused. */
async function refuseOverLargest(tx: Prisma.TransactionClient, cpuMillis: number): Promise<void> {
  const largest = await largestSandboxCpuMillis(tx);
  if (largest === null || cpuMillis <= largest) return;
  throw new BadRequestException({
    code: SANDBOX_OVER_LARGEST,
    message: `The largest sandbox here is ${coresText(largest)} (set by an administrator).`,
    largestCpu: largest / 1000,
  });
}

/**
 * The disk a create's CPU gives. `diskGiB` is what a runner from before disk followed CPU may still send: accepted when
 * it is that disk, refused 400 otherwise, and nothing was written.
 */
function diskOfCpu(cpuMillis: number, diskGiB: number | undefined, sizes: SandboxSizes): number {
  const derived = diskGiBOfCpu(cpuMillis, sizes.diskGiBPerCore);
  if (derived > ROW_INT_MAX) {
    throw new BadRequestException({ code: SANDBOX_CPU_INVALID, message: `A sandbox of ${coresText(cpuMillis)} is more than Orbit can record.` });
  }
  if (diskGiB !== undefined && diskGiB !== derived) {
    throw new BadRequestException({
      code: SANDBOX_DISK_FOLLOWS_CPU,
      message: `Disk follows CPU at ${sizes.diskGiBPerCore} GiB per core; set cpu instead.`,
      diskGiBPerCore: sizes.diskGiBPerCore,
    });
  }
  return derived;
}

/** The row's columns a create is given; its size, reservation and state are decided here. */
export type NewSandbox = Pick<
  Prisma.ManagedSandboxUncheckedCreateInput,
  | 'id' | 'accountId' | 'runActorId' | 'createdBySessionId' | 'runsForSessionId' | 'createdByRunnerId' | 'deploymentId' | 'purpose' | 'imageRef' | 'pvcName'
  | 'kind' | 'imageDigest' | 'androidProfile' | 'windowsProfile' | 'macosProfile' | 'podName' | 'stateDeadlineAt' | 'seedRequested' | 'ttlMinutes'
> & Partial<Pick<SandboxSize, 'cpuMillis'>> & {
  /** What a runner from before memory followed CPU may still send: accepted only when it is what the CPU gives. */
  memoryMiB?: number;
  /** What a runner from before disk followed CPU may still send: accepted only when it is what the CPU gives. */
  diskGiB?: number;
  /** A macOS sandbox's size, which its profile states (macos-sandbox-profile.ts). */
  macosSize?: { cpuMillis: number; memoryMiB: number; ephemeralMiB: number };
  /** When it was created, on the lifecycle's clock: the row's `createdAt` and its history's first line. Absent, now. */
  at?: Date;
  /** The no-room queue at the call (§16.1); absent, the request is never queued here. */
  queue?: QueueAtCall;
};

/**
 * What a create or a wake needs to be queued at the call (§16.1, §16.2): whether this apiserver's canary is waiting
 * for room (§16.6), which is no room for anything. With it, the compute gate is applied in the call's own transaction,
 * which is how a receipt can say QUEUED at once. A queued request has no deadline (S35), and its cause is BEHIND.
 */
export interface QueueAtCall {
  noRoom: boolean;
}

/**
 * At the kept limit a create is not refused (§5): the account's oldest stopped sandbox, by its last stop, is PURGED
 * here with the reason RECYCLED and its line of history, in the create's transaction and so under the account's
 * lock. The caller deletes its volume once that has committed, as a delete does (sandbox-lifecycle.ts): the row
 * holds its disk until then. Null under the limit.
 *
 * Only a stopped one (STOPPED, or FAILED after it had run) of the creating deployment is taken, whose volume that
 * deployment can delete. One holding compute never is: with none stopped the create is refused SANDBOX_KEPT_LIMIT.
 */
export async function recycleAtKeptLimit(
  tx: Prisma.TransactionClient,
  account: { accountId: string; deploymentId: string },
  keptLimit: number,
  now: Date,
): Promise<ManagedSandbox | null> {
  // One that was cancelled or failed before it first ran is never kept (§6), even while its volume is still being
  // deleted; nor is a purged one whose volume is. With billing on, nor is a create that its account's allowance holds: it has no
  // volume yet, and nothing was recycled for it.
  const kept = await tx.managedSandbox.count({
    where: {
      accountId: account.accountId, reservedDiskGiB: { gt: 0 },
      NOT: billingEnabled() ? { OR: [SANDBOX_UNKEPT_WHERE, { allowanceHold: { not: null }, queuedFrom: 'RESOLVING' }] } : SANDBOX_UNKEPT_WHERE,
    },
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
  await tx.managedSandboxRoute.deleteMany({ where: { sandboxId: recycled.id } });
  await recordSandboxEvent(tx, { sandboxId: recycled.id, kind: 'PURGED', purgeReason: 'RECYCLED', at: now });
  return recycled;
}

/** A create's outcome: the new sandbox, and the one it recycled at the kept limit, whose volume is still to delete. */
export interface CreatedSandbox {
  created: ManagedSandbox;
  recycled: ManagedSandbox | null;
}

/**
 * What holds a sandbox about to start back, or null. With billing on that is the account's plan (billing-limits.ts), which
 * refuses a size the plan never runs, here and now. With it off it is a team's allowances alone.
 */
async function holdOnStart(
  tx: Prisma.TransactionClient,
  ask: { accountId: string; sandboxId?: string; kind: ManagedSandboxKind; cpu: number; runActorId: string | null; at: Date },
): Promise<SandboxAllowanceHold | null> {
  if (!billingEnabled()) return sandboxAllowanceHold(tx, { ...ask, excludeSandboxId: ask.sandboxId });
  const limit = await limitOf(tx, { ...ask, asked: ask.kind });
  if (limit?.reason === 'OVER_PLAN') throw limitRefusal(limit, `A sandbox of ${coresText(ask.cpu)} cannot start here`);
  return limit?.reason ?? null;
}

/**
 * Whether, while billing is off, `accountId` (or `runActorId` within it) is currently at its team sandbox limit as of `at` (§8.1):
 *   - MEMBER_CAP: the acting member has an optional monthly sandbox core-hours cap and has reached it this UTC month;
 *   - CORE_HOURS: the team's pooled UTC-month sandbox core-hours across all members has reached 200 × seats plus any
 *     overage unlocked by the account's spend cap;
 *   - RUNNING: the team already has 2 × seats sandboxes holding compute (excluding `excludeSandboxId` and sandboxes
 *     waiting on an allowance hold).
 * Personal FREE and PRO accounts return null: their sandbox limits are unchanged.
 */
export async function sandboxAllowanceHold(
  tx: Prisma.TransactionClient,
  input: { accountId: string; excludeSandboxId?: string; runActorId: string | null; at: Date },
): Promise<SandboxAllowanceHold | null> {
  const account = await tx.account.findUnique({
    where: { id: input.accountId },
    select: {
      kind: true,
      seats: true,
      spendCapCents: true,
      ...BILLED,
      _count: { select: { members: { where: SEATED_MEMBER_WHERE } } },
    },
  });
  if (!account || account.kind !== 'TEAM') return null;

  const terms = teamTerms(account, account._count.members, input.at);
  const monthStart = new Date(Date.UTC(input.at.getUTCFullYear(), input.at.getUTCMonth(), 1));
  const runs = await tx.managedSandboxRun.findMany({
    where: {
      sandbox: { accountId: input.accountId },
      startedAt: { lt: input.at },
      OR: [{ endedAt: null }, { endedAt: { gt: monthStart } }],
    },
    select: { cpu: true, startedAt: true, endedAt: true, actorId: true },
  });

  let accountMillicoreMs = 0;
  let actorMillicoreMs = 0;
  for (const run of runs) {
    const from = Math.max(run.startedAt.getTime(), monthStart.getTime());
    const to = Math.min((run.endedAt ?? input.at).getTime(), input.at.getTime());
    if (to <= from) continue;
    const used = run.cpu * (to - from);
    accountMillicoreMs += used;
    if (input.runActorId && run.actorId === input.runActorId) actorMillicoreMs += used;
  }

  if (input.runActorId) {
    const member = await tx.accountMember.findUnique({
      where: { accountId_userId: { accountId: input.accountId, userId: input.runActorId } },
      select: { removedAt: true, sandboxCoreHoursCap: true },
    });
    if (member && member.removedAt === null && member.sandboxCoreHoursCap !== null) {
      if (actorMillicoreMs >= member.sandboxCoreHoursCap * MILLICORE_MS_PER_CORE_HOUR) {
        return 'MEMBER_CAP';
      }
    }
  }

  if (accountMillicoreMs >= terms.includedMillicoreMs + terms.extraMillicoreMs) {
    return 'CORE_HOURS';
  }

  const activeSandboxes = await tx.managedSandbox.count({
    where: {
      accountId: input.accountId,
      reservedPods: { gt: 0 },
      allowanceHold: null,
      ...(input.excludeSandboxId ? { id: { not: input.excludeSandboxId } } : {}),
    },
  });
  if (activeSandboxes >= TEAM_RUNNING_SANDBOXES_PER_SEAT * terms.seats) {
    return 'RUNNING';
  }
  return null;
}

/**
 * Make a queue pass due at once for every deployment where `accountId` has a sandbox waiting on an allowance hold:
 * called after an OWNER or administrator raises seats, spend cap or a member's cap.
 */
export async function wakeAllowanceHeldSandboxes(
  db: Pick<Prisma.TransactionClient, 'managedSandbox' | 'managedSandboxQueue'>,
  accountId: string,
  at: Date = new Date(),
): Promise<void> {
  const waiting = await db.managedSandbox.findMany({
    where: { accountId, state: 'QUEUED', allowanceHold: { not: null } },
    select: { deploymentId: true, queuedAt: true },
  });
  const dueByDeployment = new Map<string, Date>();
  for (const { deploymentId, queuedAt } of waiting) {
    const candidate = queuedAt && queuedAt < at ? queuedAt : at;
    const prev = dueByDeployment.get(deploymentId);
    if (!prev || candidate > prev) dueByDeployment.set(deploymentId, candidate);
  }
  for (const [deploymentId, dueAt] of dueByDeployment) {
    await sandboxQueueWakeAfterPodRelease(db, deploymentId, dueAt, 0);
  }
}

/** Resolve the run's actor when a caller of createSandbox or wakeSandbox omitted `runActorId`. */
async function resolveDefaultRunActor(
  tx: Prisma.TransactionClient,
  accountId: string,
  sessionId: string | null | undefined,
  fallbackActorId: string | null = null,
): Promise<string | null> {
  if (sessionId) {
    const fromSession = await askerInSession(tx, sessionId);
    if (fromSession) return fromSession;
    const session = await tx.session.findUnique({ where: { id: sessionId }, select: { creatorId: true } });
    if (session?.creatorId) return session.creatorId;
  }
  const account = await tx.account.findUnique({ where: { id: accountId }, select: { kind: true } });
  if (account?.kind === 'PERSONAL') return accountId;
  return fallbackActorId;
}

/**
 * Admit a new sandbox: refuse a CPU that is no number of half cores or is above the administrators' largest; at the
 * kept limit, recycle the account's oldest stopped one (or refuse SANDBOX_KEPT_LIMIT if every kept sandbox holds
 * compute); then write its row, RESOLVING (or QUEUED at the compute gate), holding compute and disk. Its memory and its
 * disk are its CPU's (sandbox-sizes.ts). Whether the cluster has room is Kubernetes' to say, when the volume and the
 * Pods are made. `keptLimit` is the limit a spec sets in place of 1000.
 */
export async function createSandbox(
  prisma: TransactionRunner<Prisma.TransactionClient>,
  input: NewSandbox,
  sizes: SandboxSizes = sandboxSizes(undefined),
  keptLimit: number = SANDBOX_KEPT_CAP,
): Promise<CreatedSandbox> {
  const { cpuMillis, memoryMiB, diskGiB, macosSize, at, queue, runActorId: givenActorId, ...row } = input;
  return inSandboxAccount(prisma, row.accountId, async (tx) => {
    await refuseWhileTurnedOff(tx, row.accountId);
    const runActorId = givenActorId !== undefined
      ? givenActorId
      : await resolveDefaultRunActor(tx, row.accountId, row.runsForSessionId ?? row.createdBySessionId);
    // An Android, Windows or macOS machine: a size of its profile's, no volume, no disk, nothing recycled for it.
    const windowsCores = row.kind === 'WINDOWS' ? windowsCoresOf(cpuMillis) : null;
    if (row.kind === 'WINDOWS' && !windowsCores) throw new Error('The Windows size was not checked.');
    const fixed = row.kind === 'ANDROID' ? androidSandboxSize : windowsCores ? { ...windowsSizes[windowsCores], cpuMillis: windowsCores * 1000 } : row.kind === 'MACOS' ? macosSize! : null;
    const compute = fixed ?? computeOfCpu(cpuMillis ?? sizes.defaults.cpuMillis, memoryMiB, sizes);
    const size: SandboxSize = { ...compute, diskGiB: fixed ? 0 : diskOfCpu(compute.cpuMillis, diskGiB, sizes) };
    await refuseOverLargest(tx, size.cpuMillis);
    const held = computeOfSize(size, fixed ? fixed.ephemeralMiB : sizes.ephemeralMiB);
    if (fixed) held.reservedAttachments = 0;
    const state = fixed ? 'STARTING' : 'RESOLVING';
    const now = at ?? new Date();
    const hold = await holdOnStart(tx, {
      accountId: row.accountId, sandboxId: row.id, kind: row.kind ?? 'LINUX', cpu: size.cpuMillis, runActorId, at: now,
    });
    // With billing on, nothing is recycled for one that is held until it is let go (sandbox-lifecycle.ts, `heldByPlanInQueue`).
    const recycled = fixed || (hold && billingEnabled()) ? null : await recycleAtKeptLimit(tx, row, keptLimit, now);
    // The compute gate, at the call (§16.2): behind an earlier queued request that is no larger, or while the canary
    // waits for room, or when the team's/member's allowance holds it back, it is written QUEUED and asks Kubernetes for nothing.
    const clusterQueued = !hold && queue !== undefined
      && (queue.noRoom || await queuedAheadNoLarger(tx, row.deploymentId, 'compute', { ...held, kind: row.kind, diskGiB: size.diskGiB }));
    const queued = hold !== null || clusterQueued;
    const queueCause = hold !== null ? ('QUOTA' as const) : ('BEHIND' as const);
    const created = await tx.managedSandbox.create({
      data: {
        ...row, runActorId, state,
        ...(at ? { createdAt: at, requestedAt: at } : {}),
        cpu: size.cpuMillis,
        memoryMiB: size.memoryMiB,
        diskGiB: size.diskGiB,
        ...held,
        reservedDiskGiB: size.diskGiB,
        ...(queued
          ? {
              state: 'QUEUED' as const,
              queuedFrom: state,
              queuedAt: now,
              queueCause,
              allowanceHold: hold,
              stateDeadlineAt: null,
            }
          : {}),
      },
    });
    await recordSandboxEvent(tx, { sandboxId: created.id, kind: 'CREATED', at: at ?? created.createdAt, sessionId: created.createdBySessionId });
    if (queued) {
      await recordSandboxEvent(tx, { sandboxId: created.id, kind: 'QUEUED', queueCause, at: created.queuedAt! });
      await sandboxQueueJoined(tx, created.deploymentId, created.queuedAt!);
    }
    return { created, recycled };
  });
}

/** A wake: whose sandbox, for which session (null: the owner's, S17; see `ownerWakeSession`), until when, and what the new run may hold. */
export interface SandboxWake {
  accountId: string;
  sandboxId: string;
  /** Who woke the sandbox for this run, copied onto ManagedSandboxRun.actorId (2433). */
  runActorId?: string | null;
  runsForSessionId: string | null;
  stateDeadlineAt: Date;
  /** A new CPU for the run, as `sandbox_wake`'s `cpu` asks, and its memory with it; absent: both as they were. */
  cpuMillis?: number;
  /** What a runner from before memory followed CPU may still send: accepted only when it is what the CPU gives. */
  memoryMiB?: number;
  /** The new run's TTL (§6); absent: the column's default. */
  ttlMinutes?: number;
  /** When the wake is asked for, as its line of history says it; absent: now. */
  at?: Date;
  /** The no-room queue at the call (§16.1); absent, the wake is never queued here. */
  queue?: QueueAtCall;
}

/**
 * Admit a wake: a kept sandbox that holds no compute (STOPPED, or FAILED after it had run) takes compute again and
 * is WAKING, running for the waking session or, woken by the owner, for the one `ownerWakeSession` says (S17). It may come back with more or less CPU than it had, and its memory follows: a sandbox that ran out of memory comes back larger with its
 * 30-day state, and the compute reserved is the new size's, before any Pod is made for it. One that asks for no new
 * size keeps the CPU and memory its row has, whatever ratio it was made at. Either way the run's CPU is held to the
 * administrators' largest as it is now.
 *
 * Its disk follows only upward (`grownDisk`): a wake with more CPU than the row had, whose CPU gives more disk than the
 * volume has, raises `diskGiB` and `reservedDiskGiB` to that disk here, in the wake's transaction; the manager raises the
 * claim's request before the run Pod mounts it (sandbox-lifecycle.ts, `growVolume`), and the namespace's quota counts it
 * then. A wake with the same or less CPU leaves the disk as it is: the volume never shrinks.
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
    if (found.state === 'CANCELLED') {
      refuse(SANDBOX_NOT_WAKEABLE, 'This sandbox was cancelled before it first ran: nothing was kept and it cannot be woken.', { state: found.state });
    }
    const wakeable = found.reservedDiskGiB > 0 && found.hasRun && (found.state === 'STOPPED' || found.state === 'FAILED');
    if (!wakeable) refuse(SANDBOX_NOT_WAKEABLE, 'This sandbox cannot be woken: only a stopped one can.', { state: found.state });
    const size = wake.cpuMillis === undefined && wake.memoryMiB === undefined
      ? { cpuMillis: found.cpu, memoryMiB: found.memoryMiB }
      : computeOfCpu(wake.cpuMillis ?? found.cpu, wake.memoryMiB, sizes);
    await refuseOverLargest(tx, size.cpuMillis);
    const runsForSessionId = wake.runsForSessionId ?? await ownerWakeSession(tx, found.id);
    const compute = computeOfSize(size, sizes.ephemeralMiB);
    const diskGiB = grownDisk(found, size.cpuMillis, sizes);
    const at = wake.at ?? new Date();
    // From the session that asked for the wake, never the one `ownerWakeSession` keeps: its person did not ask for this run.
    const runActorId = wake.runActorId !== undefined
      ? wake.runActorId
      : await resolveDefaultRunActor(tx, wake.accountId, wake.runsForSessionId, found.runActorId);
    const hold = await holdOnStart(tx, {
      accountId: wake.accountId, sandboxId: found.id, kind: found.kind, cpu: size.cpuMillis, runActorId, at,
    });
    // The compute gate, at the call (§16.2), as a create's.
    const clusterQueued = !hold && wake.queue !== undefined
      && (wake.queue.noRoom || await queuedAheadNoLarger(tx, found.deploymentId, 'compute', { ...compute, diskGiB }));
    const queued = hold !== null || clusterQueued;
    const queueCause = hold !== null ? ('QUOTA' as const) : ('BEHIND' as const);
    await recordSandboxEvent(tx, { sandboxId: found.id, kind: 'WOKEN', at, sessionId: wake.runsForSessionId });
    if (queued) {
      await recordSandboxEvent(tx, { sandboxId: found.id, kind: 'QUEUED', queueCause, at });
      await sandboxQueueJoined(tx, found.deploymentId, at);
    }
    return tx.managedSandbox.update({
      where: { id: found.id },
      data: {
        ...compute,
        cpu: size.cpuMillis,
        memoryMiB: size.memoryMiB,
        diskGiB,
        reservedDiskGiB: diskGiB,
        ...(queued
          ? {
              state: 'QUEUED',
              queuedFrom: 'WAKING',
              queuedAt: at,
              queueCause,
              allowanceHold: hold,
              stateDeadlineAt: null,
              stopsAt: null,
            }
          : {
              state: 'WAKING',
              queuedFrom: null,
              queuedAt: null,
              queueCause: null,
              allowanceHold: null,
              stateDeadlineAt: wake.stateDeadlineAt,
            }),
        // A new request: its place in the queue's order is this call's, and it has waited for nothing yet (§16.2, §16.4).
        requestedAt: at,
        queuedMs: 0,
        queueEmptyRefusedAt: null,
        runActorId,
        runsForSessionId,
        ...(wake.ttlMinutes === undefined ? {} : { ttlMinutes: wake.ttlMinutes }),
        // A wake runs what the volume holds: it never seeds (§7.1), so no earlier seed's outcome stands for it.
        seedRequested: false,
        seedFailure: null,
        stopReason: null,
        failure: null,
        stoppedAt: null,
        purgeAt: null,
        // Its last run's mount went with that run: a preview that wants its session's files waits for them (kept-mount.ts).
        ...(found.keptMountSessionId === null ? {} : keptMountWait(found, at)),
      },
    });
  });
}

/**
 * The session a sandbox runs for once its owner has woken it: none (S17), unless it has a preview that is not revoked.
 * That one keeps the session it ran for, whose page lists the preview and starts it again. When that session was
 * deliberately ended the next sweep would stop the sandbox again (sessionStopsSandbox), so the wake is refused instead.
 */
async function ownerWakeSession(tx: Prisma.TransactionClient, sandboxId: string): Promise<string | null> {
  const row = await tx.managedSandbox.findUniqueOrThrow({
    where: { id: sandboxId },
    select: { runsForSessionId: true, routes: LIVE_ROUTE, runsForSession: { select: SESSION_END_SELECT } },
  });
  if (row.routes.length === 0) return null;
  if (sessionStopsSandbox(row)) {
    refuse(SANDBOX_SESSION_ENDED, 'The session this sandbox runs for was ended, so the sandbox would stop again within a minute. Reopen that session by sending it a message (restore it first if it is in Trash), then start the sandbox again.');
  }
  return row.runsForSessionId;
}

/**
 * The disk a wake at `cpuMillis` leaves the sandbox with (S26): what that CPU gives, when the wake asks for more CPU
 * than the row had and that is more than the volume has; otherwise the volume as it is. Only a CPU larger than the
 * row's grows it, so a sandbox made at an earlier, smaller `diskGiBPerCore` is not grown by a wake at the same CPU.
 */
export function grownDisk(found: Pick<ManagedSandbox, 'cpu' | 'diskGiB'>, cpuMillis: number, sizes: SandboxSizes): number {
  if (cpuMillis <= found.cpu) return found.diskGiB;
  return Math.max(found.diskGiB, diskOfCpu(cpuMillis, undefined, sizes));
}

/**
 * Give back a sandbox's compute, in the transaction (`inSandboxAccount`'s) that marked it STOPPED, CANCELLED, FAILED
 * or PURGED. True when it was given back now; false, with nothing changed, when it holds none or is in another state,
 * so a second release of the same compute does nothing. A release makes a queue pass due, in this transaction
 * (§16.3): `at` is the releasing lifecycle's clock.
 */
export async function releaseSandboxCompute(tx: Prisma.TransactionClient, sandboxId: string, at: Date = new Date()): Promise<boolean> {
  const held = await tx.managedSandbox.findFirst({
    where: { id: sandboxId, reservedPods: { gt: 0 }, state: { in: [...SANDBOX_NO_COMPUTE_STATES] } },
  });
  if (!held) return false;
  // Compare-and-set on what was read: of two releases at once, one matches the row.
  const { count } = await tx.managedSandbox.updateMany({ where: { id: sandboxId, reservedPods: held.reservedPods }, data: NO_COMPUTE });
  if (count === 1) await sandboxQueuePassDue(tx, held.deploymentId, at);
  return count === 1;
}

/**
 * Give back a sandbox's disk, in the transaction (`inSandboxAccount`'s) that purges it, or that deletes the volume
 * of one that was CANCELLED or FAILED before it first ran. A sandbox that has run and stopped or failed keeps them.
 * True when given back now; false, with nothing changed, otherwise. As a release of compute does, it makes a queue
 * pass due.
 */
export async function releaseSandboxDisk(tx: Prisma.TransactionClient, sandboxId: string, at: Date = new Date()): Promise<boolean> {
  const held = await tx.managedSandbox.findFirst({
    where: { id: sandboxId, reservedDiskGiB: { gt: 0 }, ...SANDBOX_UNKEPT_WHERE },
  });
  if (!held) return false;
  const { count } = await tx.managedSandbox.updateMany({ where: { id: sandboxId, reservedDiskGiB: held.reservedDiskGiB }, data: { reservedDiskGiB: 0 } });
  if (count === 1) await sandboxQueuePassDue(tx, held.deploymentId, at);
  return count === 1;
}
