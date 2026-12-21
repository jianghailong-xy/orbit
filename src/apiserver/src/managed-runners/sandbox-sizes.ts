/**
 * What one sandbox is made with (docs/sandbox-design.md §4.3, §5). CPU is the one size an agent chooses; memory
 * follows it at `memoryGiBPerCore` (the owner's decision of 2026-12-04), so a sandbox of 4 cores has 16 GiB, and so
 * does its disk at `diskGiBPerCore` (the owner's decision of 2026-12-18), so the same sandbox's volume is 32 GiB. Every
 * figure is a profile value (`sandbox.sizes`, every field optional); where the profile names none, today's value
 * applies. Neither the profile nor this file holds a CPU, memory or disk ceiling: the largest sandbox is an administrator's
 * setting (sandbox-admin-setting.ts), and how much all sandboxes may hold together is the namespace's ResourceQuota,
 * which the operator sets.
 */

/** What a sandbox is made with, in the units its row keeps. */
export interface SandboxSize {
  cpuMillis: number;
  memoryMiB: number;
  diskGiB: number;
}

/** What a profile may say: any field, the rest from the constants below. */
export interface SandboxSizeProfile {
  /** The CPU of a sandbox that asks for none, in millicores: a whole number of half cores. */
  cpuMillis?: { default?: number };
  /** The memory a sandbox has for each core of its CPU, in GiB. */
  memoryGiBPerCore?: number;
  /** The disk a sandbox's volume is made with for each core of its CPU, in GiB. */
  diskGiBPerCore?: number;
  /** The ephemeral storage each sandbox Pod requests and is limited to (§4.3). */
  ephemeralMiB?: number;
  /** A sandbox Pod's CPU request, as a fraction of the CPU it reserves (managed-sandbox-pods.ts, `rowResources`). */
  cpuRequestFactor?: number;
  /** A sandbox Pod's CPU limit, as a multiple of the CPU it reserves (managed-sandbox-pods.ts, `rowResources`). */
  cpuLimitFactor?: number;
  /** A sandbox Pod's memory request, as a fraction of the memory it reserves (managed-sandbox-pods.ts, `rowResources`). */
  memoryRequestFactor?: number;
}

/** Every figure, filled. */
export interface SandboxSizes {
  /** The size of a sandbox that asks for none: its memory and disk are its CPU's, at `memoryGiBPerCore` and `diskGiBPerCore`. */
  defaults: SandboxSize;
  memoryGiBPerCore: number;
  diskGiBPerCore: number;
  ephemeralMiB: number;
  cpuRequestFactor: number;
  cpuLimitFactor: number;
  memoryRequestFactor: number;
}

/** A sandbox's CPU is asked for in half cores. */
export const SANDBOX_CPU_STEP_MILLIS = 500;
export const SANDBOX_DEFAULT_CPU_MILLIS = 1000;
/** The owner's ratio (2026-12-04): 4 GiB of memory for each core. */
export const SANDBOX_MEMORY_GIB_PER_CORE = 4;
/** The owner's ratio (2026-12-18): 8 GiB of disk for each core. */
export const SANDBOX_DISK_GIB_PER_CORE = 8;
/** The ephemeral storage a sandbox Pod requests for its base root (§4.3). */
export const SANDBOX_EPHEMERAL_MIB = 1024;
/** The CPU request as a fraction of the sandbox's CPU, allowing CPU overcommitment on the node. */
export const SANDBOX_CPU_REQUEST_FACTOR = 0.5;
/** The CPU limit above the request keeps the Pod out of the Guaranteed class. */
export const SANDBOX_CPU_LIMIT_FACTOR = 2;
/** The memory request as a fraction of the sandbox's memory, allowing memory overcommitment on the node. */
export const SANDBOX_MEMORY_REQUEST_FACTOR = 0.5;

/** Whether `cpuMillis` is a CPU a sandbox can ask for: a positive whole number of half cores. */
export function isSandboxCpu(cpuMillis: unknown): cpuMillis is number {
  return typeof cpuMillis === 'number' && Number.isInteger(cpuMillis) && cpuMillis >= SANDBOX_CPU_STEP_MILLIS && cpuMillis % SANDBOX_CPU_STEP_MILLIS === 0;
}

/** The CPU millicores a sandbox Pod requests (or limits to) from its nominal CPU and a profile factor. */
export function scaledCpuMillis(cpuMillis: number, factor: number): number {
  return Math.max(1, Math.round(cpuMillis * factor));
}

/** The memory in MiB a sandbox Pod requests from its reserved memory and a profile factor. */
export function scaledMemoryMiB(memoryMiB: number, factor: number): number {
  return Math.max(1, Math.round(memoryMiB * factor));
}

/** The memory that follows a CPU, in MiB: a whole number for any half core and any whole ratio. */
export function memoryMiBOfCpu(cpuMillis: number, memoryGiBPerCore: number): number {
  return (cpuMillis / SANDBOX_CPU_STEP_MILLIS) * memoryGiBPerCore * 512;
}

/** The disk that follows a CPU, in whole GiB: rounded up where a half core and an odd ratio leave half a GiB. */
export function diskGiBOfCpu(cpuMillis: number, diskGiBPerCore: number): number {
  return Math.ceil((cpuMillis / SANDBOX_CPU_STEP_MILLIS) * diskGiBPerCore / 2);
}

/** "4 cores", "1 core", "0.5 cores": a CPU as a refusal and a notice say it. */
export function coresText(cpuMillis: number): string {
  const cores = cpuMillis / 1000;
  return `${cores} ${cores === 1 ? 'core' : 'cores'}`;
}

