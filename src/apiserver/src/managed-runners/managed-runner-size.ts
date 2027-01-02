import { PLAN_CLOUD_MACHINE_SIZES } from '@orbit/shared';
import type { ManagedRunner } from '@prisma/client';

import { BILLED, type Billed, currentPeriod } from '../accounts/billing';
import { billingEnabled, billingLimitsEnforced } from '../accounts/billing-switch';
import { quantityUnits, readReservation, storageShare, wholeQuantityUnits } from './managed-runner-capacity';
import type { AnyManagedRunnerProfile, ManagedRunnerResourceAmounts } from './managed-runner-profile';
import { coresText } from './sandbox-sizes';

/**
 * A Cloud Runner's own size (managed_runner.size_cpu_millis / size_memory_mib, migration 2282): the CPU and memory
 * one account's runner is given instead of the profile's. None set: the profile's size. This module says what a size
 * may be, and (`sizedProfile`) what a runner of a mapping is built with: each new Pod or container, and the compute
 * share it reserves, are made from the size stored when it is made. A running one keeps the size it was made with
 * until the manager recreates it at the new one (`pendingResize`): once it is idle, by the drain an image roll takes.
 *
 * Its data volume follows its CPU on Kubernetes (`runnerVolumeBytes`): `storage.diskGiBPerCore` GiB per core, 128 unless
 * the profile says otherwise, and at least `storage.capacity`. A resize to more cores grows the volume (its share in the
 * size's own transaction, the claim before the next instance mounts it); a smaller size keeps the volume it has.
 *
 * Bounds: at most MAX (8 cores, 64 GiB); at least what the runner needs to run, which is the profile's runner request
 * on Kubernetes (a limit below the request is not a Pod) and 1 GiB of memory, one session's worth
 * (managed-runner-concurrency.ts). Docker reserves nothing below its limits, so there the CPU floor is the least
 * Docker itself takes, 0.01 of a core. CPU is a whole number of millicores, memory a whole number of MiB: an amount a
 * person entered is refused, never rounded.
 */

const MiB = 2 ** 20;

/** One size: CPU in millicores, memory in MiB. */
export interface ManagedRunnerSizeAmounts {
  cpuMillis: number;
  memoryMiB: number;
}

export const MANAGED_RUNNER_SIZE_MAX: ManagedRunnerSizeAmounts = { cpuMillis: 8000, memoryMiB: 64 * 1024 };

/** The least memory any Cloud Runner is given: one session. */
const MIN_MEMORY_MIB = 1024;
/** The least CPU Docker gives a container (`--cpus 0.01`). */
const DOCKER_MIN_CPU_MILLIS = 10;

/** The size every runner of this profile has when none of its own is set: its container's limits. */
export function profileDefaultSize(profile: AnyManagedRunnerProfile): ManagedRunnerSizeAmounts {
  const limits = profile.backend === 'docker' ? profile.runner.resources : profile.runner.resources.runner.limits;
  return { cpuMillis: profileUnits(limits.cpu, 'milli'), memoryMiB: Math.floor(profileUnits(limits.memory) / MiB) };
}

/** The automatic Cloud Machine size tier for an account and machine role when no administrator override is stored. */
export type CloudMachineTier = keyof typeof PLAN_CLOUD_MACHINE_SIZES;

/** The columns of a mapping that hold its size, plus optional tier/shape context when no explicit size is stored. */
export type ManagedRunnerSized = Pick<ManagedRunner, 'sizeCpuMillis' | 'sizeMemoryMiB'> & {
  vmShape?: boolean;
  teamShared?: boolean;
  planTier?: CloudMachineTier | null;
};

/** A mapping's effective size (an administrator's explicit override first, then its plan/role tier), or null when it is the profile's. */
export function mappingSize(mapping: ManagedRunnerSized | null | undefined): ManagedRunnerSizeAmounts | null {
  if (!mapping) return null;
  if (mapping.sizeCpuMillis != null && mapping.sizeMemoryMiB != null) {
    return { cpuMillis: mapping.sizeCpuMillis, memoryMiB: mapping.sizeMemoryMiB };
  }
  const tier = mapping.planTier ?? (mapping.teamShared ? 'TEAM_SHARED' : null);
  return tier ? { ...PLAN_CLOUD_MACHINE_SIZES[tier] } : null;
}

/** The default size of a runner without an administrator override: its plan/role tier's, or the profile's default. */
export function effectiveDefaultSize(
  profile: AnyManagedRunnerProfile,
  planTier: CloudMachineTier | null | undefined,
): ManagedRunnerSizeAmounts {
  return planTier ? { ...PLAN_CLOUD_MACHINE_SIZES[planTier] } : profileDefaultSize(profile);
}

