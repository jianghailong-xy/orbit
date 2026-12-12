import type { ManagedRunner } from '@prisma/client';

import { quantityUnits, wholeQuantityUnits } from './managed-runner-capacity';
import type { AnyManagedRunnerProfile, ManagedRunnerResourceAmounts } from './managed-runner-profile';
import { coresText } from './sandbox-sizes';

/**
 * A Cloud Runner's own size (managed_runner.size_cpu_millis / size_memory_mib, migration 2282): the CPU and memory
 * one account's runner is given instead of the profile's. None set: the profile's size. This module says what a size
 * may be, and (`sizedProfile`) what a runner of a mapping is built with: each new Pod or container, and the compute
 * share it reserves, are made from the size stored when it is made. A running one keeps the size it was made with.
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

/** The columns of a mapping that hold its size. */
export type ManagedRunnerSized = Pick<ManagedRunner, 'sizeCpuMillis' | 'sizeMemoryMiB'>;

/** A mapping's own size, or null when it has none and is the profile's. */
export function mappingSize(mapping: ManagedRunnerSized | null | undefined): ManagedRunnerSizeAmounts | null {
  if (!mapping || mapping.sizeCpuMillis == null || mapping.sizeMemoryMiB == null) return null;
  return { cpuMillis: mapping.sizeCpuMillis, memoryMiB: mapping.sizeMemoryMiB };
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
