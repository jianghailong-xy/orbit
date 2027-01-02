import { quantityUnits, readReservation } from './managed-runner-capacity';
import type { AnyManagedRunnerProfile } from './managed-runner-profile';
import type { ManagedRunnerRuntime } from './managed-runner-runtime';
import { type CloudMachineAccountReader, type ManagedRunnerSized, sizedProfile, withCloudMachineTier } from './managed-runner-size';

/**
 * How many sessions a managed runner may run at once, from its memory limit: one session per GiB, and never less than
 * 1: a 4 GiB runner runs at most 4.
 *
 * A runner's `maxConcurrent` is otherwise the owner's to set, with no ceiling, and the daemon adopts it from every
 * heartbeat answer. On 2026-11-20 the owner raised Orbit Cloud's from 2 to 4 on a 4 GiB pod, which was OOM-killed three
 * minutes later. So for a managed runner the value is clamped to this ceiling where the row is written (its seed, and
 * the owner's update) and in the heartbeat answer, which also covers a row stored before the ceiling existed. A
 * runner somebody runs themselves is never clamped: its machine is theirs to judge.
 *
 * The ceiling was first floor((limit − 1 GiB) / 1 GiB), 3 on 4 GiB. On 2026-12-04 the owner made 4 Orbit Cloud's
 * default on the same 4 GiB, so it no longer sets 1 GiB aside for the daemon: what stops a fourth turn from running
 * the container out of memory is the daemon's own gate (runner-go memory_reserve.go), which starts no turn while less
 * than 1 GiB is free, and leaves the work queued until memory comes back.
 *
 * The limit is each runner's own: the memory of the size stored on its mapping (managed-runner-size.ts), or the
 * profile's when it has none — Kubernetes' runner container limit or the Docker container's, as `sizedProfile` builds
 * it. So a 64 GiB runner allows 64 and an 8 GiB one 8 on the same server. Lowering a runner's memory lowers its
 * ceiling, and with it what a stored Max Concurrent is answered and clamped to; raising it raises only the ceiling,
 * never the stored value, which stays the owner's to raise. No profile (the switch off, or one that did not load): no
 * ceiling, and the daemon's own memory reserve still holds.
 *
 * A running runner keeps the size it was built at until the manager recreates it once its work drains (`pendingResize`),
 * possibly hours after an administrator changed the stored size. Its held compute share records that size
 * (`reservation.compute.size`, null or absent for the profile's), so while it holds one the ceiling is the smaller of
 * the two: lowering the size clamps at once, raising it waits until the instance is rebuilt at the new size. With no
 * compute held (asleep, or not yet admitted) nothing is running, and the stored size alone is read.
 */

const GiB = 2 ** 30;

/** What one session is counted as: its engine and the tools it runs. */
export const MANAGED_RUNNER_TURN_MEMORY_BYTES = GiB;

/** The memory limit of the container a managed runner built from this profile runs in, in bytes; null if unreadable. */
export function managedRunnerMemoryLimitBytes(profile: AnyManagedRunnerProfile): number | null {
  const quantity = profile.backend === 'docker' ? profile.runner.resources.memory : profile.runner.resources.runner.limits.memory;
  return quantityUnits(quantity);
}

/** The most sessions a runner with `limitBytes` of memory runs at once: at least 1. */
export function concurrencyCeilingForMemory(limitBytes: number): number {
  return Math.max(1, Math.floor(limitBytes / MANAGED_RUNNER_TURN_MEMORY_BYTES));
}

/** A managed runner's concurrency ceiling, and the memory limit it comes from. */
export interface ManagedConcurrencyCeiling {
  ceiling: number;
  limitBytes: number;
}

/** What a ceiling is read from: a mapping's stored size and, while it holds compute, the share recording the size its
 *  instance was built at. */
export type ManagedCeilingSource = ManagedRunnerSized & { reservation?: unknown };

/**
 * The ceiling of the managed runner whose mapping holds `mapping`'s size (null: a mapping with none, or none yet, which
 * is the profile's) — the smaller of it and the size its held compute share was taken for, as above — or null when the
 * server has no profile to read it from.
 */