/**
 * Resolves the automatic Cloud Machine tier for `account` and `mapping`:
 *   - Team Cloud Machine (`teamShared`): 8 cores / 16 GiB (1 TiB disk at 128 GiB/core);
 *   - Team seat Cloud Machine (`TEAM`, `!teamShared`): 4 cores / 8 GiB (512 GiB disk);
 *   - Personal on Pro (billing on, active `PRO` period): 4 cores / 8 GiB (512 GiB disk);
 *   - Personal on Free (billing on): 2 cores / 4 GiB (256 GiB disk), keeping an already-running larger instance
 *     unshrunk while `ORBIT_BILLING_LIMITS=record`;
 *   - Personal with billing off (self-hosted): null (the profile's default size).
 */
export function cloudMachineTierOf(
  account: { kind: 'PERSONAL' | 'TEAM'; billing?: Billed } | null | undefined,
  mapping: { teamShared?: boolean; reservation?: unknown } | null | undefined,
  at: Date = new Date(),
): CloudMachineTier | null {
  if (mapping?.teamShared) return 'TEAM_SHARED';
  if (!account) return null;
  if (account.kind === 'TEAM') return 'TEAM_SEAT';
  if (!billingEnabled()) return null;
  if (currentPeriod(account.billing, at)?.plan === 'PRO') return 'PRO';
  if (billingLimitsEnforced()) return 'FREE';
  const held = readReservation(mapping?.reservation)?.compute?.size;
  if (held && (held.cpuMillis > PLAN_CLOUD_MACHINE_SIZES.FREE.cpuMillis || held.memoryMiB > PLAN_CLOUD_MACHINE_SIZES.FREE.memoryMiB)) {
    return 'PRO';
  }
  return 'FREE';
}

export interface CloudMachineAccountReader {
  account?: {
    findUnique(args: {
      where: { id: string };
      select: { kind: true } | ({ kind: true } & typeof BILLED);
    }): Promise<{ kind: 'PERSONAL' | 'TEAM'; billing?: Billed } | null>;
  };
}

/** Attaches the resolved `planTier` to `mapping`, reading `account` only when the mapping's own fields do not settle it. */
export async function withCloudMachineTier<
  M extends ManagedRunnerSized & { ownerId: string; assignedToId?: string | null; seat?: number; reservation?: unknown },
>(
  db: CloudMachineAccountReader,
  mapping: M,
  at: Date = new Date(),
): Promise<M & { planTier: CloudMachineTier | null }> {
  if (mapping.sizeCpuMillis != null && mapping.sizeMemoryMiB != null) return { ...mapping, planTier: null };
  if (mapping.teamShared) return { ...mapping, planTier: 'TEAM_SHARED' };
  if (mapping.assignedToId || (mapping.seat ?? 1) > 1) return { ...mapping, planTier: 'TEAM_SEAT' };
  if (typeof db.account?.findUnique !== 'function') return { ...mapping, planTier: null };
  if (!billingEnabled()) {
    const account = await db.account.findUnique({ where: { id: mapping.ownerId }, select: { kind: true } });
    return { ...mapping, planTier: account?.kind === 'TEAM' ? 'TEAM_SEAT' : null };
  }
  const account = await db.account.findUnique({ where: { id: mapping.ownerId }, select: { kind: true, ...BILLED } });
  return { ...mapping, planTier: cloudMachineTierOf(account, mapping, at) };
}

/**
 * The profile a mapping's runner is built from: `profile` itself when the mapping has no size of its own, or one at
 * the profile's default size; otherwise the same profile with the runner container's CPU and memory taken from the
 * size. On Kubernetes those are the limits, and each request keeps the profile's request-to-limit ratio, rounded up to
 * a whole millicore or MiB (never above the limit); the init container, the PID limit and everything else stay the
 * profile's. On Docker the size is the container's limits, which are also its share.
 */