/** The profile's figures with today's value wherever it names none: the one place both capacity and the Pods read. */
export function sandboxSizes(sandbox: { sizes?: SandboxSizeProfile } | undefined): SandboxSizes {
  const given = sandbox?.sizes ?? {};
  const cpuMillis = given.cpuMillis?.default ?? SANDBOX_DEFAULT_CPU_MILLIS;
  const memoryGiBPerCore = given.memoryGiBPerCore ?? SANDBOX_MEMORY_GIB_PER_CORE;
  const diskGiBPerCore = given.diskGiBPerCore ?? SANDBOX_DISK_GIB_PER_CORE;
  return {
    defaults: { cpuMillis, memoryMiB: memoryMiBOfCpu(cpuMillis, memoryGiBPerCore), diskGiB: diskGiBOfCpu(cpuMillis, diskGiBPerCore) },
    memoryGiBPerCore,
    diskGiBPerCore,
    ephemeralMiB: given.ephemeralMiB ?? SANDBOX_EPHEMERAL_MIB,
    cpuRequestFactor: given.cpuRequestFactor ?? SANDBOX_CPU_REQUEST_FACTOR,
    cpuLimitFactor: given.cpuLimitFactor ?? SANDBOX_CPU_LIMIT_FACTOR,
    memoryRequestFactor: given.memoryRequestFactor ?? SANDBOX_MEMORY_REQUEST_FACTOR,
  };
}

/**
 * Check `sandbox.sizes` as a profile gives it: absent, or an object of the fields above. The default CPU is a whole
 * number of half cores, the other figures positive whole numbers (`cpuRequestFactor` and `memoryRequestFactor` numbers
 * in `(0, 1]`, `cpuLimitFactor` any number of at least 1). A CPU
 * ceiling, a memory figure or a disk figure, which a profile had before memory and disk followed CPU, is a problem that says what took its place: left unread it would look like a limit Orbit keeps.
 * Every problem is reported; the value is returned as written, for the fallbacks to be filled where it is read.
 */
export function parseSandboxSizes(value: unknown, problems: string[]): SandboxSizeProfile | undefined {
  if (value === undefined) return undefined;
  const where = 'sandbox.sizes';
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    problems.push(`${where} must be an object`);
    return undefined;
  }
  const positive = (path: string, v: unknown): v is number => {
    const ok = typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= Number.MAX_SAFE_INTEGER;
    if (!ok) problems.push(`${path} must be a positive whole number`);
    return ok;
  };
  const given = value as Record<string, unknown>;
  const known = ['cpuMillis', 'memoryGiBPerCore', 'diskGiBPerCore', 'ephemeralMiB', 'cpuRequestFactor', 'cpuLimitFactor', 'memoryRequestFactor'];
  const largestIsAdmins = 'the largest sandbox is set in Admin → Sandboxes';
  for (const key of Object.keys(given)) {
    if (key === 'memoryMiB') {
      problems.push(`${where}.memoryMiB is not read: a sandbox's memory follows its CPU at ${where}.memoryGiBPerCore, and ${largestIsAdmins}; remove it`);
    } else if (key === 'diskGiB') {
      problems.push(`${where}.diskGiB is not read: a sandbox's disk follows its CPU at ${where}.diskGiBPerCore, and ${largestIsAdmins}; remove it`);
    } else if (!known.includes(key)) {
      problems.push(`${where}.${key} is not a sandbox size (${known.join(', ')})`);
    }
  }
  const cpu = given.cpuMillis;
  if (cpu !== undefined) {
    const path = `${where}.cpuMillis`;
    if (!cpu || typeof cpu !== 'object' || Array.isArray(cpu)) {
      problems.push(`${path} must be an object (default)`);
    } else {
      const fields = cpu as Record<string, unknown>;
      for (const inner of Object.keys(fields)) {
        if (inner === 'default') continue;
        problems.push(inner === 'ceiling' ? `${path}.ceiling is not read: ${largestIsAdmins}; remove it` : `${path}.${inner} is not one of default`);
      }
      if (fields.default !== undefined && !isSandboxCpu(fields.default)) {
        problems.push(`${path}.default must be a positive whole number of half cores (a multiple of ${SANDBOX_CPU_STEP_MILLIS})`);
      }
    }
  }
  if (given.memoryGiBPerCore !== undefined) positive(`${where}.memoryGiBPerCore`, given.memoryGiBPerCore);
  if (given.diskGiBPerCore !== undefined) positive(`${where}.diskGiBPerCore`, given.diskGiBPerCore);
  if (given.ephemeralMiB !== undefined) positive(`${where}.ephemeralMiB`, given.ephemeralMiB);
  const requestFactor = given.cpuRequestFactor;
  if (requestFactor !== undefined && (typeof requestFactor !== 'number' || !Number.isFinite(requestFactor) || requestFactor <= 0 || requestFactor > 1)) {
    problems.push(`${where}.cpuRequestFactor must be a number greater than 0 and at most 1`);
  }
  const factor = given.cpuLimitFactor;
  if (factor !== undefined && (typeof factor !== 'number' || !Number.isFinite(factor) || factor < 1)) {
    problems.push(`${where}.cpuLimitFactor must be a number of at least 1`);
  }
  const memoryRequestFactor = given.memoryRequestFactor;
  if (memoryRequestFactor !== undefined && (typeof memoryRequestFactor !== 'number' || !Number.isFinite(memoryRequestFactor) || memoryRequestFactor <= 0 || memoryRequestFactor > 1)) {
    problems.push(`${where}.memoryRequestFactor must be a number greater than 0 and at most 1`);
  }
  return value as SandboxSizeProfile;
}