export function managedConcurrencyCeiling(
  runtime: ManagedRunnerRuntime | null | undefined,
  mapping: ManagedCeilingSource | null,
): ManagedConcurrencyCeiling | null {
  if (!runtime?.available) return null;
  const stored = managedRunnerMemoryLimitBytes(sizedProfile(runtime.profile, mapping));
  if (stored === null) return null;
  const held = readReservation(mapping?.reservation)?.compute;
  const built = held
    ? managedRunnerMemoryLimitBytes(sizedProfile(runtime.profile, held.size ? { sizeCpuMillis: held.size.cpuMillis, sizeMemoryMiB: held.size.memoryMiB } : null))
    : null;
  const limitBytes = built === null ? stored : Math.min(stored, built);
  return { ceiling: concurrencyCeilingForMemory(limitBytes), limitBytes };
}

/** `asked`, clamped to the ceiling when there is one. */
export function clampManagedConcurrency(asked: number, limit: ManagedConcurrencyCeiling | null): number {
  return limit ? Math.min(asked, limit.ceiling) : asked;
}

/** What `managedRunnerConcurrencyCeiling` reads the mapping through: the client, or a transaction's. */
interface ManagedRunnerMappingReader extends CloudMachineAccountReader {
  managedRunner: {
    findUnique(args: {
      where: { runnerId: string };
      select: {
        sizeCpuMillis: true;
        sizeMemoryMiB: true;
        reservation: true;
        ownerId: true;
        teamShared: true;
        assignedToId: true;
        seat: true;
      };
    }): Promise<(ManagedCeilingSource & { ownerId?: string; assignedToId?: string | null; seat?: number }) | null>;
  };
}

/**
 * The ceiling of runner `runnerId`, read from its mapping: null for a runner somebody runs themselves (no mapping) and
 * when the server has no profile, in which case no mapping is read. Every door that writes a runner's Max Concurrent
 * reads it here — the owner's PATCH /runners/:id and an applied owner request CHANGE — and so does filing a CHANGE.
 */
export async function managedRunnerConcurrencyCeiling(
  db: ManagedRunnerMappingReader,
  runtime: ManagedRunnerRuntime | null | undefined,
  runnerId: string,
): Promise<ManagedConcurrencyCeiling | null> {
  if (!runtime?.available) return null;
  const mapping = await db.managedRunner.findUnique({
    where: { runnerId },
    select: { sizeCpuMillis: true, sizeMemoryMiB: true, reservation: true, ownerId: true, teamShared: true, assignedToId: true, seat: true },
  });
  if (!mapping) return null;
  const sized = mapping.ownerId ? await withCloudMachineTier(db, mapping as typeof mapping & { ownerId: string }) : mapping;
  return managedConcurrencyCeiling(runtime, sized);
}

/** `asked` as the row stores it — clamped to the ceiling when there is one — and, when it was lowered, what to say. */
export function clampedManagedConcurrency(
  asked: number,
  limit: ManagedConcurrencyCeiling | null,
): { maxConcurrent: number; notice?: string } {
  if (!limit || asked <= limit.ceiling) return { maxConcurrent: asked };
  return { maxConcurrent: clampManagedConcurrency(asked, limit), notice: managedConcurrencyClampNotice(asked, limit) };
}

/** What the owner is told when the Max Concurrent they set was lowered to the ceiling. */
export function managedConcurrencyClampNotice(asked: number, limit: ManagedConcurrencyCeiling): string {
  const memory = Number.isInteger(limit.limitBytes / GiB) ? `${limit.limitBytes / GiB} GiB` : `${Math.round(limit.limitBytes / 2 ** 20)} MiB`;
  const sessions = limit.ceiling === 1 ? '1 session' : `${limit.ceiling} sessions`;
  return `This managed runner has ${memory} of memory, enough for ${sessions} at once, so Max Concurrent was set to ${limit.ceiling} instead of ${asked}.`;
}