export function sizedProfile<P extends AnyManagedRunnerProfile>(profile: P, mapping: ManagedRunnerSized | null | undefined): P {
  const size = mappingSize(mapping);
  if (!size) return profile;
  const standard = profileDefaultSize(profile);
  if (size.cpuMillis === standard.cpuMillis && size.memoryMiB === standard.memoryMiB) return profile;
  const cpu = `${size.cpuMillis}m`;
  const memory = `${size.memoryMiB}Mi`;
  if (profile.backend === 'docker') {
    return { ...profile, runner: { ...profile.runner, resources: { ...profile.runner.resources, cpu, memory } } } as P;
  }
  const { requests, limits } = profile.runner.resources.runner;
  const runner: ManagedRunnerResourceAmounts = {
    requests: {
      cpu: `${scaled(size.cpuMillis, profileUnits(requests.cpu, 'milli'), profileUnits(limits.cpu, 'milli'))}m`,
      memory: `${scaled(size.memoryMiB, profileUnits(requests.memory), profileUnits(limits.memory))}Mi`,
    },
    limits: { cpu, memory },
  };
  return { ...profile, runner: { ...profile.runner, resources: { ...profile.runner.resources, runner } } } as P;
}

/**
 * The data volume a runner of `mapping` is given, in bytes: on Kubernetes, its size's CPU (its own, or the profile's
 * default) × `storage.diskGiBPerCore`, at least `storage.capacity` (managed-runner-capacity.ts `storageShare`). On
 * Docker, `storage.capacity` whatever the size: a local volume's limit is set when it is made, and a resize does not
 * change it.
 */
export function runnerVolumeBytes(profile: AnyManagedRunnerProfile, mapping: ManagedRunnerSized | null | undefined): number {
  if (profile.backend === 'docker') return profileUnits(profile.storage.capacity);
  return storageShare(profile, (mappingSize(mapping) ?? profileDefaultSize(profile)).cpuMillis).durableBytes;
}

/** Whether two sizes are the same; null (the profile's) only equals null. */
export function sameSize(a: ManagedRunnerSizeAmounts | null, b: ManagedRunnerSizeAmounts | null): boolean {
  if (!a || !b) return a === b;
  return a.cpuMillis === b.cpuMillis && a.memoryMiB === b.memoryMiB;
}

/**
 * The size a mapping's runner is built at, as its own: its stored size, or null where it has none or that size is the
 * profile's default (`standard`), which builds it exactly as an unsized one (`sizedProfile`). What a compute share
 * records it was taken for (ManagedRunnerReservation `compute.size`).
 */
export function ownSize(standard: ManagedRunnerSizeAmounts, mapping: ManagedRunnerSized | null | undefined): ManagedRunnerSizeAmounts | null {
  const size = mappingSize(mapping);
  return size && !sameSize(size, standard) ? size : null;
}

/**
 * The size a mapping's runner is to be recreated at, or null when nothing is to change. Its held compute share records
 * the size it was taken for (`compute.size`; a share from before sizes is the profile's), which is the size its
 * instance was built at: the manager takes the share again before it makes an instance whenever the two disagree
 * (ManagedRunnerManager.admitted). When the mapping's own size (`ownSize`) is another one, the runner is running at
 * the old size: this answers the new one, the profile's default (`standard`) where the size was cleared. A mapping
 * holding no compute — asleep, or not yet admitted — has nothing running to recreate: null, and it is simply built at
 * its size when it is next admitted.
 */
export function pendingResize(
  standard: ManagedRunnerSizeAmounts,
  mapping: ManagedRunnerSized & Pick<ManagedRunner, 'reservation'>,
): ManagedRunnerSizeAmounts | null {
  const held = readReservation(mapping.reservation)?.compute;
  if (!held) return null;
  const recorded = held.size && !sameSize(held.size, standard) ? held.size : null;
  const own = ownSize(standard, mapping);
  if (sameSize(recorded, own)) return null;
  return own ?? standard;
}

/** "4 cores / 8 GiB": a size as the owner's status says it. */
export function sizeText(size: ManagedRunnerSizeAmounts): string {
  return `${coresText(size.cpuMillis)} / ${memoryText(size.memoryMiB)}`;
}

/**
 * The cause a runner whose instance no machine has room for waits under (Kubernetes: its Pod reported `Unschedulable`
 * for SANDBOX_UNSCHEDULABLE_AFTER_MS, as a sandbox's is). The instance is kept, and placed by the scheduler once room
 * frees; meanwhile the owner's status reads WAITING_CAPACITY (managed-runner-status.ts `managedRunnerRoomWait`).
 */
export const MANAGED_RUNNER_UNSCHEDULABLE = 'INSTANCE_UNSCHEDULABLE';

/** The owner's and the administrator's sentence for MANAGED_RUNNER_UNSCHEDULABLE, naming the size that does not fit. */
export function unschedulableMessage(size: ManagedRunnerSizeAmounts): string {
  return `No machine in the cluster has room for this runner's size (${sizeText(size)}) right now, so it is queued. `
    + 'It starts by itself once room frees up; nothing was removed or resized to make room.';
}

/** `amount` × request / limit, rounded up, and never above `amount`. */
function scaled(amount: number, request: number, limit: number): number {
  const value = (BigInt(amount) * BigInt(request) + BigInt(limit) - 1n) / BigInt(limit);
  return Math.min(amount, Number(value));
}

/** The least size a runner of this profile can run with. */
export function profileMinimumSize(profile: AnyManagedRunnerProfile): ManagedRunnerSizeAmounts {
  if (profile.backend === 'docker') return { cpuMillis: DOCKER_MIN_CPU_MILLIS, memoryMiB: MIN_MEMORY_MIB };
  const { requests } = profile.runner.resources.runner;
  return {
    cpuMillis: Math.max(1, profileUnits(requests.cpu, 'milli')),
    memoryMiB: Math.max(MIN_MEMORY_MIB, Math.ceil(profileUnits(requests.memory) / MiB)),
  };
}

/**
 * The size an administrator asked for, checked against the bounds: the amounts, or the English sentences saying
 * what is wrong with them (every one, CPU first). `cpu` and `memory` are Kubernetes quantities — "8", "0.5",
 * "500m"; "64Gi", "512Mi" — given as a string, or a number for a plain one (cores; bytes).
 */
export function checkManagedRunnerSize(
  asked: { cpu?: unknown; memory?: unknown },
  minimum: ManagedRunnerSizeAmounts,
): { size: ManagedRunnerSizeAmounts } | { problems: string[] } {
  const problems: string[] = [];
  const cpuMillis = amount(asked.cpu, 'milli');
  if (cpuMillis === null) problems.push('CPU must be a number of cores, such as 2 or 0.5, or of millicores, such as 500m.');
  else if (cpuMillis === 'fraction') problems.push(`CPU must be a whole number of millicores; ${String(asked.cpu)} is not.`);
  else if (cpuMillis > MANAGED_RUNNER_SIZE_MAX.cpuMillis) {
    problems.push(`A Cloud Runner can have at most ${coresText(MANAGED_RUNNER_SIZE_MAX.cpuMillis)}; ${coresText(cpuMillis)} was asked for.`);
  } else if (cpuMillis < minimum.cpuMillis) {
    problems.push(`A Cloud Runner needs at least ${coresText(minimum.cpuMillis)} to run; ${coresText(cpuMillis)} was asked for.`);
  }
  const memoryBytes = amount(asked.memory, 'unit');
  let memoryMiB: number | null = null;
  if (memoryBytes === null) problems.push('Memory must be an amount such as 8Gi or 512Mi.');
  else if (memoryBytes === 'fraction' || memoryBytes % MiB !== 0) problems.push(`Memory must be a whole number of MiB; ${String(asked.memory)} is not.`);
  else {
    memoryMiB = memoryBytes / MiB;
    if (memoryMiB > MANAGED_RUNNER_SIZE_MAX.memoryMiB) {
      problems.push(`A Cloud Runner can have at most ${memoryText(MANAGED_RUNNER_SIZE_MAX.memoryMiB)} of memory; ${memoryText(memoryMiB)} was asked for.`);
    } else if (memoryMiB < minimum.memoryMiB) {
      problems.push(`A Cloud Runner needs at least ${memoryText(minimum.memoryMiB)} of memory to run; ${memoryText(memoryMiB)} was asked for.`);
    }
  }
  if (problems.length > 0 || typeof cpuMillis !== 'number' || memoryMiB === null) return { problems };
  return { size: { cpuMillis, memoryMiB } };
}

/** "64 GiB", "512 MiB": memory as a refusal says it. */
export function memoryText(memoryMiB: number): string {
  return memoryMiB % 1024 === 0 ? `${memoryMiB / 1024} GiB` : `${memoryMiB} MiB`;
}

function amount(value: unknown, scale: 'unit' | 'milli'): number | 'fraction' | null {
  if (typeof value === 'number') return Number.isFinite(value) && value >= 0 ? wholeQuantityUnits(String(value), scale) : null;
  if (typeof value === 'string') return wholeQuantityUnits(value.trim(), scale);
  return null;
}

/** A profile amount, which the profile validator has already found countable; a fraction rounds up, as Kubernetes rounds. */
function profileUnits(quantity: string, scale: 'unit' | 'milli' = 'unit'): number {
  const value = quantityUnits(quantity, scale);
  if (value === null) throw new Error(`not a countable quantity: ${JSON.stringify(quantity)}`);
  return value;
}
